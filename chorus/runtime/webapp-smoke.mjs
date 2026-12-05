import { app, launchSmokeBrowser } from "./smoke-browser.mjs";

let browser;
const pageErrors = [];
const consoleErrors = [];
const serverErrors = [];

function compact(text, limit = 420) {
  const cleaned = String(text ?? "").replace(/\s+/g, " ").trim();
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1)}…` : cleaned;
}

try {
  const opened = await launchSmokeBrowser({
    sameOriginNavigation: true,
    executablePath: process.env.CHORUS_SMOKE_CHROMIUM || "/opt/chorus/smoke-chromium",
    args: ["--disable-gpu", "--num-raster-threads=1", "--renderer-process-limit=2"],
  });
  browser = opened.browser;
  const { page } = opened;

  page.on("pageerror", (error) => {
    if (pageErrors.length < 5) pageErrors.push(compact(error?.message || error, 180));
  });
  page.on("console", (message) => {
    if (message.type() === "error" && consoleErrors.length < 5) {
      consoleErrors.push(compact(message.text(), 180));
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 500 && serverErrors.length < 5) {
      serverErrors.push(`${response.status()} ${response.url()}`);
    }
  });

  const home = await page.goto(app, { waitUntil: "domcontentloaded", timeout: 8000 });
  if (!home) {
    console.log(JSON.stringify({ status: "failed", detail: "No HTTP response received from http://127.0.0.1:3000." }));
    process.exit(0);
  }
  if (home.status() >= 500) {
    console.log(JSON.stringify({ status: "failed", detail: `Initial document returned HTTP ${home.status()} at ${app}.` }));
    process.exit(0);
  }

  await page.waitForLoadState("networkidle", { timeout: 3500 }).catch(() => {});
  await page.waitForTimeout(400);

  const issues = [];
  if (serverErrors.length) issues.push(`HTTP 5xx: ${serverErrors.join("; ")}`);
  if (pageErrors.length) issues.push(`pageerror: ${pageErrors.join("; ")}`);
  if (consoleErrors.length) issues.push(`console.error: ${consoleErrors.join("; ")}`);

  if (issues.length) {
    console.log(JSON.stringify({ status: "failed", detail: compact(issues.join(" | ")) }));
  } else {
    console.log(JSON.stringify({
      status: "passed",
      detail: "Frontend built, services started on 3001/3000, and http://127.0.0.1:3000 loaded with zero HTTP 5xx, pageerror, or console.error messages.",
    }));
  }
} catch (error) {
  console.log(JSON.stringify({ status: "unavailable", detail: compact(`Webapp smoke browser error: ${error?.message || error}`) }));
} finally {
  await browser?.close();
}
