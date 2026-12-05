import { expect, test } from "@playwright/test";
import type { HarnessRecord, HarnessSnapshot } from "../../lib/api/chorus/harness-client";

async function createCouncilFixture(
  page: import("@playwright/test").Page,
  request: import("@playwright/test").APIRequestContext,
) {
  const response = await request.post("/api/chorus/v2/experiments", {
    data: {
      problemId: "todoist",
      participantIds: ["frontend-engineer", "backend-engineer", "qa-engineer"],
      model: "qwen3.5:4b-mlx",
      mode: "council-v1",
    },
  });
  expect(response.status()).toBe(201);
  const run: HarnessSnapshot = await response.json();

  const feBranch = run.experiment!.repository.worktrees.find((w) => w.agentId === "frontend-engineer")!.branch;
  const beBranch = run.experiment!.repository.worktrees.find((w) => w.agentId === "backend-engineer")!.branch;
  const qaBranch = run.experiment!.repository.worktrees.find((w) => w.agentId === "qa-engineer")!.branch;

  // Give frontend-engineer a live working worker state with todos to verify working ring & popover stats.
  const patchedSnapshot: HarnessSnapshot = {
    ...run,
    status: "running",
    boardCount: 6,
    revision: run.revision + 5,
    workers: run.workers.map((worker) =>
      worker.agentId === "frontend-engineer"
        ? {
            ...worker,
            state: "running",
            callsUsed: 4,
            ownershipLane: "UI shell & dark theme",
            todos: [
              { id: "t1", content: "Build dark studio header", status: "done", addedBy: "frontend-engineer" },
              { id: "t2", content: "Wire board channel filter", status: "in_progress", addedBy: "frontend-engineer" },
            ],
          }
        : worker.agentId === "backend-engineer"
          ? { ...worker, state: "idle", callsUsed: 2, ownershipLane: "API & SQLite schema" }
          : { ...worker, state: "idle", callsUsed: 1, ownershipLane: "E2E smoke checks" },
    ),
  };

  const boardRecords: HarnessRecord[] = [
    {
      id: "board:1",
      sequence: 1,
      kind: "board",
      agentId: "human",
      turn: 0,
      createdAt: "2026-12-05T17:00:01Z",
      data: {
        text: "@Front-end engineer please prioritize the dark theme layout.",
        channel: "general",
        mentionedAgentIds: ["frontend-engineer"],
        mentionAll: false,
      },
    },
    {
      id: "board:2",
      sequence: 2,
      kind: "board",
      agentId: "frontend-engineer",
      turn: 1,
      createdAt: "2026-12-05T17:00:02Z",
      data: {
        text: "On it! @Back-end engineer can you expose /api/tasks?",
        channel: "general",
        mentionedAgentIds: ["backend-engineer"],
        taskRequests: [{ to: "backend-engineer", task: "Expose /api/tasks endpoint" }],
      },
    },
    {
      id: "board:3",
      sequence: 3,
      kind: "board",
      agentId: "backend-engineer",
      turn: 1,
      createdAt: "2026-12-05T17:00:03Z",
      data: {
        text: "@Front-end engineer API contract is live and ready for UI integration.",
        channel: "general",
        mentionedAgentIds: ["frontend-engineer"],
      },
    },
    {
      id: "board:merge-service:pr1-open",
      sequence: 5,
      kind: "board",
      agentId: "merge-service",
      turn: 0,
      createdAt: "2026-12-05T17:00:05Z",
      data: {
        text: "PR opened: Add /api/tasks backend endpoint",
        channel: "build",
        mentionedAgentIds: [],
        prEvent: { action: "opened", prId: "pr-1", authorId: "backend-engineer", description: "Add /api/tasks backend endpoint" },
      },
    },
    {
      id: "board:merge-service:pr1-merge",
      sequence: 7,
      kind: "board",
      agentId: "merge-service",
      turn: 0,
      createdAt: "2026-12-05T17:00:07Z",
      data: {
        text: "PR merged: Add /api/tasks backend endpoint",
        channel: "build",
        mentionedAgentIds: [],
        prEvent: { action: "merged", prId: "pr-1", authorId: "backend-engineer", description: "Add /api/tasks backend endpoint", commit: "abc1234" },
      },
    },
    {
      id: "board:4",
      sequence: 8,
      kind: "board",
      agentId: "backend-engineer",
      turn: 2,
      createdAt: "2026-12-05T17:00:08Z",
      data: {
        text: "Build checks passed on main after merge.",
        channel: "build",
        mentionedAgentIds: [],
      },
    },
  ];

  const prRecords: HarnessRecord[] = [
    {
      id: "pr:pr1-open",
      sequence: 4,
      kind: "pr",
      agentId: "backend-engineer",
      turn: 1,
      createdAt: "2026-12-05T17:00:04Z",
      data: { id: "pr-1", agentId: "backend-engineer", status: "open", branch: beBranch, description: "Add /api/tasks backend endpoint" },
    },
    {
      id: "pr:pr1-merge",
      sequence: 6,
      kind: "pr",
      agentId: "backend-engineer",
      turn: 1,
      createdAt: "2026-12-05T17:00:06Z",
      data: { id: "pr-1", agentId: "backend-engineer", status: "merged", branch: beBranch, description: "Add /api/tasks backend endpoint" },
    },
    {
      id: "pr:pr2-open",
      sequence: 9,
      kind: "pr",
      agentId: "frontend-engineer",
      turn: 2,
      createdAt: "2026-12-05T17:00:09Z",
      data: { id: "pr-2", agentId: "frontend-engineer", status: "open", branch: feBranch, description: "Dark studio board UI" },
    },
    {
      id: "pr:pr3-open",
      sequence: 10,
      kind: "pr",
      agentId: "qa-engineer",
      turn: 1,
      createdAt: "2026-12-05T17:00:10Z",
      data: { id: "pr-3", agentId: "qa-engineer", status: "open", branch: qaBranch, description: "Add regression tests" },
    },
    {
      id: "pr:pr3-conflict",
      sequence: 11,
      kind: "pr",
      agentId: "qa-engineer",
      turn: 1,
      createdAt: "2026-12-05T17:00:11Z",
      data: { id: "pr-3", agentId: "qa-engineer", status: "conflict", branch: qaBranch, description: "Add regression tests", reason: "Merge conflict in test config" },
    },
  ];

  // Intercept session GET and SSE snapshot stream to keep deterministic fixture state.
  await page.route(`**/api/chorus/v2/sessions/${run.id}`, async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: patchedSnapshot });
    }
    return route.continue();
  });

  await page.route(`**/api/chorus/v2/sessions/${run.id}/events?*`, async (route) => {
    const body = `event: snapshot\ndata: ${JSON.stringify(patchedSnapshot)}\n\n`;
    return route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body,
    });
  });

  await page.route(`**/api/chorus/v2/sessions/${run.id}/records?*`, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const kind = query.get("kind");
    const after = Number(query.get("after") || "0");
    if (kind === "board") {
      const records = boardRecords.filter((item) => item.sequence > after);
      return route.fulfill({ json: { records, cursor: 11, highWater: 11, hasMore: false } });
    }
    if (kind === "pr") {
      const records = prRecords.filter((item) => item.sequence > after);
      return route.fulfill({ json: { records, cursor: 11, highWater: 11, hasMore: false } });
    }
    return route.fulfill({ json: { records: [], cursor: after, highWater: 11, hasMore: false } });
  });

  return { run: patchedSnapshot, boardRecords, prRecords };
}

test("Interaction Map renders tripartite graph, counts, filters, flow particles, replay, and zoom controls", async ({ page, request }) => {
  const { run } = await createCouncilFixture(page, request);
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto(`/?session=${run.id}`);

  const mapRegion = page.getByRole("region", { name: "Interaction Map" });
  await expect(mapRegion).toBeVisible();

  // Header title and accurate tabular-nums summary
  await expect(mapRegion).toContainText("Interaction Map");
  await expect(mapRegion).toContainText("3 agents · 6 posts · 3 @mentions · 5 PR events");

  // Column headers & nodes across AGENTS, BOARD, REPOSITORY
  await expect(mapRegion).toContainText("AGENTS");
  await expect(mapRegion).toContainText("BOARD");
  await expect(mapRegion).toContainText("REPOSITORY");

  const humanNode = mapRegion.locator('[data-node-id="human"]');
  const feNode = mapRegion.locator('[data-node-id="frontend-engineer"]');
  const beNode = mapRegion.locator('[data-node-id="backend-engineer"]');
  const qaNode = mapRegion.locator('[data-node-id="qa-engineer"]');
  const generalNode = mapRegion.locator('[data-node-id="channel:general"]');
  const buildNode = mapRegion.locator('[data-node-id="channel:build"]');
  const mainNode = mapRegion.locator('[data-node-id="repo:main"]');

  await expect(humanNode).toBeVisible();
  await expect(feNode).toHaveAttribute("data-agent-status", "working");
  await expect(beNode).toHaveAttribute("data-agent-status", "idle");
  await expect(qaNode).toBeVisible();
  await expect(generalNode).toContainText("#general");
  await expect(generalNode).toContainText("3 posts");
  await expect(buildNode).toContainText("#build");
  await expect(buildNode).toContainText("3 posts");
  await expect(mainNode).toContainText("main");
  await expect(mainNode).toContainText("1 merged · 1 open · 1 refused");

  // All expected edge kinds render with ×N count badges
  await expect(mapRegion.locator('[data-edge-kind="mention"]')).toHaveCount(3);
  await expect(mapRegion.locator('[data-edge-kind="board"]')).toHaveCount(4);
  await expect(mapRegion.locator('[data-edge-kind="pr_merged"]')).toHaveCount(1);
  await expect(mapRegion.locator('[data-edge-kind="pr_open"]')).toHaveCount(1);
  await expect(mapRegion.locator('[data-edge-kind="pr_refused"]')).toHaveCount(1);
  await expect(mapRegion.locator('[data-edge-kind="mention"]').first()).toContainText("×1");

  // Live event ticker & legend bar
  const ticker = mapRegion.getByRole("status");
  await expect(ticker).toContainText("Live");
  await expect(ticker).toContainText("PR #3");
  const legend = mapRegion.getByLabel("Interaction Map legend");
  await expect(legend).toContainText("@Mention / reply");
  await expect(legend).toContainText("Board post");
  await expect(legend).toContainText("PR merged");
  await expect(legend).toContainText("PR open");
  await expect(legend).toContainText("PR refused");
  await expect(legend).toContainText("Click any node or link to inspect interactions.");

  // Edge filter segmented control
  const filters = mapRegion.getByRole("group", { name: "Edge filters" });
  await filters.getByRole("button", { name: "@Mentions" }).click();
  await expect(mapRegion.locator('[data-edge-kind="mention"]')).toHaveCount(3);
  await expect(mapRegion.locator('[data-edge-kind="board"]')).toHaveCount(0);
  await expect(mapRegion.locator('[data-edge-kind="pr_merged"]')).toHaveCount(0);

  await filters.getByRole("button", { name: "Board" }).click();
  await expect(mapRegion.locator('[data-edge-kind="board"]')).toHaveCount(4);
  await expect(mapRegion.locator('[data-edge-kind="mention"]')).toHaveCount(0);

  await filters.getByRole("button", { name: "PRs" }).click();
  await expect(mapRegion.locator('[data-edge-kind="pr_merged"]')).toHaveCount(1);
  await expect(mapRegion.locator('[data-edge-kind="pr_open"]')).toHaveCount(1);
  await expect(mapRegion.locator('[data-edge-kind="pr_refused"]')).toHaveCount(1);
  await expect(mapRegion.locator('[data-edge-kind="board"]')).toHaveCount(0);

  await filters.getByRole("button", { name: "All" }).click();
  await expect(mapRegion.locator('[data-edge-kind="mention"]')).toHaveCount(3);
  await expect(mapRegion.locator('[data-edge-kind="board"]')).toHaveCount(4);

  // Flow particles toggle
  const flowBtn = mapRegion.getByRole("button", { name: /Flow/ });
  await expect(flowBtn).toHaveAttribute("aria-pressed", "true");
  expect(await mapRegion.locator("animateMotion").count()).toBeGreaterThan(0);
  await flowBtn.click();
  await expect(flowBtn).toHaveAttribute("aria-pressed", "false");
  await expect(mapRegion.locator("animateMotion")).toHaveCount(0);
  await flowBtn.click();
  await expect(flowBtn).toHaveAttribute("aria-pressed", "true");

  // Replay mode steps chronologically and Stop returns to live view
  const replayBtn = mapRegion.getByRole("button", { name: /Replay/ });
  await replayBtn.click();
  const stopBtn = mapRegion.getByRole("button", { name: /Stop/ });
  await expect(stopBtn).toHaveAttribute("aria-pressed", "true");
  await expect(ticker).toContainText("Replay");
  await expect(mapRegion).toContainText("1 post");
  await stopBtn.click();
  await expect(ticker).toContainText("Live");
  await expect(mapRegion).toContainText("3 agents · 6 posts · 3 @mentions · 5 PR events");

  // Viewport zoom & Reset layout controls
  const zoomGroup = mapRegion.getByRole("group", { name: "Interaction Map viewport controls" });
  await expect(zoomGroup.getByLabel("Zoom level")).toHaveText("100%");
  await zoomGroup.getByRole("button", { name: "Zoom in" }).click();
  await expect(zoomGroup.getByLabel("Zoom level")).toHaveText("115%");
  await zoomGroup.getByRole("button", { name: "Reset layout" }).click();
  await expect(zoomGroup.getByLabel("Zoom level")).toHaveText("100%");
  await expect(zoomGroup.getByRole("button", { name: "Reset layout" })).toBeDisabled();

  // Collapse & expand toggle in Observatory
  const collapseBtn = mapRegion.getByRole("button", { name: "Collapse Interaction Map" });
  await collapseBtn.click();
  await expect(mapRegion.locator("svg")).toHaveCount(1); // Only the chevron icon remains
  await mapRegion.getByRole("button", { name: "Expand Interaction Map" }).click();
  await expect(mainNode).toBeVisible();

  // Split view starts collapsed above the Board so Preview isn't crowded, and expands cleanly
  await page.getByRole("button", { name: "Split", exact: true }).click();
  const splitMap = page.getByRole("region", { name: "Interaction Map" });
  await expect(splitMap).toBeVisible();
  const expandSplit = splitMap.getByRole("button", { name: "Expand Interaction Map" });
  await expect(expandSplit).toHaveAttribute("aria-expanded", "false");
  await expandSplit.click();
  await expect(splitMap.locator('[data-node-id="repo:main"]')).toBeVisible();
});

test("Interaction Map hover popovers and deep click wiring into Inspector, Board channels, and Code main", async ({ page, request }) => {
  const { run } = await createCouncilFixture(page, request);
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto(`/?session=${run.id}`);

  const mapRegion = page.getByRole("region", { name: "Interaction Map" });
  await expect(mapRegion).toBeVisible();

  // Hovering main shows repository popover and dims unrelated nodes
  const mainNode = mapRegion.locator('[data-node-id="repo:main"]');
  await mainNode.hover();
  const tooltip = mapRegion.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText("main branch");
  await expect(tooltip).toContainText("1 merged");
  await expect(tooltip).toContainText("1 open · 1 refused · 5 PR events");
  await expect(tooltip).toContainText("PR #1 merged");
  await expect(mapRegion.locator('[data-node-id="channel:general"]')).toHaveAttribute("data-dimmed", "true");

  // Hovering working agent node shows role, Working badge, todos, mentions, and PRs merged
  const feNode = mapRegion.locator('[data-node-id="frontend-engineer"]');
  await feNode.hover();
  await expect(tooltip).toContainText("Front-end engineer");
  await expect(tooltip).toContainText("Working");
  await expect(tooltip).toContainText("1/2");

  // Hovering #build shows channel snippets
  const buildNode = mapRegion.locator('[data-node-id="channel:build"]');
  await buildNode.hover();
  await expect(tooltip).toContainText("#build");
  await expect(tooltip).toContainText("3 posts");

  // Clicking an agent node opens the docked Milestone 5 Agent Trace Inspector
  await feNode.click();
  const inspector = page.getByRole("region", { name: /Front-end engineer inspector/ });
  await expect(inspector).toBeVisible();

  // Clicking #build node syncs the Board channel filter to #build
  await buildNode.click();
  const boardChannels = page.getByRole("group", { name: "Board channels" });
  await expect(boardChannels.getByRole("button", { name: /#build/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('.board-pane article[data-channel="general"]')).toHaveCount(0);
  await expect(page.locator('.board-pane article[data-channel="build"]')).toHaveCount(3);

  // Clicking #general switches Board filter to #general
  await mapRegion.locator('[data-node-id="channel:general"]').click();
  await expect(boardChannels.getByRole("button", { name: /#general/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('.board-pane article[data-channel="general"]')).toHaveCount(3);

  // Clicking main switches straight to Code repository view on main
  await mainNode.click();
  const branchCombobox = page.getByRole("combobox", { name: "Branch" });
  await expect(branchCombobox).toBeVisible();
  await expect(branchCombobox).toContainText("main");

  // Return to Observatory, hover an edge to inspect popover, and click a PR edge to jump to Code main
  await page.getByRole("button", { name: "Observatory", exact: true }).click();
  const prMergedEdge = mapRegion.locator('[data-edge-kind="pr_merged"]').first();
  await prMergedEdge.focus();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText("Back-end engineer → main");
  await expect(tooltip).toContainText("PR merged ×1");
  await prMergedEdge.locator("rect").click();
  await expect(page.getByRole("combobox", { name: "Branch" })).toContainText("main");
});

test("Human @all steering lights up arcs to every agent, and non-council sessions omit Interaction Map", async ({ page, request }) => {
  // 1. Council session with human @all broadcast
  const councilRes = await request.post("/api/chorus/v2/experiments", {
    data: {
      problemId: "todoist",
      participantIds: ["frontend-engineer", "backend-engineer", "qa-engineer"],
      model: "qwen3.5:4b-mlx",
      mode: "council-v1",
    },
  });
  expect(councilRes.status()).toBe(201);
  const councilRun: HarnessSnapshot = await councilRes.json();

  const allBroadcast: HarnessRecord = {
    id: "board:all-1",
    sequence: 1,
    kind: "board",
    agentId: "human",
    turn: 0,
    createdAt: "2026-12-05T17:10:00Z",
    data: {
      text: "@all let's focus on responsive layout and polish.",
      channel: "general",
      mentionedAgentIds: [],
      mentionAll: true,
    },
  };

  await page.route(`**/api/chorus/v2/sessions/${councilRun.id}/records?*`, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const kind = query.get("kind");
    const after = Number(query.get("after") || "0");
    if (kind === "board") {
      return route.fulfill({ json: { records: after < 1 ? [allBroadcast] : [], cursor: 1, highWater: 1, hasMore: false } });
    }
    return route.fulfill({ json: { records: [], cursor: after, highWater: 1, hasMore: false } });
  });

  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`/?session=${councilRun.id}`);
  const mapRegion = page.getByRole("region", { name: "Interaction Map" });
  await expect(mapRegion).toBeVisible();
  await expect(mapRegion.locator('[data-node-id="human"]')).toBeVisible();
  await expect(mapRegion.locator('[data-edge-kind="mention"]')).toHaveCount(3);
  await expect(mapRegion.getByRole("status")).toContainText("You → @all");

  // 2. Classic non-council experiment preserves classic layout without Interaction Map
  const classicRes = await request.post("/api/chorus/v2/experiments", {
    data: {
      problemId: "todoist",
      participantIds: ["frontend-engineer", "backend-engineer"],
      model: "qwen3.5:4b-mlx",
      judgeModel: "qwen3.5:4b-mlx",
      mode: "experiment",
    },
  });
  expect(classicRes.status()).toBe(201);
  const classicRun: HarnessSnapshot = await classicRes.json();

  await page.goto(`/?session=${classicRun.id}`);
  await expect(page.getByRole("heading", { name: "Message board" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Interaction Map" })).toHaveCount(0);
});
