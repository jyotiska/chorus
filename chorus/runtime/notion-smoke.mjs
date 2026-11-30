import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { app, launchSmokeBrowser } from "./smoke-browser.mjs";

const suffix = randomUUID().slice(0, 8);
const title = `Chorus smoke page ${suffix}`;
const body = `Chorus smoke page body ${suffix}`;
const newPageName = /^[^\p{L}\p{N}]*(?:new|add|create) (?:a |new )?page[^\p{L}\p{N}]*$/iu;
const titleName = /^(?:page title|document title|title|untitled(?: page)?)$/i;
const contentName = /^(?:page content|page body|document content|content|body|write something.*)$/i;
let stage = "start the isolated browser";
let status = "unavailable";
let submittedStatus;
let browser;

try {
  const opened = await launchSmokeBrowser();
  browser = opened.browser;
  const { page } = opened;
  const editorControl = (name) => page.getByRole("textbox", { name })
    .or(page.getByLabel(name)).or(page.getByPlaceholder(name))
    .and(page.locator('input, textarea, [contenteditable]:not([contenteditable="false"])'))
    .filter({ visible: true }).first();
  const titleField = editorControl(titleName);
  const bodyField = editorControl(contentName);

  stage = "open the workspace in the browser";
  status = "failed";
  const home = await page.goto(app, { waitUntil: "domcontentloaded", timeout: 5000 });
  if (!home?.ok()) throw new Error("Workspace did not load");
  stage = "identify the New page control";
  status = "unavailable";
  const create = page.getByRole("button", { name: newPageName })
    .or(page.getByRole("link", { name: newPageName })).filter({ visible: true }).first();
  await create.waitFor();

  stage = "create a page from the workspace";
  status = "failed";
  await create.click();
  stage = "identify the page title and body controls";
  status = "unavailable";
  await Promise.all([titleField.waitFor(), bodyField.waitFor()]);

  stage = "edit and save the new page";
  status = "failed";
  const saved = page.waitForResponse((response) => {
    const request = response.request();
    return ["POST", "PUT", "PATCH"].includes(request.method()) && request.postData()?.includes(body);
  }, { timeout: 6000 }).catch(() => null);
  await titleField.fill(title);
  await bodyField.fill(body);
  await bodyField.press("Tab");
  const save = page.getByRole("button", { name: /^(?:save|save page|save changes)$/i })
    .filter({ visible: true }).first();
  if (await save.isVisible() && await save.isEnabled()) await save.click();
  const response = await saved;
  submittedStatus = response?.status();
  if (response && !response.ok()) throw new Error("Page save rejected");

  stage = "reopen the saved page by its title after reload";
  await page.reload({ waitUntil: "domcontentloaded", timeout: 5000 });
  const reopenName = new RegExp(`^[^\\p{L}\\p{N}]*${title}[^\\p{L}\\p{N}]*$`, "u");
  await page.getByRole("button", { name: reopenName }).or(page.getByRole("link", { name: reopenName }))
    .or(page.getByRole("treeitem", { name: reopenName })).filter({ visible: true }).first().click();

  stage = "recover the exact page title and body after reload";
  const editorValue = (control) => control.evaluate((element) => element.value ?? element.innerText);
  const deadline = Date.now() + 3500;
  do {
    const [actualTitle, actualBody] = await Promise.all([editorValue(titleField), editorValue(bodyField)]);
    if (actualTitle === title && actualBody === body) {
      status = "passed";
      break;
    }
    await delay(100);
  } while (Date.now() < deadline);
  if (status !== "passed") throw new Error("Page did not persist");

  console.log(JSON.stringify({ status, detail: "Created a workspace page and recovered its exact title and body after reloading and reopening it." }));
} catch {
  const response = submittedStatus === undefined ? "" : ` Page save HTTP ${submittedStatus}.`;
  console.log(JSON.stringify({ status, detail: `Could not ${stage}.${response}` }));
} finally {
  await browser?.close();
}
