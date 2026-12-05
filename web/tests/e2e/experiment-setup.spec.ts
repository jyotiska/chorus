import { expect, test } from "@playwright/test";
import { showLocalFixtures } from "./catalog-fixtures";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessRecord, HarnessSnapshot } from "../../lib/api/chorus/harness-client";

/** The roster: in the side pane on wide screens, in a sheet otherwise. */
const rosterView = (page: import("@playwright/test").Page) => page.getByRole("dialog", { name: "Participants" })
  .or(page.getByRole("complementary", { name: "Side pane" }).getByRole("region", { name: "Participants" }));
/** Closes the Participants sheet when the roster is in one; the side pane stays open. */
async function closeRoster(page: import("@playwright/test").Page) {
  const close = page.getByRole("button", { name: "Close Participants" });
  if (await close.isVisible()) await close.click();
}

const checkProfile = {
  digest: "b".repeat(64), policy: "agent-requested-v1" as const,
  profile: { name: "Fixture project", image: `fixture/project@sha256:${"a".repeat(64)}`, platform: "linux/amd64" as const,
    timeoutSeconds: 45, maxRuns: 12, commands: [{ id: "unit", argv: ["npm", "test"] }] },
};

test("agent picker hides the two Qwen models", async ({ page }) => {
  await page.goto("/?experiment=1");
  const picker = page.getByRole("combobox", { name: "Agent model", exact: true });
  await expect(picker).toContainText("DeepSeek V4.1 Flash 1017");
  await picker.press("Enter");
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(6);
  await expect(options.filter({ hasText: /Qwen 3\.5/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("Prompt-First Home custom council drawer preserves explicit role selections across prompt and model edits", async ({ page }) => {
  await showLocalFixtures(page);
  await page.goto("/?experiment=1");
  await expect(page.getByRole("heading", { name: "Assemble a council. Build anything.", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /Council: Auto/ })).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "Turns per agent" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Final judge" })).toHaveCount(0);

  // Clicking Showcase Starter cards populates the prompt composer
  const starters = page.getByRole("region", { name: "Starter prompts" });
  await expect(starters.getByRole("button")).toHaveCount(4);
  await starters.getByRole("button", { name: /Arcade Game/ }).click();
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await expect(prompt).toHaveValue(/neon asteroid-mining roguelite/);
  await starters.getByRole("button", { name: /Pricing Simulator/ }).click();
  await expect(prompt).toHaveValue(/B2B SaaS pricing/);
  await starters.getByRole("button", { name: /Migration RFC/ }).click();
  await expect(prompt).toHaveValue(/multi-tenant event streaming/);
  await starters.getByRole("button", { name: /Retro Tracker/ }).click();
  await expect(prompt).toHaveValue(/collaborative sprint retro/);

  // Open the Council Studio drawer and switch to Customize team
  await page.getByRole("button", { name: /Council: Auto/ }).click();
  const panel = page.getByRole("region", { name: "Council configuration" });
  await panel.getByRole("button", { name: "Customize team", exact: true }).click();
  const selectedAgents = panel.getByRole("list", { name: "Selected agents" });
  const defaultNames = [
    "Front-end engineer", "Back-end engineer", "Technical architect",
    "Product manager", "Designer", "QA engineer",
  ];
  await expect(selectedAgents.getByRole("listitem")).toHaveCount(6);
  for (const name of defaultNames) {
    await expect(selectedAgents.getByRole("button", { name: `View ${name} profile` })).toBeVisible();
  }
  const avatars = panel.locator("img");
  await expect(avatars).toHaveCount(6);
  await expect.poll(() => avatars.evaluateAll((images) =>
    new Set(images.filter((image) => (image as HTMLImageElement).naturalWidth > 0)
      .map((image) => image.getAttribute("src"))).size,
  )).toBe(6);

  await panel.getByRole("button", { name: "Edit roles" }).click();
  const rolesDialog = page.getByRole("dialog", { name: "Edit roles" });
  await expect(rolesDialog.getByRole("checkbox", { name: /^Select / })).toHaveCount(10);
  await expect(rolesDialog.getByRole("checkbox", { name: /^Select /, checked: true })).toHaveCount(6);
  for (const name of defaultNames) {
    await expect(rolesDialog.getByRole("checkbox", { name: `Select ${name}`, exact: true })).toBeChecked();
  }
  await expect(rolesDialog.getByRole("checkbox", { name: /private adversary/ })).toHaveCount(0);

  await rolesDialog.getByRole("button", { name: "View General agent profile" }).click();
  const general = page.getByRole("dialog", { name: "General agent profile" });
  await expect(general.getByText("No predefined persona")).toBeVisible();
  await expect(general.locator("dt")).toHaveCount(0);
  await general.getByRole("button", { name: "Close profile" }).click();

  await rolesDialog.getByRole("button", { name: "View Designer profile" }).click();
  const designer = page.getByRole("dialog", { name: "Designer profile" });
  await expect(designer.locator("dt")).toHaveText(["Background", "Traits", "Strengths", "Weaknesses"]);
  await designer.getByRole("button", { name: "Close profile" }).click();
  await rolesDialog.getByRole("checkbox", { name: "Select Designer" }).uncheck();
  await rolesDialog.getByRole("checkbox", { name: "Select General agent" }).check();
  await rolesDialog.getByRole("button", { name: "Close Edit roles" }).click();
  await expect(selectedAgents.getByRole("button", { name: "View Designer profile" })).toHaveCount(0);
  await expect(selectedAgents.getByRole("button", { name: "View General agent profile" })).toBeVisible();

  await page.getByRole("combobox", { name: "Agent model", exact: true }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Qwen 3.5 4B MLX", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await prompt.fill("Build a form-building app like Typeform with live conditional branching.");
  await expect(selectedAgents.getByRole("button", { name: "View General agent profile" })).toBeVisible();
  await expect(selectedAgents.getByRole("button", { name: "View Designer profile" })).toHaveCount(0);

  await page.route("**/api/chorus/v2/experiments", (route) =>
    route.fulfill({ status: 409, json: { code: "CONFLICT", error: "Setup test response", requestId: "setup-test" } }),
  );
  const launch = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/v2/experiments"));
  await page.getByRole("button", { name: "Start", exact: true }).click();
  expect((await launch).postDataJSON()).toEqual({
    problemId: "other",
    customStatement: "Build a form-building app like Typeform with live conditional branching.",
    participantIds: ["frontend-engineer", "backend-engineer", "technical-architect", "product-manager", "qa-engineer", "general-agent"],
    model: "qwen3.5:4b-mlx",
    mode: "council-v1",
  });
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Setup test response");
});

test("Prompt-First Home 1-click Auto-Council launch via Cmd+Enter immediately starts building", async ({ page, request }) => {
  await showLocalFixtures(page);
  await page.goto("/?experiment=1");
  await page.getByRole("combobox", { name: "Agent model", exact: true }).click();
  await page.getByRole("option", { name: "Qwen 3.5 4B MLX", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);

  const prompt = page.getByRole("textbox", { name: "Prompt" });
  const brief = "Create an interactive museum exhibit guide with room maps.";
  await prompt.fill(brief);
  await expect(page.getByRole("button", { name: /Council: Auto/ })).toBeVisible();

  const created = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/v2/experiments"));
  await prompt.press("Control+Enter");
  const runResponse = await created;
  expect(runResponse.status()).toBe(201);
  expect(runResponse.request().postDataJSON()).toEqual({
    problemId: "other",
    customStatement: brief,
    model: "qwen3.5:4b-mlx",
    mode: "council-v1",
    autoGenerateTeam: true,
  });
  const run: HarnessSnapshot = await runResponse.json();
  expect(run.engineVersion).toBe("council-v1");
  expect(run.agents.length).toBeGreaterThanOrEqual(3);

  // Immediately starts building and settles to idle with 40px studio header & segmented view switcher
  await expect.poll(async () => (await (await request.get(`/api/chorus/v2/sessions/${run.id}`)).json()).status, { timeout: 30_000 }).toBe("idle");
  await expect(page.getByText("Ready for follow-up", { exact: true })).toBeVisible();
  await expect(page.getByText("HTML / Deliverables", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Experiment phase" })).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Session views" });
  await expect(nav.getByRole("button", { name: /^Observatory/ })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("button", { name: "Preview", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Code", exact: true })).toBeVisible();
});

test("Generate preview replaces the roster using the selected Agent model and starts a council-v1 session", async ({ page, request }) => {
  await showLocalFixtures(page);
  await page.goto("/?experiment=1");
  await page.getByRole("combobox", { name: "Agent model", exact: true }).click();
  await page.getByRole("option", { name: "Qwen 3.5 4B MLX", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);

  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("Build a to-do app like Todoist with projects and keyboard triage.");
  await page.getByRole("button", { name: /Council: Auto/ }).click();
  const panel = page.getByRole("region", { name: "Council configuration" });
  await panel.getByRole("button", { name: "Customize team", exact: true }).click();

  const generated = page.waitForResponse((response) => response.url().endsWith("/experiments/teams"));
  await panel.getByRole("button", { name: "Generate preview", exact: true }).click();
  const response = await generated;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toEqual({
    problemId: "other",
    customStatement: "Build a to-do app like Todoist with projects and keyboard triage.",
    model: "qwen3.5:4b-mlx",
  });

  const selected = panel.getByRole("list", { name: "Selected agents" });
  await expect(selected.getByRole("listitem")).toHaveCount(3);
  await selected.getByRole("button", { name: "View Mira profile" }).click();
  const profile = page.getByRole("dialog", { name: "Mira profile" });
  await expect(profile.getByText("Ownership lane")).toBeVisible();
  await expect(profile.getByText("Starter todos")).toBeVisible();
  await expect(profile.getByText("System prompt")).toBeVisible();
  await expect(profile.getByText(/As task workflow designer/)).toBeVisible();
  await profile.getByRole("button", { name: "Close profile" }).click();
  await panel.getByRole("button", { name: "Edit roles" }).click();
  await page.getByRole("checkbox", { name: "Select General agent" }).check();
  await page.getByRole("button", { name: "Close Edit roles" }).click();
  await expect(selected.getByRole("listitem")).toHaveCount(4);
  await expect.poll(() => selected.locator("img").evaluateAll((images) =>
    new Set(images.filter((image) => (image as HTMLImageElement).naturalWidth > 0)
      .map((image) => image.getAttribute("src"))).size,
  )).toBe(4);

  const created = page.waitForResponse((run) => run.url().endsWith("/v2/experiments"));
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const runResponse = await created;
  expect(runResponse.status()).toBe(201);
  const run: HarnessSnapshot = await runResponse.json();
  expect(run.engineVersion).toBe("council-v1");
  const first = run.agents[0];
  expect(first).toMatchObject({ name: "Mira" });
  const url = `/api/chorus/v2/sessions/${run.id}`;
  await expect.poll(async () => (await (await request.get(url)).json()).status, { timeout: 30_000 }).toBe("idle");
  const saved = await (await request.get(`${url}/export`)).json();
  expect(saved.session.agents).toEqual(run.agents);
  expect(saved.records.commit.some((item: HarnessRecord) => item.agentId === first.id)).toBe(true);
  const workerRequests = saved.records.request.filter((item: HarnessRecord) => item.agentId === first.id);
  expect(workerRequests[0].data.messages[0].content).toContain("Council session");
  expect(workerRequests[0].data.messages[2].content).toContain("As task workflow designer");
  expect(saved.records.call[0].data).toMatchObject({ model: "qwen3.5:4b-mlx", phase: "team_generation" });
  await page.reload();
  await expect(page.getByRole("button", { name: "SPEC.md", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Results", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Usage", exact: true }).click();
  await expect(page.getByRole("region", { name: "Team generation" })).toBeVisible();
});

test("Council preview generates from the current prompt and preserves the roster on failure and stale replies", async ({ page }) => {
  await showLocalFixtures(page);
  await page.goto("/?experiment=1");
  const model = page.getByRole("combobox", { name: "Agent model", exact: true });
  await model.click();
  await page.getByRole("option", { name: "Qwen 3.5 4B MLX", exact: true }).click();
  await page.getByRole("button", { name: /Council: Auto/ }).click();
  const panel = page.getByRole("region", { name: "Council configuration" });
  await panel.getByRole("button", { name: "Customize team", exact: true }).click();

  const generate = panel.getByRole("button", { name: "Generate preview", exact: true });
  const brief = page.getByRole("textbox", { name: "Prompt" });
  const selected = panel.getByRole("list", { name: "Selected agents" });
  await expect(generate).toBeDisabled();
  await brief.fill("Reject this fixture.");
  await generate.click();
  await expect(panel.getByRole("alert")).toContainText("did not return a complete team");
  await expect(selected.getByRole("listitem")).toHaveCount(6);

  await brief.fill("Plan a low-walking visit to a museum.");
  let release = () => {};
  let delivered = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const finished = new Promise<void>((resolve) => { delivered = resolve; });
  await page.route("**/experiments/teams", async (route) => {
    try {
      const upstream = await route.fetch();
      await wait;
      await route.fulfill({ response: upstream });
    } finally {
      delivered();
    }
  }, { times: 1 });
  const initial = page.waitForRequest((request) => request.url().endsWith("/experiments/teams"));
  await generate.click();
  expect((await initial).postDataJSON()).toEqual({
    problemId: "other", customStatement: await brief.inputValue(), model: "qwen3.5:4b-mlx",
  });
  await expect(panel.getByRole("button", { name: "Generating…" })).toBeDisabled();
  await model.click();
  await page.getByRole("option", { name: "Qwen 3.5 0.8B MLX", exact: true }).click();
  await expect(generate).toBeEnabled();
  await brief.fill("Plan a low-walking visit to a museum with a workshop.");
  release();
  await finished;
  await expect(selected.getByRole("listitem")).toHaveCount(6);

  const generated = page.waitForResponse((response) => response.url().endsWith("/experiments/teams"));
  await generate.click();
  const response = await generated;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toEqual({
    problemId: "other", customStatement: await brief.inputValue(), model: "qwen3.5:0.8b-mlx",
  });
  await expect(selected.getByRole("button", { name: "View Rina profile" })).toBeVisible();
  await brief.fill("Plan a different trip.");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
});

test("Custom prompt runs in deliverables council-v1 mode without SPEC.md or Judge", async ({ page, request }) => {
  await showLocalFixtures(page);
  const brief = "Write a workplace sitcom pilot called Printer Jam.\n\nMake the pilot a single HTML file and include character notes.";
  await page.goto("/?experiment=1");
  await page.getByRole("button", { name: /Council: Auto/ }).click();
  const panel = page.getByRole("region", { name: "Council configuration" });
  await panel.getByRole("button", { name: "Customize team", exact: true }).click();
  await panel.getByRole("button", { name: "Edit roles" }).click();
  const team = page.getByRole("dialog", { name: "Edit roles" });
  const checkedAgents = team.getByRole("checkbox", { name: /^Select /, checked: true });
  while (await checkedAgents.count()) await checkedAgents.first().uncheck();
  await team.getByRole("checkbox", { name: "Select General agent" }).check();
  await page.getByRole("button", { name: "Close Edit roles" }).click();
  await page.getByRole("combobox", { name: "Agent model", exact: true }).click();
  await page.getByRole("option", { name: "Qwen 3.5 4B MLX", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);

  const input = page.getByRole("textbox", { name: "Prompt" });
  const start = page.getByRole("button", { name: "Start", exact: true });
  await expect(start).toBeDisabled();
  await input.fill("é".repeat(6001));
  const limitError = page.getByText("Shorten the prompt to fit the limit.", { exact: true });
  await expect(limitError).toBeVisible();
  await expect(start).toBeDisabled();
  await input.fill(brief);
  await expect(limitError).toHaveCount(0);
  await expect(panel.getByRole("list", { name: "Selected agents" }).getByRole("listitem")).toHaveCount(1);

  const created = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/v2/experiments"));
  await start.click();
  const launch = await created;
  expect(launch.status()).toBe(201);
  expect(launch.request().postDataJSON()).toEqual({
    problemId: "other",
    customStatement: brief,
    participantIds: ["general-agent"],
    model: "qwen3.5:4b-mlx",
    mode: "council-v1",
  });
  const run: HarnessSnapshot = await launch.json();
  expect(run.engineVersion).toBe("council-v1");
  expect(run.experiment?.workspaceMode).toBe("deliverables");
  await expect.poll(async () => (await (await request.get(`/api/chorus/v2/sessions/${run.id}`)).json()).status).toBe("idle");
  await expect(page.getByRole("button", { name: "SPEC.md", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Results", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Code", exact: true }).click();
  const tree = page.getByRole("region", { name: "File tree" });
  await expect(tree.getByText("deliverables/", { exact: true })).toBeVisible();
  await expect(tree.getByText("frontend/", { exact: true })).toHaveCount(0);
  await tree.getByText("deliverables/", { exact: true }).click();
  await tree.getByRole("button", { name: "pilot.html", exact: true }).click();
  await expect(page.getByRole("region", { name: "File preview" }).locator("pre")).toContainText("<!doctype html><h1>Printer Jam</h1>");
  expect(await page.evaluate(() => Object.hasOwn(window, "chorusArtifactRan"))).toBe(false);
  await page.getByRole("button", { name: "Run actions" }).click();
  await page.getByRole("menuitem", { name: "View problem statement" }).click();
  await expect(page.getByRole("dialog", { name: "Problem statement" }).locator(".saved-statement")).toHaveJSProperty("textContent", brief);
});

test("the Prompt-First Home centers the composer hero and adapts starter cards from 2x2 to single column", async ({ page }) => {
  await showLocalFixtures(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/?experiment=1");

  const title = page.getByRole("heading", { name: "Assemble a council. Build anything.", level: 1 });
  const composer = page.locator(".studio-composer-card");
  const model = page.getByRole("combobox", { name: "Agent model", exact: true });
  const start = page.getByRole("button", { name: "Start", exact: true });
  const cards = page.getByRole("region", { name: "Starter prompts" }).getByRole("button");
  await expect(page.locator(".experiment-setup")).toHaveCSS("color-scheme", "dark");
  await expect(title).toBeInViewport();
  await expect(start).toBeVisible();
  await expect(start).toBeDisabled();
  await expect(model).toContainText("DeepSeek V4.1 Flash 1017");
  await expect(model).toHaveAccessibleDescription(/Set JARVISLABS_API_KEY/);
  expect((await composer.boundingBox())!.width).toBeLessThanOrEqual(721);

  const options = page.getByRole("listbox");
  await model.click();
  await options.getByRole("option", { name: "GPT-6-Luna · unavailable", exact: true }).click({ timeout: 5000 });
  await expect(options).toHaveCount(0);
  await expect(model).toHaveAccessibleDescription(/Set CHORUS_API_KEY/);
  await expect(start).toBeDisabled();

  // Desktop 2x2 starter grid vs Mobile 1-column stack
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 720 });
    const [first, second] = await cards.evaluateAll((nodes) =>
      nodes.slice(0, 2).map((node) => {
        const { top, bottom, left, right } = node.getBoundingClientRect();
        return { top, bottom, left, right };
      }),
    );
    if (width === 1280) {
      expect(second.top).toBe(first.top);
      expect(second.left).toBeGreaterThanOrEqual(first.right);
    } else {
      expect(second.top).toBeGreaterThanOrEqual(first.bottom);
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.screenshot({ path: "test-results/setup-experiment-warning.png" });

  await model.click();
  await options.getByRole("option", { name: "Qwen 3.5 4B MLX", exact: true }).click();
  await expect(options).toHaveCount(0);
  await cards.first().click();
  await expect(start).toBeEnabled();
  await page.screenshot({ path: "test-results/setup-experiment-laptop.png" });
});

test("restores SPEC.md and the repository and preserves them after a kill", async ({ page, request }) => {
  const response = await request.post("/api/chorus/v2/experiments", {
    data: { problemId: "todoist", participantIds: ["general-agent"], model: "qwen3.5:4b-mlx", mode: "experiment" },
  });
  expect(response.status()).toBe(201);
  const run = await response.json();
  await page.goto(`/?session=${run.id}`);
  await expect(page.getByRole("group", { name: "Experiment phase" }).getByText("Plan")).toHaveAttribute("aria-current", "step");
  await expect(page.getByText("0 / 1 finished")).toBeVisible();
  await page.getByRole("button", { name: "Repository", exact: true }).click();
  const repository = page.getByRole("region", { name: "Experiment repository" });
  await repository.getByText("Repository details", { exact: true }).click();
  await expect(repository.getByText(run.experiment.repository.path, { exact: true })).toBeVisible();
  await repository.getByText("Repository details", { exact: true }).click();
  const tree = page.getByRole("region", { name: "File tree" });
  await tree.getByText("frontend/", { exact: true }).click();
  await tree.getByRole("button", { name: "package.json", exact: true }).click();
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview.getByRole("heading")).toHaveText("frontend/package.json");
  await expect(preview.locator("pre")).toContainText('"name": "test-frontend"');
  await page.getByRole("combobox", { name: "Branch" }).click();
  await page.getByRole("option", { name: "General agent · agents/general-agent", exact: true }).click();
  await expect(tree.getByText("frontend/", { exact: true })).toBeVisible();
  await expect(preview).toContainText("Select a file");

  const participants = page.getByRole("button", { name: /^Participants/ });
  const roster = rosterView(page);
  await participants.click();
  await roster.getByRole("button", { name: /General agent/ }).click();
  const inspector = page.getByRole("dialog", { name: "General agent details" });
  await expect(inspector.getByRole("tab", { name: "Tasks", selected: true })).toBeVisible();
  await expect(inspector.getByText("No to-do items recorded in SPEC.md.")).toBeVisible();
  await inspector.getByRole("button", { name: "Close", exact: true }).click();
  await closeRoster(page);

  await page.getByRole("button", { name: "Start experiment" }).click();
  const actions = page.getByRole("button", { name: "Run actions" });
  const confirmation = page.getByRole("alertdialog", { name: "Kill experiment?" });
  await actions.click();
  await page.getByRole("menuitem", { name: "Kill experiment" }).click();
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  await expect(actions).toBeFocused();
  await actions.click();
  await page.getByRole("menuitem", { name: "Kill experiment" }).click();
  await confirmation.getByRole("button", { name: "Kill experiment" }).click();
  await expect.poll(async () => (await (await request.get(`/api/chorus/v2/sessions/${run.id}`)).json()).status).toBe("killed");
  await page.reload();
  await expect(page.getByText("Experiment killed. The repository and recorded activity are preserved.")).toBeVisible();
  const summaries = page.waitForResponse((response) =>
    response.url().includes(`/sessions/${run.id}/records?kind=summary&`) && response.ok(),
  );
  await participants.click();
  await roster.getByRole("button", { name: /General agent/ }).click();
  expect((await (await summaries).json()).records).toEqual([]);
  await expect(inspector.getByRole("tab")).toHaveText(["Tasks", "Profile", "Usage"]);
  await inspector.getByRole("button", { name: "Close", exact: true }).click();
  await closeRoster(page);
  await page.getByRole("button", { name: "SPEC.md", exact: true }).click();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Task Distribution", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Export SPEC.md" })).toBeVisible();
  expect((await (await request.get(`/api/chorus/v2/sessions/${run.id}`)).json()).experiment.frozen).toBeNull();
});

test("shows a stalled app planner and lets the operator resume and pause", async ({ page, request }) => {
  const fixture = "http://127.0.0.1:11436/reset";
  await request.post(fixture, { data: { appPlanningLoop: true } });
  try {
    const response = await request.post("/api/chorus/v2/experiments", {
      data: { problemId: "notion", participantIds: ["qa-engineer"], model: "qwen3.5:4b-mlx", mode: "experiment" },
    });
    expect(response.status()).toBe(201);
    const run = await response.json();
    await page.goto(`/?session=${run.id}`);
    await page.getByRole("button", { name: "Start experiment" }).click();
    const resume = page.getByRole("button", { name: "Resume", exact: true });
    await expect(resume).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: /^Participants/ }).click();
    const roster = rosterView(page);
    await roster.getByRole("button", { name: "Needs attention 1", exact: true }).click();
    await expect(roster.getByText("Planning blocked", { exact: true })).toBeVisible();
    await expect(roster.getByText("Repeated reads returned unchanged planning evidence.")).toBeVisible();
    await expect(roster.getByText("The recovery attempt did not complete planning.")).toBeVisible();
    await expect(roster.getByText(/35 calls this attempt · Last new evidence/)).toBeVisible();
    await closeRoster(page);

    await request.post(fixture, { data: { appPlanningLoop: true, appPlanningDelayMs: 5000 } });
    await resume.click();
    await page.getByRole("button", { name: "Run actions" }).click();
    await page.getByRole("menuitem", { name: "Pause experiment", exact: true }).click();
    await expect(resume).toBeVisible();
    const paused = await (await request.get(`/api/chorus/v2/sessions/${run.id}`)).json();
    expect(paused.status).toBe("paused");
    expect(paused.experiment.phase).toBe("plan");
    expect(paused.experiment.repository.mainCommit).toBe(run.experiment.repository.mainCommit);
    expect(paused.workers[0].planningStop).toBeUndefined();
  } finally {
    await request.post(fixture, { data: {} });
  }
});

test("the Repository keeps the tree beside committed files and agent diffs", async ({ page, request }) => {
  const response = await request.post("/api/chorus/v2/experiments", {
    data: { problemId: "todoist", participantIds: ["frontend-engineer", "qa-engineer"], model: "qwen3.5:4b-mlx" },
  });
  expect(response.status()).toBe(201);
  const run: HarnessSnapshot = await response.json();
  const repository = run.experiment!.repository;
  const [frontend, qa] = repository.worktrees;
  const git = (path: string, ...args: string[]) => execFileSync("git", [
    "-C", path, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Chorus Test", "-c", "user.email=test@chorus.invalid",
    ...args,
  ], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
  async function commit(worktree: typeof frontend, path: string, contents: string, subject: string, sequence: number): Promise<HarnessRecord> {
    await writeFile(join(worktree.path, path), contents);
    git(worktree.path, "add", "--", path);
    git(worktree.path, "commit", "--no-gpg-sign", "-m", subject);
    const revision = git(worktree.path, "rev-parse", "HEAD");
    return {
      id: `commit:${sequence}`, sequence, kind: "commit", agentId: worktree.agentId, turn: 0,
      createdAt: run.createdAt, data: { subject, commit: revision, branch: worktree.branch },
    };
  }
  const taskLabel = 'export const taskLabel = "Today";';
  const validation = 'export const validated = "Task has a title";';
  const uiCommit = await commit(frontend, "frontend/task-label.js", `${taskLabel}\n`, "Add task label", 1);
  const qaCommit = await commit(qa, "backend/check-task.js", `${validation}\n`, "Check task titles", 2);
  const pull: HarnessRecord = {
    id: "pr:opened", sequence: 3, kind: "pr", agentId: frontend.agentId, turn: 0, createdAt: run.createdAt,
    data: {
      id: "aabbccdd", status: "open", branch: frontend.branch, description: "Add the Today label",
      taskIds: ["labels"], sourceCommit: uiCommit.data.commit, targetCommit: repository.baselineCommit,
      diff: git(frontend.path, "diff", "--no-ext-diff", "--no-textconv", repository.baselineCommit, "HEAD", "--"),
    },
  };
  const review: HarnessRecord = {
    id: "pr:reviewed", sequence: 4, kind: "pr", agentId: qa.agentId, turn: 0, createdAt: run.createdAt,
    data: { id: pull.data.id, status: "review", text: "The task label matches the brief." },
  };
  await page.route(`**/api/chorus/v2/sessions/${run.id}/records?*`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const kind = query.get("kind");
    if (kind !== "commit" && kind !== "pr") return route.continue();
    const after = Number(query.get("after"));
    const records = (kind === "commit" ? [uiCommit, qaCommit] : [pull, review]).filter((record) => record.sequence > after);
    const cursor = records.at(-1)?.sequence ?? after;
    return route.fulfill({ json: { records, cursor, highWater: 4, hasMore: false } });
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`/?session=${run.id}`);
  const repositoryTab = page.getByRole("button", { name: "Code", exact: true });
  await repositoryTab.click();
  const branch = page.getByRole("combobox", { name: "Branch" });
  const tree = page.getByRole("region", { name: "File tree" });
  const preview = page.getByRole("region", { name: "File preview" });
  const changes = page.getByRole("button", { name: "Changes", exact: true });
  await expect(changes).toContainText("3");
  await expect(branch).toHaveAttribute("data-slot", "select-trigger");
  await branch.click();
  await page.getByRole("option", { name: /Front-end engineer/ }).click();
  await tree.getByText("frontend/", { exact: true }).click();
  await tree.getByRole("button", { name: "task-label.js", exact: true }).click();
  await expect(preview.locator("pre")).toHaveText(taskLabel);
  await expect(preview.locator(".hljs-keyword").first()).toHaveText("export");
  await expect(preview.getByLabel("Source code")).toHaveCSS("white-space", "pre-wrap");
  expect((await tree.boundingBox())!.x).toBeLessThan((await preview.boundingBox())!.x);
  await expect(page.locator(".live-shell")).toHaveCSS("color-scheme", "dark");
  await page.screenshot({ path: "test-results/repository-files.png" });

  await changes.click();
  const change = page.getByRole("combobox", { name: "Change", exact: true });
  const patch = page.getByRole("region", { name: "Change preview" });
  await expect(change).toHaveText(/PR aabbccdd.*Front-end engineer/);
  await expect(patch.locator('[data-line="added"]')).toContainText(taskLabel);
  await patch.getByText("Pull request details", { exact: true }).click();
  await expect(patch).toContainText("review · QA engineer");
  await expect(patch).toContainText("The task label matches the brief.");
  await patch.getByText("Pull request details", { exact: true }).click();
  expect((await tree.boundingBox())!.x).toBeLessThan((await patch.boundingBox())!.x);
  await page.screenshot({ path: "test-results/repository-diff.png" });
  await change.click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(2);
  await page.getByRole("option", { name: /Add task label/ }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(patch.locator('[data-line="added"]')).toContainText(taskLabel);
  await expect(patch).toContainText(frontend.branch);

  await branch.click();
  await page.getByRole("option", { name: /QA engineer/ }).click();
  await expect(change).toHaveText(/QA engineer.*Check task titles/);
  await expect(patch.locator('[data-line="added"]')).toContainText(validation);
  await expect(patch).not.toContainText(taskLabel);
  await page.getByRole("button", { name: "Observatory", exact: true }).click();
  await repositoryTab.click();
  await expect(branch).toHaveText(`QA engineer · ${qa.branch}`);
  await expect(change).toHaveText(/QA engineer.*Check task titles/);
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await tree.boundingBox())!.y).toBeLessThan((await patch.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("Markdown opens rendered and Raw keeps the original text and soft wraps", async ({ page, request }) => {
  const response = await request.post("/api/chorus/v2/experiments", {
    data: { problemId: "todoist", participantIds: ["general-agent"], model: "qwen3.5:4b-mlx" },
  });
  expect(response.status()).toBe(201);
  const state: HarnessSnapshot = await response.json();
  const repository = state.experiment!.repository;
  const report = "# Preview title\r\n\r\n| Key | Value |\r\n| --- | --- |\r\n| hello | world |\r\n\r\n" +
    "[Open config](package.json)\r\n\r\n<script>window.repositoryMarkdownRan = true</script>\r\n\r\n" +
    "```text\r\nconsole sample\r\n```\r\n\r\n" + "longword".repeat(130);
  await writeFile(join(repository.path, "frontend/guide.markdown"), report);
  await writeFile(join(repository.path, "frontend/other.md"), "## Other document\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", repository.path, "-c", "user.name=Chorus Test",
    "-c", "user.email=test@chorus.invalid", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
  git("add", "--", "frontend/guide.markdown", "frontend/other.md");
  git("commit", "--no-gpg-sign", "-m", "Add viewer fixtures");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?session=${state.id}`);
  await page.getByRole("button", { name: "Code", exact: true }).click();
  const tree = page.getByRole("region", { name: "File tree" });
  const preview = page.getByRole("region", { name: "File preview" });
  await tree.getByText("frontend/", { exact: true }).click();
  await tree.getByRole("button", { name: "guide.markdown", exact: true }).click();
  await expect(preview.getByRole("button", { name: "Preview", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(preview.getByRole("heading", { name: "Preview title" })).toBeVisible();
  await expect(preview.getByRole("table")).toContainText("world");
  await expect(preview.getByText("console sample")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "repositoryMarkdownRan"))).toBeUndefined();
  await preview.getByRole("button", { name: "Raw", exact: true }).click();
  const source = preview.getByLabel("Source code");
  expect(await source.textContent()).toBe(report);
  await expect(source).toHaveCSS("white-space", "pre-wrap");
  expect(await source.evaluate((element) => element.scrollWidth)).toBe(await source.evaluate((element) => element.clientWidth));
  await tree.getByRole("button", { name: "other.md", exact: true }).click();
  await expect(preview.getByRole("heading", { name: "Other document" })).toBeVisible();
  await tree.getByRole("button", { name: "guide.markdown", exact: true }).click();
  await preview.getByRole("button", { name: "Open config" }).click();
  await expect(preview.getByRole("heading")).toHaveText("frontend/package.json");
});

test("SPEC.md shows task owners and revision diffs while preserving the Board position", async ({ page, request }) => {
  const ids = ["frontend-engineer", "qa-engineer"];
  const response = await request.post("/api/chorus/v2/experiments", {
    data: { problemId: "todoist", participantIds: ids, model: "qwen3.5:4b-mlx", mode: "experiment" },
  });
  expect(response.status()).toBe(201);
  const run: HarnessSnapshot = await response.json();
  run.canvasVersion = 3;
  run.changeCount = 2;
  run.boardCount = 30;
  run.canvas = [
    "# SPEC.md", "", "## Product specification", "", "Ship a compact task organizer.", "", "### Keyboard shortcuts",
    "", "- [ ] Keep keyboard shortcuts discoverable by showing them alongside each action in the toolbar and in the settings panel.",
    "", "```markdown", "## Task Distribution", "```", "",
    ...Array.from({ length: 35 }, (_, i) => `- Document requirement ${i + 1}`),
    "", "## Task Distribution",
    "", "### Front-end engineer (frontend-engineer)", "", "- [x] Add keyboard shortcuts", "- [ ] Show due dates",
    "", "### QA engineer (qa-engineer)", "", "- [ ] Test repeated reminders",
    "", "## Change log", "", "### Product specification history", "", "Initial product requirements recorded.",
  ].join("\n");
  const endpoint = `**/api/chorus/v2/sessions/${run.id}`;
  const boardRecords = Array.from({ length: run.boardCount }, (_, index) => ({
    id: `board:spec-${index + 1}`, sequence: index + 1, kind: "board", agentId: ids[0], turn: 1,
    createdAt: run.createdAt, data: { text: `Task discussion ${index + 1} is ready to review.` },
  }));
  const edits = [
    { id: "change:product", sequence: 31, kind: "change", agentId: ids[1], turn: 1, createdAt: run.createdAt,
      data: { beforeVersion: 1, afterVersion: 2, section: "product", diff: "+Ship a compact task organizer." } },
    { id: "change:tasks", sequence: 32, kind: "change", agentId: ids[0], turn: 1, createdAt: run.createdAt,
      data: { beforeVersion: 2, afterVersion: 3, section: "tasks", taskOwnerId: ids[0], reason: "Finished the keyboard shortcuts.",
        verification: "Checked navigation using only the keyboard.", diff: "@@ -1 +1 @@\n- [ ] Add keyboard shortcuts\n+ [x] Add keyboard shortcuts" } },
  ];
  await page.route(endpoint, (route) => route.fulfill({ json: run }));
  await page.route(`${endpoint}/records?*`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const kind = query.get("kind");
    const source = kind === "board" ? boardRecords : kind === "change" ? edits : [];
    const after = Number(query.get("after"));
    const records = source.filter(({ sequence }) => sequence > after);
    return route.fulfill({ json: { records, cursor: records.at(-1)?.sequence ?? after, highWater: 32, hasMore: false } });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`/?session=${run.id}`);
  const board = page.getByRole("region", { name: "Message board" });
  const spec = page.getByRole("region", { name: "Experiment specification" });
  await expect(spec).toBeVisible();
  expect((await board.boundingBox())!.width).toBeGreaterThan((await spec.boundingBox())!.width);
  await expect(spec).toHaveCSS("color-scheme", "dark");
  await expect(spec.getByRole("heading", { name: "Keyboard shortcuts" })).toBeVisible();
  await expect(spec.getByRole("heading", { name: "Task Distribution" })).toBeHidden();
  await expect(spec.getByRole("link", { name: "Export SPEC.md" })).toBeInViewport();
  const requirement = spec.getByRole("listitem").filter({ hasText: "Keep keyboard shortcuts discoverable" });
  const checkbox = requirement.getByRole("checkbox");
  await expect(checkbox).toBeVisible();
  const { labelLines, boxCenter } = await checkbox.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element.parentElement!);
    range.setStartAfter(element);
    const box = element.getBoundingClientRect();
    return {
      labelLines: Array.from(range.getClientRects()).filter(({ width }) => width > 0)
        .map(({ x, y, height }) => ({ x, center: y + height / 2 })),
      boxCenter: box.y + box.height / 2,
    };
  });
  expect(labelLines.length).toBeGreaterThan(1);
  expect(Math.abs(labelLines[0].center - boxCenter)).toBeLessThan(1);
  for (const line of labelLines.slice(1)) expect(line.x).toBeCloseTo(labelLines[0].x, 0);

  const row = board.getByRole("article").filter({ hasText: "Task discussion 15 is ready" });
  await row.scrollIntoViewIfNeeded();
  const avatar = (await row.locator(":scope > span[aria-hidden]").first().boundingBox())!;
  const author = (await row.getByRole("button", { name: "Front-end engineer", exact: true }).boundingBox())!;
  const body = (await row.getByText("Task discussion 15 is ready to review.").boundingBox())!;
  expect(author.y + author.height / 2).toBeCloseTo(avatar.y + avatar.height / 2, 0);
  expect(body.x).toBeCloseTo(author.x, 0);
  const boardY = (await row.boundingBox())!.y;
  await spec.getByText("Document requirement 35", { exact: true }).scrollIntoViewIfNeeded();
  await expect(spec.getByRole("link", { name: "Export SPEC.md" })).toBeInViewport();
  expect((await row.boundingBox())!.y).toBeCloseTo(boardY, 0);
  await spec.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(spec.getByRole("heading", { name: /Front-end engineer.*1 of 2 checked off/ })).toBeVisible();
  await expect(spec.getByRole("checkbox")).toHaveCount(0);
  await expect(spec.getByRole("listitem").filter({ hasText: "Add keyboard shortcuts" })).toContainText("Checked off");
  await expect(spec.getByRole("listitem").filter({ hasText: "Show due dates" })).toContainText("Open");
  await expect(spec.getByText("Test repeated reminders")).toBeVisible();
  await page.screenshot({ path: "test-results/spec-workspace.png" });
  const owner = spec.getByRole("combobox", { name: "Task owner" });
  await expect(owner).toHaveAttribute("data-slot", "select-trigger");
  await owner.click();
  await page.getByRole("option", { name: "QA engineer", exact: true }).click();
  await expect(spec.getByText("Test repeated reminders")).toBeVisible();
  await expect(spec.getByText("Show due dates")).toBeHidden();
  await spec.getByRole("button", { name: "Changes", exact: true }).click();
  const latest = spec.locator("details[id]").first();
  await expect(latest).toContainText("Owner Front-end engineer");
  await expect(latest).toContainText("v2 → v3");
  await latest.locator("summary").click();
  await expect(latest.getByText("Checked navigation using only the keyboard.")).toBeVisible();
  await expect(latest.locator('[data-line="added"]')).toHaveText("+ [x] Add keyboard shortcuts");
  expect((await row.boundingBox())!.y).toBeCloseTo(boardY, 0);
  await page.screenshot({ path: "test-results/spec-changes.png" });

  await page.setViewportSize({ width: 390, height: 844 });
  const opener = row.getByRole("button", { name: /Open SPEC.md/ });
  await opener.scrollIntoViewIfNeeded();
  const mobileY = (await row.boundingBox())!.y;
  await opener.click();
  await expect(latest.locator("pre")).toBeVisible();
  await spec.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(owner).toHaveText("QA engineer");
  await page.getByRole("button", { name: "Back to board" }).click();
  await expect(opener).toBeFocused();
  expect((await row.boundingBox())!.y).toBeCloseTo(mobileY, 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(page.locator("select")).toHaveCount(0);
});

test("the compact live workspace preserves agent details, phase progress, and Board timestamps", async ({ page, request }) => {
  const ids = ["frontend-engineer", "backend-engineer", "qa-engineer", "designer", "technical-architect", "product-manager"];
  const response = await request.post("/api/chorus/v2/experiments", {
    data: { problemId: "todoist", participantIds: ids, model: "qwen3.5:4b-mlx", mode: "experiment" },
  });
  expect(response.status()).toBe(201);
  const run = await response.json();
  const now = new Date();
  const createdAt = now.toISOString();
  run.status = "running";
  run.experiment.planningCompletions = [{ agentId: ids[0], specRevision: 0, createdAt }];
  const endpoint = `**/api/chorus/v2/sessions/${run.id}`;
  const usage = await (await request.get(`/api/chorus/v2/sessions/${run.id}/usage`)).json();
  Object.assign(usage.agents[ids[0]], {
    inputTokens: 1200, outputTokens: 42, callCount: 3, estimatedCostUSD: 0.00045,
  });
  await page.clock.install({ time: now });
  await page.route(endpoint, (route) => route.fulfill({ json: run }));
  await page.route(`${endpoint}/usage`, (route) => route.fulfill({ json: usage }));
  await page.route(`${endpoint}/events?*`, (route) => route.fulfill({
    contentType: "text/event-stream", body: ": keepalive\n\n",
  }));
  await page.route(`${endpoint}/records?kind=board&*`, (route) => route.fulfill({ json: {
    records: [{ id: "board:test", kind: "board", sequence: 1, agentId: ids[0], turn: 1, createdAt,
      data: { text: "Planning is underway." } }],
    cursor: 1, highWater: 1, hasMore: false,
  } }));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`/?session=${run.id}`);
  const board = page.getByRole("region", { name: "Message board" });
  const firstPost = board.getByRole("article").first();
  await expect(firstPost).toBeVisible();
  expect((await firstPost.boundingBox())!.y).toBeLessThanOrEqual(220);
  await expect(page.locator(".live-shell")).toHaveCSS("color-scheme", "dark");
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: run.problem.title })).toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(page.getByRole("button", { name: "New experiment", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Hide side pane" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(firstPost).toBeVisible();
  expect((await firstPost.boundingBox())!.y).toBeLessThanOrEqual(250);
  await expect(page.getByRole("button", { name: "Show side pane" })).toBeHidden();

  const participants = page.getByRole("button", { name: /^Participants/ });
  const roster = rosterView(page);
  const closeParticipants = page.getByRole("button", { name: "Close Participants" });
  await participants.click();
  const frontend = roster.getByRole("button", { name: /Front-end engineer/ });
  const backend = roster.getByRole("button", { name: /Back-end engineer/ });
  await expect(frontend.getByText("Finished planning", { exact: true })).toBeVisible();
  await expect(frontend).toContainText("No tasks assigned");
  await expect(roster.getByRole("button", { name: "All 6", exact: true })).toHaveAttribute("aria-pressed", "true");
  await frontend.click();
  const frontendDetails = page.getByRole("dialog", { name: "Front-end engineer details" });
  await frontendDetails.getByRole("tab", { name: "Tasks" }).press("ArrowRight");
  await expect(frontendDetails.getByRole("tabpanel", { name: "Profile" })).toBeVisible();
  await frontendDetails.getByRole("tab", { name: "Profile" }).press("ArrowRight");
  const agentUsage = frontendDetails.getByRole("tabpanel", { name: "Usage" });
  await agentUsage.getByLabel("Tokens, cache, latency and cost for this agent").press("Enter");
  await expect(agentUsage.getByText("1,200", { exact: true })).toBeVisible();
  await expect(agentUsage.getByText("≈ $0.000450", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(frontend).toBeFocused();
  await closeParticipants.click();
  const timestamp = board.locator("time");
  await expect(timestamp).toHaveText("Just now");
  await expect(timestamp).toHaveAttribute("title", /.+\d.+/);
  await page.clock.fastForward(5 * 60 * 1000);
  await expect(timestamp).toHaveText("5 minutes ago");

  run.experiment.phase = "build";
  run.canvas = run.canvas
    .replace(`### Front-end engineer (${ids[0]})\n`, `### Front-end engineer (${ids[0]})\n\n- [ ] Add offline reminders\n`)
    .replace(`### Back-end engineer (${ids[1]})\n`, `### Back-end engineer (${ids[1]})\n\n- [x] Add search\n- [x] Add filters\n- [ ] **Export tasks**\n- [ ] Sync offline\n`);
  Object.assign(run.workers[0], { state: "running", reportedStatus: "blocked", currentTask: "Add offline reminders", reason: "Waiting for the sync API contract." });
  run.workers[1].state = "finished";
  run.workers[1].remainingTasks = [
    { task: "**Export tasks**", reason: "Merged export code. Format is still unverified." },
    { task: "Sync offline", reason: "Offline storage is still missing." },
  ];
  Object.assign(run.workers[2], { state: "failed", currentTask: "Validate empty task names", reason: "The participant worker stopped after a provider failure." });
  Object.assign(run.workers[3], { state: "running", reportedStatus: "working", currentTask: "Review empty states" });
  run.workers[4].state = "waiting_model";
  await page.route(`${endpoint}/agents/${ids[1]}/tasks`, (route) => route.fulfill({
    json: {
      revision: run.canvasVersion,
      markdown: "- [x] Add search\n- [x] Add filters\n- [ ] **Export tasks**\n- [ ] Sync offline",
      completed: 2,
      total: 4,
    },
  }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.getByRole("button", { name: "Show side pane" })).toBeVisible();
  await expect(page.getByText("1 agent failed", { exact: true })).toBeVisible();
  await participants.click();
  await expect(roster).toHaveCSS("color-scheme", "dark");
  await expect(frontend.getByText("Blocked", { exact: true })).toBeVisible();
  await expect(frontend).toContainText("Add offline reminders");
  await expect(frontend).toContainText("Waiting for the sync API contract.");
  await expect(frontend).toContainText("0/1 checked off");
  await expect(backend.getByText("Build finished", { exact: true })).toBeVisible();
  await expect(backend).toContainText("Open task · Export tasks");
  await expect(backend).toContainText("2/4 checked off");
  await expect(backend).toContainText("2 open");
  await expect(roster.getByRole("button", { name: /Technical architect/ })).toContainText("Waiting for model");
  await page.screenshot({ path: "test-results/participants-desktop.png", animations: "disabled" });
  const attention = roster.getByRole("button", { name: "Needs attention 2", exact: true });
  await attention.click();
  await expect(attention).toHaveAttribute("aria-pressed", "true");
  await expect(backend).toBeHidden();
  await expect(frontend).toBeVisible();
  await expect(roster.getByRole("button", { name: /QA engineer/ })).toContainText("Failed");
  await roster.getByRole("button", { name: "Finished 1", exact: true }).click();
  await expect(frontend).toBeHidden();
  await backend.click();
  const tasks = page.getByRole("tabpanel", { name: "Tasks", exact: true });
  const backendDetails = page.getByRole("dialog", { name: "Back-end engineer details" });
  await expect(tasks.getByRole("status")).toHaveText("2 checked off · 2 open");
  await expect(tasks.getByRole("checkbox")).toHaveCount(0);
  await expect(tasks.getByText("Checked off", { exact: true })).toHaveCount(2);
  const exportTask = tasks.getByRole("listitem").filter({ hasText: "Export tasks" });
  await expect(exportTask.getByText("Left open", { exact: true })).toBeVisible();
  await expect(exportTask.getByText("Merged export code. Format is still unverified.")).toBeVisible();
  await expect(tasks.getByRole("listitem").filter({ hasText: "Sync offline" })).toContainText("Offline storage is still missing.");
  await backendDetails.getByRole("button", { name: "Close", exact: true }).click();
  await expect(backend).toBeFocused();
  await expect(roster.getByRole("button", { name: "Finished 1", exact: true })).toHaveAttribute("aria-pressed", "true");
  // On a phone the roster opens in a sheet and agent details fill the width.
  await page.setViewportSize({ width: 390, height: 844 });
  await participants.click();
  await backend.click();
  await expect(tasks.getByRole("heading", { name: /Assigned tasks/ })).toBeInViewport();
  expect((await backendDetails.boundingBox())!.width).toBe(390);
  await page.screenshot({ path: "test-results/participants-tasks-phone.png" });
  await backendDetails.getByRole("button", { name: "Close", exact: true }).click();
  await expect(backend).toBeFocused();
  await closeParticipants.click();
  await expect(participants).toBeFocused();

  run.experiment.phase = "judge";
  run.status = "reviewing";
  await page.reload();
  await expect(page.getByRole("group", { name: "Experiment phase" }).getByText("Judge")).toHaveAttribute("aria-current", "step");
  await participants.click();
  await expect(backend.getByText("Build finished", { exact: true })).toBeVisible();
});


test("shows actionable starter errors through the validated client", async ({ page }) => {
  await showLocalFixtures(page);
  await page.route("**/api/chorus/v2/experiments", (route) => route.fulfill({
    status: 503,
    json: {
      code: "SCAFFOLD_UNAVAILABLE", requestId: "synthetic-request",
      error: "Starter frontend/backend directories are unavailable. Check CHORUS_EXPERIMENT_SCAFFOLD.",
    },
  }));
  await page.goto("/?experiment=1");
  await page.getByRole("combobox", { name: "Agent model", exact: true }).click();
  await page.getByRole("listbox").getByRole("option", { name: "Qwen 3.5 4B MLX", exact: true }).click();
  await page.getByRole("textbox", { name: "Prompt" }).fill("Build a collaborative retro board.");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Starter frontend/backend directories are unavailable. Check CHORUS_EXPERIMENT_SCAFFOLD.", { exact: true })).toBeVisible();
});

test.describe("200 percent desktop reflow", () => {
  test.use({ viewport: { width: 640, height: 450 }, deviceScaleFactor: 2 });

  test("agent details keep long summary history usable at a 200 percent reflow width", async ({ page, request }) => {
    const response = await request.post("/api/chorus/v2/experiments", {
      data: { problemId: "todoist", participantIds: ["general-agent"], model: "qwen3.5:4b-mlx", mode: "experiment" },
    });
    expect(response.status()).toBe(201);
    const run: HarnessSnapshot = await response.json();
    run.status = "killed";
    run.problem.title = "Build a keyboard-first project planning workspace with long lists and recurring tasks";
    const endpoint = `**/api/chorus/v2/sessions/${run.id}`;
    await page.route(endpoint, (route) => route.fulfill({ json: run }));
    await page.route(`${endpoint}/records?kind=summary&*`, (route) => {
      const after = Number(new URL(route.request().url()).searchParams.get("after"));
      const records = Array.from({ length: 24 }, (_, index) => ({
        id: `summary:history-${index + 1}`, sequence: index + 1, kind: "summary", agentId: "general-agent",
        turn: index + 1, createdAt: run.createdAt, data: { status: "available", decision: `Recorded decision ${index + 1}.` },
      })).filter(({ sequence }) => sequence > after);
      return route.fulfill({ json: { records, cursor: records.at(-1)?.sequence ?? after, highWater: 24, hasMore: false } });
    });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto(`/?session=${run.id}`);
    const participants = page.getByRole("button", { name: /^Participants/ });
    await participants.press("Enter");
    const roster = page.getByRole("dialog", { name: "Participants" });
    const row = roster.getByRole("button", { name: /General agent/ });
    await row.press("Enter");
    const inspector = page.getByRole("dialog", { name: "General agent details" });
    const tabs = inspector.getByRole("tablist");
    await expect(tabs.getByRole("tab", { name: "Reasoning summaries" })).toBeVisible();
    await tabs.getByRole("tab", { name: "Tasks" }).press("End");
    const summaries = inspector.getByRole("tabpanel", { name: "Reasoning summaries" });
    await expect(summaries.getByRole("article")).toHaveCount(20);
    await expect(summaries.getByRole("article").first()).toContainText("Recorded decision 24.");
    await summaries.getByRole("button", { name: "Show more summaries" }).press("Enter");
    await expect(summaries.getByRole("article")).toHaveCount(24);
    await expect(summaries.getByRole("article").nth(20)).toBeFocused();
    const search = summaries.getByRole("searchbox");
    await search.fill("decision 1.");
    await expect(summaries.getByRole("article")).toHaveCount(1);
    await expect(summaries.getByText("Recorded decision 1.")).toBeVisible();
    expect(await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, scale: devicePixelRatio })))
      .toEqual({ width: 640, scroll: 640, scale: 2 });
    await page.screenshot({ path: "test-results/agent-details.png", animations: "disabled" });
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await tabs.getByRole("tab", { name: "Reasoning summaries" }).press("Escape");
    await expect(row).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(participants).toBeFocused();
    const usageButton = page.getByRole("button", { name: "Usage", exact: true });
    await expect(usageButton).toBeInViewport();
    await usageButton.press("Enter");
    const usage = page.getByRole("dialog", { name: "Usage" });
    await expect(usage.getByText("Session cost", { exact: true })).toBeInViewport();
    await expect(usage.getByRole("region", { name: "Whole session" }).getByText("Input tokens", { exact: true })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(usageButton).toBeFocused();
  });
});

test("DeepSWE is accessible from Advanced options and previews a matched study while offline", async ({ page }) => {
  await page.goto("/?experiment=1");
  await page.getByRole("button", { name: "Advanced options", exact: true }).click();
  await page.getByRole("link", { name: "DeepSWE benchmark" }).click();
  await expect(page).toHaveURL(/\/deepswe$/);
  const task = page.getByRole("region", { name: "Repository task" });
  const conditions = page.getByRole("region", { name: "Conditions", exact: true });
  const launch = page.getByRole("region", { name: "Launch", exact: true });
  await expect(task.getByText("ts-pattern-match-each", { exact: true })).toBeVisible();
  const defaultTeam = conditions.getByRole("region", { name: "Default team" });
  await expect(defaultTeam.getByRole("listitem")).toHaveCount(6);
  await expect(defaultTeam.getByRole("combobox", { name: "Guidance", exact: true })).toHaveCount(0);
  const teamModel = defaultTeam.getByRole("combobox", { name: "Team model", exact: true });
  const options = page.getByRole("listbox").getByRole("option");
  await expect(page.locator(".swe-form select")).toHaveCount(0);
  await teamModel.press("Enter");
  await expect(options).toHaveCount(6);
  await expect(options.filter({ hasText: /Qwen 3\.5/ })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "GPT-6-Luna", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(teamModel).toBeFocused();
  await defaultTeam.getByText("Worker 1", { exact: true }).click();
  const workerModel = defaultTeam.getByRole("combobox", { name: "Worker model", exact: true });
  await expect(workerModel).toHaveText("Use team model");
  await workerModel.click();
  await expect(options).toHaveCount(7);
  await expect(options.filter({ hasText: /Qwen 3\.5/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(launch.getByRole("button", { name: "Start DeepSWE run" })).toBeDisabled();
  await expect(launch.getByText(/Set CHORUS_DEEPSWE_PROFILE/)).toBeVisible();
  await page.getByRole("button", { name: "Use solo vs. team preset" }).click();
  await expect(page.getByText("6 trials · Up to 720 model calls")).toBeVisible();
  await expect(page.getByRole("region", { name: "Solo", exact: true }).getByRole("listitem")).toHaveCount(1);
  const team = page.getByRole("region", { name: "Team of three" });
  await expect(team.getByRole("listitem")).toHaveCount(3);
  await team.getByText("Worker 1", { exact: true }).click();
  const guidance = team.getByRole("combobox", { name: "Guidance", exact: true });
  await guidance.click();
  await page.getByRole("option", { name: "Role only", exact: true }).click();
  const profile = team.getByRole("combobox", { name: "Profile", exact: true });
  await profile.click();
  await page.getByRole("option", { name: "Back-end engineer", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start campaign" })).toBeDisabled();
  await expect(guidance).toHaveText("Role only");
  await expect(profile).toHaveText("Back-end engineer");
  await page.setViewportSize({ width: 390, height: 720 });
  await expect.poll(() => page.locator(".swe-form").evaluate(form => form.scrollWidth - form.clientWidth)).toBeLessThanOrEqual(1);
  const start = launch.getByRole("button", { name: "Start campaign" });
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeInViewport();
});

test("saved DeepSWE results display the verifier reward after a reload", async ({ page, request }) => {
  const response = await request.post("/api/chorus/v2/experiments", { data: {
    problemId: "todoist", participantIds: ["frontend-engineer"], model: "qwen3.5:4b-mlx", mode: "experiment",
  } });
  const saved: HarnessSnapshot = await response.json();
  const experiment = saved.experiment!;
  const commit = experiment.repository.baselineCommit;
  const frozen: HarnessSnapshot = {
    ...saved, revision: 99, status: "completed",
    problem: { ...saved.problem, id: "ts-pattern-match-each", title: "TypeScript pattern matching with .each" },
    experiment: { ...experiment, phase: "verify", rubric: "deepswe-v1", publicCheckProfile: checkProfile,
      frozen: { mainCommit: commit, specRevision: 0, evidenceThrough: 0, artifactChecks: [],
        publicChecks: [{ checkId: "unit", status: "passed", recordId: "check:fixture" }] },
      deepswe: {
        condition: null,
        task: { id: "ts-pattern-match-each", baseCommit: commit, baseTree: commit, datasetCommit: commit,
          image: "fixture/task", verifierImage: "fixture/verifier", platform: "linux/amd64", pierVersion: "0.3.1" },
        callLimit: 120, solvingSeconds: 1800, callsReserved: 13, deadlineAt: null, stopReason: null,
        patchDigest: "a".repeat(64), submittedTree: commit, verificationAttempts: 1,
        result: { reward: 0, tests: 7, passed: 6, failed: 1, compilationFailure: "Feature suite could not run. TS2394: incompatible overload." },
      },
    },
  };
  await page.route(`**/api/chorus/v2/sessions/${saved.id}`, (route) => route.fulfill({ json: frozen }));
  await page.route(`**/api/chorus/v2/sessions/${saved.id}/records?kind=public_check&**`, (route) => route.fulfill({ json: {
    records: [{ id: "check:fixture", sequence: 1, kind: "public_check", agentId: saved.agents[0].id, turn: 0, createdAt: saved.createdAt,
      data: { runId: "fixture", checkId: "unit", commit, status: "passed", output: "Public regression passed." } }],
    cursor: 1, highWater: 1, hasMore: false,
  } }));
  await page.goto(`/?session=${saved.id}`);
  const results = page.getByRole("region", { name: "DeepSWE results" });
  await expect(results.getByText("Failed", { exact: true })).toBeVisible();
  await expect(results.getByText("7 tests · 6 passed · 1 failed")).toBeVisible();
  await expect(results.getByRole("region", { name: "Public checks" })).toContainText("unit · Passed");
  await expect(results.getByText(/TS2394: incompatible overload/)).toBeVisible();
  await expect(results.getByRole("link", { name: "Download patch" })).toHaveAttribute("href", /\/deepswe\/patch$/);
  await expect(page.getByRole("button", { name: "Terminal", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(results.getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByText("Verify", { exact: true })).toHaveAttribute("aria-current", "step");
  await page.getByRole("button", { name: "Repository", exact: true }).click();
  await page.getByRole("button", { name: "Checks", exact: true }).click();
  const history = page.getByRole("region", { name: "Public checks" });
  await history.getByText("unit · Passed ·", { exact: false }).click();
  await expect(history.getByText("Public regression passed.")).toBeVisible();
  await expect(history.getByText(/Requested by Front-end engineer/)).toBeVisible();
});

test("DeepSWE launches the previewed campaign and reopens paired scores", async ({ page, request }) => {
  const base = "/api/chorus/v2/deepswe";
  const catalog = await (await request.get(base + "/catalog")).json();
  const pin = "a".repeat(40);
  const task = { id: catalog.problem.id, baseCommit: pin, baseTree: pin, datasetCommit: pin,
    image: "fixture/task", verifierImage: "fixture/grade", platform: "linux/amd64", pierVersion: "0.3.1" };
  const second = { ...task, id: "second-repository-task" };
  const tasks = [{ task, problem: catalog.problem, publicCheckProfile: checkProfile },
    { task: second, problem: { ...catalog.problem, id: second.id, title: "Second task", statement: "Second public instruction." } }];
  const models = catalog.models.map((model: { id: string }) => ({ ...model, available: true, unavailableReason: null }));
  await page.route("**" + base + "/catalog", route => route.fulfill({ json: { ...catalog, models, task, tasks, unavailableReason: null,
    publicCheckProfile: checkProfile } }));
  let report: import("../../lib/api/chorus/harness-client").DeepSWECampaign | undefined;
  await page.route("**" + base + "/campaigns", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    const manifest = route.request().postDataJSON();
    expect(manifest.task).toEqual(task);
    expect(manifest.conditions.map((c: { slots: unknown[] }) => c.slots.length)).toEqual([1, 3]);
    expect(manifest.conditions.map((c: { publicChecks?: string }) => c.publicChecks)).toEqual([checkProfile.digest, undefined]);
    expect(manifest.repeats).toBe(3);
    report = { manifest, id: manifest.requestId, callCeiling: 720, status: "finished", error: "",
      engineVersion: "deepswe-v2", promptVersion: "fixture",
      trials: manifest.conditions.flatMap((c: { name: string }, i: number) => [1, 2, 3].map(repeat => ({
        condition: c.name, repeat, sessionId: `trial-${i}-${repeat}`, status: "completed", reward: repeat <= i + 1 ? 1 : 0,
        usage: null, wallTimeMs: null, calls: 6,
      }))),
      scores: [
        { condition: "Solo", passed: 1, graded: 3, planned: 3, ratePercent: 100 / 3, pairedCount: 3, deltaPoints: 0 },
        { condition: "Team of three", passed: 2, graded: 3, planned: 3, ratePercent: 200 / 3, pairedCount: 3, deltaPoints: 100 / 3 },
      ],
    };
    return route.fulfill({ status: 201, json: report });
  });
  await page.route("**" + base + "/campaigns/*", route => route.fulfill({ json: report }));
  await page.goto("/deepswe");
  await page.getByRole("button", { name: "Use solo vs. team preset" }).click();
  const soloChecks = page.getByRole("region", { name: "Solo", exact: true }).getByRole("checkbox", { name: /public checks/ });
  await expect(soloChecks).not.toBeChecked();
  await soloChecks.check();
  const taskPicker = page.getByRole("combobox", { name: "DeepSWE task" });
  await taskPicker.click();
  await page.getByRole("option", { name: "Second task", exact: true }).click();
  await expect(page.getByText(second.id, { exact: true })).toBeVisible();
  await page.getByText("Problem statement", { exact: true }).click();
  await expect(page.getByText("Second public instruction.")).toBeVisible();
  await expect(soloChecks).toHaveCount(0);
  await expect(page.getByText("6 trials · Up to 720 model calls")).toBeVisible();
  await taskPicker.click();
  await page.getByRole("option", { name: catalog.problem.title, exact: true }).click();
  await expect(soloChecks).not.toBeChecked();
  await soloChecks.check();
  const team = page.getByRole("region", { name: "Team of three" });
  await expect(team.getByRole("checkbox", { name: /public checks/ })).not.toBeChecked();
  const worker = team.getByRole("listitem").first();
  await worker.getByText("Worker 1", { exact: true }).click();
  const review = worker.getByRole("checkbox", { name: "Review a pinned file" });
  await review.check();
  const recipient = worker.getByRole("combobox", { name: "Send review to" });
  await recipient.click();
  await page.getByRole("option", { name: "Worker 3", exact: true }).click();
  await expect(recipient).toHaveText("Worker 3");
  await worker.getByText("Worker 1", { exact: true }).click();
  await page.getByRole("button", { name: "Start campaign" }).click();
  await expect(worker.getByRole("textbox", { name: "File to review" })).toBeFocused();
  await review.uncheck();
  await page.getByRole("button", { name: "Start campaign" }).click();
  await expect(page.getByText("+33.3 pp (3 paired)")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: "Inspect trial" })).toHaveCount(6);
  await expect(page.getByRole("link", { name: "Export JSON" })).toBeVisible();
});

test("council-v1 sticky Board composer, @ autocomplete, channel pills, and idle wakeup", async ({ page, request }) => {
  // Generate a 3-agent museum deliverables team (Rina, Remy, Nora) and launch council-v1
  const teamResp = await request.post("/api/chorus/v2/experiments/teams", {
    data: {
      problemId: "other",
      customStatement: "Create an interactive museum exhibit guide.",
      model: "qwen3.5:4b-mlx",
    },
  });
  expect(teamResp.status()).toBe(201);
  const team = await teamResp.json();
  const createdResp = await request.post("/api/chorus/v2/experiments", {
    data: {
      problemId: "other",
      customStatement: "Create an interactive museum exhibit guide.",
      participantIds: team.agents.map((a: { id: string }) => a.id),
      teamGenerationId: team.id,
      model: "qwen3.5:4b-mlx",
      mode: "council-v1",
    },
  });
  expect(createdResp.status()).toBe(201);
  const created: HarnessSnapshot = await createdResp.json();

  // Start the council and wait for it to finish initial build and reach idle
  const startResp = await request.post(`/api/chorus/v2/sessions/${created.id}/commands`, {
    data: { commandId: crypto.randomUUID(), action: "start", expectedRevision: created.revision },
  });
  expect(startResp.status()).toBe(200);
  await expect.poll(async () => {
    const snap = await (await request.get(`/api/chorus/v2/sessions/${created.id}`)).json();
    return snap.status;
  }, { timeout: 20000 }).toBe("idle");

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`/?session=${created.id}`);

  const board = page.getByRole("region", { name: "Message board" });
  const channels = board.getByRole("group", { name: "Board channels" });
  await expect(channels.getByRole("button", { name: /^All/ })).toHaveAttribute("aria-pressed", "true");
  await expect(channels.getByRole("button", { name: /^#general/ })).toBeVisible();
  await expect(channels.getByRole("button", { name: /^#build/ })).toBeVisible();

  // @merge-service PR events should appear in #build (PR opened + Merged)
  await channels.getByRole("button", { name: /^#build/ }).click();
  await expect(board.locator('article[data-author="merge-service"]')).toHaveCount(2);
  await expect(board.getByText("@merge-service").first()).toBeVisible();
  await expect(board.getByText("Merged", { exact: true })).toBeVisible();
  await expect(board.getByText("PR opened", { exact: true })).toBeVisible();

  // Switch back to All
  await channels.getByRole("button", { name: /^All/ }).click();

  // Sticky bottom human composer shows idle status hint
  const composer = board.getByRole("form", { name: "Steer the council" });
  await expect(composer.getByRole("status")).toContainText("Council is idle — message to wake agents");

  // Type "@" to open interactive @ mention autocomplete popover with @all + council agents
  const textbox = composer.getByRole("textbox", { name: "Message the council" });
  await textbox.click();
  await textbox.type("@");
  const popover = composer.getByRole("listbox", { name: "Mention suggestions" });
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("option", { name: /@all.*Wake entire council/ })).toBeVisible();
  await expect(popover.getByRole("option", { name: /Rina.*Museum educator/ })).toBeVisible();

  // Filter to Rina and accept via Enter
  await textbox.type("rin");
  await expect(popover.getByRole("option")).toHaveCount(1);
  await textbox.press("Enter");
  await expect(popover).toBeHidden();
  await expect(textbox).toHaveValue("@Rina ");

  // Submit with Cmd+Enter / Ctrl+Enter to wake Rina from idle
  await textbox.type("please tighten the exhibit intro.");
  await textbox.press("Control+Enter");

  // Human ("You") post appears immediately and Rina wakes, responds on #general, and settles back to idle
  await expect(board.locator('article[data-author="human"]')).toHaveCount(1);
  await expect(board.locator('article[data-author="human"]')).toContainText("You");
  await expect(board.locator('article[data-author="human"]')).toContainText("@Rina please tighten the exhibit intro.");
  await expect(board.getByText(/Updated per human direction: @Rina please tighten the exhibit intro\./)).toBeVisible({ timeout: 20000 });
  await expect(composer.getByRole("status")).toContainText("Council is idle — message to wake agents", { timeout: 20000 });

  // Filtering to #general shows the human post + Rina's response (excluding @merge-service #build cards)
  await channels.getByRole("button", { name: /^#general/ }).click();
  await expect(board.locator('article[data-author="merge-service"]')).toHaveCount(0);
  await expect(board.locator('article[data-author="human"]')).toHaveCount(1);
  await expect(board.getByText(/Updated per human direction:/)).toBeVisible();
});

test("council-v1 Observatory | Split | Preview | Code, live Split iframe persistence, sandbox isolation, Markdown fallback, and live merge reload", async ({ page, request }) => {
  const createdResp = await request.post("/api/chorus/v2/experiments", {
    data: {
      problemId: "other",
      customStatement: "Build an Orbit Dossier static preview with multi-file HTML, ES modules, CSS, JSON, and Markdown notes.",
      participantIds: ["frontend-engineer"],
      model: "qwen3.5:4b-mlx",
      mode: "council-v1",
      workspaceMode: "deliverables",
    },
  });
  expect(createdResp.status()).toBe(201);
  const created: HarnessSnapshot = await createdResp.json();

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`/?session=${created.id}`);

  // 40px minimal studio header + segmented Observatory | Split | Preview | Code switcher
  const header = page.locator(".council-shell .work-header");
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(46);
  await expect(page.getByText("HTML / Deliverables", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Experiment phase" })).toHaveCount(0);

  const nav = page.getByRole("navigation", { name: "Session views" });
  const observatoryTab = nav.getByRole("button", { name: "Observatory", exact: true });
  const splitTab = nav.getByRole("button", { name: "Split", exact: true });
  const previewTab = nav.getByRole("button", { name: "Preview", exact: true });
  const codeTab = nav.getByRole("button", { name: "Code", exact: true });
  await expect(observatoryTab).toHaveAttribute("aria-current", "page");
  await expect(splitTab).toBeVisible();
  await expect(previewTab).toBeVisible();
  await expect(codeTab).toBeVisible();
  await previewTab.click();

  // Zero-Docker empty state before first deliverable lands (never shows Docker Compose block or Run button)
  const browserPane = page.getByRole("region", { name: "Browser workspace" });
  await expect(browserPane.getByText("Waiting for council to merge the first deliverable into main…")).toBeVisible();
  await expect(page.getByText(/Start Chorus with Docker Compose/)).toHaveCount(0);
  await expect(browserPane.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);

  // Start the council so it writes & merges the multi-file HTML deliverable + Markdown notes
  const startResp = await request.post(`/api/chorus/v2/sessions/${created.id}/commands`, {
    data: { commandId: crypto.randomUUID(), action: "start", expectedRevision: created.revision },
  });
  expect(startResp.status()).toBe(200);

  // Auto-reload (enabled by default) immediately renders the iframe, lights up emerald ready dot, and displays "Updated on main"
  const iframe = browserPane.locator('iframe[title="Deliverable preview"]');
  await expect(iframe).toBeVisible({ timeout: 20000 });
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-downloads");
  await expect(previewTab.locator(".preview-ready-dot")).toBeVisible();
  await expect(browserPane.getByText("Updated on main", { exact: true })).toBeVisible();

  // Verify ES module + relative fetch("./data.json") + relative CSS + strict sandbox isolation inside iframe
  const frame = page.frameLocator('iframe[title="Deliverable preview"]');
  await expect(frame.getByRole("heading", { name: "Orbit Dossier v1" })).toBeVisible();
  await expect(frame.locator("#module-status")).toHaveText("JSON loaded: mars-orbiter");
  await expect(frame.locator("#sandbox-status")).toHaveText("parent-blocked: true; api-blocked: true");
  const bg = await frame.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe("rgb(15, 23, 42)");

  // Switch to Split view: Board + Sticky Composer on left AND Live Deliverable Preview mounted simultaneously on right without unmounting iframe
  await frame.locator("body").evaluate((body) => { body.dataset.studioPersist = "alive"; });
  await splitTab.click();
  await expect(splitTab).toHaveAttribute("aria-current", "page");
  const board = page.getByRole("region", { name: "Message board" });
  await expect(board).toBeVisible();
  await expect(iframe).toBeVisible();
  const boardBox = (await board.boundingBox())!;
  const previewBox = (await browserPane.boundingBox())!;
  expect(boardBox.x).toBeLessThan(previewBox.x);
  expect(await frame.locator("body").evaluate((body) => body.dataset.studioPersist)).toBe("alive");
  await page.screenshot({ path: "test-results/studio-split-view.png" });

  // Switch back to full-width Preview — iframe remains mounted with state intact
  await previewTab.click();
  expect(await frame.locator("body").evaluate((body) => body.dataset.studioPersist)).toBe("alive");

  // Desktop / Mobile viewport toggle
  const mobileBtn = browserPane.getByRole("button", { name: "Mobile", exact: true });
  await mobileBtn.click();
  await expect(mobileBtn).toHaveAttribute("aria-pressed", "true");
  await expect(iframe).toHaveClass(/runtime-frame-mobile/);
  const mobileBox = await iframe.boundingBox();
  expect(mobileBox!.width).toBeLessThanOrEqual(392);
  await browserPane.getByRole("button", { name: "Desktop", exact: true }).click();

  // Deliverable file switcher -> Markdown GFM preview
  const fileSelect = browserPane.getByRole("combobox", { name: "Deliverable file" });
  await fileSelect.selectOption("deliverables/notes.md");
  const mdPreview = browserPane.getByRole("article", { name: "Markdown deliverable preview" });
  await expect(mdPreview.getByRole("heading", { name: "Mission Notes" })).toBeVisible();
  await expect(mdPreview.getByRole("cell", { name: "3.6 km/s" })).toBeVisible();

  // Back button navigates file history back to index.html cleanly
  await browserPane.getByRole("button", { name: "Back", exact: true }).click();
  await expect(frame.getByRole("heading", { name: "Orbit Dossier v1" })).toBeVisible();
  const autoReloadBtn = browserPane.getByRole("button", { name: "Auto-reload", exact: true });
  await expect(autoReloadBtn).toHaveAttribute("aria-pressed", "true");
  await autoReloadBtn.click();
  await expect(autoReloadBtn).toHaveAttribute("aria-pressed", "false");

  // Wait for council to settle idle, then steer via human Board message to trigger a v2 merge on main
  await expect.poll(async () => {
    const snap = await (await request.get(`/api/chorus/v2/sessions/${created.id}`)).json();
    return snap.status;
  }, { timeout: 20000 }).toBe("idle");

  const steerResp = await request.post(`/api/chorus/v2/sessions/${created.id}/board`, {
    data: { text: "@all please update Orbit Dossier to v2", channel: "general" },
  });
  expect(steerResp.status()).toBe(201);

  // With Auto-reload OFF, the preview stays on v1 and surfaces the 1-click reload pill
  const reloadPill = browserPane.getByRole("button", { name: "Updated on main · Reload" });
  await expect(reloadPill).toBeVisible({ timeout: 20000 });
  await expect(frame.getByRole("heading", { name: "Orbit Dossier v1" })).toBeVisible();

  // Clicking the 1-click reload pill loads v2 cleanly
  await reloadPill.click();
  await expect(frame.getByRole("heading", { name: "Orbit Dossier v2" })).toBeVisible({ timeout: 10000 });
  await expect(frame.locator("#module-status")).toHaveText("JSON loaded: mars-orbiter");
});

test("council-v1 docked Right Harness Inspector, switcher strip, live todos, grouped trace, inline diffs, and Jump to Code", async ({ page, request }) => {
  const createdResp = await request.post("/api/chorus/v2/experiments", {
    data: {
      problemId: "other",
      customStatement: "Build a neon arcade game with smooth requestAnimationFrame loop.",
      participantIds: ["frontend-engineer", "qa-engineer"],
      model: "qwen3.5:4b-mlx",
      mode: "council-v1",
      workspaceMode: "deliverables",
    },
  });
  expect(createdResp.status()).toBe(201);
  const run: HarnessSnapshot = await createdResp.json();
  const nowIso = new Date().toISOString();
  run.status = "running";
  run.workers[0].state = "running";
  run.workers[0].turnStartedAt = new Date(Date.now() - 18_000).toISOString();
  run.workers[0].ownershipLane = "deliverables/ interactive UI and game loop";
  run.workers[0].todos = [
    { id: "t1", content: "Scaffold canvas layout", status: "done", addedBy: null },
    { id: "t2", content: "Tune 120fps physics loop", status: "in_progress", addedBy: "human" },
    { id: "t3", content: "Add keyboard accessibility", status: "pending", addedBy: "qa-engineer" },
  ];
  run.workers[1].state = "idle";
  run.workers[1].ownershipLane = "deliverables/ QA and frame verification";
  run.workers[1].todos = [
    { id: "t1", content: "Verify frame pacing", status: "done", addedBy: null },
  ];

  const sampleDiff = [
    "diff --git a/deliverables/game.js b/deliverables/game.js",
    "--- a/deliverables/game.js",
    "+++ b/deliverables/game.js",
    "@@ -1,3 +1,4 @@",
    "-const fps = 60;",
    "+const fps = 120;",
    "+const paused = false;",
    " function tick() {",
    "   requestAnimationFrame(tick);",
    " }",
  ].join("\n");

  const feTools: HarnessRecord[] = [
    {
      id: "tool:1", sequence: 1, kind: "tool", agentId: "frontend-engineer", turn: 0, createdAt: nowIso,
      data: {
        name: "workspace_list",
        result: { entries: [{ name: "index.html", type: "file" }, { name: "game.js", type: "file" }] },
        trace: { path: "deliverables", entryCount: 2 },
      },
    },
    {
      id: "tool:2", sequence: 2, kind: "tool", agentId: "frontend-engineer", turn: 0, createdAt: nowIso,
      data: {
        name: "workspace_read",
        result: { content: "<!doctype html>\n<html><body><canvas id='game'></canvas></body></html>", startLine: 1, endLine: 120 },
        trace: { path: "deliverables/index.html", startLine: 1, endLine: 120, offset: 0 },
      },
    },
    {
      id: "tool:3", sequence: 3, kind: "tool", agentId: "frontend-engineer", turn: 0, createdAt: nowIso,
      data: {
        name: "workspace_search",
        result: { matches: [{ path: "deliverables/game.js", line: 4, excerpt: "requestAnimationFrame(tick);" }] },
        trace: { path: "deliverables", query: "requestAnimationFrame", mode: "text", matchCount: 4 },
      },
    },
    {
      id: "tool:4", sequence: 4, kind: "tool", agentId: "frontend-engineer", turn: 0, createdAt: nowIso,
      data: {
        name: "workspace_edit",
        result: { path: "deliverables/game.js", changed: true },
        trace: { path: "deliverables/game.js", addedLines: 2, removedLines: 1, diff: sampleDiff, diffTruncated: false },
      },
    },
    {
      id: "tool:5", sequence: 5, kind: "tool", agentId: "frontend-engineer", turn: 0, createdAt: nowIso,
      data: {
        name: "pr_merge",
        result: { id: "pr42deadbeef", status: "merged", mergedCommit: "8e84204abcdef1234567890abcdef12345678901" },
        trace: { prId: "pr42deadbeef", status: "merged", commit: "8e84204abcdef1234567890abcdef12345678901", description: "Upgrade game loop" },
      },
    },
    {
      id: "tool:6", sequence: 6, kind: "tool", agentId: "frontend-engineer", turn: 0, createdAt: nowIso,
      data: {
        name: "app_checks_run",
        result: { status: "passed", detail: "Loaded cleanly with zero console errors." },
        trace: { checkId: "webapp_smoke", commit: "8e84204abcdef1234567890abcdef12345678901", status: "passed" },
      },
    },
    {
      id: "tool:7", sequence: 7, kind: "tool", agentId: "frontend-engineer", turn: 0, createdAt: nowIso,
      data: {
        name: "board_write",
        result: { text: "Loop ready @qa-engineer" },
        trace: { channel: "general", mentionedAgentIds: ["qa-engineer"], taskRequests: [], preview: "Loop ready @qa-engineer" },
      },
    },
  ];

  const endpoint = `**/api/chorus/v2/sessions/${run.id}`;
  await page.route(endpoint, (route) => route.fulfill({ json: run }));
  await page.route(`${endpoint}/events?*`, (route) => route.fulfill({
    contentType: "text/event-stream", body: ": keepalive\n\n",
  }));
  await page.route(`${endpoint}/records?*`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const kind = query.get("kind");
    const agent = query.get("agent");
    const after = Number(query.get("after") || "0");
    if (kind === "tool" && agent === "frontend-engineer") {
      const records = feTools.filter((r) => r.sequence > after);
      return route.fulfill({ json: { records, cursor: records.at(-1)?.sequence ?? after, highWater: 7, hasMore: false } });
    }
    return route.fulfill({ json: { records: [], cursor: after, highWater: 7, hasMore: false } });
  });

  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto(`/?session=${run.id}`);

  // Clicking an agent in the right Participants roster opens the docked Right Harness Inspector (NOT a blocking dialog!)
  const roster = rosterView(page);
  await roster.getByRole("button", { name: /Front-end engineer/ }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  const inspector = page.getByRole("region", { name: "Front-end engineer inspector" });
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText("Working ·");
  await expect(inspector).toContainText("deliverables/ interactive UI and game loop");

  // Live Todo checklist with @human and @qa-engineer attribution pills
  const todosRegion = inspector.getByRole("region", { name: "Agent todos" });
  await expect(todosRegion).toContainText("1/3");
  await expect(todosRegion).toContainText("Tune 120fps physics loop");
  await expect(todosRegion).toContainText("@human");
  await expect(todosRegion).toContainText("@qa-engineer");

  // Borderless grouped trace: latest Edit group is expanded by default, showing Edited row + inline diff expansion
  const traceRegion = inspector.getByRole("region", { name: "Execution trace" });
  await expect(traceRegion).toContainText("Edited files, updated main");
  const editedRow = traceRegion.getByRole("button", { name: /Edited.*deliverables\/game\.js/ });
  await expect(editedRow).toBeVisible();
  await expect(editedRow).toContainText("+2");
  await expect(editedRow).toContainText("-1");
  await editedRow.click();
  await expect(traceRegion.locator('[data-line="removed"]')).toContainText("const fps = 60;");
  await expect(traceRegion.locator('[data-line="added"]').first()).toContainText("const fps = 120;");

  // Earlier Explore group toggles open on click to reveal Analyzed + Searched rows
  const exploreGroup = traceRegion.getByRole("button", { name: /Explored files, searched workspace/ });
  await expect(exploreGroup).toHaveAttribute("aria-expanded", "false");
  await exploreGroup.click();
  await expect(exploreGroup).toHaveAttribute("aria-expanded", "true");
  await expect(traceRegion).toContainText("deliverables/index.html");
  await expect(traceRegion).toContainText("#L1-120");
  await expect(traceRegion).toContainText('requestAnimationFrame');
  await expect(traceRegion).toContainText("(4 matches)");

  // Top-level check and board rows appear on thread
  await expect(traceRegion).toContainText("webapp smoke check");
  await expect(traceRegion).toContainText("passed");
  await expect(traceRegion).toContainText("#general → @qa-engineer");

  // 1-click Agent Switcher Strip switches directly to QA engineer without closing the inspector
  const switcher = inspector.getByRole("group", { name: "Switch council agent" });
  await switcher.getByRole("button", { name: "QA" }).click();
  const qaInspector = page.getByRole("region", { name: "QA engineer inspector" });
  await expect(qaInspector).toBeVisible();
  await expect(qaInspector).toContainText("Verify frame pacing");

  // View branch in Code jumps straight to the Code tab with QA engineer's branch pre-selected
  await qaInspector.getByRole("button", { name: "View branch in Code", exact: true }).click();
  const branchCombobox = page.getByRole("combobox", { name: "Branch" });
  await expect(branchCombobox).toContainText("QA engineer");

  // Return to Observatory, open Front-end engineer, press Escape to close back to roster
  await page.getByRole("button", { name: "Observatory", exact: true }).click();
  await roster.getByRole("button", { name: /Front-end engineer/ }).click();
  await expect(inspector).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspector).toHaveCount(0);
  await expect(roster.getByRole("button", { name: /Front-end engineer/ })).toBeVisible();
});

test("Code Changes renders per-file collapsible syntax-highlighted PR diff cards without raw git plumbing", async ({ page, request }) => {
  const response = await request.post("/api/chorus/v2/experiments", {
    data: { problemId: "todoist", participantIds: ["frontend-engineer"], model: "qwen3.5:4b-mlx", mode: "council-v1" },
  });
  expect(response.status()).toBe(201);
  const run: HarnessSnapshot = await response.json();
  const feBranch = run.experiment!.repository.worktrees[0].branch;
  const multiFilePatch = [
    "diff --git a/frontend/src/App.tsx b/frontend/src/App.tsx",
    "index 1111111..2222222 100644",
    "--- a/frontend/src/App.tsx",
    "+++ b/frontend/src/App.tsx",
    "@@ -1,2 +1,3 @@",
    " export function App() {",
    "-  return <div>Old</div>;",
    "+  return <main>New Studio</main>;",
    "+}",
    "diff --git a/frontend/src/theme.css b/frontend/src/theme.css",
    "new file mode 100644",
    "index 0000000..3333333",
    "--- /dev/null",
    "+++ b/frontend/src/theme.css",
    "@@ -0,0 +1,2 @@",
    "+:root { --bg: #0b0d10; }",
    "+body { background: var(--bg); }",
  ].join("\n");

  const prRecord: HarnessRecord = {
    id: "pr:multi", sequence: 1, kind: "pr", agentId: "frontend-engineer", turn: 0, createdAt: run.createdAt,
    data: {
      id: "deadbeef1234", status: "merged", branch: feBranch, description: "Modernize shell and theme",
      diff: multiFilePatch,
    },
  };
  await page.route(`**/api/chorus/v2/sessions/${run.id}/records?*`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const kind = query.get("kind");
    const after = Number(query.get("after") || "0");
    if (kind === "pr") {
      const records = after < 1 ? [prRecord] : [];
      return route.fulfill({ json: { records, cursor: 1, highWater: 1, hasMore: false } });
    }
    return route.fulfill({ json: { records: [], cursor: after, highWater: 1, hasMore: false } });
  });

  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`/?session=${run.id}`);
  await page.getByRole("button", { name: "Code", exact: true }).click();
  await page.getByRole("button", { name: "Changes", exact: true }).click();

  const patchRegion = page.getByRole("region", { name: "Change preview" });
  await expect(patchRegion).toContainText("2 files changed");
  await expect(patchRegion).not.toContainText("diff --git");
  await expect(patchRegion).not.toContainText("index 1111111..2222222");

  const appCard = patchRegion.getByRole("region", { name: "Diff for frontend/src/App.tsx" });
  const cssCard = patchRegion.getByRole("region", { name: "Diff for frontend/src/theme.css" });
  await expect(appCard).toContainText("App.tsx");
  await expect(appCard).toContainText("+2");
  await expect(appCard).toContainText("-1");
  await expect(appCard.locator('[data-line="added"]').first()).toContainText("<main>New Studio</main>");
  await expect(cssCard).toContainText("NEW");
  await expect(cssCard).toContainText("+2");

  // Collapsing a single file card hides its diff body cleanly
  const appToggle = appCard.getByRole("button", { name: /frontend\/src\/App\.tsx/ });
  await expect(appToggle).toHaveAttribute("aria-expanded", "true");
  await appToggle.click();
  await expect(appToggle).toHaveAttribute("aria-expanded", "false");
  await expect(appCard.locator('[data-line="added"]')).toHaveCount(0);
  await expect(cssCard.locator('[data-line="added"]').first()).toBeVisible();
});
