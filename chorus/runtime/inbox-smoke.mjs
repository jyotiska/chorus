import { randomUUID } from "node:crypto";
import { app, launchSmokeBrowser } from "./smoke-browser.mjs";

const title = `Chorus Inbox smoke ${randomUUID().slice(0, 8)}`;
let stage = "browser startup";
let submittedResponse;
let browser;

try {
  const opened = await launchSmokeBrowser();
  browser = opened.browser;
  const { page } = opened;
  const selectInbox = async () => {
    // Navigation labels may include a decorative icon or a count badge.
    const name = /^[^\p{L}\p{N}]*Inbox(?:[^\p{L}\p{N}]*\d+(?:\s+tasks?)?)?[^\p{L}\p{N}]*$/iu;
    const inbox = page.getByRole("button", { name })
      .or(page.getByRole("link", { name }))
      .or(page.getByRole("tab", { name }))
      .filter({ visible: true }).first();
    const heading = page.getByRole("heading", { name: "Inbox", exact: true });
    await inbox.or(heading).first().waitFor();
    if (await inbox.isVisible()) await inbox.click();
  };
  stage = "open Inbox";
  await page.goto(app, { waitUntil: "domcontentloaded", timeout: 5000 });
  await selectInbox();

  stage = "create an Inbox task";
  const taskName = /(?:add|new|create).*task|task title|what (?:needs|do you need) to|title/i;
  const field = page.getByRole("textbox", { name: taskName }).or(page.getByPlaceholder(taskName))
    .filter({ visible: true }).first();
  const add = page.getByRole("button", { name: /^(?:\+\s*)?(?:(?:add|create|save)(?: (?:a |new )?task)?|new task)$/i })
    .filter({ visible: true });
  await field.or(add.first()).first().waitFor();
  if (!await field.isVisible()) await add.first().click();
  await field.fill(title);
  const useButton = await add.count() === 1;
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => {
      const request = candidate.request();
      return request.method() === "POST" && request.postData()?.includes(title);
    }, { timeout: 5000 }).catch(() => null),
    useButton ? add.first().click() : field.press("Enter"),
  ]);
  submittedResponse = response?.status();

  stage = "confirm the server accepted the new task";
  if (!submittedResponse || submittedResponse < 200 || submittedResponse >= 300) {
    throw new Error("Server did not accept the task");
  }
  stage = "see the new task in Inbox";
  await page.getByText(title, { exact: true }).first().waitFor();

  stage = "find the saved task in Inbox after reload";
  await page.reload({ waitUntil: "domcontentloaded", timeout: 5000 });
  await selectInbox();
  await page.getByText(title, { exact: true }).first().waitFor();
  console.log(JSON.stringify({ status: "passed", detail: "Created a new Inbox task and found it after reloading." }));
} catch {
  const response = submittedResponse === undefined ? "" : ` Task submission HTTP ${submittedResponse}.`;
  const status = stage === "browser startup" ? "unavailable" : "failed";
  console.log(JSON.stringify({ status, detail: `Could not ${stage}.${response}` }));
} finally {
  await browser?.close();
}
