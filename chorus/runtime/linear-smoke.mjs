import { randomUUID } from "node:crypto";
import { app, launchSmokeBrowser } from "./smoke-browser.mjs";

const title = `Chorus issue ${randomUUID().slice(0, 8)}`;
const issueName = /^[^\p{L}\p{N}]*((?:new|add|create) (?:an? )?(?:issue|task)|\+)[^\p{L}\p{N}]*$/iu;
const doneName = /^(?:done|completed|complete|finished)$/i;
const plannedName = /^(?:backlog|todo|to do|planned|triage)$/i;
const inProgressName = /^(?:in progress|in-progress|started|doing)$/i;
let stage = "start the isolated browser";
let status = "unavailable";
let browser;

function columnByName(page, name) {
  const label = page.getByRole("heading", { name }).or(
    page.getByText(new RegExp(name.source.replace(/\$$/, "(?:\\s+\\d+)?$"), "i")),
  ).filter({ visible: true });
  const semanticColumn = label.locator("xpath=ancestor::*[self::section or @role='region' or @role='list' or @data-column][1]");
  return semanticColumn.or(label.locator("xpath=../..")).last();
}

try {
  const opened = await launchSmokeBrowser({
    sameOriginNavigation: true,
    executablePath: "/opt/chorus/smoke-chromium",
    args: ["--disable-gpu", "--num-raster-threads=1", "--renderer-process-limit=2"],
  });
  browser = opened.browser;
  const { page } = opened;
  stage = "open the issue board";
  status = "failed";
  const home = await page.goto(app, { waitUntil: "domcontentloaded", timeout: 5000 });
  if (!home?.ok()) throw new Error("Application did not load");

  stage = "identify the issue creation control";
  status = "unavailable";
  const create = page.getByRole("button", { name: issueName }).or(page.getByRole("link", { name: issueName }))
    .filter({ visible: true }).first();
  await create.waitFor();
  await create.click();
  const titleField = page.getByRole("textbox", { name: /^(?:issue title|task title|title|summary)$/i })
    .or(page.getByPlaceholder(/^(?:issue title|task title|title|summary|what needs to be done\??)$/i))
    .filter({ visible: true }).first();
  stage = "identify the title and assignee controls";
  await titleField.waitFor();
  const assigneeName = /^(?:assignee|assign to|assigned to|unassigned)$/i;
  const assignee = page.getByRole("combobox", { name: assigneeName }).or(page.getByLabel(assigneeName))
    .or(page.getByRole("button", { name: assigneeName })).filter({ visible: true }).first();
  await assignee.waitFor();
  await titleField.fill(title);
  let assigneeLabel;
  if (await assignee.evaluate((element) => element.tagName === "SELECT")) {
    const choice = assignee.locator('option[value]:not([value=""]):not([disabled])')
      .filter({ hasNotText: /^(?:unassigned|none)$/i });
    const value = await choice.first().getAttribute("value");
    if (!value) throw new Error("No assignable user");
    assigneeLabel = (await choice.first().textContent()).trim();
    await assignee.selectOption(value);
  } else if (await assignee.evaluate((element) => element.tagName === "INPUT" && element.type === "text" && !element.readOnly)) {
    assigneeLabel = "Chorus assignee";
    await assignee.fill(assigneeLabel);
  } else {
    await assignee.click();
    const choice = page.getByRole("option").or(page.getByRole("menuitem")).filter({ visible: true })
      .filter({ hasNotText: /unassigned|select|none/i }).first();
    assigneeLabel = (await choice.innerText()).trim();
    await choice.click();
  }

  stage = "create the assigned issue";
  status = "failed";
  const submit = page.getByRole("button", { name: /^(?:create(?: issue| task)?|add(?: issue| task)?|save)$/i })
    .filter({ visible: true }).last();
  await submit.click();
  const issue = page.getByText(title, { exact: true }).filter({ visible: true }).first();
  await issue.waitFor();
  const done = columnByName(page, doneName);
  const initial = columnByName(page, plannedName).or(columnByName(page, inProgressName));
  if (await done.getByText(title, { exact: true }).count()) throw new Error("Issue started in Done");

  stage = "identify a status change or Kanban move";
  status = "unavailable";
  const movePattern = new RegExp(`^Move ${title} to (?:in progress|started|doing|done|completed|complete|finished)$`, "i");
  const move = page.getByRole("button", { name: movePattern });
  const draggable = issue.locator("xpath=ancestor-or-self::*[@draggable='true'][1]");
  const statusName = /^(?:status|change status|move to|backlog|todo|to do|planned|triage|in progress|started)$/i;
  if (await move.count() === 1) {
    status = "failed";
    stage = "advance the issue through the Kanban columns";
    for (let step = 0; step < 3 && !await done.getByText(title, { exact: true }).count(); step++) {
      const previous = await move.getAttribute("aria-label") ?? (await move.innerText()).trim();
      await move.click();
      await page.getByRole("button", { name: previous, exact: true }).waitFor({ state: "hidden" });
    }
  } else if (await draggable.count() && await done.isVisible()) {
    status = "failed";
    stage = "move the issue to Done";
    await draggable.dragTo(done);
  } else {
    await issue.click();
    const statusControl = page.getByRole("combobox", { name: statusName }).or(page.getByLabel(statusName))
      .or(page.getByRole("button", { name: statusName })).filter({ visible: true }).last();
    await statusControl.waitFor();
    stage = "move the issue to Done";
    status = "failed";
    if (await statusControl.evaluate((element) => element.tagName === "SELECT")) {
      const completed = statusControl.getByRole("option", { name: doneName }).first();
      await statusControl.selectOption(await completed.getAttribute("value"));
    } else {
      await statusControl.click();
      await page.getByRole("option", { name: doneName }).or(page.getByRole("menuitem", { name: doneName }))
        .filter({ visible: true }).last().click();
    }
    const save = page.getByRole("button", { name: /^(?:save|save changes|update issue)$/i }).filter({ visible: true }).last();
    if (await save.isVisible() && await save.isEnabled()) await save.click();
  }

  stage = "recover the issue in Done after reloading the board";
  await done.getByText(title, { exact: true }).waitFor();
  await page.reload({ waitUntil: "domcontentloaded", timeout: 5000 });
  const savedIssue = done.getByText(title, { exact: true });
  await savedIssue.waitFor();
  if (await initial.getByText(title, { exact: true }).count()) throw new Error("Issue also remains in its original column");

  stage = "verify the issue's assignee after reload";
  const card = savedIssue.locator("xpath=ancestor-or-self::*[self::article or @role='listitem' or @draggable='true'][1]");
  const matchesAssignee = (scope) => scope.getByText(assigneeLabel, { exact: true })
    .or(scope.getByTitle(assigneeLabel, { exact: true })).or(scope.getByLabel(assigneeLabel, { exact: true }));
  if (!await matchesAssignee(card).count()) {
    await savedIssue.click();
    const dialog = page.getByRole("dialog").filter({ visible: true }).last();
    const detail = await dialog.count() ? dialog : page;
    const editableAssignee = detail.getByRole("combobox", { name: assigneeName }).or(detail.getByLabel(assigneeName))
      .filter({ visible: true }).last();
    if (await editableAssignee.isVisible()) {
      const persisted = await editableAssignee.evaluate((element) => element.selectedOptions?.[0]?.text.trim() ?? element.value);
      if (persisted !== assigneeLabel) throw new Error("Assignee did not persist");
    } else if (!await dialog.count() || !await matchesAssignee(dialog).filter({ visible: true }).count()) {
      throw new Error("Assignee could not be verified");
    }
  }
  status = "passed";
  console.log(JSON.stringify({ status, detail: "Created an assigned issue, moved it to Done, and recovered its status and assignee after reload." }));
} catch {
  console.log(JSON.stringify({ status, detail: `Could not ${stage}.` }));
} finally {
  await browser?.close();
}
