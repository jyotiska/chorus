import { chromium } from "playwright-core";

export const app = "http://127.0.0.1:3000";

export async function newSmokePage(browser, { sameOriginNavigation = false } = {}) {
  const context = await browser.newContext();
  context.setDefaultTimeout(3500);
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (sameOriginNavigation && request.isNavigationRequest() && url.origin !== app) return route.abort();
    return url.hostname === "127.0.0.1" || url.hostname === "localhost" ? route.continue() : route.abort();
  });
  try {
    return await context.newPage();
  } catch (error) {
    await context.close();
    throw error;
  }
}

export async function launchSmokeBrowser(options = {}) {
  const browser = await chromium.launch({
    executablePath: options.executablePath ?? "/usr/bin/chromium",
    args: ["--no-sandbox", "--disable-dev-shm-usage", ...(options.args ?? [])],
    timeout: 8000,
  });
  try {
    return { browser, page: await newSmokePage(browser, options) };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
