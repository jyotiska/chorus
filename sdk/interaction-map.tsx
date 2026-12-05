"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { BoardChannel, HarnessRecord, HarnessSnapshot, HarnessUsage, Persona } from "./harness-client";
import styles from "./harness-workspace.module.css";

export type InteractionEdgeFilter = "all" | "mentions" | "board" | "prs";
export type InteractionMapChannelFilter = "all" | BoardChannel;

export type CouncilInteractionMapProps = {
  snapshot: HarnessSnapshot;
  usage: HarnessUsage | null;
  boardRecords: HarnessRecord[];
  prRecords: HarnessRecord[];
  selectedAgentId: string | null;
  activeChannelFilter: InteractionMapChannelFilter;
  onSelectAgent: (agentId: string) => void;
  onSelectChannel: (channel: BoardChannel) => void;
  onOpenMainCode: () => void;
  compact?: boolean;
  defaultCollapsed?: boolean;
};

type EdgeKind = "mention" | "board" | "pr_merged" | "pr_open" | "pr_refused";
type EdgeCategory = "mentions" | "board" | "prs";
type AgentStatusKind = "working" | "failed" | "blocked" | "done" | "idle";

type SnippetItem = {
  id: string;
  label: string;
  detail: string;
  tone?: EdgeKind;
};

type GraphNode =
  | {
      id: string;
      column: "agents";
      isHuman: true;
      x: number;
      y: number;
      radius: number;
      name: string;
      initials: string;
      subtitle: string;
      postCount: number;
      mentionCount: number;
      recentPosts: SnippetItem[];
    }
  | {
      id: string;
      column: "agents";
      isHuman: false;
      x: number;
      y: number;
      radius: number;
      agent: Persona;
      name: string;
      role: string;
      initials: string;
      subtitle: string;
      voiceIndex: number;
      statusKind: AgentStatusKind;
      statusLabel: string;
      ownershipLane: string;
      todosDone: number;
      todosTotal: number;
      mentionsSent: number;
      mentionsReceived: number;
      prsMerged: number;
      prsOpen: number;
      prsRefused: number;
      postCount: number;
    }
  | {
      id: "channel:general" | "channel:build";
      column: "board";
      channel: BoardChannel;
      x: number;
      y: number;
      radius: number;
      name: string;
      subtitle: string;
      postCount: number;
      recentPosts: SnippetItem[];
    }
  | {
      id: "repo:main";
      column: "repository";
      x: number;
      y: number;
      radius: number;
      name: string;
      subtitle: string;
      mergedCount: number;
      openCount: number;
      refusedCount: number;
      prEventCount: number;
      recentPrEvents: SnippetItem[];
    };

type GraphEdge = {
  id: string;
  kind: EdgeKind;
  category: EdgeCategory;
  sourceId: string;
  targetId: string;
  sourceLabel: string;
  targetLabel: string;
  count: number;
  path: string;
  pillX: number;
  pillY: number;
  channel?: BoardChannel;
  items: SnippetItem[];
};

type TimelineEvent = {
  id: string;
  sequence: number;
  createdAt: string;
  sourceKind: "board" | "pr";
  record: HarnessRecord;
  summary: string;
  highlightEdgeIds: string[];
  linkedBoardIds: string[];
};

type HoverTarget =
  | { type: "node"; id: string }
  | { type: "edge"; id: string };

const EDGE_COLORS: Record<EdgeKind, string> = {
  mention: "#F59E0B",
  board: "#3B82F6",
  pr_merged: "#10B981",
  pr_open: "#06B6D4",
  pr_refused: "#EF4444",
};

const EDGE_LABELS: Record<EdgeKind, string> = {
  mention: "@Mention / reply",
  board: "Board post",
  pr_merged: "PR merged",
  pr_open: "PR open",
  pr_refused: "PR refused",
};

const VOICE_HEX = [
  "#F59E0B",
  "#06B6D4",
  "#A78BFA",
  "#10B981",
  "#F472B6",
  "#60A5FA",
  "#2DD4BF",
  "#FB923C",
];

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function truncate(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function initialsOf(name: string): string {
  const parts = name.replace(/[^\p{L}\p{N} -]/gu, "").split(/[\s-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

function compactTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M tok`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 10_000 ? 0 : 1)}k tok`;
  return `${count} tok`;
}

function channelOf(record: HarnessRecord): BoardChannel {
  return record.data.channel === "build" ? "build" : "general";
}

function classifyPrStatus(rawStatus: string): "pr_merged" | "pr_open" | "pr_refused" {
  const normalized = rawStatus.trim().toLowerCase();
  if (normalized === "merged") return "pr_merged";
  if (normalized === "open" || normalized === "needs_confirmation" || normalized === "review") return "pr_open";
  return "pr_refused";
}

function cubicPoint(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  t: number,
): { x: number; y: number } {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * x0 + 3 * uu * t * x1 + 3 * u * tt * x2 + ttt * x3,
    y: uuu * y0 + 3 * uu * t * y1 + 3 * u * tt * y2 + ttt * y3,
  };
}

function extractMentionTargets(
  record: HarnessRecord,
  agents: Persona[],
  validAgentIds: Set<string>,
): string[] {
  if (record.agentId === "merge-service") return [];
  const targets = new Set<string>();
  const rawMentions = record.data.mentionedAgentIds;
  if (Array.isArray(rawMentions)) {
    for (const item of rawMentions) {
      if (typeof item === "string" && validAgentIds.has(item) && item !== record.agentId) {
        targets.add(item);
      }
    }
  }
  const rawRequests = record.data.taskRequests;
  if (Array.isArray(rawRequests)) {
    for (const item of rawRequests) {
      if (item && typeof item === "object") {
        const to = asText((item as { to?: unknown }).to);
        if (to && validAgentIds.has(to) && to !== record.agentId) {
          targets.add(to);
        }
      }
    }
  }
  if (record.data.mentionAll === true) {
    for (const agent of agents) {
      if (agent.id !== record.agentId) targets.add(agent.id);
    }
  }
  return [...targets];
}

function sortRecordsChronologically(records: HarnessRecord[]): HarnessRecord[] {
  return [...records].sort((a, b) => {
    if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
    return a.id.localeCompare(b.id);
  });
}

function buildPrNumberMap(prRecords: HarnessRecord[]): Map<string, number> {
  const ordered = sortRecordsChronologically(prRecords);
  const map = new Map<string, number>();
  let nextNum = 1;
  for (const record of ordered) {
    const prId = asText(record.data.id) || record.id;
    if (!map.has(prId)) {
      map.set(prId, nextNum++);
    }
  }
  return map;
}

function buildTimeline(
  snapshot: HarnessSnapshot,
  boardRecords: HarnessRecord[],
  prRecords: HarnessRecord[],
  prNumbers: Map<string, number>,
): TimelineEvent[] {
  const agentNames = new Map<string, string>(snapshot.agents.map((agent) => [agent.id, agent.name]));
  const validAgentIds = new Set(snapshot.agents.map((agent) => agent.id));
  const sortedBoard = sortRecordsChronologically(boardRecords);
  const sortedPr = sortRecordsChronologically(prRecords);

  // Pair @merge-service board announcements with their matching PR records so Replay steps cleanly once per PR action.
  const prKeyToBoardIds = new Map<string, string[]>();
  const pairedBoardIds = new Set<string>();
  const prByActionKey = new Map<string, HarnessRecord>();
  for (const pr of sortedPr) {
    const actionKey = pr.id.startsWith("pr:") ? pr.id.slice(3) : "";
    if (actionKey) prByActionKey.set(actionKey, pr);
  }
  for (const post of sortedBoard) {
    if (post.agentId !== "merge-service") continue;
    const msKey = post.id.startsWith("board:merge-service:") ? post.id.slice("board:merge-service:".length) : "";
    const matched = msKey ? prByActionKey.get(msKey) : undefined;
    if (matched) {
      pairedBoardIds.add(post.id);
      const list = prKeyToBoardIds.get(matched.id) ?? [];
      list.push(post.id);
      prKeyToBoardIds.set(matched.id, list);
    }
  }

  const events: TimelineEvent[] = [];

  for (const post of sortedBoard) {
    if (pairedBoardIds.has(post.id)) continue;
    const ch = channelOf(post);
    const isHuman = post.agentId === "human";
    const isMergeService = post.agentId === "merge-service";
    const authorName = isHuman
      ? "You"
      : isMergeService
        ? "@merge-service"
        : `@${agentNames.get(post.agentId) ?? post.agentId}`;
    const targets = extractMentionTargets(post, snapshot.agents, validAgentIds);
    const bodyText = truncate(asText(post.data.text), 58);
    const highlightEdgeIds: string[] = [];
    if (!isMergeService && (isHuman || validAgentIds.has(post.agentId))) {
      highlightEdgeIds.push(`board:${post.agentId}->channel:${ch}`);
    }
    for (const targetId of targets) {
      highlightEdgeIds.push(`mention:${post.agentId}->${targetId}`);
    }

    let summary: string;
    if (post.data.mentionAll === true) {
      summary = `${authorName} → @all: "${bodyText}"`;
    } else if (targets.length > 0) {
      const targetNames = targets.slice(0, 2).map((id) => `@${agentNames.get(id) ?? id}`);
      const more = targets.length > 2 ? ` +${targets.length - 2}` : "";
      summary = `${authorName} → ${targetNames.join(", ")}${more}: "${bodyText}"`;
    } else {
      summary = `${authorName} in #${ch}: "${bodyText}"`;
    }

    events.push({
      id: post.id,
      sequence: post.sequence,
      createdAt: post.createdAt,
      sourceKind: "board",
      record: post,
      summary,
      highlightEdgeIds,
      linkedBoardIds: [post.id],
    });
  }

  // Track original author per PR so review records still know the PR author if needed
  const prAuthorMap = new Map<string, string>();
  for (const pr of sortedPr) {
    const prId = asText(pr.data.id) || pr.id;
    const status = asText(pr.data.status).toLowerCase();
    if (!prAuthorMap.has(prId) && status !== "review") {
      prAuthorMap.set(prId, asText(pr.data.agentId) || pr.agentId);
    }
  }

  for (const pr of sortedPr) {
    const prId = asText(pr.data.id) || pr.id;
    const prNum = prNumbers.get(prId) ?? 1;
    const status = asText(pr.data.status).toLowerCase() || "open";
    const authorId = prAuthorMap.get(prId) || asText(pr.data.agentId) || pr.agentId;
    const actorName = agentNames.get(pr.agentId) ?? pr.agentId;
    const authorName = agentNames.get(authorId) ?? authorId;
    const kind = status === "review" ? undefined : classifyPrStatus(status);
    let summary: string;
    if (status === "merged") {
      summary = `PR #${prNum} by @${authorName} merged into main`;
    } else if (status === "open" || status === "needs_confirmation") {
      summary = `PR #${prNum} by @${authorName} opened`;
    } else if (status === "review") {
      summary = `@${actorName} reviewed PR #${prNum}`;
    } else if (status === "abandoned") {
      summary = `PR #${prNum} by @${authorName} abandoned`;
    } else {
      summary = `PR #${prNum} by @${authorName} refused (${status})`;
    }

    events.push({
      id: pr.id,
      sequence: pr.sequence,
      createdAt: pr.createdAt,
      sourceKind: "pr",
      record: pr,
      summary,
      highlightEdgeIds: kind && validAgentIds.has(authorId) ? [`${kind}:${authorId}->repo:main`] : [],
      linkedBoardIds: prKeyToBoardIds.get(pr.id) ?? [],
    });
  }

  return events.sort((a, b) => {
    if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
    return a.id.localeCompare(b.id);
  });
}

function buildGraphModel(
  snapshot: HarnessSnapshot,
  usage: HarnessUsage | null,
  boardRecords: HarnessRecord[],
  prRecords: HarnessRecord[],
  prNumbers: Map<string, number>,
  compact: boolean,
) {
  const validAgentIds = new Set(snapshot.agents.map((agent) => agent.id));
  const agentNames = new Map<string, string>(snapshot.agents.map((agent) => [agent.id, agent.name]));
  const sortedBoard = sortRecordsChronologically(boardRecords);
  const sortedPr = sortRecordsChronologically(prRecords);

  const hasHuman = sortedBoard.some((record) => record.agentId === "human");
  const leftCount = snapshot.agents.length + (hasHuman ? 1 : 0);

  // Canvas logical coordinates
  const width = compact ? 760 : 940;
  const agentsX = compact ? 196 : 244;
  const boardX = compact ? 448 : 548;
  const repoX = compact ? 660 : 816;
  const headerY = 24;
  const agentRadius = compact ? 18 : 20;
  const boardRadius = compact ? 21 : 24;
  const repoRadius = compact ? 26 : 30;

  const rowPitch = leftCount <= 2 ? 92 : leftCount <= 4 ? 76 : leftCount <= 6 ? 64 : 56;
  const topPad = 68;
  const bottomPad = 64;
  const spanHeight = Math.max(128, (Math.max(1, leftCount) - 1) * rowPitch);
  const height = Math.max(compact ? 250 : 284, topPad + spanHeight + bottomPad);
  const centerY = topPad + spanHeight / 2;

  // Gather stats per agent, human, channel, and PRs
  const postsByAuthor = new Map<string, HarnessRecord[]>();
  const generalPosts: HarnessRecord[] = [];
  const buildPosts: HarnessRecord[] = [];
  const mentionEdgesMap = new Map<string, { sourceId: string; targetId: string; items: SnippetItem[] }>();
  const boardEdgesMap = new Map<string, { sourceId: string; channel: BoardChannel; items: SnippetItem[] }>();
  const mentionsSent = new Map<string, number>();
  const mentionsReceived = new Map<string, number>();

  for (const post of sortedBoard) {
    const ch = channelOf(post);
    if (ch === "build") buildPosts.push(post);
    else generalPosts.push(post);

    const authorId = post.agentId;
    if (authorId !== "merge-service" && (authorId === "human" || validAgentIds.has(authorId))) {
      const list = postsByAuthor.get(authorId) ?? [];
      list.push(post);
      postsByAuthor.set(authorId, list);

      const boardEdgeKey = `board:${authorId}->channel:${ch}`;
      const existing = boardEdgesMap.get(boardEdgeKey) ?? { sourceId: authorId, channel: ch, items: [] };
      existing.items.push({
        id: post.id,
        label: `#${ch}`,
        detail: truncate(asText(post.data.text), 78),
        tone: "board",
      });
      boardEdgesMap.set(boardEdgeKey, existing);

      const targets = extractMentionTargets(post, snapshot.agents, validAgentIds);
      for (const targetId of targets) {
        const mentionKey = `mention:${authorId}->${targetId}`;
        const mExisting = mentionEdgesMap.get(mentionKey) ?? { sourceId: authorId, targetId, items: [] };
        mExisting.items.push({
          id: `${post.id}:${targetId}`,
          label: `#${ch}`,
          detail: truncate(asText(post.data.text), 78),
          tone: "mention",
        });
        mentionEdgesMap.set(mentionKey, mExisting);
        mentionsSent.set(authorId, (mentionsSent.get(authorId) ?? 0) + 1);
        mentionsReceived.set(targetId, (mentionsReceived.get(targetId) ?? 0) + 1);
      }
    }
  }

  // Group PRs by unique PR ID to compute current status per PR
  const prGroups = new Map<string, HarnessRecord[]>();
  for (const pr of sortedPr) {
    const prId = asText(pr.data.id) || pr.id;
    const list = prGroups.get(prId) ?? [];
    list.push(pr);
    prGroups.set(prId, list);
  }

  let mergedCount = 0;
  let openCount = 0;
  let refusedCount = 0;
  const prsByAgent = new Map<string, { merged: number; open: number; refused: number }>();
  const prEdgesMap = new Map<string, { sourceId: string; kind: "pr_merged" | "pr_open" | "pr_refused"; items: SnippetItem[] }>();

  for (const [prId, group] of prGroups) {
    const firstNonReview = group.find((item) => asText(item.data.status).toLowerCase() !== "review") ?? group[0];
    const latestNonReview = [...group].reverse().find((item) => asText(item.data.status).toLowerCase() !== "review") ?? group[group.length - 1];
    const authorId = asText(firstNonReview.data.agentId) || firstNonReview.agentId;
    const rawStatus = asText(latestNonReview.data.status).toLowerCase() || "open";
    const kind = classifyPrStatus(rawStatus);
    const prNum = prNumbers.get(prId) ?? 1;
    const desc = truncate(
      asText(latestNonReview.data.description) || asText(firstNonReview.data.description) || asText(latestNonReview.data.reason) || "Pull request",
      72,
    );

    if (kind === "pr_merged") mergedCount += 1;
    else if (kind === "pr_open") openCount += 1;
    else refusedCount += 1;

    if (validAgentIds.has(authorId)) {
      const counts = prsByAgent.get(authorId) ?? { merged: 0, open: 0, refused: 0 };
      if (kind === "pr_merged") counts.merged += 1;
      else if (kind === "pr_open") counts.open += 1;
      else counts.refused += 1;
      prsByAgent.set(authorId, counts);

      const edgeKey = `${kind}:${authorId}->repo:main`;
      const existing = prEdgesMap.get(edgeKey) ?? { sourceId: authorId, kind, items: [] };
      existing.items.push({
        id: prId,
        label: `PR #${prNum} ${rawStatus}`,
        detail: desc,
        tone: kind,
      });
      prEdgesMap.set(edgeKey, existing);
    }
  }

  // Recent PR events for main popover
  const recentPrEvents: SnippetItem[] = [...sortedPr]
    .reverse()
    .slice(0, 4)
    .map((record) => {
      const prId = asText(record.data.id) || record.id;
      const prNum = prNumbers.get(prId) ?? 1;
      const rawStatus = asText(record.data.status).toLowerCase() || "open";
      const authorId = asText(record.data.agentId) || record.agentId;
      const authorName = agentNames.get(authorId) ?? authorId;
      const statusWord =
        rawStatus === "open" ? "opened"
          : rawStatus === "needs_confirmation" ? "needs confirmation"
            : rawStatus === "review" ? "reviewed"
              : rawStatus;
      const desc = truncate(asText(record.data.description) || asText(record.data.text) || asText(record.data.reason), 52);
      return {
        id: record.id,
        label: `PR #${prNum} ${statusWord}`,
        detail: desc ? `@${authorName} · ${desc}` : `@${authorName}`,
        tone: rawStatus === "review" ? "pr_open" : classifyPrStatus(rawStatus),
      };
    });

  // Build left-column nodes
  const nodes: GraphNode[] = [];
  const nodeById = new Map<string, GraphNode>();

  const slotY = (index: number) => {
    if (leftCount <= 1) return centerY;
    return topPad + (index / (leftCount - 1)) * spanHeight;
  };

  let slotIndex = 0;
  if (hasHuman) {
    const humanPosts = postsByAuthor.get("human") ?? [];
    const humanNode: GraphNode = {
      id: "human",
      column: "agents",
      isHuman: true,
      x: agentsX,
      y: slotY(slotIndex++),
      radius: agentRadius - 2,
      name: "You",
      initials: "You",
      subtitle: `Human · ${humanPosts.length} ${humanPosts.length === 1 ? "post" : "posts"}`,
      postCount: humanPosts.length,
      mentionCount: mentionsSent.get("human") ?? 0,
      recentPosts: [...humanPosts]
        .reverse()
        .slice(0, 3)
        .map((post) => ({
          id: post.id,
          label: `#${channelOf(post)}`,
          detail: truncate(asText(post.data.text), 72),
          tone: "board",
        })),
    };
    nodes.push(humanNode);
    nodeById.set(humanNode.id, humanNode);
  }

  snapshot.agents.forEach((agent, index) => {
    const worker = snapshot.workers.find((item) => item.agentId === agent.id);
    const workerState = worker?.state ?? "idle";
    const statusKind: AgentStatusKind =
      workerState === "failed"
        ? "failed"
        : worker?.reportedStatus === "blocked"
          ? "blocked"
          : workerState === "running" || workerState === "waiting_model" || workerState === "waiting_lock"
            ? "working"
            : workerState === "finished"
              ? "done"
              : "idle";
    const statusLabel =
      statusKind === "working" ? "Working"
        : statusKind === "failed" ? "Failed"
          : statusKind === "blocked" ? "Blocked"
            : statusKind === "done" ? "Done"
              : "Idle";

    const todos = worker?.todos ?? [];
    const todosDone = todos.filter((item) => item.status === "done").length;
    const todosTotal = todos.length || ("initialTodos" in agent && Array.isArray(agent.initialTodos) ? agent.initialTodos.length : 0);

    const agentUsage = usage?.agents[agent.id];
    const totalTokens = agentUsage ? agentUsage.inputTokens + agentUsage.outputTokens : 0;
    const callCount = agentUsage?.callCount || worker?.callsUsed || 0;
    const statText = totalTokens > 0
      ? compactTokens(totalTokens)
      : callCount > 0
        ? `${callCount} ${callCount === 1 ? "call" : "calls"}`
        : todosTotal > 0
          ? `${todosDone}/${todosTotal} todos`
          : statusLabel;
    const ownershipLane = asText(worker?.ownershipLane) || ("ownershipLane" in agent ? asText(agent.ownershipLane) : "");
    const roleLabel = agent.role && agent.role !== agent.name
      ? truncate(agent.role, 18)
      : truncate(ownershipLane || "Council", 18);

    const prCounts = prsByAgent.get(agent.id) ?? { merged: 0, open: 0, refused: 0 };
    const agentNode: GraphNode = {
      id: agent.id,
      column: "agents",
      isHuman: false,
      x: agentsX,
      y: slotY(slotIndex++),
      radius: agentRadius,
      agent,
      name: agent.name,
      role: agent.role || agent.name,
      initials: initialsOf(agent.name),
      subtitle: `${roleLabel} · ${statText}`,
      voiceIndex: (index % 8) + 1,
      statusKind,
      statusLabel,
      ownershipLane,
      todosDone,
      todosTotal,
      mentionsSent: mentionsSent.get(agent.id) ?? 0,
      mentionsReceived: mentionsReceived.get(agent.id) ?? 0,
      prsMerged: prCounts.merged,
      prsOpen: prCounts.open,
      prsRefused: prCounts.refused,
      postCount: (postsByAuthor.get(agent.id) ?? []).length,
    };
    nodes.push(agentNode);
    nodeById.set(agentNode.id, agentNode);
  });

  // Board channel nodes
  const boardOffset = Math.min(72, Math.max(48, spanHeight * 0.34));
  const formatRecentChannelPosts = (list: HarnessRecord[]): SnippetItem[] =>
    [...list]
      .reverse()
      .slice(0, 3)
      .map((record) => {
        const who = record.agentId === "human"
          ? "You"
          : record.agentId === "merge-service"
            ? "@merge-service"
            : `@${agentNames.get(record.agentId) ?? record.agentId}`;
        return {
          id: record.id,
          label: who,
          detail: truncate(asText(record.data.text), 72),
          tone: record.agentId === "merge-service" ? "pr_merged" : "board",
        };
      });

  const generalNode: GraphNode = {
    id: "channel:general",
    column: "board",
    channel: "general",
    x: boardX,
    y: centerY - boardOffset,
    radius: boardRadius,
    name: "#general",
    subtitle: `${generalPosts.length} ${generalPosts.length === 1 ? "post" : "posts"}`,
    postCount: generalPosts.length,
    recentPosts: formatRecentChannelPosts(generalPosts),
  };
  const buildNode: GraphNode = {
    id: "channel:build",
    column: "board",
    channel: "build",
    x: boardX,
    y: centerY + boardOffset,
    radius: boardRadius,
    name: "#build",
    subtitle: `${buildPosts.length} ${buildPosts.length === 1 ? "post" : "posts"}`,
    postCount: buildPosts.length,
    recentPosts: formatRecentChannelPosts(buildPosts),
  };
  nodes.push(generalNode, buildNode);
  nodeById.set(generalNode.id, generalNode);
  nodeById.set(buildNode.id, buildNode);

  // Repository main node
  const mainSubtitle = refusedCount > 0
    ? `${mergedCount} merged · ${openCount} open · ${refusedCount} refused`
    : `${mergedCount} merged · ${openCount} open`;
  const mainNode: GraphNode = {
    id: "repo:main",
    column: "repository",
    x: repoX,
    y: centerY,
    radius: repoRadius,
    name: "main",
    subtitle: mainSubtitle,
    mergedCount,
    openCount,
    refusedCount,
    prEventCount: sortedPr.length,
    recentPrEvents,
  };
  nodes.push(mainNode);
  nodeById.set(mainNode.id, mainNode);

  // Build curved SVG edges
  const edges: GraphEdge[] = [];

  // 1. Peer @Mention / Handoff arcs (left-curving along AGENTS column)
  for (const [edgeId, entry] of mentionEdgesMap) {
    const src = nodeById.get(entry.sourceId);
    const dst = nodeById.get(entry.targetId);
    if (!src || !dst) continue;
    const reverseExists = mentionEdgesMap.has(`mention:${entry.targetId}->${entry.sourceId}`);
    const downward = dst.y >= src.y;
    const dy = Math.abs(dst.y - src.y);
    const baseBow = 48 + Math.min(compact ? 84 : 118, dy * 0.44);
    const bow = reverseExists ? baseBow + (downward ? 22 : -14) : baseBow;
    const dir = downward ? 1 : -1;
    const sx = src.x - src.radius - 5;
    const sy = src.y + dir * 4;
    const tx = dst.x - dst.radius - 8;
    const ty = dst.y - dir * 4;
    const cx = Math.max(22, agentsX - bow);
    const path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${cx.toFixed(1)} ${sy.toFixed(1)}, ${cx.toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    const mid = cubicPoint(sx, sy, cx, sy, cx, ty, tx, ty, 0.5);
    edges.push({
      id: edgeId,
      kind: "mention",
      category: "mentions",
      sourceId: src.id,
      targetId: dst.id,
      sourceLabel: src.name,
      targetLabel: dst.name,
      count: entry.items.length,
      path,
      pillX: mid.x,
      pillY: mid.y,
      items: [...entry.items].reverse().slice(0, 3),
    });
  }

  // 2. Board post edges (AGENTS -> BOARD)
  const channelsPerAuthor = new Map<string, number>();
  for (const entry of boardEdgesMap.values()) {
    channelsPerAuthor.set(entry.sourceId, (channelsPerAuthor.get(entry.sourceId) ?? 0) + 1);
  }
  for (const [edgeId, entry] of boardEdgesMap) {
    const src = nodeById.get(entry.sourceId);
    const dst = nodeById.get(`channel:${entry.channel}`);
    if (!src || !dst) continue;
    const dual = (channelsPerAuthor.get(entry.sourceId) ?? 0) > 1;
    const startOffset = dual ? (entry.channel === "general" ? -5 : 5) : 0;
    const sx = src.x + src.radius + 5;
    const sy = src.y + startOffset;
    const tx = dst.x - dst.radius - 7;
    const ty = dst.y + (src.y < dst.y ? -4 : src.y > dst.y ? 4 : 0);
    const dx = (tx - sx) * 0.46;
    const c1x = sx + dx;
    const c2x = tx - dx;
    const path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${sy.toFixed(1)}, ${c2x.toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    const tPill = dual ? (entry.channel === "general" ? 0.42 : 0.58) : 0.48;
    const mid = cubicPoint(sx, sy, c1x, sy, c2x, ty, tx, ty, tPill);
    edges.push({
      id: edgeId,
      kind: "board",
      category: "board",
      sourceId: src.id,
      targetId: dst.id,
      sourceLabel: src.name,
      targetLabel: dst.name,
      count: entry.items.length,
      path,
      pillX: mid.x,
      pillY: mid.y,
      channel: entry.channel,
      items: [...entry.items].reverse().slice(0, 3),
    });
  }

  // 3. PR edges (AGENTS -> REPOSITORY main), gracefully arching around #general and #build
  const prEntries = [...prEdgesMap.entries()];
  const prEntriesCount = prEntries.length;
  prEntries.forEach(([edgeId, entry], idx) => {
    const src = nodeById.get(entry.sourceId);
    if (!src) return;
    const statusShift = entry.kind === "pr_merged" ? 0 : entry.kind === "pr_open" ? -10 : 10;
    const upperHalf = src.y <= centerY;
    const fanSpread = prEntriesCount > 1 ? ((idx / (prEntriesCount - 1)) - 0.5) * 30 : 0;

    const sx = src.x + src.radius + 4;
    const sy = src.y + (upperHalf ? -9 : 9) + statusShift * 0.25;
    const tx = mainNode.x - mainNode.radius - 9;
    const ty = mainNode.y + Math.max(-20, Math.min(20, fanSpread + statusShift * 0.35));

    // Arch above #general or below #build so PR curves sweep cleanly around center BOARD nodes
    const clearTopY = Math.max(38, generalNode.y - boardRadius - 30) + statusShift * 0.6;
    const clearBottomY = Math.min(height - 22, buildNode.y + boardRadius + 30) + statusShift * 0.6;
    const archY = Math.abs(src.y - centerY) < 16 && leftCount >= 3
      ? centerY + statusShift * 1.1
      : upperHalf
        ? Math.min(src.y - 12, clearTopY)
        : Math.max(src.y + 12, clearBottomY);

    const c1x = sx + (boardX - sx) * 0.62;
    const c2x = boardX + (tx - boardX) * 0.44;
    const path = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${archY.toFixed(1)}, ${c2x.toFixed(1)} ${archY.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    const mid = cubicPoint(sx, sy, c1x, archY, c2x, archY, tx, ty, 0.72);

    edges.push({
      id: edgeId,
      kind: entry.kind,
      category: "prs",
      sourceId: src.id,
      targetId: mainNode.id,
      sourceLabel: src.name,
      targetLabel: "main",
      count: entry.items.length,
      path,
      pillX: mid.x,
      pillY: mid.y,
      items: [...entry.items].reverse().slice(0, 3),
    });
  });

  const totalMentions = edges
    .filter((edge) => edge.kind === "mention")
    .reduce((sum, edge) => sum + edge.count, 0);

  return {
    width,
    height,
    headerY,
    agentsX,
    boardX,
    repoX,
    nodes,
    nodeById,
    edges,
    summary: {
      agentCount: snapshot.agents.length,
      postCount: sortedBoard.length,
      mentionCount: totalMentions,
      prEventCount: sortedPr.length,
    },
  };
}

export function CouncilInteractionMap({
  snapshot,
  usage,
  boardRecords,
  prRecords,
  selectedAgentId,
  activeChannelFilter,
  onSelectAgent,
  onSelectChannel,
  onOpenMainCode,
  compact = false,
  defaultCollapsed = false,
}: CouncilInteractionMapProps) {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, "");

  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [flowEnabled, setFlowEnabled] = useState(true);
  const [edgeFilter, setEdgeFilter] = useState<InteractionEdgeFilter>("all");
  const [replaying, setReplaying] = useState(false);
  const [replayStep, setReplayStep] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState<HoverTarget | null>(null);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  const dragOrigin = useRef<{ pointerId: number; x: number; y: number; startPanX: number; startPanY: number; moved: boolean } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const prNumbers = useMemo(() => buildPrNumberMap(prRecords), [prRecords]);
  const timeline = useMemo(
    () => buildTimeline(snapshot, boardRecords, prRecords, prNumbers),
    [snapshot, boardRecords, prRecords, prNumbers],
  );

  const clampedReplayStep = Math.min(Math.max(1, replayStep), Math.max(1, timeline.length));
  const isReplayingActive = replaying && timeline.length > 0;

  useEffect(() => {
    if (!isReplayingActive) return;
    if (clampedReplayStep >= timeline.length) return;
    const stepMs = timeline.length > 14 ? 650 : 950;
    const timer = window.setTimeout(() => {
      setReplayStep((current) => Math.min(timeline.length, current + 1));
    }, stepMs);
    return () => window.clearTimeout(timer);
  }, [isReplayingActive, clampedReplayStep, timeline.length]);

  const { activeBoardRecords, activePrRecords, activeReplayEvent } = useMemo(() => {
    if (!isReplayingActive) {
      return {
        activeBoardRecords: boardRecords,
        activePrRecords: prRecords,
        activeReplayEvent: null as TimelineEvent | null,
      };
    }
    const slice = timeline.slice(0, clampedReplayStep);
    const boardIds = new Set<string>();
    const prIds = new Set<string>();
    for (const item of slice) {
      if (item.sourceKind === "pr") prIds.add(item.record.id);
      for (const boardId of item.linkedBoardIds) boardIds.add(boardId);
    }
    return {
      activeBoardRecords: boardRecords.filter((record) => boardIds.has(record.id)),
      activePrRecords: prRecords.filter((record) => prIds.has(record.id)),
      activeReplayEvent: slice[slice.length - 1] ?? null,
    };
  }, [isReplayingActive, timeline, clampedReplayStep, boardRecords, prRecords]);

  const graph = useMemo(
    () => buildGraphModel(snapshot, usage, activeBoardRecords, activePrRecords, prNumbers, compact),
    [snapshot, usage, activeBoardRecords, activePrRecords, prNumbers, compact],
  );

  const visibleEdges = useMemo(
    () => (edgeFilter === "all" ? graph.edges : graph.edges.filter((edge) => edge.category === edgeFilter)),
    [graph.edges, edgeFilter],
  );

  // Determine highlighted nodes & edges when hovering or focusing
  const { activeNodeIds, activeEdgeIds } = useMemo(() => {
    if (!hovered) return { activeNodeIds: null as Set<string> | null, activeEdgeIds: null as Set<string> | null };
    const nodesSet = new Set<string>();
    const edgesSet = new Set<string>();
    if (hovered.type === "node") {
      nodesSet.add(hovered.id);
      for (const edge of visibleEdges) {
        if (edge.sourceId === hovered.id || edge.targetId === hovered.id) {
          edgesSet.add(edge.id);
          nodesSet.add(edge.sourceId);
          nodesSet.add(edge.targetId);
        }
      }
    } else {
      const edge = visibleEdges.find((item) => item.id === hovered.id);
      if (edge) {
        edgesSet.add(edge.id);
        nodesSet.add(edge.sourceId);
        nodesSet.add(edge.targetId);
      }
    }
    return { activeNodeIds: nodesSet, activeEdgeIds: edgesSet };
  }, [hovered, visibleEdges]);

  const hoveredNode = hovered?.type === "node" ? graph.nodeById.get(hovered.id) ?? null : null;
  const hoveredEdge = hovered?.type === "edge" ? visibleEdges.find((edge) => edge.id === hovered.id) ?? null : null;

  const latestLiveEvent = timeline.length > 0 ? timeline[timeline.length - 1] : null;
  const tickerEvent = isReplayingActive ? activeReplayEvent : latestLiveEvent;
  const replayHighlightIds = useMemo(
    () => new Set(activeReplayEvent?.highlightEdgeIds ?? []),
    [activeReplayEvent],
  );

  const showParticles = flowEnabled && !reducedMotion;

  function toggleReplay() {
    if (isReplayingActive) {
      setReplaying(false);
    } else if (timeline.length > 0) {
      setReplayStep(1);
      setReplaying(true);
    }
  }

  function stepZoom(delta: number) {
    setZoom((prev) => Math.max(0.6, Math.min(1.8, Number((prev + delta).toFixed(2)))));
  }

  function resetLayout() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function handleCanvasPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if ((event.target as Element | null)?.closest("button, [role='button']")) return;
    dragOrigin.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleCanvasPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const origin = dragOrigin.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (!origin.moved && Math.hypot(dx, dy) > 4) {
      origin.moved = true;
      setDragging(true);
    }
    if (origin.moved) {
      setPan({ x: origin.startPanX + dx, y: origin.startPanY + dy });
    }
  }

  function handleCanvasPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const origin = dragOrigin.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    dragOrigin.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleNodeClick(node: GraphNode) {
    if (node.column === "agents") {
      if (!node.isHuman) onSelectAgent(node.id);
      else onSelectChannel("general");
      return;
    }
    if (node.column === "board") {
      onSelectChannel(node.channel);
      return;
    }
    onOpenMainCode();
  }

  function handleEdgeClick(edge: GraphEdge) {
    if (edge.category === "prs") {
      onOpenMainCode();
    } else if (edge.category === "board" && edge.channel) {
      onSelectChannel(edge.channel);
    } else if (edge.category === "mentions" && edge.targetId !== "human") {
      onSelectAgent(edge.targetId);
    }
  }

  function handleSvgKeyDown(event: ReactKeyboardEvent<SVGGElement>, action: () => void) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      action();
    } else if (event.key === "Escape") {
      setHovered(null);
    }
  }

  // Compute safe popover coordinates inside the canvas (in percentage)
  const popoverStyle = useMemo((): CSSProperties | undefined => {
    const anchor = hoveredNode
      ? { x: hoveredNode.x, y: hoveredNode.y }
      : hoveredEdge
        ? { x: hoveredEdge.pillX, y: hoveredEdge.pillY }
        : null;
    if (!anchor) return undefined;
    const xPct = (anchor.x / graph.width) * 100;
    const yPct = (anchor.y / graph.height) * 100;
    const placeLeft = xPct > 58;
    const leftPct = placeLeft
      ? Math.max(4, Math.min(54, xPct - 34))
      : Math.max(4, Math.min(60, xPct + 5));
    const topPct = Math.max(8, Math.min(54, yPct - 10));
    return { left: `${leftPct.toFixed(1)}%`, top: `${topPct.toFixed(1)}%` };
  }, [hoveredNode, hoveredEdge, graph.width, graph.height]);

  const filterButtons: { id: InteractionEdgeFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "mentions", label: "@Mentions" },
    { id: "board", label: "Board" },
    { id: "prs", label: "PRs" },
  ];

  const { agentCount, postCount, mentionCount, prEventCount } = graph.summary;
  const summaryText = `${agentCount} ${agentCount === 1 ? "agent" : "agents"} · ${postCount} ${postCount === 1 ? "post" : "posts"} · ${mentionCount} ${mentionCount === 1 ? "@mention" : "@mentions"} · ${prEventCount} ${prEventCount === 1 ? "PR event" : "PR events"}`;

  const zoomPct = `${Math.round(zoom * 100)}%`;
  const hasWorkingAgent = graph.nodes.some((node) => node.column === "agents" && !node.isHuman && node.statusKind === "working");
  const isLiveRunning = snapshot.status === "running" || hasWorkingAgent;

  return (
    <section
      className={`${styles.imapCard}${compact ? ` ${styles.imapCardCompact}` : ""}${collapsed ? ` ${styles.imapCardCollapsed}` : ""}`}
      aria-label="Interaction Map"
      onKeyDown={(event) => {
        if (event.key === "Escape") setHovered(null);
      }}
    >
      <header className={styles.imapHeader}>
        <div className={styles.imapTitleGroup}>
          <button
            type="button"
            className={styles.imapCollapseBtn}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand Interaction Map" : "Collapse Interaction Map"}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {collapsed ? <path d="M4.25 2.5 7.75 6l-3.5 3.5" /> : <path d="M2.5 4.25 6 7.75l3.5-3.5" />}
            </svg>
          </button>
          <h2 className={styles.imapTitle}>Interaction Map</h2>
          <span className={styles.imapSummary}>{summaryText}</span>
        </div>

        <div className={styles.imapControls}>
          <button
            type="button"
            className={`${styles.imapToolBtn}${flowEnabled ? ` ${styles.imapToolBtnActive}` : ""}`}
            aria-pressed={flowEnabled}
            onClick={() => setFlowEnabled((prev) => !prev)}
            title="Toggle animated message and PR flow particles"
          >
            <span aria-hidden="true">✦</span>
            <span>Flow</span>
          </button>

          <button
            type="button"
            className={`${styles.imapToolBtn}${isReplayingActive ? ` ${styles.imapToolBtnReplay}` : ""}`}
            aria-pressed={isReplayingActive}
            disabled={timeline.length === 0}
            onClick={toggleReplay}
            title={isReplayingActive ? "Stop replay and return to live view" : "Replay interactions chronologically"}
          >
            <span aria-hidden="true">{isReplayingActive ? "■" : "▶"}</span>
            <span>{isReplayingActive ? `Stop ${clampedReplayStep}/${timeline.length}` : "Replay"}</span>
          </button>

          <div className={styles.imapFilterGroup} role="group" aria-label="Edge filters">
            {filterButtons.map((item) => (
              <button
                key={item.id}
                type="button"
                className={styles.imapFilterBtn}
                aria-pressed={edgeFilter === item.id}
                onClick={() => setEdgeFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {!collapsed && (
        <>
          <div
            ref={canvasRef}
            className={`${styles.imapCanvas}${dragging ? ` ${styles.imapCanvasDragging}` : ""}`}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={handleCanvasPointerUp}
            onMouseLeave={() => setHovered(null)}
          >
            <div
              className={styles.imapStage}
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            >
              <svg
                className={styles.imapSvg}
                viewBox={`0 0 ${graph.width} ${graph.height}`}
                role="img"
                aria-label="Tripartite agent, board, and repository interaction graph"
              >
                <defs>
                  {(Object.keys(EDGE_COLORS) as EdgeKind[]).map((kind) => (
                    <marker
                      key={kind}
                      id={`${uid}-arrow-${kind}`}
                      viewBox="0 0 10 10"
                      refX="8.2"
                      refY="5"
                      markerWidth="6.5"
                      markerHeight="6.5"
                      orient="auto-start-reverse"
                    >
                      <path d="M 1.2 1.8 L 8.8 5 L 1.2 8.2 z" fill={EDGE_COLORS[kind]} />
                    </marker>
                  ))}
                  <filter id={`${uid}-glow`} x="-60%" y="-60%" width="220%" height="220%">
                    <feGaussianBlur stdDeviation="2.4" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                  <radialGradient id={`${uid}-main-aura`} cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#10B981" stopOpacity="0.24" />
                    <stop offset="68%" stopColor="#10B981" stopOpacity="0.06" />
                    <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id={`${uid}-working-aura`} cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#10B981" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
                  </radialGradient>
                </defs>

                {/* Column Headers */}
                <g className={styles.imapColumnHeaders} aria-hidden="true">
                  <text x={graph.agentsX} y={graph.headerY} textAnchor="middle">AGENTS</text>
                  <text x={graph.boardX} y={graph.headerY} textAnchor="middle">BOARD</text>
                  <text x={graph.repoX} y={graph.headerY} textAnchor="middle">REPOSITORY</text>
                </g>

                {/* Subtle column vertical guide hairlines */}
                <g aria-hidden="true" opacity="0.18">
                  <line x1={graph.agentsX} y1={graph.headerY + 12} x2={graph.agentsX} y2={graph.height - 20} stroke="rgba(255,255,255,0.14)" strokeDasharray="2 6" />
                  <line x1={graph.boardX} y1={graph.headerY + 12} x2={graph.boardX} y2={graph.height - 20} stroke="rgba(255,255,255,0.14)" strokeDasharray="2 6" />
                  <line x1={graph.repoX} y1={graph.headerY + 12} x2={graph.repoX} y2={graph.height - 20} stroke="rgba(255,255,255,0.14)" strokeDasharray="2 6" />
                </g>

                {/* Edges */}
                <g>
                  {visibleEdges.map((edge) => {
                    const color = EDGE_COLORS[edge.kind];
                    const dimmed = activeEdgeIds !== null && !activeEdgeIds.has(edge.id);
                    const emphasized = activeEdgeIds?.has(edge.id) || replayHighlightIds.has(edge.id);
                    const strokeWidth = emphasized ? 2.6 : Math.min(2.4, 1.45 + Math.log2(edge.count + 1) * 0.45);
                    const particleCount = Math.min(3, edge.count >= 4 ? 3 : edge.count >= 2 ? 2 : 1);
                    const particleDur = edge.kind === "mention" ? 2.6 : edge.category === "prs" ? 3.2 : 2.8;
                    const pillLabel = `×${edge.count}`;
                    const pillWidth = Math.max(24, pillLabel.length * 7 + 10);

                    return (
                      <g
                        key={edge.id}
                        className={styles.imapEdgeGroup}
                        data-edge-kind={edge.kind}
                        data-dimmed={dimmed ? "true" : undefined}
                        role="button"
                        tabIndex={0}
                        aria-label={`${EDGE_LABELS[edge.kind]}: ${edge.sourceLabel} to ${edge.targetLabel}, ${edge.count}`}
                        onMouseEnter={() => setHovered({ type: "edge", id: edge.id })}
                        onMouseLeave={() => setHovered((cur) => (cur?.type === "edge" && cur.id === edge.id ? null : cur))}
                        onFocus={() => setHovered({ type: "edge", id: edge.id })}
                        onBlur={() => setHovered((cur) => (cur?.type === "edge" && cur.id === edge.id ? null : cur))}
                        onClick={() => handleEdgeClick(edge)}
                        onKeyDown={(event) => handleSvgKeyDown(event, () => handleEdgeClick(edge))}
                      >
                        {/* Invisible wide hit path */}
                        <path d={edge.path} fill="none" stroke="transparent" strokeWidth={15} />

                        {/* Soft glow under emphasized edge */}
                        {emphasized && (
                          <path
                            d={edge.path}
                            fill="none"
                            stroke={color}
                            strokeWidth={strokeWidth + 4}
                            strokeOpacity={0.22}
                            strokeDasharray={edge.kind === "pr_open" ? "6 4" : undefined}
                          />
                        )}

                        {/* Main curve */}
                        <path
                          d={edge.path}
                          fill="none"
                          stroke={color}
                          strokeWidth={strokeWidth}
                          strokeOpacity={dimmed ? 0.16 : emphasized ? 0.98 : 0.76}
                          strokeDasharray={edge.kind === "pr_open" ? "5 4" : undefined}
                          markerEnd={`url(#${uid}-arrow-${edge.kind})`}
                        />

                        {/* Animated flow particles */}
                        {showParticles && !dimmed && Array.from({ length: particleCount }).map((_, idx) => (
                          <circle
                            key={`${edge.id}-p-${idx}`}
                            r={emphasized ? 3.2 : 2.5}
                            fill={color}
                            filter={`url(#${uid}-glow)`}
                            className={styles.imapParticle}
                          >
                            <animateMotion
                              dur={`${particleDur}s`}
                              begin={`${((particleDur / particleCount) * idx).toFixed(2)}s`}
                              repeatCount="indefinite"
                              path={edge.path}
                            />
                          </circle>
                        ))}

                        {/* Rounded count pill */}
                        <g transform={`translate(${edge.pillX.toFixed(1)}, ${edge.pillY.toFixed(1)})`}>
                          <rect
                            x={-pillWidth / 2}
                            y={-9.5}
                            width={pillWidth}
                            height={19}
                            rx={9.5}
                            fill="#0D0F12"
                            stroke={color}
                            strokeWidth={emphasized ? 1.4 : 1}
                            strokeOpacity={dimmed ? 0.25 : 0.82}
                          />
                          <text
                            x={0}
                            y={0.5}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill={color}
                            fontSize="10"
                            fontWeight="600"
                            className={styles.imapPillText}
                          >
                            {pillLabel}
                          </text>
                        </g>
                      </g>
                    );
                  })}
                </g>

                {/* Nodes */}
                <g>
                  {graph.nodes.map((node) => {
                    const dimmed = activeNodeIds !== null && !activeNodeIds.has(node.id);
                    const isFocused = hovered?.type === "node" && hovered.id === node.id;

                    if (node.column === "agents") {
                      if (node.isHuman) {
                        return (
                          <g
                            key={node.id}
                            transform={`translate(${node.x}, ${node.y})`}
                            className={styles.imapNodeGroup}
                            data-node-id={node.id}
                            data-dimmed={dimmed ? "true" : undefined}
                            role="button"
                            tabIndex={0}
                            aria-label={`Human operator You, ${node.subtitle}`}
                            onMouseEnter={() => setHovered({ type: "node", id: node.id })}
                            onMouseLeave={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                            onFocus={() => setHovered({ type: "node", id: node.id })}
                            onBlur={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                            onClick={() => handleNodeClick(node)}
                            onKeyDown={(event) => handleSvgKeyDown(event, () => handleNodeClick(node))}
                          >
                            <circle
                              r={node.radius + 4}
                              fill="none"
                              stroke="#60A5FA"
                              strokeOpacity={isFocused ? 0.55 : 0.22}
                              strokeWidth={1.2}
                              strokeDasharray="3 3"
                            />
                            <circle
                              r={node.radius}
                              fill="#141C2B"
                              stroke="#60A5FA"
                              strokeWidth={isFocused ? 2.2 : 1.7}
                            />
                            <text
                              x={0}
                              y={0.5}
                              textAnchor="middle"
                              dominantBaseline="central"
                              fill="#DBEAFE"
                              fontSize="10.5"
                              fontWeight="600"
                            >
                              You
                            </text>
                            <text x={0} y={node.radius + 13} textAnchor="middle" className={styles.imapNodeLabel}>
                              You
                            </text>
                            <text x={0} y={node.radius + 25} textAnchor="middle" className={styles.imapNodeSub}>
                              {node.subtitle}
                            </text>
                          </g>
                        );
                      }

                      const selected = selectedAgentId === node.id;
                      const working = node.statusKind === "working";
                      const voiceColor = VOICE_HEX[(node.voiceIndex - 1) % VOICE_HEX.length];
                      const ringStroke =
                        working ? "#10B981"
                          : node.statusKind === "failed" ? "#EF4444"
                            : node.statusKind === "blocked" ? "#F59E0B"
                              : selected ? "#60A5FA"
                                : "rgba(255,255,255,0.24)";

                      return (
                        <g
                          key={node.id}
                          transform={`translate(${node.x}, ${node.y})`}
                          className={styles.imapNodeGroup}
                          data-node-id={node.id}
                          data-agent-status={node.statusKind}
                          data-dimmed={dimmed ? "true" : undefined}
                          role="button"
                          tabIndex={0}
                          aria-label={`${node.name}, ${node.statusLabel}, ${node.subtitle}`}
                          onMouseEnter={() => setHovered({ type: "node", id: node.id })}
                          onMouseLeave={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                          onFocus={() => setHovered({ type: "node", id: node.id })}
                          onBlur={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                          onClick={() => handleNodeClick(node)}
                          onKeyDown={(event) => handleSvgKeyDown(event, () => handleNodeClick(node))}
                        >
                          {working && (
                            <>
                              <circle r={node.radius + 13} fill={`url(#${uid}-working-aura)`} />
                              <circle
                                r={node.radius + 6}
                                fill="none"
                                stroke="#10B981"
                                strokeWidth={1.35}
                                strokeDasharray="4 4"
                                strokeOpacity={0.78}
                                className={styles.imapHaloSpin}
                              />
                            </>
                          )}
                          {(isFocused || selected) && !working && (
                            <circle
                              r={node.radius + 5}
                              fill="none"
                              stroke={selected ? "#60A5FA" : "rgba(255,255,255,0.35)"}
                              strokeWidth={1.25}
                            />
                          )}
                          <circle
                            r={node.radius}
                            fill="#14171C"
                            stroke={ringStroke}
                            strokeWidth={working || selected || isFocused ? 2.2 : 1.5}
                          />
                          {/* Inner voice accent ring */}
                          <circle
                            r={node.radius - 3.5}
                            fill="none"
                            stroke={voiceColor}
                            strokeOpacity={0.45}
                            strokeWidth={1.1}
                          />
                          <text
                            x={0}
                            y={0.5}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#EDEDF0"
                            fontSize="11"
                            fontWeight="600"
                          >
                            {node.initials}
                          </text>
                          {working && (
                            <circle
                              cx={node.radius * 0.72}
                              cy={-node.radius * 0.72}
                              r={4}
                              fill="#10B981"
                              stroke="#0D0F12"
                              strokeWidth={1.6}
                            />
                          )}
                          <text x={0} y={node.radius + 14} textAnchor="middle" className={styles.imapNodeLabel}>
                            {truncate(node.name, 20)}
                          </text>
                          <text x={0} y={node.radius + 26} textAnchor="middle" className={styles.imapNodeSub}>
                            {node.subtitle}
                          </text>
                        </g>
                      );
                    }

                    if (node.column === "board") {
                      const activeChannel = activeChannelFilter === node.channel;
                      const strokeColor = activeChannel ? "#60A5FA" : node.postCount > 0 ? "#3B82F6" : "rgba(255,255,255,0.22)";
                      return (
                        <g
                          key={node.id}
                          transform={`translate(${node.x}, ${node.y})`}
                          className={styles.imapNodeGroup}
                          data-node-id={node.id}
                          data-channel={node.channel}
                          data-active-channel={activeChannel ? "true" : undefined}
                          data-dimmed={dimmed ? "true" : undefined}
                          role="button"
                          tabIndex={0}
                          aria-label={`${node.name} board channel, ${node.subtitle}`}
                          onMouseEnter={() => setHovered({ type: "node", id: node.id })}
                          onMouseLeave={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                          onFocus={() => setHovered({ type: "node", id: node.id })}
                          onBlur={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                          onClick={() => handleNodeClick(node)}
                          onKeyDown={(event) => handleSvgKeyDown(event, () => handleNodeClick(node))}
                        >
                          {(activeChannel || isFocused) && (
                            <circle
                              r={node.radius + 6}
                              fill="none"
                              stroke="#3B82F6"
                              strokeOpacity={activeChannel ? 0.65 : 0.4}
                              strokeWidth={1.3}
                              strokeDasharray={activeChannel ? undefined : "3 3"}
                            />
                          )}
                          <circle
                            r={node.radius}
                            fill={activeChannel ? "#132036" : "#14171C"}
                            stroke={strokeColor}
                            strokeWidth={activeChannel || isFocused ? 2.2 : 1.7}
                          />
                          <text
                            x={0}
                            y={0.5}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill={node.postCount > 0 || activeChannel ? "#93C5FD" : "#9DA4B0"}
                            fontSize="15"
                            fontWeight="600"
                          >
                            #
                          </text>
                          <text x={0} y={node.radius + 15} textAnchor="middle" className={styles.imapNodeLabel}>
                            {node.name}
                          </text>
                          <text x={0} y={node.radius + 27} textAnchor="middle" className={styles.imapNodeSub}>
                            {node.subtitle}
                          </text>
                        </g>
                      );
                    }

                    // Repository main node
                    return (
                      <g
                        key={node.id}
                        transform={`translate(${node.x}, ${node.y})`}
                        className={styles.imapNodeGroup}
                        data-node-id={node.id}
                        data-dimmed={dimmed ? "true" : undefined}
                        role="button"
                        tabIndex={0}
                        aria-label={`main branch repository, ${node.subtitle}`}
                        onMouseEnter={() => setHovered({ type: "node", id: node.id })}
                        onMouseLeave={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                        onFocus={() => setHovered({ type: "node", id: node.id })}
                        onBlur={() => setHovered((cur) => (cur?.type === "node" && cur.id === node.id ? null : cur))}
                        onClick={() => handleNodeClick(node)}
                        onKeyDown={(event) => handleSvgKeyDown(event, () => handleNodeClick(node))}
                      >
                        <circle r={node.radius + 18} fill={`url(#${uid}-main-aura)`} />
                        <circle
                          r={node.radius + 7}
                          fill="none"
                          stroke="#10B981"
                          strokeWidth={1.4}
                          strokeDasharray="4 4"
                          strokeOpacity={isFocused ? 0.95 : 0.65}
                          className={styles.imapHaloSpinSlow}
                        />
                        <circle
                          r={node.radius}
                          fill="#0E1916"
                          stroke="#10B981"
                          strokeWidth={isFocused ? 2.6 : 2.1}
                        />
                        {/* Crisp git-merge icon */}
                        <g
                          transform="translate(-10, -10)"
                          fill="none"
                          stroke="#10B981"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <circle cx="5" cy="4.5" r="2.2" />
                          <circle cx="5" cy="15.5" r="2.2" />
                          <circle cx="15" cy="15.5" r="2.2" />
                          <path d="M5 6.7v6.6M5 6.7c0 3.7 2.5 5.4 7.8 7.6" />
                        </g>
                        <text x={0} y={node.radius + 17} textAnchor="middle" className={`${styles.imapNodeLabel} ${styles.imapMainLabel}`}>
                          main
                        </text>
                        <text x={0} y={node.radius + 30} textAnchor="middle" className={styles.imapNodeSub}>
                          {node.subtitle}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>

            {/* Interactive Hover / Focus Popover */}
            {(hoveredNode || hoveredEdge) && popoverStyle && (
              <div className={styles.imapPopover} style={popoverStyle} role="tooltip">
                {hoveredNode && hoveredNode.column === "repository" && (
                  <>
                    <div className={styles.imapPopHead}>
                      <strong>main branch</strong>
                      <span className={styles.imapPopBadge} data-tone="pr_merged">
                        {hoveredNode.mergedCount} merged
                      </span>
                    </div>
                    <p className={styles.imapPopMeta}>
                      {hoveredNode.openCount} open · {hoveredNode.refusedCount} refused · {hoveredNode.prEventCount}{" "}
                      {hoveredNode.prEventCount === 1 ? "PR event" : "PR events"}
                    </p>
                    {hoveredNode.recentPrEvents.length > 0 ? (
                      <ul className={styles.imapPopList}>
                        {hoveredNode.recentPrEvents.map((item) => (
                          <li key={item.id}>
                            <span className={styles.imapPopDot} data-tone={item.tone} aria-hidden="true" />
                            <strong>{item.label}</strong>
                            <span>{item.detail}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className={styles.imapPopEmpty}>No pull request activity yet.</p>
                    )}
                    <p className={styles.imapPopHint}>Click to open Code on main</p>
                  </>
                )}

                {hoveredNode && hoveredNode.column === "board" && (
                  <>
                    <div className={styles.imapPopHead}>
                      <strong>{hoveredNode.name}</strong>
                      <span className={styles.imapPopBadge} data-tone="board">
                        {hoveredNode.subtitle}
                      </span>
                    </div>
                    {hoveredNode.recentPosts.length > 0 ? (
                      <ul className={styles.imapPopList}>
                        {hoveredNode.recentPosts.map((item) => (
                          <li key={item.id}>
                            <span className={styles.imapPopDot} data-tone={item.tone} aria-hidden="true" />
                            <strong>{item.label}</strong>
                            <span>{item.detail}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className={styles.imapPopEmpty}>No messages in {hoveredNode.name} yet.</p>
                    )}
                    <p className={styles.imapPopHint}>Click to filter Board to {hoveredNode.name}</p>
                  </>
                )}

                {hoveredNode && hoveredNode.column === "agents" && hoveredNode.isHuman && (
                  <>
                    <div className={styles.imapPopHead}>
                      <strong>You</strong>
                      <span className={styles.imapPopBadge} data-tone="board">Human</span>
                    </div>
                    <p className={styles.imapPopMeta}>
                      {hoveredNode.postCount} {hoveredNode.postCount === 1 ? "post" : "posts"} · {hoveredNode.mentionCount} directed{" "}
                      {hoveredNode.mentionCount === 1 ? "@mention" : "@mentions"}
                    </p>
                    {hoveredNode.recentPosts.length > 0 && (
                      <ul className={styles.imapPopList}>
                        {hoveredNode.recentPosts.map((item) => (
                          <li key={item.id}>
                            <span className={styles.imapPopDot} data-tone="board" aria-hidden="true" />
                            <strong>{item.label}</strong>
                            <span>{item.detail}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className={styles.imapPopHint}>Click to filter Board to #general</p>
                  </>
                )}

                {hoveredNode && hoveredNode.column === "agents" && !hoveredNode.isHuman && (
                  <>
                    <div className={styles.imapPopHead}>
                      <div>
                        <strong>{hoveredNode.name}</strong>
                        {hoveredNode.role !== hoveredNode.name && (
                          <span className={styles.imapPopRole}>{hoveredNode.role}</span>
                        )}
                      </div>
                      <span className={styles.imapPopStatus} data-status={hoveredNode.statusKind}>
                        {hoveredNode.statusLabel}
                      </span>
                    </div>
                    {hoveredNode.ownershipLane && (
                      <p className={styles.imapPopLane}>{hoveredNode.ownershipLane}</p>
                    )}
                    <div className={styles.imapPopStats}>
                      <div>
                        <small>Todos</small>
                        <strong>{hoveredNode.todosTotal > 0 ? `${hoveredNode.todosDone}/${hoveredNode.todosTotal}` : "0/0"}</strong>
                      </div>
                      <div>
                        <small>@Mentions</small>
                        <strong>{hoveredNode.mentionsSent + hoveredNode.mentionsReceived}</strong>
                      </div>
                      <div>
                        <small>PRs merged</small>
                        <strong>{hoveredNode.prsMerged}</strong>
                      </div>
                    </div>
                    <p className={styles.imapPopHint}>Click to open Agent Trace Inspector</p>
                  </>
                )}

                {hoveredEdge && (
                  <>
                    <div className={styles.imapPopHead}>
                      <strong>
                        {hoveredEdge.sourceLabel} → {hoveredEdge.targetLabel}
                      </strong>
                      <span className={styles.imapPopBadge} data-tone={hoveredEdge.kind}>
                        {EDGE_LABELS[hoveredEdge.kind]} ×{hoveredEdge.count}
                      </span>
                    </div>
                    {hoveredEdge.items.length > 0 && (
                      <ul className={styles.imapPopList}>
                        {hoveredEdge.items.map((item) => (
                          <li key={item.id}>
                            <span className={styles.imapPopDot} data-tone={hoveredEdge.kind} aria-hidden="true" />
                            <strong>{item.label}</strong>
                            <span>{item.detail}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className={styles.imapPopHint}>
                      {hoveredEdge.category === "prs"
                        ? "Click to open Code on main"
                        : hoveredEdge.category === "board"
                          ? `Click to filter Board to ${hoveredEdge.targetLabel}`
                          : `Click to inspect ${hoveredEdge.targetLabel}`}
                    </p>
                  </>
                )}
              </div>
            )}

            {/* Live Event Ticker (bottom-left) */}
            <div className={styles.imapTicker} role="status" aria-live="polite">
              <span
                className={styles.imapTickerBadge}
                data-mode={isReplayingActive ? "replay" : isLiveRunning ? "live" : "idle"}
              >
                <span className={styles.imapTickerDot} aria-hidden="true" />
                {isReplayingActive ? `Replay ${clampedReplayStep}/${timeline.length}` : "Live"}
              </span>
              <span className={styles.imapTickerText}>
                {tickerEvent ? tickerEvent.summary : "Waiting for agent messages and PR activity…"}
              </span>
              {isReplayingActive && timeline.length > 0 && (
                <span className={styles.imapTickerProgress} aria-hidden="true">
                  <span style={{ width: `${Math.round((clampedReplayStep / timeline.length) * 100)}%` }} />
                </span>
              )}
            </div>

            {/* Viewport Controls (bottom-right) */}
            <div className={styles.imapZoomBar} role="group" aria-label="Interaction Map viewport controls">
              <button type="button" aria-label="Zoom out" onClick={() => stepZoom(-0.15)} disabled={zoom <= 0.6}>
                −
              </button>
              <span className={styles.imapZoomReadout} aria-label="Zoom level">
                {zoomPct}
              </span>
              <button type="button" aria-label="Zoom in" onClick={() => stepZoom(0.15)} disabled={zoom >= 1.8}>
                +
              </button>
              <button
                type="button"
                className={styles.imapResetBtn}
                onClick={resetLayout}
                disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
              >
                Reset layout
              </button>
            </div>
          </div>

          {/* Footer Legend Bar */}
          <footer className={styles.imapLegend} aria-label="Interaction Map legend">
            <div className={styles.imapLegendItems}>
              <span className={styles.imapLegendItem}>
                <span className={styles.imapSwatch} data-tone="mention" aria-hidden="true" />
                @Mention / reply
              </span>
              <span className={styles.imapLegendItem}>
                <span className={styles.imapSwatch} data-tone="board" aria-hidden="true" />
                Board post
              </span>
              <span className={styles.imapLegendItem}>
                <span className={styles.imapSwatch} data-tone="pr_merged" aria-hidden="true" />
                PR merged
              </span>
              <span className={styles.imapLegendItem}>
                <span className={styles.imapSwatch} data-tone="pr_open" aria-hidden="true" />
                PR open
              </span>
              <span className={styles.imapLegendItem}>
                <span className={styles.imapSwatch} data-tone="pr_refused" aria-hidden="true" />
                PR refused
              </span>
            </div>
            <span className={styles.imapLegendHint}>Click any node or link to inspect interactions.</span>
          </footer>
        </>
      )}
    </section>
  );
}
