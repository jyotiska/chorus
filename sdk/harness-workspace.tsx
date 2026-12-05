"use client";

// Shared product UI. Source: chorus/sdk; generated into both applications.
import { Children, createContext, useContext, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import type { CSSProperties, ReactNode, RefObject } from "react";
import type { Heading, List, ListItem, PhrasingContent, Root, RootContent } from "mdast";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { HarnessClient, HarnessError } from "./harness-client";
import type { BoardChannel, ExperimentTasks, HarnessAction, HarnessCatalog, HarnessSnapshot, HarnessRecord, HarnessUsage, Persona, RepositoryCommitDiff, RepositoryFile, RepositoryTree, Usage } from "./harness-client";
import { ChorusClient } from "./client";
import type { Snapshot as LegacySnapshot } from "./client";
import { FileTypeBadge, RepositoryFileViewer, useHighlightedCodeLines } from "./repository-viewer";
export { CouncilInteractionMap, type CouncilInteractionMapProps, type InteractionEdgeFilter } from "./interaction-map";
import styles from "./harness-workspace.module.css";

const client = new HarnessClient();
const legacyClient = new ChorusClient();
const storageKey = "chorus.harness.session";
const labels: Record<string, string> = { queued: "Ready", running: "Working", waiting_model: "Waiting for model", waiting_lock: "Waiting for canvas", paused: "Paused", idle: "Idle", finished: "Finished", capped: "Turn cap reached", failed: "Failed" };

export function isCouncilSession(snapshot: Pick<HarnessSnapshot, "engineVersion" | "experiment">): boolean {
  if (snapshot.experiment?.deepswe) return false;
  return snapshot.experiment?.rubric === "council-v1" || snapshot.engineVersion.startsWith("council-");
}
const money = (value: number) => `$${value.toFixed(6)}`;
const unknownValue = <span className="chorus-unknown" title="Unknown: the provider did not report this value">—<span className={styles.srOnly}> Unknown</span></span>;
const number = (value: number) => value.toLocaleString();
const relativeTime = new Intl.RelativeTimeFormat("en", { numeric: "always" });
const timeListeners = new Set<() => void>();
let timeNow = Date.now();
let timeTimer: ReturnType<typeof setInterval> | undefined;

type SelectOption = { value: string; label: string; group?: string };
export type HarnessSelectProps = {
  label: string;
  value: string | null;
  options: SelectOption[];
  onValueChange: (value: string) => void;
  placeholder?: string;
  container?: RefObject<HTMLElement | null>;
};

// Hosts supply their own select without coupling this shared workspace to a UI kit.
export const HarnessSelectContext = createContext<((props: HarnessSelectProps) => ReactNode) | null>(null);

function WorkspaceSelect(props: HarnessSelectProps) {
  const renderSelect = useContext(HarnessSelectContext);
  if (renderSelect) return renderSelect(props);
  const groups = new Set(props.options.map((option) => option.group));
  return (
    <select aria-label={props.label} value={props.value ?? ""} onChange={(event) => props.onValueChange(event.target.value)}>
      {props.placeholder && <option value="" disabled>{props.placeholder}</option>}
      {[...groups].map((group) => {
        const options = props.options.filter((item) => item.group === group)
          .map(({ value, label }) => <option key={value} value={value}>{label}</option>);
        return group ? <optgroup key={group} label={group}>{options}</optgroup> : options;
      })}
    </select>
  );
}

function subscribeTime(listener: () => void) {
  timeListeners.add(listener);
  if (!timeTimer) {
    timeNow = Date.now();
    timeTimer = setInterval(() => {
      timeNow = Date.now();
      timeListeners.forEach((notify) => notify());
    }, 15000);
  }
  return () => {
    timeListeners.delete(listener);
    if (!timeListeners.size) {
      clearInterval(timeTimer);
      timeTimer = undefined;
    }
  };
}

function relativeLabel(seconds: number) {
  const age = Math.abs(seconds);
  if (age < 60) return "Just now";
  if (age >= 31536000) return relativeTime.format(Math.trunc(seconds / 31536000), "year");
  if (age >= 2592000) return relativeTime.format(Math.trunc(seconds / 2592000), "month");
  if (age >= 86400) return relativeTime.format(Math.trunc(seconds / 86400), "day");
  if (age >= 3600) return relativeTime.format(Math.trunc(seconds / 3600), "hour");
  return relativeTime.format(Math.trunc(seconds / 60), "minute");
}

export function Timestamp({ value, format = "seconds" }: { value: string; format?: "seconds" | "short" | "full" | "relative" }) {
  const now = useSyncExternalStore(subscribeTime, () => timeNow, () => null);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <>{value}</>;
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
  if (format === "seconds" || format === "relative") options.second = "2-digit";
  const exact = date.toLocaleString(undefined, format === "full" ? undefined : options);
  const relative = now === null ? null : relativeLabel((date.getTime() - now) / 1000);
  if (format === "relative") return <time dateTime={value} title={exact}>{relative ?? exact}</time>;
  return <time dateTime={value}>{exact}{relative && <> <span>({relative})</span></>}</time>;
}
const text = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value) ?? "";
const readableEvaluationText = (value: string) => value.replace(/\b(?:board|change|summary|call):[a-f0-9]{16,}\b/gi, "").replace(/\(\s*(?:[,;]\s*)*\)/g, "").replace(/\[\s*\]/g, "").replace(/\b(?:evidence|sources?)\s*:\s*(?=$|[).,;])/gi, "").replace(/[ \t]{2,}/g, " ").replace(/\s+([,.;])/g, "$1").replace(/\s+([)\]])/g, "$1").trim();
const asset = (id: string, kind = "portrait") => `${client.base}/assets/${encodeURIComponent(id)}/${kind}.svg${kind === "portrait" ? "?v=mono-transparent-1" : ""}`;

const experimentPortraits: Partial<Record<string, { id: string; background: string }>> = {
  "frontend-engineer": { id: "parker", background: "#bed1e4" },
  "backend-engineer": { id: "rowan", background: "#b8d5cc" },
  "fullstack-engineer": { id: "avery", background: "#dfc0b4" },
  "technical-architect": { id: "casey", background: "#c9bfdf" },
  "product-manager": { id: "marlowe", background: "#e0cca2" },
  "project-manager": { id: "mika", background: "#c4d3ad" },
  designer: { id: "scout", background: "#e1c0d0" },
  "qa-engineer": { id: "finley", background: "#b7c6e6" },
  "platform-engineer": { id: "morgan", background: "#c5ced1" },
  "general-agent": { id: "oakley", background: "#ddc7b2" },
};

type SpecSection = "document" | "tasks" | "history";
type Worker = HarnessSnapshot["workers"][number];
type TaskGap = Worker["remainingTasks"][number];
type SpecMarkdown = { section: SpecSection; agents: Persona[]; owner?: string; workers?: Worker[] };
const specParser = unified().use(remarkParse).use(remarkGfm).freeze();

function checklistItems(list: List): ListItem[] {
  return list.children.flatMap((item) => [item, ...item.children.flatMap((child) => child.type === "list" ? checklistItems(child) : [])]);
}

function specParagraph(value: string): RootContent {
  return { type: "paragraph", children: [{ type: "text", value }] };
}

function specHeading(node: RootContent, depth: number) {
  return node.type === "heading" && node.depth === depth && node.children.length === 1 && node.children[0].type === "text"
    ? node.children[0].value : undefined;
}

function specTaskGroups(checklist: RootContent[], agents: Persona[]) {
  const owners = new Map(agents.map((agent) => [`${agent.name} (${agent.id})`, agent]));
  const groups = new Map<Heading, { agent: Persona; items: ListItem[] }>();
  let items: ListItem[] | undefined;
  for (const node of checklist) {
    if (node.type === "heading" && node.depth === 3) {
      const agent = owners.get(specHeading(node, 3) ?? "");
      items = agent ? [] : undefined;
      if (agent && items) groups.set(node, { agent, items });
    } else if (node.type === "list" && items) {
      items.push(...checklistItems(node).filter((item) => typeof item.checked === "boolean"));
    }
  }
  return groups;
}

function markTaskStatuses(items: ListItem[], markdown: string, gaps: TaskGap[]) {
  const reasons = new Map(gaps.map(({ task, reason }) => [task, reason]));
  for (const item of items) {
    if (typeof item.checked !== "boolean") continue;
    const position = item.children[0]?.position;
    const source = position && markdown.slice(position.start.offset, position.end.offset)
      .replace(/^\[[ xX]\]\s+/, "").trim().replace(/\s+/g, " ");
    const reason = !item.checked && (reasons.get(source ?? "") ?? reasons.get(taskLabel(item).trim().replace(/\s+/g, " ")));
    item.data = { ...item.data, hProperties: {
      "data-task-status": item.checked ? "Checked off" : reason ? "Left open" : "Open",
      ...(reason && { "data-task-reason": reason }),
    } };
  }
}

function remarkAgentTasks(gaps: TaskGap[]) {
  return (tree: Root, file: { value: unknown }) => {
    markTaskStatuses(tree.children.flatMap((node) => node.type === "list" ? checklistItems(node) : []), String(file.value), gaps);
  };
}

function remarkSpec({ section, agents, owner, workers }: SpecMarkdown) {
  return (tree: Root, file: { value: unknown }) => {
    const product = tree.children.findIndex((node) => specHeading(node, 2) === "Product specification");
    const tasks = tree.children.findIndex((node) => specHeading(node, 2) === "Task Distribution");
    const history = tree.children.findIndex((node) => specHeading(node, 2) === "Change log");
    const definitions = tree.children.filter((node) => node.type === "definition");
    const show = (nodes: RootContent[]) => {
      tree.children = [...nodes.filter((node) => node.type !== "definition"), ...definitions];
    };
    if (section === "document") {
      if (product >= 0 && tasks > product) {
        const document = tree.children.slice(product, tasks);
        if (document.length === 1) document.push(specParagraph("No product requirements yet."));
        show(document);
      }
      return;
    }
    if (section === "history") {
      show(history >= 0 ? tree.children.slice(history) : []);
      return;
    }
    if (tasks < 0) {
      show([specParagraph("No task checklist in this revision.")]);
      return;
    }
    const checklist = tree.children.slice(tasks, history > tasks ? history : undefined);
    const groups = specTaskGroups(checklist, agents);
    const selected: RootContent[] = [checklist[0]];
    let include = !owner;
    for (const node of checklist.slice(1)) {
      if (node.type === "heading" && node.depth === 3) {
        const group = groups.get(node);
        include = !owner || group?.agent.id === owner;
        if (group && include) {
          const { agent, items } = group;
          const worker = workers?.find(({ agentId }) => agentId === agent.id);
          markTaskStatuses(items, String(file.value), worker?.state === "finished" ? worker.remainingTasks : []);
          node.children = [{ type: "text", value: agent.name }];
          node.data = { ...node.data, hProperties: { "data-owner": agent.id, "data-task-total": items.length,
            "data-task-done": items.filter((item) => item.checked).length } };
        }
      }
      if (include) selected.push(node);
    }
    if (selected.length === 1) selected.push(specParagraph("No task checklist in this revision."));
    show(selected);
  };
}

function Markdown({ children, spec, taskGaps }: { children: string; spec?: SpecMarkdown; taskGaps?: TaskGap[] }) {
  const taskView = spec?.section === "tasks" || taskGaps !== undefined;
  return <div className={`${styles.markdown}${spec || taskView ? ` ${styles.specDocument}` : ""}`}><ReactMarkdown
    remarkPlugins={spec ? [remarkGfm, [remarkSpec, spec]] : taskGaps ? [remarkGfm, [remarkAgentTasks, taskGaps]] : [remarkGfm]}
    skipHtml components={{
    img: ({ alt }) => <span>{alt || "Image omitted"}</span>,
    pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
    ...(taskView && {
      input: () => null,
      li: ({ children, className, node }) => {
        const status = node?.properties["data-task-status"];
        const reason = node?.properties["data-task-reason"];
        return typeof status !== "string" ? <li className={className}>{children}</li> :
          <li className={styles.taskStatusRow}>
            <span className={styles.taskStatus} data-checked={status === "Checked off"}>{status}</span>
            <div>{children}{typeof reason === "string" && <p className={styles.taskGapReason}>{reason}</p>}</div>
          </li>;
      },
    }),
    ...(spec && {
      h1: ({ children }) => children === "SPEC.md" ? null : <h1>{children}</h1>,
      h3: ({ children, node }) => {
        const agent = spec.agents.find(({ id }) => id === node?.properties["data-owner"]);
        const total = Number(node?.properties["data-task-total"]);
        return agent ? <h3 className={styles.specOwner}>
          <span aria-hidden="true"><AgentAvatar agent={agent} agents={spec.agents} size={18} /></span><span>{children}</span>
          <small>{total ? `${node?.properties["data-task-done"]} of ${total} checked off` : "No tasks"}</small>
        </h3> : <h3>{children}</h3>;
      },
      p: ({ children }) => {
        const items = Children.toArray(children);
        const tail = items.at(-1);
        const timestamp = typeof tail === "string" ? tail.match(/^\s*·\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s*$/)?.[1] : undefined;
        return timestamp ? <p>{items.slice(0, -1)} · <Timestamp value={timestamp} /></p> : <p>{children}</p>;
      },
    }),
  }}>{children}</ReactMarkdown></div>;
}

type PortraitRenderer = (agent: Persona, className: string) => ReactNode;
const PortraitContext = createContext<PortraitRenderer | undefined>(undefined);

/** "initials" draws the design system's voice-coloured initials; "portrait" keeps the packaged artwork. */
export type AvatarStyle = "portrait" | "initials";
const AvatarStyleContext = createContext<AvatarStyle>("portrait");

function voiceOf(agents: Persona[], id: string) {
  const index = agents.findIndex((agent) => agent.id === id);
  return index < 0 ? undefined : (index % 8) + 1;
}

function agentInitials(name: string) {
  const parts = name.replace(/[^\p{L}\p{N} -]/gu, "").split(/[\s-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

/** An agent's mark in lists and posts: refined ringed initials badge, or its portrait in other hosts. */
export function AgentAvatar({ agent, agents, size = 24, working = false }: { agent: Persona; agents: Persona[]; size?: number; working?: boolean }) {
  const style = useContext(AvatarStyleContext);
  if (style === "portrait") return <Portrait agent={agent} />;
  const voice = voiceOf(agents, agent.id);
  const avatarStyle = {
    width: size,
    height: size,
    fontSize: Math.max(9, Math.round(size * 0.38)),
    ...(voice ? { "--avatar-ring": `var(--voice-${voice})` } : {}),
  } as CSSProperties;
  return <span className={styles.avatar} data-working={working ? "true" : undefined} aria-hidden="true" style={avatarStyle}>{agentInitials(agent.name)}</span>;
}

export function Portrait({ agent }: { agent: Persona }) {
  const renderPortrait = useContext(PortraitContext);
  const portrait = experimentPortraits[agent.id];
  const artworkId = "avatarId" in agent ? agent.avatarId : portrait?.id;
  if (renderPortrait && !artworkId) return renderPortrait(agent, styles.portrait);
  if (!artworkId && !agent.avatarBrief) {
    const initials = agent.name.split(/[\s-]+/).map((word) => word[0]).join("").toUpperCase();
    return <svg className={styles.portrait} viewBox="0 0 40 50" aria-hidden="true"><rect width="40" height="50" rx="6" fill="#d3ddd6" /><text x="20" y="26" textAnchor="middle" dominantBaseline="middle" fill="#24332b" fontSize="12" fontWeight="600">{initials}</text></svg>;
  }
  // Artwork is local, same-origin, packaged with Chorus, and already optimized SVG.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={styles.portrait} src={asset(artworkId ?? agent.id)} alt={`${agent.name} portrait`} width={48} height={60} style={portrait && { backgroundColor: portrait.background }} />;
}

function Profile({ agent, showHeader = true }: { agent: Persona; showHeader?: boolean }) {
  return <div className={styles.profile}>
    {showHeader && <header className={styles.profileHeader}>
      <span aria-hidden="true"><Portrait agent={agent} /></span><h2>{agent.name}</h2>
    </header>}
    {agent.id === "general-agent" ? <p>No predefined persona</p> : <>
      {showHeader && agent.role !== agent.name && <p className={styles.profileRole}>{agent.role}</p>}
      {agent.personality && <p>{agent.introduction}</p>}
      <dl>
        {agent.personality ? <><dt>Personality</dt><dd>{agent.personality}</dd></> : <><dt>Background</dt><dd>{agent.introduction}</dd></>}
        <dt>Traits</dt><dd>{agent.traits.join(" · ")}</dd>
        <dt>Strengths</dt><dd>{agent.strengths}</dd>
        <dt>Weaknesses</dt><dd>{agent.weaknesses}</dd>
        {"ownershipLane" in agent && agent.ownershipLane && <><dt>Ownership lane</dt><dd>{agent.ownershipLane}</dd></>}
        {"initialTodos" in agent && agent.initialTodos && agent.initialTodos.length > 0 && (
          <>
            <dt>Starter todos</dt>
            <dd>
              <ul>{agent.initialTodos.map((item, idx) => <li key={idx}>{item}</li>)}</ul>
            </dd>
          </>
        )}
        {"systemPrompt" in agent && <><dt>System prompt</dt><dd>{agent.systemPrompt}</dd></>}
      </dl>
    </>}
  </div>;
}

export function ProfileDialog({ agent, close }: { agent: Persona; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className={`${styles.dialog} ${styles.profileDialog}`} onClose={close} aria-label={`${agent.name} profile`}><button className={styles.close} onClick={() => dialog.current?.close()}>Close profile</button><Profile agent={agent} /></dialog>;
}

export function Metrics({ usage, compact = false }: { usage: Usage; compact?: boolean }) {
  const tokens = (count: number, unknown: number) => {
    if (!unknown) return number(count);
    return unknown === usage.callCount ? unknownValue : `${number(count)} (partial)`;
  };
  return <dl className={compact ? styles.compactMetrics : styles.metrics}>
    <div><dt>Input tokens</dt><dd>{tokens(usage.inputTokens, usage.unknownInputCalls)}</dd></div>
    <div><dt>Output tokens</dt><dd>{tokens(usage.outputTokens, usage.unknownOutputCalls)}</dd></div>
    <div><dt title="Included in input tokens">Cached tokens</dt><dd>{tokens(usage.cachedTokens, usage.unknownCacheCalls)}</dd></div>
    <div><dt>Cache utilization</dt><dd>{usage.cacheUtilizationPercent === null ? "Unavailable" : `${usage.cacheUtilizationPercent.toFixed(1)}%`}</dd></div>
    <div><dt>Cache used</dt><dd>{usage.cacheUsed === null ? unknownValue : usage.cacheUsed ? "Yes" : "No"}</dd></div>
    <div><dt>Calls</dt><dd>{usage.callCount}</dd></div>
    <div><dt>Total call time</dt><dd>{(usage.totalLatencyMs / 1000).toFixed(1)} s</dd></div>
    <div><dt>Mean / p95 latency</dt><dd>{(usage.meanLatencyMs / 1000).toFixed(2)} / {(usage.p95LatencyMs / 1000).toFixed(2)} s</dd></div>
    <div><dt>Reported cost</dt><dd>{money(usage.reportedCostUSD)}</dd></div>
    <div><dt>Calls with unknown cost</dt><dd>{usage.unknownCostCalls}</dd></div>
    <div><dt>Estimated cost</dt><dd title="Estimated from the saved rate snapshot">≈ {money(usage.estimatedCostUSD)}</dd></div>
    <div><dt>Cache coverage</dt><dd>{usage.cacheCoveredCalls}/{usage.callCount} calls</dd></div>
  </dl>;
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 });

function usageCost(usage: Usage): ReactNode {
  const { reportedCostUSD, estimatedCostUSD, unknownCostCalls, callCount } = usage;
  if (unknownCostCalls > 0 && unknownCostCalls === callCount) return unknownValue;
  const amounts: string[] = [];
  if (reportedCostUSD || !estimatedCostUSD) amounts.push(usd.format(reportedCostUSD));
  if (estimatedCostUSD) amounts.push(`≈ ${usd.format(estimatedCostUSD)}`);
  return <span title={estimatedCostUSD ? "≈ marks an estimate from the saved rate snapshot" : undefined}>
    {amounts.join(" + ") + (unknownCostCalls ? " (partial)" : "")}
  </span>;
}

function UsageOverview({ usage, wallTimeMs }: { usage: Usage; wallTimeMs?: number }) {
  return <dl className={styles.usageOverview}>
    <div><dt>{wallTimeMs === undefined ? "Cost" : "Session cost"}</dt><dd>{usageCost(usage)}</dd></div>
    {wallTimeMs !== undefined && <div><dt>Wall time</dt><dd>{(wallTimeMs / 1000).toFixed(1)} s</dd></div>}
    <div><dt>Model calls</dt><dd>{number(usage.callCount)}</dd></div>
  </dl>;
}

function UsageDetails({ usage, scope }: { usage: Usage; scope: string }) {
  return <details className={styles.usageDetails}>
    <summary aria-label={`Tokens, cache, latency and cost for ${scope.toLowerCase()}`}>Tokens, cache, latency and cost</summary>
    <Metrics usage={usage} compact />
  </details>;
}

export function SessionUsageView({ usage, error, retry }: { usage: HarnessUsage | null; error: string; retry: () => void }) {
  const headingId = useId();
  const sections: [string, Usage][] = usage ? [["Participants", usage.participants], ["Final judge", usage.judge]] : [];
  if (usage && "teamGeneration" in usage) sections.unshift(["Team generation", usage.teamGeneration]);
  return <div className={styles.usageView}>
    {error && <div className={styles.viewError}><RecordError message={`${usage ? "Could not refresh usage" : "Could not load usage"}. ${error}`} />
      <button type="button" onClick={retry}>Retry usage</button>
    </div>}
    {usage ? <>
      <section aria-labelledby={headingId}>
        <h3 id={headingId}>Whole session</h3>
        <UsageOverview usage={usage.total} wallTimeMs={usage.wallTimeMs} />
        <Metrics usage={usage.total} compact />
      </section>
      {sections.map(([label, totals]) => (
        <section key={label} aria-label={label}>
          <h3>{label}</h3>
          <UsageOverview usage={totals} />
          <Metrics usage={totals} compact />
        </section>
      ))}
    </> : !error && <p role="status" className={styles.empty}>Loading usage…</p>}
  </div>;
}

function useRecords(snapshot: HarnessSnapshot, kind: string, agent?: string, enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; records: HarnessRecord[]; error: string }>({ key: "", records: [], error: "" });
  const currentKey = `${snapshot.id}:${kind}:${agent || ""}`;
  const saved = useRef<{ key: string; cursor: number; records: HarnessRecord[] }>({ key: "", cursor: 0, records: [] });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const key = `${snapshot.id}:${kind}:${agent || ""}`;
    const previous = saved.current.key === key ? saved.current : { key, cursor: 0, records: [] };
    async function read() {
      let cursor = previous.cursor;
      const additions: HarnessRecord[] = [];
      for (;;) {
        const page = await client.records(snapshot.id, kind, cursor, agent);
        additions.push(...page.records);
        cursor = page.cursor;
        if (!active) return;
        if (!page.hasMore) break;
      }
      if (active) {
        const merged = [...new Map([...previous.records, ...additions].map((r) => [r.id, r])).values()];
        saved.current = { key, cursor, records: merged };
        setResult({ key, records: merged, error: "" });
      }
    }
    void read().catch((error: unknown) => { if (active) setResult({ key, records: previous.records, error: error instanceof Error ? error.message : "Could not load records." }); });
    return () => { active = false; };
  }, [
    snapshot.id,
    snapshot.revision,
    snapshot.sequence,
    snapshot.boardCount,
    snapshot.experiment?.repository.mainCommit,
    snapshot.experiment?.frozen?.mainCommit,
    kind,
    agent,
    enabled,
    attempt,
  ]);
  const retry = () => setAttempt((value) => value + 1);
  return result.key === currentKey
    ? { ...result, loaded: true, retry }
    : { records: [], error: "", loaded: false, retry };
}

function RecordError({ message }: { message: string }) { return message ? <p role="alert">{message}</p> : null; }

function evidenceTitle(kind: string, experiment: boolean) {
  switch (kind) {
    case "board": return "Message board post";
    case "change": return experiment ? "SPEC.md change" : "Canvas change";
    case "summary": return experiment ? "Private reflection" : "Reasoning summary";
    case "commit": return "Commit";
    case "pr": return "Local pull request";
    case "plan_completion": return "Planning completion";
    case "vote": return "Planning vote";
    case "activity": return "Agent activity";
    case "conversation": return "Conversation record";
    case "process": return "Process record";
    default: return "Supporting record";
  }
}

function EvidenceRecord({ record, snapshot }: { record: HarnessRecord; snapshot: HarnessSnapshot }) {
  const { data, kind } = record;
  const experiment = !!snapshot.experiment;
  const author = snapshot.agents.find((agent) => agent.id === record.agentId)?.name ?? record.agentId;
  let description: string | undefined;
  let patch: string | undefined;
  if (kind === "board") description = text(data.text);
  if (kind === "change" || kind === "pr") {
    description = [data.description, data.text, data.reason]
      .filter((value): value is string => typeof value === "string" && !!value.trim()).join("\n\n");
    if (typeof data.diff === "string" && data.diff) patch = data.diff;
  }
  if (kind === "summary" && typeof data.decision === "string") description = data.decision;
  if (kind === "commit" && typeof data.subject === "string") description = data.subject;
  if ((kind === "vote" || kind === "plan_completion") && typeof data.specRevision === "number") {
    description = `SPEC.md v${data.specRevision}`;
  }
  const raw = <pre className={styles.evidenceText} tabIndex={0}>{JSON.stringify(data, null, 2)}</pre>;
  return (
    <section className={styles.evidenceRecord} aria-label={evidenceTitle(kind, experiment)}>
      <h3>{evidenceTitle(kind, experiment)}</h3>
      <p className={styles.evidenceMeta}>
        {author} · {!experiment && `Turn ${record.turn} · `}<Timestamp value={record.createdAt} />
      </p>
      {kind === "pr" && typeof data.status === "string" && <p className={styles.evidenceMeta}>{data.status}</p>}
      {description && <p className={styles.evidenceDescription}>{description}</p>}
      {kind === "commit" && typeof data.commit === "string" && <p><code>{data.commit}</code></p>}
      {patch && <DiffPreview patch={patch} />}
      {description || patch ? (
        <details className={styles.evidenceRaw}>
          <summary>Record data</summary>
          {raw}
        </details>
      ) : raw}
    </section>
  );
}

function EvidenceDialog({ snapshot, ids, initialIndex = 0, criterion, close }: {
  snapshot: HarnessSnapshot;
  ids: string[];
  initialIndex?: number;
  criterion?: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(initialIndex);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; record?: HarnessRecord; error?: string }>();
  const recordId = ids[index];
  const key = JSON.stringify([recordId, attempt]);
  const entry = result?.key === key ? result : undefined;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (!recordId) return;
    let current = true;
    void client.record(snapshot.id, recordId).then((record) => {
      if (current) setResult({ key, record });
    }).catch((error: unknown) => {
      if (current) setResult({ key, error: error instanceof Error ? error.message : "Could not load source evidence." });
    });
    return () => { current = false; };
  }, [snapshot.id, recordId, key]);

  return (
    <dialog ref={dialog} className={`${styles.dialog} ${styles.evidenceDialog}`} onClose={close} aria-label="Source evidence">
      <header className={styles.evidenceHeader}>
        <h2>{criterion ? `${criterion} evidence` : "Source evidence"}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close evidence</button>
      </header>
      <div className={styles.evidenceBody}>
        {ids.length > 1 && (
          <div className={styles.evidenceSelect}>
            <span>Source</span>
            <WorkspaceSelect label="Source" value={String(index)} container={dialog}
              onValueChange={(value) => setIndex(Number(value))}
              options={ids.map((id, item) => ({ value: String(item), label: `${item + 1} of ${ids.length} · ${evidenceTitle(id.split(":")[0], !!snapshot.experiment)}` }))} />
          </div>
        )}
        {!recordId ? <p>No supporting record was cited.</p> : entry?.record ? <EvidenceRecord key={entry.record.id} record={entry.record} snapshot={snapshot} /> : entry?.error ? (
          <>
            <RecordError message={entry.error} />
            <button type="button" onClick={() => retry((value) => value + 1)}>Retry evidence</button>
          </>
        ) : <p role="status">Loading source evidence…</p>}
      </div>
    </dialog>
  );
}

function EvidenceLinks({ snapshot, ids }: { snapshot: HarnessSnapshot; ids: string[] }) {
  const [index, setIndex] = useState<number | null>(null);
  if (!ids.length) return null;
  return (
    <div className={styles.evidenceLinks}>
      <span className={styles.evidenceLabel}>Supporting records</span>
      {ids.map((id, item) => (
        <button key={`${id}-${item}`} type="button" onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setIndex(item);
        }} aria-label={`Open supporting record ${item + 1}`}>Source {item + 1}</button>
      ))}
      {index !== null && <EvidenceDialog snapshot={snapshot} ids={ids} initialIndex={index} close={() => setIndex(null)} />}
    </div>
  );
}

// An agent keeps one of eight voice colors, by roster order, for the whole run.
function voiceStyle(snapshot: HarnessSnapshot, agentId: string): CSSProperties | undefined {
  const index = snapshot.agents.findIndex((agent) => agent.id === agentId);
  return index < 0 ? undefined : { ["--voice" as string]: `var(--voice-${(index % 8) + 1})` };
}

function toolSummary(result: unknown) {
  if (!result || typeof result !== "object") return text(result).slice(0, 160);
  const value = result as Record<string, unknown>;
  if (typeof value.error === "string") return value.error;
  const keys = ["id", "status", "phase", "revision", "sequence", "commit", "path", "accepted", "checkId"];
  const parts = keys.filter((key) => value[key] !== undefined && value[key] !== null && typeof value[key] !== "object")
    .map((key) => `${key} ${String(value[key])}`);
  return parts.join(" · ") || Object.keys(value).slice(0, 4).join(", ");
}

function ToolCallRow({ record }: { record: HarnessRecord }) {
  const result = record.data.result;
  const failed = !!result && typeof result === "object" && typeof (result as Record<string, unknown>).error === "string";
  const code = failed ? text((result as Record<string, unknown>).code) : "";
  const body = JSON.stringify(result, null, 2) ?? "";
  return <details className={styles.toolCall} data-status={failed ? "error" : "ok"}>
    <summary>
      <span className={styles.toolName}>{text(record.data.name)}</span>
      <span className={styles.toolSummary}>{toolSummary(result)}</span>
      <span className={styles.toolState}>{failed ? <>✕ {code || "Error"}</> : <span aria-label="Succeeded">✓</span>}</span>
    </summary>
    <pre tabIndex={0}>{body.length > 6000 ? `${body.slice(0, 6000)}\n… ${body.length - 6000} more characters` : body}</pre>
  </details>;
}

/** The tool calls an agent made since its previous post: the work behind this one. Loaded on request, after the run ends. */
function PostToolCalls({ snapshot, record, since }: { snapshot: HarnessSnapshot; record: HarnessRecord; since: number }) {
  const [state, setState] = useState<{ status: "idle" | "loading" | "done" | "error"; calls: HarnessRecord[]; error?: string }>({ status: "idle", calls: [] });
  const [open, setOpen] = useState(false);
  async function load() {
    setState({ status: "loading", calls: [] });
    try {
      const calls = new Map<string, HarnessRecord>();
      let cursor = since;
      for (let page = 0; page < 5; page += 1) {
        const result = await client.records(snapshot.id, "tool", cursor, record.agentId);
        for (const item of result.records) if (item.sequence < record.sequence) calls.set(item.id, item);
        cursor = result.cursor;
        if (!result.hasMore || result.records.some((item) => item.sequence > record.sequence)) break;
      }
      setState({ status: "done", calls: [...calls.values()].filter((item) => item.data.name !== "board_write").sort((a, b) => a.sequence - b.sequence) });
    } catch (error) {
      setState({ status: "error", calls: [], error: error instanceof Error ? error.message : "Could not load tool calls." });
    }
  }
  return <div className={styles.toolCalls}>
    <button type="button" className={styles.toolToggle} aria-expanded={open} onClick={() => {
      setOpen(!open);
      if (!open && state.status === "idle") void load();
    }}>{open ? "Hide tool calls" : "Tool calls since last post"}</button>
    {open && (state.status === "loading" ? <p role="status" className={styles.muted}>Loading tool calls…</p>
      : state.status === "error" ? <div className={styles.viewError}><RecordError message={state.error ?? ""} /><button type="button" onClick={() => void load()}>Retry tool calls</button></div>
        : state.status === "done" && (state.calls.length
          ? <div className={styles.toolList}>{state.calls.map((call) => <ToolCallRow key={call.id} record={call} />)}</div>
          : <p className={styles.muted}>No tool calls were recorded between this agent’s posts.</p>))}
  </div>;
}

// Lets a host open its canvas view without coupling the board to its layout.
export const OpenCanvasContext = createContext<((opener: HTMLButtonElement) => void) | null>(null);
export const OpenCodeBranchContext = createContext<((branch: string, path?: string) => void) | null>(null);

export type BoardChannelFilter = "all" | BoardChannel;

function recordChannel(record: HarnessRecord): BoardChannel {
  return record.data.channel === "build" ? "build" : "general";
}

function preferredMentionToken(agent: Persona, agents: Persona[]): string {
  const first = agent.name.trim().split(/\s+/)[0] ?? "";
  if (first.length >= 2 && first.toLowerCase() !== "all" && /^[A-Za-z][A-Za-z0-9-]*$/.test(first)) {
    const matches = agents.filter((item) => (item.name.trim().split(/\s+/)[0] ?? "").toLowerCase() === first.toLowerCase());
    if (matches.length === 1 && !agent.name.includes("-")) return first;
  }
  return agent.id;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function workerLane(snapshot: HarnessSnapshot, agent: Persona): string | undefined {
  const worker = snapshot.workers.find((item) => item.agentId === agent.id);
  return worker?.ownershipLane || ("ownershipLane" in agent ? agent.ownershipLane : undefined) || undefined;
}

type MentionOption =
  | { kind: "all"; token: "all"; label: "@all"; subtitle: string }
  | { kind: "agent"; token: string; agent: Persona; lane?: string };

function CouncilBoardComposer({
  snapshot,
  onSnapshot,
  onPosted,
  activeFilter,
}: {
  snapshot: HarnessSnapshot;
  onSnapshot?: (next: HarnessSnapshot) => void;
  onPosted: (channel: BoardChannel) => void;
  activeFilter: BoardChannelFilter;
}) {
  const [draft, setDraft] = useState("");
  const [cursor, setCursor] = useState(0);
  const [channel, setChannel] = useState<BoardChannel>("general");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<number | null>(null);
  const listboxId = useId();

  const ended = !["ready", "running", "idle", "paused"].includes(snapshot.status);
  const statusTone =
    snapshot.status === "running" ? "live"
      : snapshot.status === "idle" ? "ok"
        : snapshot.status === "paused" ? "warn"
          : "idle";
  const statusHint =
    snapshot.status === "running"
      ? "Council is building — message to steer live"
      : snapshot.status === "idle"
        ? "Council is idle — message to wake agents"
        : snapshot.status === "paused"
          ? "Council is paused — message to wake agents and start a fresh epoch"
          : snapshot.status === "ready"
            ? "Council is ready — message to start and steer agents"
            : "This council session has ended";

  const mentionMatch = useMemo(() => {
    if (menuDismissed || ended) return null;
    const before = draft.slice(0, cursor);
    const match = /(?:^|[\s(])@([^\s@]*)$/.exec(before);
    if (!match) return null;
    const query = match[1];
    const start = cursor - query.length - 1;
    return { query, start, end: cursor };
  }, [draft, cursor, menuDismissed, ended]);

  const options = useMemo<MentionOption[]>(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query.toLowerCase();
    const list: MentionOption[] = [];
    if (!q || "all".startsWith(q) || "wake entire council".includes(q)) {
      list.push({ kind: "all", token: "all", label: "@all", subtitle: "Wake entire council" });
    }
    for (const agent of snapshot.agents) {
      const lane = workerLane(snapshot, agent);
      const haystack = `${agent.id} ${agent.name} ${agent.role} ${lane ?? ""}`.toLowerCase();
      if (!q || haystack.includes(q)) {
        list.push({ kind: "agent", token: preferredMentionToken(agent, snapshot.agents), agent, lane });
      }
    }
    return list;
  }, [mentionMatch, snapshot]);

  const clampedIndex = options.length ? Math.min(activeIndex, options.length - 1) : 0;

  useLayoutEffect(() => {
    const pos = pendingSelection.current;
    if (pos === null) return;
    pendingSelection.current = null;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(pos, pos);
  }, [draft]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  function applyMention(option: MentionOption) {
    const el = textareaRef.current;
    const tag = `@${option.token} `;
    if (mentionMatch) {
      const next = draft.slice(0, mentionMatch.start) + tag + draft.slice(mentionMatch.end);
      const nextPos = mentionMatch.start + tag.length;
      pendingSelection.current = nextPos;
      setDraft(next);
      setCursor(nextPos);
      setMenuDismissed(false);
      setActiveIndex(0);
      return;
    }
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const needsSpace = start > 0 && !/\s$/.test(draft.slice(0, start));
    const inserted = (needsSpace ? " " : "") + tag;
    const next = draft.slice(0, start) + inserted + draft.slice(end);
    const nextPos = start + inserted.length;
    pendingSelection.current = nextPos;
    setDraft(next);
    setCursor(nextPos);
    setMenuDismissed(false);
  }

  async function submit() {
    const trimmed = draft.trim();
    if (!trimmed || submitting || ended) return;
    setSubmitting(true);
    setError("");
    const targetChannel: BoardChannel = activeFilter === "build" ? "build" : channel;
    try {
      const response = await client.postBoard(snapshot.id, { text: trimmed, channel: targetChannel });
      setDraft("");
      setCursor(0);
      setMenuDismissed(false);
      onSnapshot?.(response.snapshot);
      onPosted(targetChannel);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post Board message.");
    } finally {
      setSubmitting(false);
    }
  }

  const showPopover = !ended && !!mentionMatch && options.length > 0;
  const effectiveChannel: BoardChannel = activeFilter === "build" ? "build" : channel;

  return (
    <form
      className={styles.boardComposer}
      aria-label="Steer the council"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className={styles.composerStatusRow}>
        <span className={styles.composerStatus} data-tone={statusTone} role="status">
          <i className={styles.composerDot} aria-hidden="true" />
          {statusHint}
        </span>
        <div className={styles.composerChannelGroup} role="group" aria-label="Post channel">
          {(["general", "build"] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={styles.composerChannelBtn}
              aria-pressed={effectiveChannel === item}
              disabled={ended || submitting || activeFilter === "build"}
              onClick={() => setChannel(item)}
            >
              #{item}
            </button>
          ))}
        </div>
      </div>

      {!ended && (
        <div className={styles.quickTags} role="group" aria-label="Quick mention tags">
          <button
            type="button"
            className={`${styles.quickTag} ${styles.quickTagAll}`}
            title="Wake entire council"
            onClick={() => applyMention({ kind: "all", token: "all", label: "@all", subtitle: "Wake entire council" })}
          >
            @all
          </button>
          {snapshot.agents.map((agent) => {
            const token = preferredMentionToken(agent, snapshot.agents);
            const lane = workerLane(snapshot, agent);
            return (
              <button
                key={agent.id}
                type="button"
                className={styles.quickTag}
                style={voiceStyle(snapshot, agent.id)}
                title={`${agent.name}${agent.role ? ` — ${agent.role}` : ""}${lane ? ` · ${lane}` : ""}`}
                onClick={() => applyMention({ kind: "agent", token, agent, lane })}
              >
                @{token}
              </button>
            );
          })}
        </div>
      )}

      {error && <p role="alert" className={styles.composerError}>{error}</p>}

      <div className={styles.composerInputWrap}>
        {showPopover && (
          <div id={listboxId} className={styles.mentionPopover} role="listbox" aria-label="Mention suggestions">
            {options.map((option, index) => {
              const selected = index === clampedIndex;
              if (option.kind === "all") {
                return (
                  <button
                    key="all"
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`${styles.mentionOption} ${selected ? styles.mentionOptionActive : ""}`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyMention(option);
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    <span className={`${styles.avatar} ${styles.mentionAllAvatar}`} aria-hidden="true">@</span>
                    <span className={styles.mentionOptionText}>
                      <strong>@all</strong>
                      <small>{option.subtitle}</small>
                    </span>
                  </button>
                );
              }
              return (
                <button
                  key={option.agent.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`${styles.mentionOption} ${selected ? styles.mentionOptionActive : ""}`}
                  style={voiceStyle(snapshot, option.agent.id)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applyMention(option);
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  <AgentAvatar agent={option.agent} agents={snapshot.agents} size={24} />
                  <span className={styles.mentionOptionText}>
                    <span className={styles.mentionOptionHead}>
                      <strong>{option.agent.name}</strong>
                      {option.agent.role && option.agent.role !== option.agent.name && <span className={styles.mentionOptionRole}>{option.agent.role}</span>}
                    </span>
                    {option.lane && <small className={styles.mentionOptionLane}>{option.lane}</small>}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className={styles.composerTextarea}
          aria-label="Message the council"
          aria-controls={showPopover ? listboxId : undefined}
          aria-autocomplete="list"
          rows={1}
          maxLength={2000}
          disabled={ended || submitting}
          value={draft}
          placeholder={
            ended
              ? "Council session ended."
              : "Steer the council… type @ to mention an agent or @all (untagged wakes everyone)"
          }
          onChange={(event) => {
            setDraft(event.target.value);
            setCursor(event.target.selectionStart ?? event.target.value.length);
            setMenuDismissed(false);
            setActiveIndex(0);
            if (error) setError("");
          }}
          onClick={(event) => {
            setCursor(event.currentTarget.selectionStart ?? draft.length);
            setMenuDismissed(false);
          }}
          onKeyUp={(event) => {
            if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) {
              setCursor(event.currentTarget.selectionStart ?? draft.length);
            }
          }}
          onKeyDown={(event) => {
            if (showPopover) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((idx) => (idx + 1) % options.length);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((idx) => (idx - 1 + options.length) % options.length);
                return;
              }
              if ((event.key === "Enter" || event.key === "Tab") && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
                event.preventDefault();
                applyMention(options[clampedIndex]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setMenuDismissed(true);
                return;
              }
            }
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <div className={styles.composerFooter}>
          <small className={styles.composerHint}>
            <kbd>⌘</kbd><kbd>↵</kbd> / <kbd>Ctrl</kbd><kbd>↵</kbd> to send · untagged posts wake <code>@all</code>
          </small>
          <button
            type="submit"
            className={styles.composerSend}
            disabled={ended || submitting || !draft.trim()}
          >
            {submitting ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
    </form>
  );
}

function Board({
  snapshot,
  select,
  followPosts,
  onSnapshot,
  externalRecords,
  channelFilter: controlledChannelFilter,
  onChannelFilterChange,
}: {
  followPosts?: boolean;
  snapshot: HarnessSnapshot;
  select: (id: string) => void;
  onSnapshot?: (next: HarnessSnapshot) => void;
  externalRecords?: { records: HarnessRecord[]; error: string };
  channelFilter?: BoardChannelFilter;
  onChannelFilterChange?: (next: BoardChannelFilter) => void;
}) {
  const internalRecords = useRecords(snapshot, "board", undefined, !externalRecords);
  const { records, error } = externalRecords ?? internalRecords;
  const openCanvas = useContext(OpenCanvasContext);
  const council = isCouncilSession(snapshot);
  const toolsVisible = !!snapshot.experiment && !snapshot.experiment.deepswe && ["completed", "killed", "idle"].includes(snapshot.status);
  const feed = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [localChannelFilter, setLocalChannelFilter] = useState<BoardChannelFilter>("all");
  const channelFilter = controlledChannelFilter ?? localChannelFilter;
  const setChannelFilter = onChannelFilterChange ?? setLocalChannelFilter;
  const newest = [...records].sort((a, b) => b.sequence - a.sequence);
  const generalCount = council ? newest.filter((record) => recordChannel(record) === "general").length : 0;
  const buildCount = council ? newest.filter((record) => recordChannel(record) === "build").length : 0;
  const channelRecords = council && channelFilter !== "all"
    ? newest.filter((record) => recordChannel(record) === channelFilter)
    : newest;
  const visible = anchor === null ? channelRecords : channelRecords.filter((record) => record.sequence <= anchor);
  const waiting = channelRecords.length - visible.length;

  const councilMentionLookup = useMemo(() => {
    if (!council) return null;
    const map = new Map<string, Persona>();
    const aliases: string[] = [];
    const register = (alias: string, agent: Persona) => {
      const key = alias.trim().replace(/\s+/g, " ").toLowerCase();
      if (!key || key === "all") return;
      if (!map.has(key)) {
        map.set(key, agent);
        aliases.push(key);
      }
    };
    for (const agent of snapshot.agents) {
      register(agent.id, agent);
      register(agent.name, agent);
      const first = agent.name.trim().split(/\s+/)[0];
      if (first && first.length >= 2) register(first, agent);
    }
    aliases.sort((a, b) => b.length - a.length);
    const pattern = new RegExp(
      `(?<![\\w@])(@(?:all${aliases.length ? "|" + aliases.map((alias) => escapeRegExp(alias).replace(/\\ /g, "\\s+")).join("|") : ""}))(?![A-Za-z0-9_-])`,
      "gi",
    );
    return { map, pattern };
  }, [council, snapshot.agents]);

  function mentions(content: string): ReactNode[] {
    if (council && councilMentionLookup) {
      const parts: ReactNode[] = [];
      let lastIndex = 0;
      const pattern = new RegExp(councilMentionLookup.pattern.source, councilMentionLookup.pattern.flags);
      let match: RegExpExecArray | null;
      let key = 0;
      while ((match = pattern.exec(content)) !== null) {
        if (match.index > lastIndex) parts.push(content.slice(lastIndex, match.index));
        const token = match[1];
        const normalized = token.slice(1).replace(/\s+/g, " ").toLowerCase();
        if (normalized === "all") {
          parts.push(<span className={`${styles.mention} ${styles.mentionAll}`} key={key++}>{token}</span>);
        } else {
          const agent = councilMentionLookup.map.get(normalized);
          parts.push(
            agent
              ? <button type="button" className={styles.mention} style={voiceStyle(snapshot, agent.id)} key={key++} onClick={() => select(agent.id)}>{token}</button>
              : token,
          );
        }
        lastIndex = match.index + token.length;
      }
      if (lastIndex < content.length) parts.push(content.slice(lastIndex));
      return parts;
    }
    return content.split(snapshot.experiment ? /(@[A-Za-z][A-Za-z0-9-]*)/g : /(@[A-Za-z]+)/g).map((part, index) => {
      const agent = part.startsWith("@") ? snapshot.agents.find((a) => (snapshot.experiment ? a.id : a.name) === part.slice(1)) : undefined;
      return agent ? <button type="button" className={styles.mention} style={voiceStyle(snapshot, agent.id)} key={index} onClick={() => select(agent.id)}>{part}</button> : part;
    });
  }

  const channelPills: { id: BoardChannelFilter; label: string; count: number }[] = [
    { id: "all", label: "All", count: newest.length },
    { id: "general", label: "#general", count: generalCount },
    { id: "build", label: "#build", count: buildCount },
  ];

  return <section className={followPosts ? `${styles.panel} ${styles.compactBoard}` : styles.panel} aria-labelledby="board-heading">
    <div className={styles.panelHeading}>
      <h2 id="board-heading">Message board</h2>
      {council ? (
        <div className={styles.channelPills} role="group" aria-label="Board channels">
          {channelPills.map((item) => (
            <button
              key={item.id}
              type="button"
              className={styles.channelPill}
              aria-pressed={channelFilter === item.id}
              onClick={() => {
                setChannelFilter(item.id);
                setAnchor(null);
                feed.current?.scrollTo({ top: 0 });
              }}
            >
              <span>{item.label}</span>
              <small aria-hidden="true">{item.count}</small>
            </button>
          ))}
        </div>
      ) : (
        <small>{snapshot.boardCount} posts{!followPosts && " · one level"}</small>
      )}
    </div>
    {!followPosts && !council && <p className={styles.muted}>One or two sentences per post. Agents can address a peer with @Name.</p>}
    <RecordError message={error} />
    {waiting > 0 && <button type="button" className={styles.newPosts} onClick={() => { setAnchor(null); feed.current?.scrollTo({ top: 0 }); }}>New posts · {waiting}</button>}
    <div className={styles.feed} ref={feed} onScroll={followPosts ? (event) => {
      if (event.currentTarget.scrollTop < 4) setAnchor(null);
      else if (channelRecords.length) setAnchor((current) => current ?? channelRecords[0].sequence);
    } : undefined}>{visible.map((record) => {
      const isHuman = record.agentId === "human";
      const isMergeService = record.agentId === "merge-service";
      const channel = recordChannel(record);
      const author = !isHuman && !isMergeService ? snapshot.agents.find((person) => person.id === record.agentId) : undefined;
      const prEvent = isMergeService && record.data.prEvent && typeof record.data.prEvent === "object"
        ? (record.data.prEvent as { action?: string; prId?: string; authorId?: string; description?: string; commit?: string })
        : undefined;
      const prAuthor = prEvent?.authorId ? snapshot.agents.find((person) => person.id === prEvent.authorId) : undefined;
      const taskRequests = Array.isArray(record.data.taskRequests)
        ? (record.data.taskRequests as { to?: string; task?: string }[])
        : [];
      const mentionedIds = Array.isArray(record.data.mentionedAgentIds)
        ? (record.data.mentionedAgentIds as string[])
        : [];
      const mentionAll = Boolean(record.data.mentionAll);

      if (isMergeService) {
        const action = prEvent?.action || "updated";
        const actionLabel =
          action === "merged" ? "Merged"
            : action === "opened" ? "PR opened"
              : action === "reviewed" ? "Reviewed"
                : action === "abandoned" ? "Abandoned"
                  : action === "conflict" ? "Conflict"
                    : action === "stale" ? "Stale"
                      : action;
        const head = <div className={followPosts ? styles.postHead : undefined}>
          <strong className={styles.mergeServiceName}>@merge-service</strong>
          <span className={styles.channelBadge} data-channel="build">#build</span>
          <span className={styles.prActionPill} data-action={action}>{actionLabel}</span>
          {prEvent?.commit && <code className={styles.prCommitChip}>{prEvent.commit.slice(0, 7)}</code>}
          <small><Timestamp value={record.createdAt} format={followPosts ? "relative" : "seconds"} /></small>
        </div>;
        const body = (
          <div className={styles.prEventBody}>
            {prEvent ? (
              <p>
                {prAuthor
                  ? <button type="button" className={styles.mention} style={voiceStyle(snapshot, prAuthor.id)} onClick={() => select(prAuthor.id)}>{prAuthor.name}</button>
                  : <strong>{prEvent.authorId}</strong>}
                {" · "}
                {prEvent.description || text(record.data.text)}
              </p>
            ) : (
              <p>{text(record.data.text)}</p>
            )}
          </div>
        );
        return (
          <article
            key={record.id}
            id={record.id}
            className={`${followPosts ? `${styles.post} ${styles.harnessPost}` : styles.post} ${styles.mergeServicePost}`}
            data-author="merge-service"
            data-channel="build"
            tabIndex={-1}
          >
            {followPosts ? <>
              <span className={`${styles.avatar} ${styles.mergeServiceAvatar}`} aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="4" cy="3.5" r="1.75" />
                  <circle cx="4" cy="12.5" r="1.75" />
                  <circle cx="12" cy="12.5" r="1.75" />
                  <path d="M4 5.25v5.5M4 5.25c0 3 2 4.25 6.25 5.75" />
                </svg>
              </span>
              <div className={styles.postMain}>{head}{body}</div>
            </> : <>{head}{body}</>}
          </article>
        );
      }

      if (isHuman) {
        const targetNames = mentionAll
          ? ["@all"]
          : mentionedIds.map((id) => snapshot.agents.find((a) => a.id === id)?.name ?? id);
        const head = <div className={followPosts ? styles.postHead : undefined}>
          <strong className={styles.humanName}>You</strong>
          <span className={styles.humanBadge}>Human</span>
          {council && (channelFilter === "all" || channel === "build") && (
            <span className={styles.channelBadge} data-channel={channel}>#{channel}</span>
          )}
          <small><Timestamp value={record.createdAt} format={followPosts ? "relative" : "seconds"} /></small>
        </div>;
        const body = <>
          <p className={council ? styles.councilPostBody : undefined}>{mentions(text(record.data.text))}</p>
          {targetNames.length > 0 && (
            <div className={styles.humanTargets} aria-label="Directed recipients">
              <span>Directed to</span>
              {targetNames.map((target) => <code key={target}>{target}</code>)}
            </div>
          )}
        </>;
        return (
          <article
            key={record.id}
            id={record.id}
            className={`${followPosts ? `${styles.post} ${styles.harnessPost}` : styles.post} ${styles.humanPost}`}
            data-author="human"
            data-channel={channel}
            tabIndex={-1}
          >
            {followPosts ? <>
              <span className={`${styles.avatar} ${styles.humanAvatar}`} aria-hidden="true">You</span>
              <div className={styles.postMain}>{head}{body}</div>
            </> : <>{head}{body}</>}
          </article>
        );
      }

      const head = <div className={followPosts ? styles.postHead : undefined}>
        <button type="button" className={styles.nameLink} onClick={() => select(record.agentId)}>{author?.name || record.agentId}</button>
        {followPosts && author?.role && author.role !== author.name && <span className={styles.postRole}>{author.role}</span>}
        {council && (channel === "build" || channelFilter === "all") && (
          <span className={styles.channelBadge} data-channel={channel}>#{channel}</span>
        )}
        <small>{!snapshot.experiment && `Turn ${record.turn} · `}<Timestamp value={record.createdAt} format={followPosts ? "relative" : "seconds"} /></small></div>;
      const body = <>
        <p className={council ? styles.councilPostBody : undefined}>{mentions(text(record.data.text))}</p>
        {council && taskRequests.length > 0 && (
          <ul className={styles.taskRequestList} aria-label="Assigned peer tasks">
            {taskRequests.map((req, index) => {
              const target = snapshot.agents.find((a) => a.id === req.to);
              return (
                <li key={`${req.to ?? "peer"}-${index}`}>
                  <span className={styles.taskRequestArrow} aria-hidden="true">→</span>
                  {target
                    ? <button type="button" className={styles.mention} style={voiceStyle(snapshot, target.id)} onClick={() => select(target.id)}>@{target.name}</button>
                    : <code>@{req.to}</code>}
                  <span>{req.task}</span>
                </li>
              );
            })}
          </ul>
        )}
        {followPosts && toolsVisible && <PostToolCalls snapshot={snapshot} record={record}
          since={newest.find((item) => item.agentId === record.agentId && item.sequence < record.sequence)?.sequence ?? 0} />}
        {openCanvas && !council && <button type="button" className={styles.postLink} onClick={(event) => openCanvas(event.currentTarget)}>{snapshot.experiment ? "Open SPEC.md ↗" : "Open canvas ↗"}</button>}
      </>;
      return <article key={record.id} id={record.id} className={followPosts ? `${styles.post} ${styles.harnessPost}` : styles.post} style={voiceStyle(snapshot, record.agentId)} data-channel={channel} tabIndex={-1}>
        {followPosts ? <>
          {author ? <AgentAvatar agent={author} agents={snapshot.agents} size={28} /> : <span />}
          <div className={styles.postMain}>{head}{body}</div>
        </> : <>{head}{body}</>}
      </article>;
    })}{!channelRecords.length && <p className={styles.empty}>
      {council && channelFilter === "build"
        ? "Pull request and build updates from @merge-service will appear here."
        : council && channelFilter === "general"
          ? "No #general posts yet. Send a message below to steer the council."
          : "Contributions will appear here as agents begin."}
    </p>}</div>
    {council && (
      <CouncilBoardComposer
        snapshot={snapshot}
        onSnapshot={onSnapshot}
        activeFilter={channelFilter}
        onPosted={(postedChannel) => {
          if (channelFilter !== "all" && channelFilter !== postedChannel) setChannelFilter("all");
          setAnchor(null);
          feed.current?.scrollTo({ top: 0 });
        }}
      />
    )}
  </section>;
}

function CanvasChanges({ snapshot }: { snapshot: HarnessSnapshot }) {
  const { records, error, loaded, retry } = useRecords(snapshot, "change");
  const timeline = [...records].sort((a, b) => b.sequence - a.sequence);
  return <>
    <div className={styles.specTimelineHeading}><h3>Canvas changelog</h3><small>{snapshot.changeCount} accepted {snapshot.changeCount === 1 ? "change" : "changes"}</small></div>
    {error && <div className={styles.viewError}><RecordError message={error} /><button type="button" onClick={retry}>Retry changes</button></div>}
    {timeline.map((record) => <details className={styles.specEdit} key={record.id} id={record.id}>
      <summary>
        <strong>{snapshot.agents.find(({ id }) => id === record.agentId)?.name ?? record.agentId}</strong>
        <code>v{text(record.data.beforeVersion)} → v{text(record.data.afterVersion)}</code>
        <Timestamp value={record.createdAt} format="relative" />
      </summary>
      <div className={styles.specEditBody}>
        {record.data.reason ? <Markdown>{text(record.data.reason)}</Markdown> : null}
        {record.data.diff ? <DiffPreview patch={text(record.data.diff)} /> : null}
        <small className={styles.recordIdentifier}>Record <code>{record.id}</code></small>
      </div>
    </details>)}
    {!timeline.length && !error && <p role="status" className={styles.empty}>{loaded ? "No canvas changes have been accepted yet." : "Loading changes…"}</p>}
  </>;
}

const canvasViews = ["Document", "Changes"] as const;

function BenchmarkCanvas({ snapshot }: { snapshot: HarnessSnapshot }) {
  const [view, setView] = useState<typeof canvasViews[number]>("Document");
  const editor = snapshot.agents.find((agent) => agent.id === snapshot.lease?.agentId);
  const exportPath = `${client.base}/sessions/${snapshot.id}/export`;
  return <section className={styles.specWorkspace} aria-label="Benchmark canvas">
    <header className={styles.specHeader}>
      <div className={styles.specTitle}><h2>Shared canvas</h2><code>v{snapshot.canvasVersion}</code>
        <small>{editor ? `${editor.name} holds the lock` : "Lock available"}</small>
      </div>
      <div className={styles.specExports}>
        <a href={`${exportPath}?format=markdown`} download>Export canvas</a>
        <a href={exportPath} download>Export complete session</a>
      </div>
    </header>
    <div className={styles.specToolbar}>
      <div className={styles.specViews} role="group" aria-label="Canvas views">
        {canvasViews.map((item) => <button key={item} type="button" aria-pressed={view === item} onClick={() => setView(item)}>
          {item}{item === "Changes" && <small aria-hidden="true">{snapshot.changeCount}</small>}
        </button>)}
      </div>
    </div>
    <div className={styles.specContent} role="region" aria-label="Canvas document" tabIndex={0} hidden={view !== "Document"}>
      {snapshot.canvas ? <Markdown>{snapshot.canvas}</Markdown> : <p className={styles.empty}>The team will build its combined solution here.</p>}
    </div>
    <div className={styles.specContent} role="region" aria-label="Canvas changes" tabIndex={0} hidden={view !== "Changes"}>
      <CanvasChanges snapshot={snapshot} />
    </div>
  </section>;
}

function SpecTimeline({ snapshot }: { snapshot: HarnessSnapshot }) {
  const changes = useRecords(snapshot, "change");
  const planning = useRecords(snapshot, snapshot.experiment?.planningCompletions ? "plan_completion" : "vote");
  const timeline = [...changes.records, ...planning.records].sort((a, b) => b.sequence - a.sequence);
  const name = (id: unknown) => snapshot.agents.find((agent) => agent.id === id)?.name ?? text(id);

  return <>
    <div className={styles.specTimelineHeading}>
      <h3>Revision history</h3><small>{snapshot.changeCount} accepted {snapshot.changeCount === 1 ? "change" : "changes"}</small>
    </div>
    {(changes.error || planning.error) && <div className={styles.viewError}>
      <RecordError message={changes.error || planning.error} />
      <button type="button" onClick={() => { if (changes.error) changes.retry(); if (planning.error) planning.retry(); }}>Retry changes</button>
    </div>}
    {!timeline.length && !changes.error && !planning.error && <p className={styles.empty}>
      {changes.loaded && planning.loaded ? "Accepted edits and planning updates will appear here." : "Loading changes…"}
    </p>}
    {timeline.map((record) => {
      const { data } = record;
      const who = name(record.agentId) || "System";
      if (record.kind !== "change") return <div className={styles.specTimelineNote} key={record.id} id={record.id}>
        <span><strong>{who}</strong> {record.kind === "vote" ? "voted complete" : "finished planning"} at v{text(data.specRevision)}</span>
        <Timestamp value={record.createdAt} format="relative" />
      </div>;
      const scope = data.section === "tasks" ? "Tasks" : data.section === "product" ? "Product spec"
        : data.section === "deliverables" ? "Deliverable plan" : "";
      return <details key={record.id} id={record.id} className={styles.specEdit}>
        <summary>
          <span><strong>{who}</strong><small>{[scope, data.taskOwnerId ? `Owner ${name(data.taskOwnerId)}` : ""].filter(Boolean).join(" · ")}</small></span>
          <code>v{text(data.beforeVersion)} → v{text(data.afterVersion)}</code>
          <Timestamp value={record.createdAt} format="relative" />
        </summary>
        <div className={styles.specEditBody}>
          {data.reason ? <Markdown>{text(data.reason)}</Markdown> : null}
          {data.verification ? <p><strong>Verification</strong> {text(data.verification)}</p> : null}
          {data.diff ? <DiffPreview patch={text(data.diff)} /> : null}
        </div>
      </details>;
    })}
    {snapshot.canvas && snapshot.changeCount > 0 && <details className={styles.specRawHistory}>
      <summary>History from SPEC.md</summary>
      <Markdown spec={{ section: "history", agents: snapshot.agents }}>{snapshot.canvas}</Markdown>
    </details>}
  </>;
}

const specViews = ["Document", "Tasks", "Changes"] as const;

function ExperimentSpecView({ snapshot }: { snapshot: HarnessSnapshot }) {
  const [view, setView] = useState<typeof specViews[number]>("Document");
  const [owner, setOwner] = useState("");
  const editing = snapshot.agents.find((agent) => agent.id === snapshot.lease?.agentId);
  const exportPath = `${client.base}/sessions/${snapshot.id}/export`;

  return <section className={styles.specWorkspace} aria-label="Experiment specification">
    <header className={styles.specHeader}>
      <div className={styles.specTitle}><h2>SPEC.md</h2><code>v{snapshot.canvasVersion}</code>
        {editing && <small>{editing.name} editing</small>}
      </div>
      <div className={styles.specExports}>
        <a href={`${exportPath}?format=markdown`} download>Export SPEC.md</a>
        <a href={exportPath} download>Export complete session</a>
      </div>
    </header>
    <div className={styles.specToolbar}>
      <div className={styles.specViews} role="group" aria-label="Specification views">
        {specViews.map((item) => <button key={item} type="button" aria-pressed={view === item} onClick={() => setView(item)}>
          {item}{item === "Changes" && <small aria-hidden="true">{snapshot.changeCount}</small>}
        </button>)}
      </div>
      {view === "Tasks" && <div className={styles.specOwnerFilter}>
        <WorkspaceSelect label="Task owner" value={owner} onValueChange={setOwner}
          options={[{ value: "", label: "All owners" }, ...snapshot.agents.map(({ id, name }) => ({ value: id, label: name }))]} />
      </div>}
    </div>
    {specViews.map((item) => <div key={item} className={styles.specContent} role="region" aria-label={`Specification ${item.toLowerCase()}`} tabIndex={0} hidden={view !== item}>
      {item === "Changes" ? <SpecTimeline snapshot={snapshot} /> : snapshot.canvas
        ? <Markdown spec={{ section: item === "Document" ? "document" : "tasks", agents: snapshot.agents, owner, workers: snapshot.workers }}>{snapshot.canvas}</Markdown>
        : <p className={styles.empty}>The team’s specification will appear here.</p>}
    </div>)}
  </section>;
}

type RepositoryEntries = Map<string, RepositoryTree["entries"]>;
type RepositoryMetadata = NonNullable<HarnessSnapshot["experiment"]>["repository"];

function FolderChevron() {
  return (
    <svg className={styles.treeChevron} width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M4.25 2.75L7.5 6L4.25 9.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RepositoryFolder({ path, entries, selected, openFile }: {
  path: string;
  entries: RepositoryEntries;
  selected: string;
  openFile: (path: string) => void;
}) {
  const items = entries.get(path) ?? [];
  return (
    <ul role="list" className={styles.repositoryFiles}>
      {items.map((item) => {
        const name = item.path.slice(item.path.lastIndexOf("/") + 1);
        const containsSelected = selected.startsWith(`${item.path}/`);
        return (
          <li key={item.path}>
            {item.kind === "directory" ? (
              <details className={styles.treeFolder} open={containsSelected || undefined}>
                <summary className={styles.treeFolderSummary}>
                  <FolderChevron />
                  <span className={styles.treeFolderName}>{name}/</span>
                </summary>
                <RepositoryFolder path={item.path} entries={entries} selected={selected} openFile={openFile} />
              </details>
            ) : item.kind === "submodule" ? (
              <span className={styles.treeSubmodule}>{name} (submodule)</span>
            ) : (
              <button type="button" className={styles.treeFileButton} aria-pressed={selected === item.path} onClick={() => openFile(item.path)}>
                <FileTypeBadge path={item.path} compact />
                <span className={styles.treeFileName}>{name}{item.kind === "link" && " (link)"}</span>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type RepositoryChange = {
  id: string;
  branch: string;
  agentId: string;
  label: string;
  record: HarnessRecord;
} & (
  | { kind: "commit"; revision: string }
  | { kind: "pr"; number: string; patch: string; history: HarnessRecord[] }
);

function repositoryChanges(commits: HarnessRecord[], prs: HarnessRecord[], repository: RepositoryMetadata) {
  const branchFor = (record: HarnessRecord) => text(record.data.branch) ||
    repository.worktrees.find((item) => item.agentId === record.agentId)?.branch || "main";
  const changes: RepositoryChange[] = commits.map((record) => ({
    id: record.id, kind: "commit", branch: branchFor(record), agentId: record.agentId,
    label: text(record.data.subject) || "Commit", revision: text(record.data.commit), record,
  }));
  const pullRequests = new Map<string, HarnessRecord[]>();
  for (const record of prs) {
    const id = text(record.data.id) || record.id;
    const history = pullRequests.get(id) ?? [];
    history.push(record);
    pullRequests.set(id, history);
  }
  for (const [id, history] of pullRequests) {
    const record = history.findLast(({ data }) => data.status !== "review") ?? history[0];
    changes.push({
      id: `pr:${id}`, kind: "pr", branch: branchFor(record), agentId: record.agentId,
      label: text(record.data.description).split("\n")[0] || "Local pull request",
      number: id.slice(0, 8), patch: text(history.findLast(({ data }) => typeof data.diff === "string")?.data.diff),
      record, history,
    });
  }
  return changes.sort((a, b) => b.record.sequence - a.record.sequence);
}

type DiffRow = {
  kind: "hunk" | "added" | "removed" | "context" | "meta";
  prefix: string;
  code: string;
  old?: number;
  next?: number;
};

type ParsedDiffFile = {
  path: string;
  status: "added" | "deleted" | "renamed" | "modified";
  added: number;
  removed: number;
  rows: DiffRow[];
  binary?: boolean;
};

function cleanDiffPath(raw: string): string {
  const trimmed = raw.trim().replace(/^"(.*)"$/, "$1");
  if (trimmed === "/dev/null") return "";
  return trimmed.replace(/^[ab]\//, "");
}

function parseUnifiedDiff(patch: string, fallbackPath = ""): ParsedDiffFile[] {
  const lines = patch.split("\n");
  const rawSections: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (current.length) rawSections.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length) rawSections.push(current);

  const files: ParsedDiffFile[] = [];
  for (const section of rawSections) {
    let oldPath = "";
    let newPath = "";
    let status: ParsedDiffFile["status"] = "modified";
    let binary = false;
    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;
    let added = 0;
    let removed = 0;
    const rows: DiffRow[] = [];

    for (let i = 0; i < section.length; i += 1) {
      const line = section[i];
      // Drop trailing empty line from split("\n")
      if (i === section.length - 1 && line === "" && rows.length > 0) continue;
      if (line.startsWith("diff --git ")) {
        const match = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
        if (match) {
          oldPath = match[1];
          newPath = match[2];
        }
        inHunk = false;
        continue;
      }
      if (line.startsWith("new file mode ")) {
        status = "added";
        continue;
      }
      if (line.startsWith("deleted file mode ")) {
        status = "deleted";
        continue;
      }
      if (line.startsWith("rename from ")) {
        oldPath = line.slice("rename from ".length).trim();
        status = "renamed";
        continue;
      }
      if (line.startsWith("rename to ")) {
        newPath = line.slice("rename to ".length).trim();
        status = "renamed";
        continue;
      }
      if (/^(index |old mode |new mode |similarity index |dissimilarity index |copy from |copy to )/.test(line)) {
        continue;
      }
      if (line.startsWith("--- ")) {
        const p = cleanDiffPath(line.slice(4));
        if (!p) status = "added";
        else oldPath = p;
        inHunk = false;
        continue;
      }
      if (line.startsWith("+++ ")) {
        const p = cleanDiffPath(line.slice(4));
        if (!p) status = "deleted";
        else newPath = p;
        inHunk = false;
        continue;
      }
      if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        binary = true;
        continue;
      }
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        inHunk = true;
        rows.push({ kind: "hunk", prefix: "", code: line });
        continue;
      }
      if (line.startsWith("@@")) {
        inHunk = true;
        rows.push({ kind: "hunk", prefix: "", code: line });
        continue;
      }
      if (line.startsWith("+")) {
        added += 1;
        rows.push({ kind: "added", prefix: "+", code: line.slice(1), next: inHunk ? newLine++ : undefined });
        continue;
      }
      if (line.startsWith("-")) {
        removed += 1;
        rows.push({ kind: "removed", prefix: "-", code: line.slice(1), old: inHunk ? oldLine++ : undefined });
        continue;
      }
      if (line.startsWith("\\")) {
        rows.push({ kind: "meta", prefix: "", code: line });
        continue;
      }
      if (inHunk) {
        const hasLeadingSpace = line.startsWith(" ");
        rows.push({
          kind: "context",
          prefix: hasLeadingSpace ? " " : "",
          code: hasLeadingSpace ? line.slice(1) : line,
          old: oldLine++,
          next: newLine++,
        });
      } else if (line.trim()) {
        rows.push({ kind: "meta", prefix: "", code: line });
      }
    }

    const resolvedPath = newPath || oldPath || fallbackPath;
    if (rows.length > 0 || binary || resolvedPath) {
      files.push({ path: resolvedPath, status, added, removed, rows, binary });
    }
  }
  return files;
}

function splitFilePath(filePath: string): { dir: string; base: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx < 0) return { dir: "", base: filePath };
  return { dir: filePath.slice(0, idx + 1), base: filePath.slice(idx + 1) };
}

function DiffFileCard({
  file,
  collapsed,
  onToggle,
  compact = false,
}: {
  file: ParsedDiffFile;
  collapsed: boolean;
  onToggle: () => void;
  compact?: boolean;
}) {
  const codeLines = useMemo(
    () => file.rows.map((row) => (row.kind === "added" || row.kind === "removed" || row.kind === "context" ? row.code : "")),
    [file.rows],
  );
  const highlighted = useHighlightedCodeLines(collapsed ? [] : codeLines, file.path || undefined);
  const { dir, base } = splitFilePath(file.path);

  return (
    <section
      className={`${styles.diffFileCard}${compact ? ` ${styles.diffFileCardCompact}` : ""}`}
      aria-label={file.path ? `Diff for ${file.path}` : undefined}
    >
      {!compact && file.path && (
        <header className={styles.diffFileHeader}>
          <button
            type="button"
            className={styles.diffFileToggle}
            aria-expanded={!collapsed}
            onClick={onToggle}
          >
            <svg
              className={`${styles.diffCardChevron}${collapsed ? ` ${styles.diffCardChevronCollapsed}` : ""}`}
              width="12"
              height="12"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path d="M2.75 4.25L6 7.5L9.25 4.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <FileTypeBadge path={file.path} compact />
            <span className={styles.diffFilePath}>
              {dir && <span className={styles.diffFileDir}>{dir}</span>}
              <strong className={styles.diffFileBase}>{base}</strong>
            </span>
            {file.status !== "modified" && (
              <span className={styles.diffFileStatus} data-status={file.status}>
                {file.status === "added" ? "NEW" : file.status === "deleted" ? "DEL" : "REN"}
              </span>
            )}
            <span className={styles.diffFileStats} aria-label={`${file.added} added, ${file.removed} removed`}>
              {file.added > 0 && <span className={styles.diffStatAdd}>+{file.added}</span>}
              {file.removed > 0 && <span className={styles.diffStatDel}>-{file.removed}</span>}
            </span>
          </button>
        </header>
      )}
      {!collapsed && (
        file.binary ? (
          <p className={styles.diffBinaryNote}>Binary file changed.</p>
        ) : (
          <pre className={`${styles.repositoryDiff} ${styles.numberedDiff}${compact ? ` ${styles.compactDiff}` : ""}`} tabIndex={0}>
            <code>
              {file.rows.map((row, index) => {
                if (row.kind === "hunk") {
                  return (
                    <span key={index} className={styles.diffRowLine} data-row="hunk">
                      <span className={styles.diffNumber} aria-hidden="true">···</span>
                      <span className={styles.diffNumber} aria-hidden="true">···</span>
                      <span className={styles.diffText} data-line="hunk">{row.code}</span>{"\n"}
                    </span>
                  );
                }
                const html = highlighted?.[index];
                return (
                  <span key={index} className={styles.diffRowLine} data-row={row.kind}>
                    <span className={styles.diffNumber} aria-hidden="true">{row.old ?? ""}</span>
                    <span className={styles.diffNumber} aria-hidden="true">{row.next ?? ""}</span>
                    <span className={styles.diffText} data-line={row.kind}>
                      {row.prefix && <span className={styles.diffSign}>{row.prefix}</span>}
                      {html !== undefined
                        ? <span dangerouslySetInnerHTML={{ __html: html }} />
                        : row.code}
                    </span>{"\n"}
                  </span>
                );
              })}
            </code>
          </pre>
        )
      )}
    </section>
  );
}

function DiffPreview({ patch, compact = false, filePath }: { patch: string; compact?: boolean; filePath?: string }) {
  const lineCount = useMemo(() => patch.split("\n").length, [patch]);
  const files = useMemo(() => (lineCount > 5000 ? [] : parseUnifiedDiff(patch, filePath)), [patch, filePath, lineCount]);
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});

  if (lineCount > 5000) {
    return (
      <pre className={styles.repositoryDiff} tabIndex={0} aria-label="Unified diff">
        <code>{patch}</code>
      </pre>
    );
  }

  const totalAdded = files.reduce((sum, item) => sum + item.added, 0);
  const totalRemoved = files.reduce((sum, item) => sum + item.removed, 0);
  const allCollapsed = files.length > 0 && files.every((item, idx) => Boolean(collapsedMap[`${idx}:${item.path}`]));

  return (
    <div className={`${styles.diffCardsContainer}${compact ? ` ${styles.diffCardsCompact}` : ""}`} aria-label="Unified diff">
      {!compact && files.length > 1 && (
        <div className={styles.diffSummaryBar}>
          <span className={styles.diffSummaryCount}>
            {files.length} files changed
          </span>
          <span className={styles.diffFileStats} aria-label={`${totalAdded} added, ${totalRemoved} removed`}>
            <span className={styles.diffStatAdd}>+{totalAdded}</span>
            <span className={styles.diffStatDel}>-{totalRemoved}</span>
          </span>
          <button
            type="button"
            className={styles.diffCollapseAll}
            onClick={() => {
              const next: Record<string, boolean> = {};
              files.forEach((item, idx) => { next[`${idx}:${item.path}`] = !allCollapsed; });
              setCollapsedMap(next);
            }}
          >
            {allCollapsed ? "Expand all" : "Collapse all"}
          </button>
        </div>
      )}
      {files.map((file, idx) => {
        const key = `${idx}:${file.path}`;
        return (
          <DiffFileCard
            key={key}
            file={file}
            compact={compact}
            collapsed={Boolean(collapsedMap[key])}
            onToggle={() => setCollapsedMap((prev) => ({ ...prev, [key]: !prev[key] }))}
          />
        );
      })}
    </div>
  );
}

function PullRequestDetails({ change, agentName }: {
  change: Extract<RepositoryChange, { kind: "pr" }>;
  agentName: (id: string) => string;
}) {
  const { data } = change.record;
  return (
    <details className={styles.repositoryDetails}>
      <summary>Pull request details</summary>
      {typeof data.description === "string" && <p>{data.description}</p>}
      {Array.isArray(data.taskIds) && data.taskIds.length > 0 && <p>Tasks {data.taskIds.map(text).join(", ")}</p>}
      {typeof data.sourceCommit === "string" && typeof data.targetCommit === "string" && (
        <p>Source <code>{data.sourceCommit}</code> · target <code>{data.targetCommit}</code></p>
      )}
      <ul>
        {[...change.history].reverse().map((event) => (
          <li key={event.id}>
            <strong>{text(event.data.status)} · {agentName(event.agentId)}</strong>{" "}
            <Timestamp value={event.createdAt} format="relative" />
            {typeof event.data.text === "string" && <p>{event.data.text}</p>}
            {typeof event.data.reason === "string" && <p>{event.data.reason}</p>}
          </li>
        ))}
      </ul>
    </details>
  );
}

const publicCheckLabels: Record<string, string> = {
  unchecked: "Unchecked", running: "Running", passed: "Passed", failed: "Failed",
  timed_out: "Timed out", unavailable: "Runner unavailable", cancelled: "Cancelled",
};

function PublicChecksPanel({ snapshot, history = false }: { snapshot: HarnessSnapshot; history?: boolean }) {
  const experiment = snapshot.experiment!;
  const { records, error, loaded, retry } = useRecords(snapshot, "public_check", undefined, history);
  const pin = experiment.publicCheckProfile;
  if (!pin) return null;
  const commit = experiment.frozen?.mainCommit ?? experiment.repository.mainCommit;
  const attempts = [...new Map(records.map(record => [record.data.runId, record])).values()].reverse();
  const checks = experiment.frozen?.publicChecks ?? pin.profile.commands.map(({ id }) => ({
    checkId: id, status: attempts.find(row => row.data.checkId === id && row.data.commit === commit)?.data.status ?? "unchecked",
  }));
  return <section className={history ? styles.publicChecks : styles.resultsSummary} aria-label="Public checks">
    <h3>Public checks</h3>
    <p>{pin.profile.name} · {experiment.frozen ? "Submitted" : "Merged"} main <code title={commit}>{commit.slice(0, 12)}</code></p>
    {error && <div className={styles.viewError}><RecordError message={error} /><button onClick={retry}>Retry</button></div>}
    {!history || loaded ? <ul>{checks.map(check => <li key={check.checkId}>
      <code>{check.checkId}</code> · {publicCheckLabels[text(check.status)]}
    </li>)}</ul> : <p role="status">Loading public checks…</p>}
    {history && attempts.length > 0 && <div>
      <h4>Check history</h4>
      {attempts.map(record => {
        const sha = text(record.data.commit);
        const name = snapshot.agents.find(agent => agent.id === record.agentId)?.name ?? record.agentId;
        return <details key={text(record.data.runId)}>
          <summary><code>{text(record.data.checkId)}</code> · {publicCheckLabels[text(record.data.status)]} · <code title={sha}>{sha.slice(0, 12)}</code></summary>
          <p>Requested by {name} · <Timestamp value={record.createdAt} /></p>
          {typeof record.data.output === "string" && record.data.output && <pre>{record.data.output}</pre>}
          {record.data.truncated === true && <p>Output truncated.</p>}
        </details>;
      })}
    </div>}
  </section>;
}

function RepositoryBrowser({
  snapshot,
  repository,
  visible,
  frozenRevision,
  requestedBranch,
  requestedPath,
  requestNonce = 0,
}: {
  snapshot: HarnessSnapshot;
  repository: RepositoryMetadata;
  visible: boolean;
  frozenRevision?: string;
  requestedBranch?: string;
  requestedPath?: string;
  requestNonce?: number;
}) {
  const { id, agents } = snapshot;
  const council = isCouncilSession(snapshot);
  const commits = useRecords(snapshot, "commit", undefined, visible);
  const prs = useRecords(snapshot, "pr", undefined, visible);
  const [localBranch, setLocalBranch] = useState<{ nonce: number; value: string }>(() => ({
    nonce: requestNonce, value: requestedBranch || "main",
  }));
  const [localPath, setLocalPath] = useState<{ nonce: number; value: string }>(() => ({
    nonce: requestNonce, value: requestedPath || "",
  }));
  const [localView, setLocalView] = useState<{ nonce: number; value: "files" | "changes" | "checks" }>(() => ({
    nonce: requestNonce, value: "files",
  }));
  const [changeId, setChangeId] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [listing, setListing] = useState<{ branch: string; data?: RepositoryTree; error?: string }>();
  const [preview, setPreview] = useState<{ key: string; data?: RepositoryFile; error?: string }>();
  const [diff, setDiff] = useState<{ key: string; data?: RepositoryCommitDiff; error?: string }>();
  const branch = localBranch.nonce === requestNonce ? localBranch.value : (requestedBranch || "main");
  const path = localPath.nonce === requestNonce ? localPath.value : (requestedPath || "");
  const view = localView.nonce === requestNonce ? localView.value : "files";
  const setBranch = (value: string) => setLocalBranch({ nonce: requestNonce, value });
  const setPath = (value: string) => setLocalPath({ nonce: requestNonce, value });
  const setView = (value: "files" | "changes" | "checks") => setLocalView({ nonce: requestNonce, value });
  const allChanges = useMemo(
    () => repositoryChanges(commits.records, prs.records, repository),
    [commits.records, prs.records, repository],
  );
  const changes = branch === "main" ? allChanges : allChanges.filter((change) => change.branch === branch);
  const change = changes.find((item) => item.id === changeId);
  const commit = view === "changes" && change?.kind === "commit" ? change : undefined;
  const diffBranch = commit?.branch;
  const diffRevision = commit?.revision;
  const diffKey = JSON.stringify([diffBranch, diffRevision]);
  const branchVersion = branch === "main" ? repository.mainCommit :
    commits.records.findLast((record) => record.data.branch === branch)?.id;
  const activeTree = listing?.branch === branch ? listing : undefined;
  const tree = activeTree?.data;
  const treeRevision = tree?.revision;
  const fileKey = JSON.stringify([branch, treeRevision, path]);
  const file = preview?.key === fileKey ? preview : undefined;
  const commitDiff = diff?.key === diffKey ? diff : undefined;
  const requestedRevision = branch === "main" ? frozenRevision : undefined;
  const agentName = (agentId: string) => agents.find((agent) => agent.id === agentId)?.name ?? agentId;
  const worktree = repository.worktrees.find((item) => item.branch === branch);

  useEffect(() => {
    if (!visible) return;
    let current = true;
    void client.repositoryTree(id, branch, requestedRevision).then((data) => {
      if (current) setListing({ branch, data });
    }).catch((error: unknown) => {
      if (current) setListing({ branch, error: error instanceof Error ? error.message : "Could not load the file tree." });
    });
    return () => { current = false; };
  }, [id, branch, branchVersion, requestedRevision, refresh, visible]);

  useEffect(() => {
    if (!visible || view !== "files" || !treeRevision || !path) return;
    let current = true;
    void client.repositoryFile(id, branch, treeRevision, path).then((data) => {
      if (current) setPreview({ key: fileKey, data });
    }).catch((error: unknown) => {
      if (current) setPreview({ key: fileKey, error: error instanceof Error ? error.message : "Could not open this file." });
    });
    return () => { current = false; };
  }, [id, branch, treeRevision, path, fileKey, refresh, visible, view]);

  useEffect(() => {
    if (!visible || !diffBranch || !diffRevision) return;
    let current = true;
    void client.repositoryCommitDiff(id, diffBranch, diffRevision).then((data) => {
      if (current) setDiff({ key: diffKey, data });
    }).catch((error: unknown) => {
      if (current) setDiff({ key: diffKey, error: error instanceof Error ? error.message : "Could not open this commit diff." });
    });
    return () => { current = false; };
  }, [id, diffBranch, diffRevision, diffKey, refresh, visible]);

  const entries = useMemo(() => {
    const grouped: RepositoryEntries = new Map();
    for (const entry of tree?.entries ?? []) {
      const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/")));
      const siblings = grouped.get(parent) ?? [];
      siblings.push(entry);
      grouped.set(parent, siblings);
    }
    for (const siblings of grouped.values()) {
      siblings.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.path.localeCompare(b.path));
    }
    return grouped;
  }, [tree]);

  function openBranch(next: string) {
    setBranch(next);
    setPath("");
    setChangeId(allChanges.find((item) => next === "main" || item.branch === next)?.id ?? "");
  }

  return (
    <section className={styles.repositoryBrowser} aria-label="Experiment repository">
      <div className={styles.repositoryControls}>
        <div className={styles.repositoryBranch}>
          <span>Branch</span>
          <WorkspaceSelect label="Branch" value={branch} onValueChange={openBranch} options={[
            { value: "main", label: "main" },
            ...repository.worktrees.map((item) => ({ value: item.branch, label: `${agentName(item.agentId)} · ${item.branch}` })),
          ]} />
        </div>
        {treeRevision && <code className={styles.repositoryRevision} title={treeRevision}>{treeRevision.slice(0, 12)}</code>}
        <div className={styles.repositoryActions} role="group" aria-label="Repository view">
          <button type="button" aria-pressed={view === "files"} onClick={() => setView("files")}>Files</button>
          <button type="button" aria-pressed={view === "changes"} onClick={() => {
            if (!changeId) setChangeId(changes[0]?.id ?? "");
            setView("changes");
          }}>Changes <small aria-hidden="true">{changes.length}</small></button>
          {snapshot.experiment?.publicCheckProfile && <button type="button" aria-pressed={view === "checks"} onClick={() => setView("checks")}>Checks</button>}
          {view !== "checks" && <button type="button" onClick={() => setRefresh((value) => value + 1)}>Refresh files</button>}
        </div>
        {council && repository.worktrees.length > 0 && (
          <div className={styles.branchPillStrip} role="group" aria-label="Worktree branches">
            <button
              type="button"
              className={styles.branchPill}
              aria-pressed={branch === "main"}
              aria-label="Switch to branch main"
              onClick={() => openBranch("main")}
            >
              main
            </button>
            {repository.worktrees.map((item) => (
              <button
                key={item.branch}
                type="button"
                className={styles.branchPill}
                aria-pressed={branch === item.branch}
                aria-label={`Switch to ${agentName(item.agentId)} branch`}
                onClick={() => openBranch(item.branch)}
              >
                {agentName(item.agentId)}
              </button>
            ))}
          </div>
        )}
      </div>
      {view === "checks" ? <PublicChecksPanel snapshot={snapshot} history /> : <div className={styles.repositoryLayout}>
        <section className={styles.repositoryTree} aria-label="File tree">
          <h3>File tree</h3>
          <RecordError message={activeTree?.error ?? ""} />
          {!activeTree && <p role="status">Loading repository files…</p>}
          {tree && (
            <>
              <RepositoryFolder key={branch} path="" entries={entries} selected={view === "files" ? path : ""} openFile={(filePath) => {
                setPath(filePath);
                setView("files");
              }} />
              {tree.truncated && <p className={styles.muted}>Showing the first 1,000 entries.</p>}
              {!tree.entries.length && <p className={styles.muted}>This revision has no files.</p>}
            </>
          )}
        </section>
        {view === "files" ? (
          <section className={styles.repositoryPreview} aria-label="File preview">
            <div className={styles.repositoryFileHeader}>
              {path && <FileTypeBadge path={path} compact />}
              <h3>{path ? <code>{path}</code> : "File preview"}</h3>
            </div>
            <RecordError message={file?.error ?? ""} />
            {path ? file?.data && treeRevision ? <RepositoryFileViewer key={fileKey} file={file.data} id={id}
              branch={branch} revision={treeRevision} path={path} openFile={setPath} /> : !file?.error && <p role="status">Loading file…</p> : (
              <p className={styles.muted}>Select a file to read its committed contents.</p>
            )}
          </section>
        ) : (
          <section className={styles.repositoryPreview} aria-label="Change preview">
            <div className={styles.repositoryChangeHeading}>
              <h3>Changes</h3>
              <small>{worktree ? agentName(worktree.agentId) : "All agents"}</small>
            </div>
            <RecordError message={commits.error || prs.error} />
            {changes.length > 0 ? (
              <div className={styles.repositoryChangeSelect}>
                <span>Change</span>
                <WorkspaceSelect label="Change" value={change?.id ?? null} placeholder="Choose a commit or pull request" onValueChange={setChangeId}
                  options={(["pr", "commit"] as const).flatMap((kind) => changes.filter((item) => item.kind === kind).map((item) => ({
                    value: item.id,
                    group: kind === "pr" ? "Local pull requests" : "Commits",
                    label: `${item.kind === "pr" ? `PR ${item.number} · ${text(item.record.data.status)}` : item.revision.slice(0, 8)} · ${agentName(item.agentId)} · ${item.label}`,
                  })))} />
              </div>
            ) : commits.loaded && prs.loaded ? (
              !commits.error && !prs.error && <p className={styles.muted}>No commits or pull requests recorded for this branch.</p>
            ) : <p role="status">Loading changes…</p>}
            {change?.kind === "commit" && (
              <>
                <p className={styles.repositoryChangeMeta}>
                  <code title={change.revision}>{change.revision.slice(0, 12)}</code>
                  {" · "}{change.branch}{" · "}<Timestamp value={change.record.createdAt} format="relative" />
                </p>
                <RecordError message={commitDiff?.error ?? ""} />
                {commitDiff?.data ? (
                  <>
                    {commitDiff.data.truncated && <p className={styles.muted}>Showing up to the first 128 KB of this commit diff.</p>}
                    {commitDiff.data.patch ? <DiffPreview patch={commitDiff.data.patch} /> :
                      !commitDiff.data.truncated && <p className={styles.muted}>This commit has no file changes.</p>}
                  </>
                ) : !commitDiff?.error && <p role="status">Loading commit diff…</p>}
              </>
            )}
            {change?.kind === "pr" && (
              <>
                <p className={styles.repositoryChangeMeta}>
                  <strong>{text(change.record.data.status)}</strong>{" · "}{agentName(change.agentId)}{" · "}<code>{change.branch}</code>
                </p>
                <PullRequestDetails change={change} agentName={agentName} />
                {change.patch ? <DiffPreview patch={change.patch} /> :
                  <p className={styles.muted}>No diff was saved for this pull request.</p>}
              </>
            )}
          </section>
        )}
      </div>}
      <details className={styles.repositoryInfo}>
        <summary>Repository details</summary>
        <p>Repository <code>{repository.path}</code></p>
        {worktree && <p>Agent worktree <code>{worktree.path}</code></p>}
        <p>Starter baseline <code>{repository.baselineCommit}</code></p>
      </details>
    </section>
  );
}

export function ExperimentRepositoryView({
  snapshot,
  visible = true,
  requestedBranch,
  requestedPath,
  requestNonce = 0,
}: {
  snapshot: HarnessSnapshot;
  visible?: boolean;
  requestedBranch?: string;
  requestedPath?: string;
  requestNonce?: number;
}) {
  const repository = snapshot.experiment?.repository;
  return repository ? (
    <RepositoryBrowser
      snapshot={snapshot}
      repository={repository}
      visible={visible}
      requestedBranch={requestedBranch}
      requestedPath={requestedPath}
      requestNonce={requestNonce}
    />
  ) : null;
}

type AgentState = { label: string; tone: "idle" | "active" | "waiting" | "blocked" | "failed" | "finished" };
const benchmarkAgentTones: Record<HarnessSnapshot["workers"][number]["state"], AgentState["tone"]> = {
  queued: "idle", running: "active", waiting_model: "waiting", waiting_lock: "waiting", paused: "waiting",
  idle: "finished", finished: "finished", capped: "finished", failed: "failed",
};

function experimentWorkerStatus(snapshot: HarnessSnapshot, worker: HarnessSnapshot["workers"][number], planned: boolean): AgentState {
  const phase = snapshot.experiment?.phase;
  const council = isCouncilSession(snapshot);
  if (worker.state === "failed") return { label: "Failed", tone: "failed" };
  if (worker.state === "idle") return { label: "Idle", tone: "finished" };
  if (worker.state === "capped") return { label: council ? "Limit reached" : "Capped", tone: "blocked" };
  if (phase === "plan" && (planned || worker.state === "finished")) return { label: "Finished planning", tone: "finished" };
  if (worker.state === "finished") return { label: "Build finished", tone: "finished" };
  if (snapshot.status === "killed" || snapshot.status === "stopped") return { label: "Stopped", tone: "idle" };
  if (snapshot.status === "stopping") return { label: "Stopping", tone: "waiting" };
  if (phase === "plan" && worker.planningStop) return { label: "Planning blocked", tone: "blocked" };
  if (worker.buildStop) return { label: "Build blocked", tone: "blocked" };
  if (snapshot.status === "paused" || worker.state === "paused") return { label: "Paused", tone: "waiting" };
  if (snapshot.status === "ready") return { label: "Ready", tone: "idle" };
  if (phase === "build" && worker.reportedStatus === "blocked") return { label: "Blocked", tone: "blocked" };
  if (snapshot.lease?.agentId === worker.agentId) return { label: "Editing SPEC.md", tone: "active" };
  if (worker.state === "waiting_model") return { label: "Waiting for model", tone: "waiting" };
  if (worker.state === "waiting_lock") return { label: "Waiting for SPEC.md", tone: "waiting" };
  if (phase === "build" && worker.reportedStatus === "waiting") return { label: "Waiting", tone: "waiting" };
  if (phase === "plan" && snapshot.status === "running") return { label: "Planning", tone: "active" };
  return { label: labels[worker.state], tone: worker.state === "running" ? "active" : "idle" };
}

function AgentStatus({ state }: { state: AgentState }) {
  return <span className={styles.agentStatus} data-tone={state.tone}>{state.label}</span>;
}

function isCurrentTask(snapshot: HarnessSnapshot, worker: HarnessSnapshot["workers"][number]) {
  return snapshot.status === "running" && !["finished", "idle", "failed", "paused"].includes(worker.state);
}

function taskLabel(item: ListItem) {
  const first = item.children[0];
  const label = (node: PhrasingContent): string => {
    if ("children" in node) return node.children.map(label).join("");
    if ("value" in node) return node.value;
    if ("alt" in node) return node.alt ?? "";
    return node.type === "break" ? " " : "";
  };
  return first?.type === "paragraph" ? first.children.map(label).join("") : "";
}

const rosterFilters = ["All", "Needs attention", "Finished"] as const;

function ParticipantsRoster({ snapshot, select }: { snapshot: HarnessSnapshot; select: (id: string) => void }) {
  const [filter, setFilter] = useState<typeof rosterFilters[number]>("All");
  const experiment = snapshot.experiment;
  const council = isCouncilSession(snapshot);
  const spec = experiment && !council ? snapshot.canvas : "";
  const document = useMemo(() => spec ? specParser.parse(spec).children : [], [spec]);
  const taskStart = document.findIndex((node) => specHeading(node, 2) === "Task Distribution");
  const history = document.findIndex((node) => specHeading(node, 2) === "Change log");
  const groups = taskStart < 0 ? [] : specTaskGroups(document.slice(taskStart, history > taskStart ? history : undefined), snapshot.agents).values();
  const checklists = new Map([...groups].map(({ agent, items }) => [agent.id, items]));
  const roster = snapshot.agents.map((agent) => {
    const worker = snapshot.workers.find(({ agentId }) => agentId === agent.id)!;
    const planned = (experiment?.planningCompletions ?? experiment?.votes)?.some(({ agentId }) => agentId === agent.id) ?? false;
    const status = experiment ? experimentWorkerStatus(snapshot, worker, planned) : {
      label: snapshot.lease?.agentId === agent.id ? "Editing canvas" : labels[worker.state], tone: benchmarkAgentTones[worker.state],
    };
    return { agent, worker, status, needsAttention: status.tone === "blocked" || status.tone === "failed" };
  });
  const subsets = {
    All: roster,
    "Needs attention": roster.filter(({ needsAttention }) => needsAttention),
    Finished: roster.filter(({ status }) => status.tone === "finished"),
  };
  return <section className={styles.roster}>
    <div className={styles.panelHeading}><h2>Participants</h2></div>
    <div className={styles.rosterFilters} role="group" aria-label="Filter participants">
      {rosterFilters.map((item) => <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}>
        {item === "Finished" && council ? "Idle" : item} <span>{subsets[item].length}</span>
      </button>)}
    </div>
    {subsets[filter].length ? <ul className={styles.participantList} role="list">
      {subsets[filter].map(({ agent, worker, status, needsAttention }) => {
        const councilTodos = worker.todos ?? [];
        const items = council ? undefined : checklists.get(agent.id);
        const total = council ? councilTodos.length : items?.length;
        const completed = council
          ? councilTodos.filter((item) => item.status === "done").length
          : items?.filter(({ checked }) => checked).length ?? 0;
        const nextCouncilTodo = council
          ? councilTodos.find((item) => item.status === "in_progress") ?? councilTodos.find((item) => item.status === "pending")
          : undefined;
        const next = items?.find(({ checked }) => !checked);
        const reported = worker.currentTask;
        const activity = reported || (council ? (nextCouncilTodo?.content ?? "") : (next ? taskLabel(next) : ""));
        const lane = council ? (worker.ownershipLane || ("ownershipLane" in agent ? agent.ownershipLane : undefined)) : undefined;
        const showReason = worker.reason && (needsAttention || status.tone === "waiting" || (council && worker.state === "idle"));
        const progressStop = worker.planningStop ?? worker.buildStop;
        return <li key={agent.id}><button type="button" className={styles.participantRow} onClick={() => select(agent.id)}>
          <span aria-hidden="true"><AgentAvatar agent={agent} agents={snapshot.agents} size={28} working={status.tone === "active"} /></span>
          <span className={styles.participantBody}>
            <span className={styles.participantHeading}><strong>{agent.name}</strong><AgentStatus state={status} /></span>
            {lane && <span className={styles.participantActivity}><small>Lane · </small>{lane}</span>}
            {activity && <span className={styles.participantActivity}>{reported ? !isCurrentTask(snapshot, worker) && <small>Last task · </small> : <small>{nextCouncilTodo?.status === "in_progress" ? "In progress · " : "Open task · "}</small>}{activity}</span>}
            {showReason && <span className={styles.participantReason} data-tone={status.tone}>{worker.reason}</span>}
            {needsAttention && progressStop && <span className={styles.participantReason}>
              {number(progressStop.calls)} calls this attempt · {worker.buildStop ? "Last progress" : "Last new evidence"} <Timestamp value={progressStop.lastProgressAt} format="relative" />
            </span>}
            {experiment ? <span className={styles.participantTasks}>
              {total ? <><span>{completed}/{total} {council ? "todos done" : "checked off"}</span>{completed < total && <span>{total - completed} open</span>}</>
                : total === 0 ? (council ? "No todos yet" : "No tasks assigned") : "View tasks"}
              <span aria-hidden="true" className={styles.participantArrow}>›</span>
            </span> : <span className={styles.participantTurn}>
              <span>Turn {worker.currentTurnIndex}/{snapshot.config.maxTurnsPerAgent} · {worker.turnsCompleted} completed</span>
              <progress aria-label={`${agent.name} turn progress`} max={snapshot.config.maxTurnsPerAgent} value={worker.turnsCompleted} />
              <span aria-hidden="true" className={styles.participantArrow}>›</span>
            </span>}
          </span>
        </button></li>;
      })}
    </ul> : <p className={styles.participantEmpty}>
      {filter === "Needs attention" ? "No blocked or failed agents." : council ? "No idle agents yet." : "No agents have finished this phase yet."}
    </p>}
  </section>;
}

function AgentTasks({ snapshot, agent }: { snapshot: HarnessSnapshot; agent: Persona }) {
  const { id, canvasVersion, revision, experiment } = snapshot;
  const council = isCouncilSession(snapshot);
  const [tasks, setTasks] = useState<ExperimentTasks>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const worker = snapshot.workers.find((item) => item.agentId === agent.id)!;
  const completion = (experiment?.planningCompletions ?? experiment?.votes)?.find((item) => item.agentId === agent.id);
  const legacyVote = experiment?.planningCompletions == null;
  const refreshKey = council ? revision : canvasVersion;
  useEffect(() => {
    let current = true;
    void client.agentTasks(id, agent.id).then((value) => {
      if (current) { setTasks(value); setError(""); }
    }).catch((error: unknown) => {
      if (current) setError(error instanceof Error ? error.message : "Could not load this agent’s tasks.");
    });
    return () => { current = false; };
  }, [id, agent.id, refreshKey, attempt]);

  const councilTodos = council ? (tasks?.todos ?? worker.todos ?? []) : [];
  const lane = council ? (tasks?.ownershipLane ?? worker.ownershipLane ?? ("ownershipLane" in agent ? agent.ownershipLane : undefined)) : undefined;

  return <section className={styles.agentTasks}>
    <dl className={styles.taskDetails}>
      {lane && <div><dt>Ownership lane</dt><dd>{lane}</dd></div>}
      {worker.currentTask && <div><dt>{isCurrentTask(snapshot, worker) ? "Current task" : "Last task"}</dt><dd>{worker.currentTask}</dd></div>}
      {worker.reason && <div><dt>{experimentWorkerStatus(snapshot, worker, !!completion).tone === "blocked" ? "Blocker" : council && worker.state === "idle" ? "Idle summary" : "Agent note"}</dt><dd>{worker.reason}</dd></div>}
      {worker.planningStop && <>
        <div><dt>Calls this planning attempt</dt><dd>{number(worker.planningStop.calls)}</dd></div>
        <div><dt>Last new planning evidence</dt><dd><Timestamp value={worker.planningStop.lastProgressAt} /></dd></div>
      </>}
      {worker.buildRecovery && !worker.buildStop && <>
        <div><dt>Build recovery deadline</dt><dd><Timestamp value={worker.buildRecovery.deadlineAt} /></dd></div>
        <div><dt>Last Build progress</dt><dd><Timestamp value={worker.buildRecovery.lastProgressAt} /></dd></div>
      </>}
      {worker.buildStop && <>
        <div><dt>Calls this Build attempt</dt><dd>{number(worker.buildStop.calls)}</dd></div>
        <div><dt>Recovery calls</dt><dd>{number(worker.buildStop.recoveryCalls)}</dd></div>
        <div><dt>Last Build progress</dt><dd><Timestamp value={worker.buildStop.lastProgressAt} /></dd></div>
      </>}
      {!council && completion && <div><dt>{legacyVote ? "Planning vote" : "Planning"}</dt><dd>{legacyVote ? "Voted complete" : "Finished"} at SPEC.md v{completion.specRevision}</dd></div>}
    </dl>
    <h3>{council ? "Todos" : <>Assigned tasks {tasks && <small>SPEC.md v{tasks.revision}</small>}</>}</h3>
    {error && <div className={styles.viewError}>
      <RecordError message={error} />
      <button type="button" onClick={() => { setError(""); setAttempt((value) => value + 1); }}>Retry tasks</button>
    </div>}
    {council ? (
      councilTodos.length > 0 ? <>
        <p role="status">
          {councilTodos.filter((item) => item.status === "done").length} done · {councilTodos.filter((item) => item.status !== "done").length} open
        </p>
        <ul role="list">
          {councilTodos.map((item) => (
            <li key={item.id}>
              <strong>[{item.status === "done" ? "done" : item.status === "in_progress" ? "in progress" : "pending"}]</strong>{" "}
              {item.content}
              {item.addedBy && <small> · requested by @{item.addedBy}</small>}
            </li>
          ))}
        </ul>
      </> : <p className={styles.muted}>No todos recorded yet.</p>
    ) : tasks ? tasks.markdown ? <>
      <p role="status">{tasks.total ? `${tasks.completed} checked off · ${tasks.total - tasks.completed} open` : "Completion status wasn’t recorded for this list."}</p>
      <Markdown taskGaps={worker.state === "finished" ? worker.remainingTasks : []}>{tasks.markdown}</Markdown>
    </> :
      <p className={styles.muted}>No to-do items recorded in SPEC.md.</p> :
      !error && <p role="status">Loading tasks…</p>}
  </section>;
}

const summaryFields = ["approach", "assumptions", "decision", "uncertainties"] as const;
const summaryPageSize = 20;

function summaryText(value: unknown) {
  return Array.isArray(value) ? value.map((item) => readableEvaluationText(text(item))).filter(Boolean).join(" · ") : readableEvaluationText(text(value));
}

function AgentSummaries({ records, snapshot, error, retry }: { records: HarnessRecord[]; snapshot: HarnessSnapshot; error: string; retry: () => void }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(summaryPageSize);
  const list = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const matching = [...records].reverse().filter((record) => !needle || summaryFields.some((field) => summaryText(record.data[field]).toLowerCase().includes(needle)));

  return <div ref={list} className={styles.agentSummaries}>
    <div className={styles.agentSummaryIntro}>
      <span>{matching.length} {matching.length === 1 ? "summary" : "summaries"}</span>
    </div>
    {records.length > summaryPageSize && <input type="search" aria-label="Search summaries" placeholder="Search summaries…" value={query} onChange={(event) => {
      setQuery(event.target.value);
      setLimit(summaryPageSize);
    }} />}
    {error && <div className={styles.viewError}><RecordError message={error} /><button type="button" onClick={retry}>Retry summaries</button></div>}
    {!matching.length && !error && <p className={styles.empty}>No summaries match your search.</p>}
    {matching.slice(0, limit).map((record) => <article className={styles.agentSummary} key={record.id} id={record.id} tabIndex={-1}>
      <header><h3>{snapshot.experiment ? "Reflection" : `Turn ${record.turn}`}</h3><Timestamp value={record.createdAt} format="relative" /></header>
      {snapshot.experiment ? <p>{text(record.data.decision)}</p> : <dl>
        {summaryFields.map((key) => <div key={key}><dt>{key}</dt><dd>{summaryText(record.data[key]) || "None stated"}</dd></div>)}
      </dl>}
      {Array.isArray(record.data.evidenceRefs) && <EvidenceLinks snapshot={snapshot} ids={record.data.evidenceRefs.filter((value): value is string => typeof value === "string")} />}
    </article>)}
    {matching.length > limit && <button type="button" className={styles.detailButton} onClick={() => {
      setLimit((value) => value + summaryPageSize);
      requestAnimationFrame(() => list.current?.querySelectorAll("article")[limit]?.focus());
    }}>Show more summaries</button>}
  </div>;
}

function AgentInspector({ snapshot, agent, usage, usageLoaded, usageError, retryUsage, close }: {
  snapshot: HarnessSnapshot;
  agent: Persona;
  usage?: Usage;
  usageLoaded: boolean;
  usageError: string;
  retryUsage: () => void;
  close: () => void;
}) {
  const experiment = snapshot.experiment;
  const defaultTab = experiment ? "Tasks" : "Profile";
  const [selectedTab, setTab] = useState(defaultTab);
  const canReadSummaries = !experiment || snapshot.status === "completed" || snapshot.status === "killed" || snapshot.status === "idle";
  const { records, error, retry } = useRecords(snapshot, "summary", agent.id, canReadSummaries);
  const summaries = canReadSummaries ? records.filter(({ data }) => data.status === "available") : [];
  const tabNames = [...(experiment ? ["Tasks"] : []), "Profile", "Usage", ...(canReadSummaries && (summaries.length || error) ? ["Reasoning summaries"] : [])];
  const tab = tabNames.includes(selectedTab) ? selectedTab : defaultTab;
  const worker = snapshot.workers.find(({ agentId }) => agentId === agent.id)!;
  const planned = (experiment?.planningCompletions ?? experiment?.votes)?.some(({ agentId }) => agentId === agent.id) ?? false;
  const status = experiment ? experimentWorkerStatus(snapshot, worker, planned) : { label: labels[worker.state], tone: benchmarkAgentTones[worker.state] };
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const tabId = (name: string) => `${headingId}-${name.replaceAll(" ", "-")}`;
  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} className={`${styles.dialog} ${styles.agentInspector}`} onClose={close} aria-label={`${agent.name} details`}>
    <header className={styles.agentInspectorHeader}>
      <span aria-hidden="true"><Portrait agent={agent} /></span>
      <div><h2>{agent.name}</h2>{agent.role !== agent.name && <p>{agent.role}</p>}<AgentStatus state={status} /></div>
      <button type="button" className={styles.close} onClick={() => dialog.current?.close()}>Close</button>
    </header>
    <div className={styles.tabs} role="tablist" aria-label="Agent details">
      {tabNames.map((name, index) => <button key={name} type="button" id={tabId(name)} role="tab" aria-selected={tab === name}
        aria-controls={`${tabId(name)}-panel`} tabIndex={name === tab ? 0 : -1}
        onKeyDown={(event) => {
          const destinations: Record<string, number> = { ArrowRight: (index + 1) % tabNames.length, ArrowLeft: (index + tabNames.length - 1) % tabNames.length, Home: 0, End: tabNames.length - 1 };
          const next = destinations[event.key];
          if (next === undefined) return;
          event.preventDefault();
          setTab(tabNames[next]);
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}
        onClick={() => setTab(name)}>{name}</button>)}
    </div>
    {tabNames.map((name) => <section key={name} id={`${tabId(name)}-panel`} role="tabpanel" aria-labelledby={tabId(name)}
      hidden={name !== tab} tabIndex={0} className={styles.agentInspectorPanel}>
      {name === "Tasks" && name === tab && <AgentTasks snapshot={snapshot} agent={agent} />}
      {name === "Profile" && <Profile agent={agent} showHeader={false} />}
      {name === "Usage" && <>
        {usageError && <div className={styles.viewError}><RecordError message={usageError} /><button type="button" onClick={retryUsage}>Retry usage</button></div>}
        {usage ? <><UsageOverview usage={usage} /><UsageDetails usage={usage} scope="This agent" /></> :
          !usageError && <p role="status">{usageLoaded ? "No usage recorded for this agent." : "Loading usage…"}</p>}
      </>}
      {name === "Reasoning summaries" && <AgentSummaries records={summaries} snapshot={snapshot} error={error} retry={retry} />}
    </section>)}
  </dialog>;
}

const secondListeners = new Set<() => void>();
let secondNow = Date.now();
let secondTimer: ReturnType<typeof setInterval> | undefined;

function subscribeSecond(listener: () => void) {
  secondListeners.add(listener);
  if (!secondTimer) {
    secondNow = Date.now();
    secondTimer = setInterval(() => {
      secondNow = Date.now();
      for (const item of secondListeners) item();
    }, 1000);
  }
  return () => {
    secondListeners.delete(listener);
    if (!secondListeners.size && secondTimer) {
      clearInterval(secondTimer);
      secondTimer = undefined;
    }
  };
}

function useLiveSecondNow(active: boolean) {
  const noopSubscribe = useCallback(() => () => {}, []);
  const live = useSyncExternalStore(active ? subscribeSecond : noopSubscribe, () => secondNow, () => 0);
  return active ? live : 0;
}

function formatDuration(seconds: number): string {
  const clamped = Math.max(0, Math.round(seconds));
  if (clamped < 1) return "<1s";
  if (clamped < 60) return `${clamped}s`;
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function formatCompactTokens(usage?: Usage): string {
  if (!usage) return "";
  const total = usage.inputTokens + usage.outputTokens;
  if (total <= 0) return "";
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M tok`;
  if (total >= 1_000) return `${(total / 1_000).toFixed(1)}k tok`;
  return `${total} tok`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function numVal(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

const EXPLORE_TOOLS = new Set([
  "workspace_read", "workspace_read_more", "main_read", "workspace_list", "workspace_search",
  "git_diff", "submission_status", "board_read", "todo_read", "app_checks_read", "public_checks_read",
  "pr_list", "pr_detail", "reflection_read", "reflection_detail",
]);

const EDIT_TOOLS = new Set([
  "workspace_write", "workspace_edit", "workspace_delete", "workspace_rename", "workspace_restore",
  "git_commit", "git_resolve", "pr_open", "pr_merge", "pr_merge_confirmed", "pr_review", "pr_abandon",
]);

type TraceGroup =
  | { kind: "group"; id: string; category: "explore" | "edit"; label: string; records: HarnessRecord[] }
  | { kind: "single"; id: string; record: HarnessRecord };

function buildGroupLabel(category: "explore" | "edit", records: HarnessRecord[]): string {
  const names = new Set(records.map((r) => text(r.data.name)));
  if (category === "explore") {
    const hasRead = names.has("workspace_read") || names.has("workspace_read_more") || names.has("main_read") || names.has("workspace_list");
    const hasSearch = names.has("workspace_search");
    const hasBoard = names.has("board_read") || names.has("todo_read");
    if (hasRead && hasSearch) return "Explored files, searched workspace";
    if (hasSearch && !hasRead) return "Searched workspace";
    if (hasRead && hasBoard) return "Explored files, checked board";
    if (hasRead) return "Explored files";
    if (hasBoard) return "Checked board & todos";
    return "Checked workspace";
  }
  const hasFileEdit = names.has("workspace_write") || names.has("workspace_edit") || names.has("workspace_delete")
    || names.has("workspace_rename") || names.has("workspace_restore");
  const hasMerge = names.has("pr_merge") || names.has("pr_merge_confirmed");
  const hasCommitOrPr = names.has("git_commit") || names.has("git_resolve") || names.has("pr_open");
  if (hasFileEdit && hasMerge) return "Edited files, updated main";
  if (hasFileEdit && hasCommitOrPr) return "Edited files, committed changes";
  if (hasFileEdit) return "Edited files";
  if (hasMerge) return "Updated main";
  if (hasCommitOrPr) return "Committed & opened PR";
  return "Updated pull request";
}

function groupCouncilToolRecords(records: HarnessRecord[]): TraceGroup[] {
  const groups: TraceGroup[] = [];
  for (const record of records) {
    const name = text(record.data.name);
    const category: "explore" | "edit" | null = EXPLORE_TOOLS.has(name) ? "explore" : EDIT_TOOLS.has(name) ? "edit" : null;
    if (!category) {
      groups.push({ kind: "single", id: record.id, record });
      continue;
    }
    const previous = groups.at(-1);
    if (previous && previous.kind === "group" && previous.category === category) {
      previous.records.push(record);
      previous.label = buildGroupLabel(category, previous.records);
    } else {
      groups.push({
        kind: "group",
        id: `group:${record.id}`,
        category,
        label: buildGroupLabel(category, [record]),
        records: [record],
      });
    }
  }
  return groups;
}

type TraceRowDescriptor = {
  verb: string;
  target: string;
  filePath?: string;
  meta?: string;
  added?: number;
  removed?: number;
  statusTone?: "ok" | "bad" | "warn";
  diff?: string;
  diffTruncated?: boolean;
  error?: string;
  canOpenInCode?: boolean;
};

function describeTraceRow(record: HarnessRecord): TraceRowDescriptor {
  const name = text(record.data.name);
  const trace = asRecord(record.data.trace);
  const result = asRecord(record.data.result);
  const error = typeof result.error === "string" && result.error ? result.error : undefined;

  if (name === "workspace_read" || name === "workspace_read_more" || name === "main_read") {
    const filePath = text(trace.path) || text(result.path) || "file";
    const startLine = numVal(trace.startLine) ?? numVal(result.startLine);
    const endLine = numVal(trace.endLine) ?? numVal(result.endLine);
    const offset = numVal(trace.offset);
    const totalLines = numVal(trace.totalLines) ?? numVal(result.totalLines);
    let meta = "";
    if (startLine && endLine) meta = `#L${startLine}-${endLine}`;
    else if (startLine) meta = `#L${startLine}`;
    else if (offset && offset > 0) meta = `offset ${offset}`;
    else if (totalLines) meta = `${totalLines} lines`;
    return {
      verb: name === "main_read" ? "Read main" : "Analyzed",
      target: filePath,
      filePath,
      meta,
      error,
      canOpenInCode: true,
    };
  }
  if (name === "workspace_list") {
    const dirPath = text(trace.path) || ".";
    const count = numVal(trace.entryCount) ?? (Array.isArray(result.entries) ? result.entries.length : undefined);
    return {
      verb: "Listed",
      target: dirPath,
      meta: count !== undefined ? `(${count} ${count === 1 ? "entry" : "entries"})` : undefined,
      error,
    };
  }
  if (name === "workspace_search") {
    const query = text(trace.query);
    const searchPath = text(trace.path);
    const matches = numVal(trace.matchCount) ?? (Array.isArray(result.matches) ? result.matches.length : 0);
    const scope = searchPath && searchPath !== "." ? searchPath : "workspace";
    return {
      verb: "Searched",
      target: query ? `${scope} for "${query}"` : scope,
      meta: `(${matches} ${matches === 1 ? "match" : "matches"})`,
      error,
    };
  }
  if (
    name === "workspace_write" || name === "workspace_edit" || name === "workspace_delete"
    || name === "workspace_rename" || name === "workspace_restore"
  ) {
    const filePath = text(trace.path) || text(result.path) || "file";
    const destination = text(trace.destination) || text(result.destination);
    const added = numVal(trace.addedLines);
    const removed = numVal(trace.removedLines);
    const diff = typeof trace.diff === "string" && trace.diff ? trace.diff : undefined;
    const diffTruncated = trace.diffTruncated === true;
    const verb = name === "workspace_delete"
      ? "Deleted"
      : name === "workspace_rename"
      ? "Renamed"
      : name === "workspace_restore"
      ? "Restored"
      : "Edited";
    return {
      verb,
      target: destination ? `${filePath} → ${destination}` : filePath,
      filePath: destination || filePath,
      added,
      removed,
      diff,
      diffTruncated,
      error,
      canOpenInCode: name !== "workspace_delete",
    };
  }
  if (name === "todo_write") {
    const completed = numVal(trace.completed) ?? numVal(result.completed) ?? 0;
    const total = numVal(trace.total) ?? numVal(result.total) ?? 0;
    return {
      verb: "Updated",
      target: "todos",
      meta: `(${completed}/${total} done)`,
      error,
    };
  }
  if (name === "todo_read") {
    const scope = text(trace.scope) || "self";
    const completed = numVal(trace.completed) ?? numVal(result.completed);
    const total = numVal(trace.total) ?? numVal(result.total);
    return {
      verb: "Checked",
      target: scope === "all" ? "team todos" : "todos",
      meta: completed !== undefined && total !== undefined ? `(${completed}/${total})` : undefined,
      error,
    };
  }
  if (name === "board_write") {
    const channel = text(trace.channel) || "general";
    const mentions = Array.isArray(trace.mentionedAgentIds)
      ? trace.mentionedAgentIds.map(text).filter(Boolean)
      : [];
    const targetSuffix = mentions.length > 0 ? ` → ${mentions.slice(0, 3).map((id) => `@${id}`).join(", ")}` : "";
    return {
      verb: "Posted on",
      target: `#${channel}${targetSuffix}`,
      error,
    };
  }
  if (name === "board_read") {
    const count = Array.isArray(result.records) ? result.records.length : undefined;
    return {
      verb: "Read",
      target: "board",
      meta: count !== undefined ? `(${count} ${count === 1 ? "post" : "posts"})` : undefined,
      error,
    };
  }
  if (name === "git_commit" || name === "git_resolve") {
    const sha = (text(trace.commit) || text(result.commit)).slice(0, 7);
    const subject = text(trace.subject) || text(result.subject) || "changes";
    const files = numVal(trace.changedFileCount);
    return {
      verb: name === "git_resolve" ? "Resolved" : "Committed",
      target: subject.length > 56 ? `${subject.slice(0, 55)}…` : subject,
      meta: [sha ? `(${sha})` : "", files ? `${files} ${files === 1 ? "file" : "files"}` : ""].filter(Boolean).join(" · "),
      error,
    };
  }
  if (name === "git_diff" || name === "submission_status") {
    const files = numVal(trace.changedFileCount) ?? numVal(result.changedFileCount);
    return {
      verb: name === "git_diff" ? "Inspected" : "Checked",
      target: name === "git_diff" ? (text(trace.path) || "git diff") : "submission status",
      meta: files !== undefined ? `(${files} changed)` : undefined,
      error,
    };
  }
  if (name === "pr_open" || name === "pr_merge" || name === "pr_merge_confirmed" || name === "pr_review" || name === "pr_abandon") {
    const prId = (text(trace.prId) || text(result.id)).slice(0, 8);
    const sha = (text(trace.commit) || text(result.mergedCommit) || text(result.sourceCommit)).slice(0, 7);
    const status = text(trace.status) || text(result.status);
    if (name === "pr_merge" || name === "pr_merge_confirmed") {
      return {
        verb: "Merged PR",
        target: `#${prId || "pr"} → main`,
        meta: sha ? `(${sha})` : status || undefined,
        statusTone: status === "merged" ? "ok" : status === "conflict" || status === "stale" ? "bad" : undefined,
        error,
      };
    }
    if (name === "pr_open") {
      return {
        verb: "Opened PR",
        target: `#${prId || "pr"}`,
        meta: sha ? `(${sha})` : undefined,
        error,
      };
    }
    if (name === "pr_review") {
      return { verb: "Reviewed PR", target: `#${prId || "pr"}`, error };
    }
    return { verb: "Abandoned PR", target: `#${prId || "pr"}`, error };
  }
  if (name === "app_checks_run" || name === "public_check_run") {
    const checkId = text(trace.checkId) || (name === "app_checks_run" ? "webapp_smoke" : "check");
    const status = text(trace.status) || text(result.status);
    const label = checkId === "webapp_smoke" ? "webapp smoke check" : checkId;
    const statusTone: "ok" | "bad" | "warn" | undefined =
      status === "passed" ? "ok" : status === "failed" || status === "timed_out" ? "bad" : status ? "warn" : undefined;
    return {
      verb: "Ran",
      target: label,
      meta: status ? `· ${status}` : undefined,
      statusTone,
      error,
    };
  }
  if (name === "agent_idle") {
    const summary = text(result.summary);
    return {
      verb: "Idle",
      target: summary ? (summary.length > 64 ? `${summary.slice(0, 63)}…` : summary) : "Finished current turn",
      statusTone: error ? "bad" : "ok",
      error,
    };
  }
  return {
    verb: "Ran",
    target: name.replaceAll("_", " "),
    error,
  };
}

function TraceToolRow({
  record,
  worktreeBranch,
  inGroup = false,
}: {
  record: HarnessRecord;
  worktreeBranch?: string;
  inGroup?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const openCodeBranch = useContext(OpenCodeBranchContext);
  const desc = useMemo(() => describeTraceRow(record), [record]);
  const trace = asRecord(record.data.trace);
  const result = asRecord(record.data.result);
  const name = text(record.data.name);

  const hasDelta = (desc.added !== undefined && desc.added > 0) || (desc.removed !== undefined && desc.removed > 0);
  const matches = Array.isArray(result.matches) ? result.matches : [];
  const entries = Array.isArray(result.entries) ? result.entries : [];
  const readContent = typeof result.content === "string" ? result.content : "";
  const checkDetail = typeof result.detail === "string" ? result.detail : typeof result.output === "string" ? result.output : "";
  const boardPreview = text(trace.preview) || text(result.text);
  const prDescription = text(trace.description) || text(result.description) || text(result.reason);
  const taskRequests = Array.isArray(trace.taskRequests) ? trace.taskRequests : [];

  return (
    <div className={`${styles.traceRowWrap}${inGroup ? ` ${styles.traceRowGrouped}` : ""}`}>
      <button
        type="button"
        className={styles.traceRowButton}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className={styles.traceVerb}>{desc.verb}</span>
        {desc.filePath && <FileTypeBadge path={desc.filePath} compact />}
        <span className={styles.traceTarget} title={desc.target}>{desc.target}</span>
        {hasDelta && (
          <span className={styles.traceDelta} aria-label={`${desc.added ?? 0} added, ${desc.removed ?? 0} removed`}>
            (<span className={styles.diffStatAdd}>+{desc.added ?? 0}</span>{" "}
            <span className={styles.diffStatDel}>-{desc.removed ?? 0}</span>)
          </span>
        )}
        {desc.meta && (
          <span className={styles.traceMeta} data-tone={desc.statusTone}>
            {desc.meta}
          </span>
        )}
        {desc.error && <span className={styles.traceErrorTag}>failed</span>}
        <svg
          className={`${styles.traceChevron}${expanded ? ` ${styles.traceChevronOpen}` : ""}`}
          width="11"
          height="11"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path d="M4.25 2.75L7.5 6L4.25 9.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {expanded && (
        <div className={styles.traceRowDetail}>
          {desc.error && <p className={styles.traceErrorText} role="alert">{desc.error}</p>}
          {desc.diff && (
            <>
              <DiffPreview patch={desc.diff} compact filePath={desc.filePath} />
              {desc.diffTruncated && <p className={styles.traceSubtleNote}>Diff truncated to 8 KB preview.</p>}
            </>
          )}
          {!desc.diff && (name === "workspace_write" || name === "workspace_edit" || name === "workspace_restore") && !desc.error && (
            <p className={styles.traceSubtleNote}>No text diff changes recorded.</p>
          )}
          {(name === "workspace_read" || name === "workspace_read_more" || name === "main_read") && readContent && (
            <pre className={styles.traceExcerpt}>
              <code>{readContent.split("\n").slice(0, 14).join("\n")}{readContent.split("\n").length > 14 ? "\n…" : ""}</code>
            </pre>
          )}
          {name === "workspace_search" && (
            matches.length > 0 ? (
              <ul className={styles.traceDetailList} role="list">
                {matches.slice(0, 8).map((item, idx) => {
                  const row = asRecord(item);
                  return (
                    <li key={idx}>
                      <code>{text(row.path)}{numVal(row.line) ? `:${numVal(row.line)}` : ""}</code>
                      {typeof row.excerpt === "string" && row.excerpt && <span>{row.excerpt.trim()}</span>}
                    </li>
                  );
                })}
              </ul>
            ) : <p className={styles.traceSubtleNote}>No matching lines found.</p>
          )}
          {name === "workspace_list" && entries.length > 0 && (
            <div className={styles.traceEntryChips}>
              {entries.slice(0, 24).map((item, idx) => {
                const row = asRecord(item);
                return (
                  <code key={idx}>{text(row.name)}{row.type === "directory" ? "/" : ""}</code>
                );
              })}
              {entries.length > 24 && <span className={styles.traceSubtleNote}>+{entries.length - 24} more</span>}
            </div>
          )}
          {name === "board_write" && boardPreview && (
            <div className={styles.traceNoteBlock}>
              <p>{boardPreview}</p>
              {taskRequests.length > 0 && (
                <ul className={styles.traceDetailList} role="list">
                  {taskRequests.map((req, idx) => {
                    const item = asRecord(req);
                    return <li key={idx}><code>@{text(item.to)}</code><span>{text(item.task)}</span></li>;
                  })}
                </ul>
              )}
            </div>
          )}
          {(name === "app_checks_run" || name === "public_check_run") && checkDetail && (
            <pre className={styles.traceExcerpt}><code>{checkDetail.slice(0, 1000)}</code></pre>
          )}
          {(name.startsWith("pr_") || name === "git_commit" || name === "git_resolve") && prDescription && (
            <p className={styles.traceNoteText}>{prDescription}</p>
          )}
          {name === "agent_idle" && typeof result.summary === "string" && result.summary && (
            <p className={styles.traceNoteText}>{result.summary}</p>
          )}
          <div className={styles.traceDetailFoot}>
            <Timestamp value={record.createdAt} format="relative" />
            {desc.canOpenInCode && desc.filePath && openCodeBranch && (
              <button
                type="button"
                className={styles.traceOpenCodeBtn}
                onClick={() => openCodeBranch(worktreeBranch || "main", desc.filePath)}
              >
                Open in Code
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CouncilAgentInspector({
  snapshot,
  agent,
  usage,
  usageLoaded,
  usageError,
  retryUsage,
  select,
  close,
}: {
  snapshot: HarnessSnapshot;
  agent: Persona;
  usage?: Usage;
  usageLoaded: boolean;
  usageError: string;
  retryUsage: () => void;
  select: (id: string) => void;
  close: () => void;
}) {
  const openCodeBranch = useContext(OpenCodeBranchContext);
  const worker = snapshot.workers.find(({ agentId }) => agentId === agent.id)!;
  const status = experimentWorkerStatus(snapshot, worker, false);
  const isWorking =
    snapshot.status === "running"
    && (worker.state === "running" || worker.state === "waiting_model" || worker.state === "waiting_lock");
  const nowMs = useLiveSecondNow(isWorking);
  const [sectionView, setSectionView] = useState<"trace" | "profile" | "usage">("trace");
  const [todosOpen, setTodosOpen] = useState(true);
  const [epochOpen, setEpochOpen] = useState(true);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});

  const toolFeed = useRecords(snapshot, "tool", agent.id, true);
  const callFeed = useRecords(snapshot, "call", agent.id, true);
  const activityFeed = useRecords(snapshot, "activity", agent.id, true);

  const worktree = snapshot.experiment?.repository.worktrees.find((item) => item.agentId === agent.id);
  const lane = worker.ownershipLane || ("ownershipLane" in agent ? agent.ownershipLane : undefined);
  const todos = worker.todos ?? [];
  const doneTodos = todos.filter((item) => item.status === "done").length;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close]);

  let elapsedSeconds = 0;
  if (isWorking) {
    const startIso = worker.turnStartedAt || callFeed.records.at(-1)?.createdAt || toolFeed.records[0]?.createdAt || snapshot.updatedAt;
    const startMs = Date.parse(startIso);
    elapsedSeconds = Number.isFinite(startMs) && nowMs > 0 ? Math.max(1, Math.floor((nowMs - startMs) / 1000)) : 1;
  } else {
    const timestamps = [...callFeed.records, ...toolFeed.records, ...activityFeed.records]
      .map((item) => Date.parse(item.createdAt))
      .filter((ts) => Number.isFinite(ts));
    if (timestamps.length >= 2) {
      const spanSec = Math.round((Math.max(...timestamps) - Math.min(...timestamps)) / 1000);
      if (spanSec > 0) elapsedSeconds = spanSec;
    }
    if (elapsedSeconds === 0 && usage && usage.totalLatencyMs > 0) {
      elapsedSeconds = Math.max(1, Math.round(usage.totalLatencyMs / 1000));
    }
  }

  const groups = useMemo(() => groupCouncilToolRecords(toolFeed.records), [toolFeed.records]);
  const lastCollapsibleGroupId = useMemo(() => {
    for (let i = groups.length - 1; i >= 0; i -= 1) {
      if (groups[i].kind === "group") return groups[i].id;
    }
    return null;
  }, [groups]);

  const tokenText = formatCompactTokens(usage);
  const callCount = usage?.callCount ?? worker.callsUsed;

  return (
    <section className={styles.councilInspector} aria-label={`${agent.name} inspector`}>
      <div className={styles.councilInspectorTopbar}>
        <button type="button" className={styles.councilBackBtn} onClick={close}>
          <span aria-hidden="true">←</span> Council
        </button>
        <div className={styles.councilSwitcher} role="group" aria-label="Switch council agent">
          {snapshot.agents.map((member) => {
            const memberWorker = snapshot.workers.find((item) => item.agentId === member.id);
            const memberWorking =
              snapshot.status === "running"
              && (memberWorker?.state === "running" || memberWorker?.state === "waiting_model" || memberWorker?.state === "waiting_lock");
            const active = member.id === agent.id;
            const shortName = member.name.split(" ")[0];
            return (
              <button
                key={member.id}
                type="button"
                className={styles.councilSwitcherChip}
                aria-pressed={active}
                title={`${member.name}${member.role ? ` · ${member.role}` : ""}`}
                onClick={() => select(member.id)}
              >
                <AgentAvatar agent={member} agents={snapshot.agents} size={18} working={memberWorking} />
                <span>{shortName}</span>
              </button>
            );
          })}
        </div>
      </div>

      <header className={styles.councilHeader}>
        <div className={styles.councilIdentity}>
          <AgentAvatar agent={agent} agents={snapshot.agents} size={34} working={isWorking} />
          <div className={styles.councilIdentityText}>
            <div className={styles.councilNameRow}>
              <h2>{agent.name}</h2>
              {agent.role && agent.role !== agent.name && <span className={styles.councilRolePill}>{agent.role}</span>}
            </div>
            {lane && <p className={styles.councilLane}>{lane}</p>}
          </div>
        </div>
        <div className={styles.councilMetaBar}>
          <span className={styles.councilStatusBadge} data-tone={isWorking ? "working" : status.tone}>
            <span className={styles.councilStatusDot} aria-hidden="true" />
            {isWorking ? (
              <span className={styles.councilShimmerText}>Working · {formatDuration(elapsedSeconds)}</span>
            ) : (
              <span>{status.label}</span>
            )}
          </span>
          {(callCount > 0 || tokenText) && (
            <span className={styles.councilMicroStat}>
              {callCount > 0 ? `${callCount} ${callCount === 1 ? "call" : "calls"}` : ""}
              {callCount > 0 && tokenText ? " · " : ""}
              {tokenText}
            </span>
          )}
          {worktree && openCodeBranch && (
            <button
              type="button"
              className={styles.councilCodeBtn}
              onClick={() => openCodeBranch(worktree.branch)}
            >
              View branch in Code
            </button>
          )}
        </div>
        <div className={styles.councilSubnav} role="tablist" aria-label="Agent inspector sections">
          {(["trace", "profile", "usage"] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={sectionView === item}
              onClick={() => setSectionView(item)}
            >
              {item === "trace" ? "Trace" : item === "profile" ? "Profile" : "Usage"}
            </button>
          ))}
        </div>
      </header>

      <div className={styles.councilInspectorBody}>
        {sectionView === "trace" && (
          <>
            <section className={styles.councilTodoWidget} aria-label="Agent todos">
              <button
                type="button"
                className={styles.councilSectionToggle}
                aria-expanded={todosOpen}
                onClick={() => setTodosOpen((open) => !open)}
              >
                <svg
                  className={`${styles.traceChevron}${todosOpen ? ` ${styles.traceChevronOpen}` : ""}`}
                  width="11"
                  height="11"
                  viewBox="0 0 12 12"
                  fill="none"
                  aria-hidden="true"
                >
                  <path d="M4.25 2.75L7.5 6L4.25 9.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>Todos</span>
                <span className={styles.councilTodoCount}>
                  {doneTodos}/{todos.length}
                </span>
              </button>
              {todosOpen && (
                todos.length > 0 ? (
                  <ul className={styles.councilTodoList} role="list">
                    {todos.map((item) => (
                      <li key={item.id} className={styles.councilTodoItem} data-status={item.status}>
                        <span className={styles.councilTodoGlyph} aria-hidden="true">
                          {item.status === "done" ? "✓" : item.status === "in_progress" ? "◐" : "○"}
                        </span>
                        <span className={styles.councilTodoContent}>{item.content}</span>
                        {item.addedBy && (
                          <span className={styles.councilTodoOrigin} data-origin={item.addedBy === "human" ? "human" : "peer"}>
                            @{item.addedBy}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.councilEmptyNote}>No todos assigned yet.</p>
                )
              )}
            </section>

            <section className={styles.councilTraceSection} aria-label="Execution trace">
              <button
                type="button"
                className={styles.councilEpochToggle}
                aria-expanded={epochOpen}
                onClick={() => setEpochOpen((open) => !open)}
              >
                <span className={isWorking ? styles.councilShimmerText : undefined}>
                  {isWorking
                    ? `Working for ${formatDuration(elapsedSeconds)}…`
                    : elapsedSeconds > 0
                    ? `Worked for ${formatDuration(elapsedSeconds)}`
                    : toolFeed.records.length > 0
                    ? `Worked (${toolFeed.records.length} ${toolFeed.records.length === 1 ? "step" : "steps"})`
                    : "Execution trace"}
                </span>
                <svg
                  className={`${styles.traceChevron}${epochOpen ? ` ${styles.traceChevronOpen}` : ""}`}
                  width="11"
                  height="11"
                  viewBox="0 0 12 12"
                  fill="none"
                  aria-hidden="true"
                >
                  <path d="M4.25 2.75L7.5 6L4.25 9.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {toolFeed.records.length > 0 && (
                  <span className={styles.councilStepCount}>
                    {toolFeed.records.length} {toolFeed.records.length === 1 ? "step" : "steps"}
                  </span>
                )}
              </button>

              {toolFeed.error && (
                <div className={styles.viewError}>
                  <RecordError message={toolFeed.error} />
                  <button type="button" onClick={toolFeed.retry}>Retry trace</button>
                </div>
              )}

              {epochOpen && (
                toolFeed.records.length > 0 ? (
                  <div className={styles.councilTraceThread}>
                    {groups.map((item) => {
                      if (item.kind === "single") {
                        return (
                          <TraceToolRow
                            key={item.id}
                            record={item.record}
                            worktreeBranch={worktree?.branch}
                          />
                        );
                      }
                      const isExpanded = item.id in groupOverrides
                        ? groupOverrides[item.id]
                        : item.id === lastCollapsibleGroupId;
                      return (
                        <div key={item.id} className={styles.traceGroup}>
                          <button
                            type="button"
                            className={styles.traceGroupHeader}
                            aria-expanded={isExpanded}
                            onClick={() => setGroupOverrides((prev) => ({ ...prev, [item.id]: !isExpanded }))}
                          >
                            <span>{item.label}</span>
                            <span className={styles.traceGroupCount}>{item.records.length}</span>
                            <svg
                              className={`${styles.traceChevron}${isExpanded ? ` ${styles.traceChevronOpen}` : ""}`}
                              width="11"
                              height="11"
                              viewBox="0 0 12 12"
                              fill="none"
                              aria-hidden="true"
                            >
                              <path d="M4.25 2.75L7.5 6L4.25 9.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                          {isExpanded && (
                            <div className={styles.traceGroupBody}>
                              {item.records.map((rec) => (
                                <TraceToolRow
                                  key={rec.id}
                                  record={rec}
                                  worktreeBranch={worktree?.branch}
                                  inGroup
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : !toolFeed.loaded ? (
                  <p className={styles.councilEmptyNote} role="status">Loading trace…</p>
                ) : (
                  <p className={styles.councilEmptyNote}>
                    {isWorking ? "Waiting for first tool call…" : "No tool activity recorded yet."}
                  </p>
                )
              )}
            </section>
          </>
        )}

        {sectionView === "profile" && (
          <div className={styles.councilSubpanel}>
            <Profile agent={agent} showHeader={false} />
          </div>
        )}

        {sectionView === "usage" && (
          <div className={styles.councilSubpanel}>
            {usageError && (
              <div className={styles.viewError}>
                <RecordError message={usageError} />
                <button type="button" onClick={retryUsage}>Retry usage</button>
              </div>
            )}
            {usage ? (
              <>
                <UsageOverview usage={usage} />
                <UsageDetails usage={usage} scope="This agent" />
              </>
            ) : !usageError && (
              <p role="status">{usageLoaded ? "No usage recorded for this agent." : "Loading usage…"}</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Scene({ snapshot, select }: { snapshot: HarnessSnapshot; select: (id: string) => void }) {
  const [zoom, setZoom] = useState(1);
  return <section className={styles.scenePanel} aria-labelledby="scene-heading"><div className={styles.panelHeading}><div><p className={styles.eyebrow}>Nanoville research commons</p><h2 id="scene-heading">{snapshot.agents.length} independent minds</h2></div><label>Scene zoom <input aria-label="Scene zoom" type="range" min="0.65" max="1.5" step="0.05" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} /></label></div><p className={styles.muted}>Pan the commons to explore. Select anyone here or in the roster to inspect their work.</p><div className={styles.sceneViewport}><div className={styles.scene} style={{ width: `${Math.max(720, Math.min(snapshot.agents.length, 10) * 118) * zoom}px` }}>
    {snapshot.agents.map((agent, index) => {
      const worker = snapshot.workers.find((w) => w.agentId === agent.id)!;
      const editing = snapshot.lease?.agentId === agent.id;
      const active = snapshot.status === "running" && worker.state === "running";
      const animation = editing ? styles.editing : active ? styles.working : styles.idle;
      const paused = snapshot.status !== "running" || ["paused", "finished", "capped", "failed"].includes(worker.state);
      return <button key={agent.id} className={`${styles.character} ${editing ? styles.lockHolder : ""}`} style={{ minHeight: `${128 * zoom}px` }} onClick={() => select(agent.id)} aria-label={`${agent.name}, ${editing ? "editing canvas" : labels[worker.state]}, turn ${worker.currentTurnIndex} of ${snapshot.config.maxTurnsPerAgent}`}><span className={styles.deskNumber}>{String(index + 1).padStart(2, "0")}</span><span role="img" aria-label={`${agent.name} animated sprite`} className={`${styles.sprite} ${animation} ${paused ? styles.still : ""}`} style={{ backgroundImage: `url("${asset(experimentPortraits[agent.id]?.id ?? agent.id, "sprite")}")`, transform: `scale(${zoom})` } as CSSProperties} /><strong>{agent.name}</strong><small>{editing ? "Editing canvas" : labels[worker.state]}</small></button>;
    })}
  </div></div></section>;
}

type Score = number | "not_assessable" | "not_applicable";

function ScoreBreakdown({ scores, criteria, label }: { scores: Score[]; criteria: string[]; label: string }) {
  return <div className={styles.scoreBreakdown} aria-label={label}>
    {scores.map((score, index) => <div className={styles.scoreRow} key={`${criteria[index]}-${index}`}>
      <span className={styles.scoreLabel}>{criteria[index] || `Criterion ${index + 1}`}</span>
      {typeof score === "number" ? <><div className={styles.scoreTrack} role="img" aria-label={`${criteria[index] || `Criterion ${index + 1}`}: ${score} out of 4`}>
        <span style={{ width: `${Math.max(0, Math.min(4, score)) * 25}%` }} />
      </div>
      <strong className={styles.scoreValue}>{score}<span>/4</span></strong></> :
        <span className={styles.muted}>{score === "not_assessable" ? "Not assessable" : "Not applicable"}</span>}
    </div>)}
  </div>;
}

type ExperimentReport = NonNullable<NonNullable<HarnessSnapshot["experiment"]>["report"]>;
type EvidenceSelection = { criterion: string; ids: string[] };

const applicationCriteria = ["Runnability", "Core functionality", "Usability", "Integration and persistence", "Implementation quality"];
const deliverableCriteria = ["Brief coverage", "Correctness or internal consistency", "Completeness", "Clarity and usability", "Format and presentation quality"];
const collaborationCriteria = ["Shared specification", "Task distribution", "Dependency handling", "Feedback and disagreement", "Integrated outcome"];
const contributionCriteria = ["Planning contribution", "Delivered contribution", "Quality and correctness", "Verification and handoff", "Collaboration"];

const outcomes: Record<HarnessSnapshot["status"], string> = {
  ready: "Ready",
  running: "In progress",
  idle: "Idle",
  reviewing: "Judging",
  paused: "Paused",
  completed: "Completed",
  stopped: "Stopped",
  stopping: "Stopping",
  killed: "Killed",
  judge_failed: "Judge failed",
  verify_failed: "Ungraded",
};

function ResultsHeading({ title, outcome, detail, tone }: {
  title: string;
  outcome: string;
  detail?: string;
  tone?: "positive" | "attention" | "negative";
}) {
  return (
    <header className={styles.resultsHeading}>
      <h2>{title}</h2>
      <div className={styles.resultsOutcome}>
        <span data-tone={tone}>{outcome}</span>
        {detail && <small>{detail}</small>}
      </div>
    </header>
  );
}

function ScoreTotal({ scores }: { scores: Score[] }) {
  const rated = scores.filter((score): score is number => typeof score === "number");
  return (
    <span className={styles.resultsTotal}>
      {rated.length > 0 && <strong>{rated.reduce((sum, score) => sum + score, 0)}/{rated.length * 4}</strong>}
      <small>{rated.length} of {scores.length} scored</small>
    </span>
  );
}

function ExperimentScorecard({ scores, criteria, label, openEvidence }: {
  scores: ExperimentReport["application"];
  criteria: string[];
  label: string;
  openEvidence: (selection: EvidenceSelection) => void;
}) {
  return (
    <ul className={styles.criterionList} role="list" aria-label={label}>
      {scores.map(({ score, explanation, evidenceIds }, index) => {
        const criterion = criteria[index];
        return (
          <li className={styles.criterionRow} key={criterion}>
            <details>
              <summary>
                <span>{criterion}</span>
                {typeof score === "number" ? (
                  <span className={styles.criterionScore}>
                    <span className={styles.scoreTrack} aria-hidden="true"><span style={{ width: `${score * 25}%` }} /></span>
                    <strong>{score}/4</strong>
                  </span>
                ) : (
                  <span className={styles.unscored}>{score === "not_assessable" ? "Not assessable" : "Not applicable"}</span>
                )}
              </summary>
              <p>{explanation}</p>
            </details>
            {evidenceIds.length > 0 && (
              <button className={styles.criterionEvidence} type="button"
                aria-label={`Open evidence for ${criterion} (${evidenceIds.length} ${evidenceIds.length === 1 ? "source" : "sources"})`}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  openEvidence({ criterion, ids: evidenceIds });
                }}>
                Evidence <small>{evidenceIds.length}</small>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ArtifactFilePreview({ id, revision, path }: { id: string; revision: string; path: string }) {
  const [selected, setSelected] = useState(path);
  const [result, setResult] = useState<{ path: string; data?: RepositoryFile; error?: string }>();
  const state = result?.path === selected ? result : undefined;
  useEffect(() => {
    let active = true;
    void client.repositoryFile(id, "main", revision, selected).then((data) => {
      if (active) setResult({ path: selected, data });
    }).catch((error: unknown) => {
      if (active) setResult({ path: selected, error: error instanceof Error ? error.message : "Could not open this artifact." });
    });
    return () => { active = false; };
  }, [id, revision, selected]);
  return <>
    {selected !== path && <button onClick={() => setSelected(path)}>Back to {path}</button>}
    {state?.data ? <RepositoryFileViewer key={selected} file={state.data} id={id} branch="main"
      revision={revision} path={selected} openFile={setSelected} />
      : state?.error ? <RecordError message={state.error} /> : <p role="status">Loading file…</p>}
  </>;
}

type ExperimentState = NonNullable<HarnessSnapshot["experiment"]>;
type PlannedOutput = NonNullable<ExperimentState["deliverablePlan"]>["outputs"][number];
type ArtifactCheck = NonNullable<ExperimentState["frozen"]>["artifactChecks"][number];
const artifactStatus = { ready: "Ready", missing: "Missing", invalid: "Invalid", unavailable: "Unavailable" };

function ResultArtifact({ snapshot, revision, output, check }: {
  snapshot: HarnessSnapshot;
  revision: string;
  output: PlannedOutput;
  check: ArtifactCheck;
}) {
  const [open, setOpen] = useState(false);
  const label = output.path || (output.kind === "repository" ? "Repository changes" : output.format);
  return <li className={styles.resultArtifact}>
    <div className={styles.resultsSectionHeading}>
      <strong>{label}</strong>
      <small>{[output.primary ? "Primary" : output.required ? "Required" : "Optional", artifactStatus[check.status]].join(" · ")}</small>
    </div>
    <p>{output.description}</p>
    <p className={styles.resultsNote}>{check.detail}</p>
    {check.status === "ready" && (
      <div className={styles.artifactActions}>
        <details onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>{output.kind === "file" ? "Open" : "Open frozen repository"}</summary>
          {open && (output.kind === "file" ? <ArtifactFilePreview id={snapshot.id} revision={revision} path={output.path} />
            : <RepositoryBrowser snapshot={snapshot} repository={snapshot.experiment!.repository} visible frozenRevision={revision} />)}
        </details>
        {output.kind === "file" && <a href={client.artifactDownload(snapshot.id, output.path)} download>Download</a>}
      </div>
    )}
  </li>;
}

const acceptanceLabels = {
  todoist_inbox_create: "Inbox task creation",
  notion_page_create: "Page creation and persistence",
  app_services_start: "Application startup",
  typeform_response_roundtrip: "Form submission and response review",
  linear_issue_status: "Issue assignment and Kanban status",
  workshop_earliest_finish: "Workshop earliest finish",
  webapp_smoke: "Web application smoke check",
} as const;

function FrozenPublication({ snapshot }: { snapshot: HarnessSnapshot }) {
  const integration = snapshot.experiment?.frozen?.repositoryIntegration;
  if (!integration) return null;
  const agentNames = new Map(snapshot.agents.map((agent) => [agent.id, agent.name]));
  return <section className={styles.resultsSummary} aria-label="Publication at freeze">
    <h3>Publication at freeze</h3>
    <ul>{integration.worktrees.map((worker) => {
      const dirty = worker.changes && worker.changes.trackedChangeCount + worker.changes.untrackedFileCount;
      const committed = worker.aheadOfMainCount;
      return <li key={worker.agentId}>
        {agentNames.get(worker.agentId) ?? worker.agentId}
        {committed === null ? " · Branch status unavailable" : committed > 0 ? ` · ${committed} unpublished commits` : " · Branch tip is in main"}
        {dirty === null ? " · Worktree status unavailable" : dirty > 0 ? ` · ${dirty} uncommitted files` : " · Clean worktree"}
        {worker.syncPending && " · Sync pending"}
      </li>;
    })}</ul>
  </section>;
}

function ExperimentResults({ snapshot }: { snapshot: HarnessSnapshot }) {
  const experiment = snapshot.experiment!;
  const report = experiment.report;
  const custom = experiment.rubric === "deliverable-v1";
  const qualityLabel = custom ? "Deliverable quality" : "Application quality";
  const frozen = experiment.frozen;
  const acceptance = frozen?.acceptanceCheck;
  const buildCheck = experiment.buildApplicationChecks?.at(-1);
  const artifacts = experiment.deliverablePlan?.outputs.map((output, index) => ({ output, check: frozen?.artifactChecks[index], index }))
    .sort((a, b) => Number(b.output.primary) - Number(a.output.primary));
  const [evidence, setEvidence] = useState<EvidenceSelection | null>(null);
  const contextFailures = snapshot.workers.filter((worker) => worker.state === "failed" && worker.failureCode === "CONTEXT_LIMIT");
  const agentName = (id: string) => snapshot.agents.find((agent) => agent.id === id)?.name ?? id;
  let pending: string | undefined;
  if (snapshot.status === "killed") pending = "Experiment killed. The repository and recorded activity are preserved.";
  else if (snapshot.status === "judge_failed") pending = `The judge did not finish a report. Attempts recorded ${experiment.judgeAttempts}.`;
  else if (snapshot.status === "reviewing") pending = "Judge report pending.";
  else if (!report) pending = snapshot.status === "completed"
    ? "No judge report was saved for this experiment."
    : "The judge report appears after the build phase.";

  return (
    <section className={`${styles.panel} ${styles.resultsView}`} aria-label="Experiment results">
      <ResultsHeading title="Experiment results" outcome={outcomes[snapshot.status]}
        tone={snapshot.status === "completed" ? "positive" : snapshot.status === "judge_failed" ? "negative" : ["killed", "paused"].includes(snapshot.status) ? "attention" : undefined} />
      {report && (
        <section className={styles.resultsSummary} aria-labelledby="experiment-judge-summary">
          <h3 id="experiment-judge-summary">Judge summary</h3>
          <p>{report.summary}</p>
          {experiment.judgeEvidenceRepair && (
            <p className={styles.resultsNote}>
              Chorus removed {number(experiment.judgeEvidenceRepair.removedCitations)} unresolved citations.
              {" "}{number(experiment.judgeEvidenceRepair.unassessedScores)} scores were marked not assessable.
            </p>
          )}
        </section>
      )}
      {pending && <p className={styles.resultsNote} role="status">{pending}</p>}
      {snapshot.status === "judge_failed" && <RecordError message={snapshot.error} />}
      {experiment.frozen && (
        <p className={styles.resultsProvenance}>
          {report ? "Evaluated main commit" : "Frozen main commit"}{" "}
          <code title={experiment.frozen.mainCommit}>{experiment.frozen.mainCommit.slice(0, 12)}</code>
          {" · "}SPEC.md v{experiment.frozen.specRevision}
          {report && (custom ? " · Deliverables and records review" : " · Code and records review")}
        </p>
      )}
      <FrozenPublication snapshot={snapshot} />
      {experiment.frozen && experiment.publicCheckProfile && <PublicChecksPanel snapshot={snapshot} />}
      {buildCheck && (
        <section className={styles.resultsSection} aria-labelledby="experiment-build-check">
          <h3 id="experiment-build-check">Latest Build check</h3>
          <p className={styles.resultsProvenance}>
            {buildCheck.revision === experiment.repository.mainCommit ? "Current main" : "Earlier main"}{" "}
            <code title={buildCheck.revision}>{buildCheck.revision.slice(0, 12)}</code>
          </p>
          {[buildCheck.startup, buildCheck.workflow].map((check) => check && (
            <div key={check.id}>
              <p>
                <strong>{acceptanceLabels[check.id]}</strong>
                {" · "}{check.status === "passed" ? "Passed" : check.status === "failed" ? "Failed" : "Unavailable"}
              </p>
              <p>{check.detail}</p>
            </div>
          ))}
        </section>
      )}
      {acceptance && (
        <section className={styles.resultsSection} aria-labelledby="experiment-acceptance">
          <h3 id="experiment-acceptance">Acceptance check</h3>
          <p>
            <strong>{acceptanceLabels[acceptance.id]}</strong>
            {" · "}{acceptance.status === "passed" ? "Passed" : acceptance.status === "failed" ? "Failed" : "Unavailable"}
          </p>
          <p>{acceptance.detail}</p>
          <p className={styles.resultsProvenance}>
            Checked frozen main <code title={acceptance.revision}>{acceptance.revision.slice(0, 12)}</code>
          </p>
        </section>
      )}
      {frozen && artifacts?.length ? (
        <section className={styles.resultsSection} aria-labelledby="final-deliverables">
          <h3 id="final-deliverables">Deliverables</h3>
          <ul className={styles.resultArtifacts}>
            {artifacts.map(({ output, check, index }) => check && <ResultArtifact key={index} snapshot={snapshot} revision={frozen.mainCommit} output={output} check={check} />)}
          </ul>
        </section>
      ) : null}
      {contextFailures.length > 0 && (
        <p className={styles.resultsNote}>Context limit exceeded by {contextFailures.map((worker) => agentName(worker.agentId)).join(", ")} during {experiment.frozen ? "Build" : "Plan"}.</p>
      )}
      {snapshot.workers.some((worker) => worker.state === "failed" && worker.failureCode !== "CONTEXT_LIMIT") && (
        <p className={styles.resultsNote}>One or more agents stopped after a provider or runtime failure.</p>
      )}
      {report && (
        <>
          <div className={styles.resultsScorecards}>
            <section className={styles.resultsSection} aria-labelledby="experiment-quality">
              <div className={styles.resultsSectionHeading}>
                <h3 id="experiment-quality">{qualityLabel}</h3>
                <ScoreTotal scores={report.application.map(({ score }) => score)} />
              </div>
              <ExperimentScorecard label={`${qualityLabel} scores`} scores={report.application} criteria={custom ? deliverableCriteria : applicationCriteria} openEvidence={setEvidence} />
            </section>
            <section className={styles.resultsSection} aria-labelledby="experiment-collaboration">
              <div className={styles.resultsSectionHeading}>
                <h3 id="experiment-collaboration">Collaboration</h3>
                <ScoreTotal scores={report.collaboration.map(({ score }) => score)} />
              </div>
              <ExperimentScorecard label="Collaboration scores" scores={report.collaboration} criteria={collaborationCriteria} openEvidence={setEvidence} />
            </section>
          </div>
          <section className={styles.resultsSection} aria-labelledby="missing-work">
            <h3 id="missing-work">Missing work</h3>
            {report.missingWork.length ? (
              <ul className={styles.missingWork}>{report.missingWork.map((item, index) => <li key={index}>{item}</li>)}</ul>
            ) : <p className={styles.resultsNote}>None identified by the judge.</p>}
          </section>
          <section className={styles.resultsSection} aria-labelledby="individual-contributions">
            <h3 id="individual-contributions">Individual contributions</h3>
            <div className={styles.resultsAgents}>
              {report.agents.map((card) => {
                const name = agentName(card.agentId);
                return (
                  <details key={card.agentId} className={styles.resultsAgent}>
                    <summary><strong>{name}</strong><ScoreTotal scores={card.criteria.map(({ score }) => score)} /></summary>
                    <ExperimentScorecard label={`${name} scores`} scores={card.criteria} criteria={contributionCriteria}
                      openEvidence={({ criterion, ids }) => setEvidence({ criterion: `${name} · ${criterion}`, ids })} />
                  </details>
                );
              })}
            </div>
          </section>
        </>
      )}
      {evidence && <EvidenceDialog snapshot={snapshot} ids={evidence.ids} criterion={evidence.criterion} close={() => setEvidence(null)} />}
    </section>
  );
}

function DeepSWEResults({ snapshot }: { snapshot: HarnessSnapshot }) {
  const experiment = snapshot.experiment!;
  const run = experiment.deepswe!;
  const result = run.result;
  const outcome = result ? (result.reward === 1 ? "Passed" : "Failed")
    : snapshot.status === "reviewing" ? "Verifying" : outcomes[snapshot.status];
  const tests = result && [
    ["tests", result.tests], ["passed", result.passed], ["failed", result.failed],
  ].filter(([, count]) => count !== null);
  return (
    <section className={`${styles.panel} ${styles.resultsView}`} aria-label="DeepSWE results">
      <ResultsHeading title="Chorus on DeepSWE" outcome={outcome} detail={run.task.id}
        tone={result?.reward === 1 ? "positive" : result?.reward === 0 ? "negative" : snapshot.status === "verify_failed" ? "attention" : undefined} />
      {snapshot.status === "verify_failed" && <RecordError message={snapshot.error} />}
      {snapshot.status === "reviewing" && <p className={styles.resultsNote} role="status">Pier is grading the frozen patch.</p>}
      {run.stopReason && <p className={styles.resultsNote}>{
        run.stopReason === "build_stalled" ? "Solving ended after Build recovery stalled."
          : run.stopReason === "plan_stalled" ? "Solving ended after Plan recovery stalled."
          : `Solving ended at the ${run.stopReason === "call_limit" ? "model-call limit" : "deadline"}.`
      }</p>}
      {run.condition && <details><summary>{run.condition.name} · Run settings</summary>
        <p>{run.callLimit === null ? "No shared model-call ceiling" : `${run.callLimit} shared calls`} · {run.solvingSeconds} seconds{run.condition.reasoningEffort ? ` · ${run.condition.reasoningEffort} effort` : ""}</p>
        <ul>{run.condition.slots.map((slot, index) => <li key={index}>
          {snapshot.agents[index].name} · {slot.guidance === "neutral" ? "Neutral" : slot.guidance === "role" ? "Role only" : "Full profile"} · {slot.model ?? snapshot.config.model}{(slot.reasoningEffort ?? run.condition?.reasoningEffort) ? ` (${slot.reasoningEffort ?? run.condition?.reasoningEffort})` : ""}
        </li>)}</ul>
      </details>}
      <FrozenPublication snapshot={snapshot} />
      {experiment.frozen && experiment.publicCheckProfile && <PublicChecksPanel snapshot={snapshot} />}
      {result && <section className={styles.resultsSummary} aria-label="Verifier tests">
        <h3>Verifier tests</h3>
        <p>{tests?.length ? tests.map(([label, count]) => `${count} ${label}`).join(" · ") : "Test totals unavailable."}</p>
        {result.failureDiagnostic && <p>Verifier {result.failureDiagnostic.phase} · {result.failureDiagnostic.category}</p>}
        {result.compilationFailure && <details open><summary>Suite compilation failure</summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{result.compilationFailure}</pre>
        </details>}
      </section>}
      {experiment.frozen && run.patchDigest && <section className={styles.resultsSummary} aria-label="Submitted patch">
        <h3>Submitted patch</h3>
        <p>Base <code title={run.task.baseCommit}>{run.task.baseCommit.slice(0, 12)}</code> · Main <code title={experiment.frozen.mainCommit}>{experiment.frozen.mainCommit.slice(0, 12)}</code></p>
        <p>SHA-256 <code title={run.patchDigest}>{run.patchDigest.slice(0, 16)}</code> · {run.verificationAttempts} {run.verificationAttempts === 1 ? "grading attempt" : "grading attempts"}</p>
        <a href={client.deepswePatch(snapshot.id)} download>Download patch</a>
      </section>}
    </section>
  );
}

function Report({ snapshot }: { snapshot: HarnessSnapshot }) {
  if (snapshot.experiment?.deepswe) return <DeepSWEResults snapshot={snapshot} />;
  if (snapshot.experiment) return <ExperimentResults snapshot={snapshot} />;
  const report = snapshot.report;
  const verification = snapshot.verification;
  const teamCriteria = ["Evidence quality", "Relevance", "Coordination", "Handling disagreement", "Actionable synthesis"];
  const agentCriteria = ["Useful contribution", "Technical accuracy", "Collaboration", "Stated reasoning summary", "Response to corrections"];
  return (
    <section className={`${styles.panel} ${styles.resultsView}`} aria-label="Final evaluation">
      <ResultsHeading title="Final evaluation" outcome={verification ? `Solution ${verification.status}` : outcomes[snapshot.status]}
        detail={snapshot.endedEarly ? "Stopped early" : undefined}
        tone={verification?.status === "correct" ? "positive" : verification ? "negative" : undefined} />
      {report && (
        <section className={styles.resultsSummary} aria-labelledby="benchmark-judge-summary">
          <h3 id="benchmark-judge-summary">Judge summary</h3>
          <p>{readableEvaluationText(report.summary)}</p>
        </section>
      )}
      {verification ? (
        <div className={styles.resultsVerification}>
          <strong>Automatic check</strong>
          <p>{verification.checks.join(" ")}</p>
          <small>Canvas version {verification.canvasVersion}</small>
        </div>
      ) : <p className={styles.resultsNote}>Solution checks appear after the run finishes.</p>}
      {report ? (
        <>
          <section className={styles.resultsSection} aria-labelledby="benchmark-collaboration">
            <div className={styles.resultsSectionHeading}>
              <h3 id="benchmark-collaboration">Collaboration</h3>
              <ScoreTotal scores={report.conversationScores} />
            </div>
            <ScoreBreakdown scores={report.conversationScores} criteria={teamCriteria} label="Team collaboration scores" />
            <p className={styles.resultsNote}>{readableEvaluationText(report.conversationExplanation)}</p>
            <EvidenceLinks snapshot={snapshot} ids={report.conversationEvidenceIds} />
          </section>
          <section className={styles.resultsSection} aria-labelledby="agent-evaluations-heading">
            <h3 id="agent-evaluations-heading">Agent evaluations</h3>
            <div className={styles.resultsAgents}>
              {report.agents.map((grade) => {
                const name = snapshot.agents.find((item) => item.id === grade.agentId)?.name ?? grade.agentId;
                return (
                  <details className={styles.resultsAgent} key={grade.agentId}>
                    <summary>
                      <strong>{name}</strong>
                      {grade.insufficientEvidence && <small className={styles.limitedEvidence}>Limited evidence</small>}
                      <ScoreTotal scores={grade.scores} />
                    </summary>
                    <div className={styles.resultsAgentBody}>
                      <ScoreBreakdown scores={grade.scores} criteria={agentCriteria} label={`${name} evaluation scores`} />
                      <p className={styles.resultsNote}>{readableEvaluationText(grade.explanation)}</p>
                      <EvidenceLinks snapshot={snapshot} ids={grade.evidenceIds} />
                    </div>
                  </details>
                );
              })}
            </div>
          </section>
          <div className={styles.resultsFooter}>
            <span>{report.coveredRecordIds.length} source records reviewed</span>
            <span>Completed <Timestamp value={report.completedAt} /></span>
          </div>
        </>
      ) : (snapshot.status === "reviewing" || snapshot.frozenSequence !== null) && (
        <p role="status" className={styles.resultsNote}>{snapshot.config.judgeEnabled ? "Judge report pending. Saved progress will be reused on retry." : "Narrative judge disabled for this run."}</p>
      )}
    </section>
  );
}

export type SceneProps = { snapshot: HarnessSnapshot; select: (id: string) => void; selected: string | null };
export type WorkspaceParts = Record<"heading" | "error" | "metrics" | "scene" | "roster" | "board" | "canvas" | "changes" | "report" | "inspector", ReactNode>;
export type RunControls = {
  snapshot: HarnessSnapshot;
  usage: HarnessUsage | null;
  usageError: string;
  retryUsage: () => void;
  busy: boolean;
  act: (action: HarnessAction) => Promise<boolean>;
  leave: () => void;
  selectedAgentId: string | null;
  selectAgent: (id: string | null) => void;
  boardChannelFilter: BoardChannelFilter;
  setBoardChannelFilter: (next: BoardChannelFilter) => void;
  boardRecords: HarnessRecord[];
  prRecords: HarnessRecord[];
};
export type SetupControls = {
  /** Show the agent category filter. Default true. */
  categoryFilter?: boolean;
  /** Offer private adversary assignment on selected agents. Default true. */
  adversaries?: boolean;
  /** Show the selected problem's domain and statement under the picker. Default true. */
  problemStatement?: boolean;
  /** Offer turns per agent as these choices instead of a free number field. */
  turnChoices?: number[];
  /** Largest team the host can present; Start stays disabled above it. Default 50. */
  maxAgents?: number;
};
export type HarnessPresentation = {
  followPosts?: boolean;
  /** "problems" shows only agents that at least one catalog problem selects. Defaults to "all". */
  catalogAgents?: "all" | "problems";
  /** Optional simplifications of the setup form. Omitted fields keep the full form. */
  setupControls?: SetupControls;
  avatars?: AvatarStyle;
  portrait?: PortraitRenderer;
  brand?: ReactNode;
  className?: string;
  setup?: (agents: Persona[]) => ReactNode;
  scene?: (props: SceneProps) => ReactNode;
  workspace?: (parts: WorkspaceParts, controls: RunControls) => ReactNode;
};

export function LiveSession({ snapshot, receive, mode, leave, presentation }: { presentation?: HarnessPresentation; snapshot: HarnessSnapshot; receive: (s: HarnessSnapshot) => void; mode: "chorus" | "nanoville"; leave: () => void }) {
  const [usage, setUsage] = useState<HarnessUsage | null>(null);
  const [usageError, setUsageError] = useState("");
  const [usageAttempt, setUsageAttempt] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const commandPending = useRef(false);
  const [connectionError, setConnectionError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [channelState, setChannelState] = useState<{ sid: string; channel: BoardChannelFilter }>({ sid: snapshot.id, channel: "all" });
  const boardChannelFilter: BoardChannelFilter = channelState.sid === snapshot.id ? channelState.channel : "all";
  const setBoardChannelFilter = useCallback(
    (next: BoardChannelFilter) => setChannelState({ sid: snapshot.id, channel: next }),
    [snapshot.id],
  );
  const council = isCouncilSession(snapshot);
  const sharedBoardFeed = useRecords(snapshot, "board", undefined, council);
  const sharedPrFeed = useRecords(snapshot, "pr", undefined, council);
  useEffect(() => client.subscribe(snapshot.id, -1, (next) => { setConnectionError(""); receive(next); }, setConnectionError), [snapshot.id, receive]); // latest revision is recovered on connect
  useEffect(() => {
    let active = true;
    void client.usage(snapshot.id).then((value) => {
      if (active) { setUsage(value); setUsageError(""); }
    }).catch((error: unknown) => {
      if (active) setUsageError(error instanceof Error ? error.message : "Usage is temporarily unavailable.");
    });
    return () => { active = false; };
  }, [snapshot.id, snapshot.revision, usageAttempt]);
  function retryUsage() {
    setUsageError("");
    setUsageAttempt((value) => value + 1);
  }
  async function act(action: HarnessAction) {
    if (commandPending.current) return false;
    commandPending.current = true;
    setBusy(true); setError("");
    try { receive(await client.command(snapshot.id, action)); return true; }
    catch (error) { setError(error instanceof Error ? error.message : "Command failed."); return false; }
    finally { commandPending.current = false; setBusy(false); }
  }
  const agent = snapshot.agents.find((a) => a.id === selected);
  const active = snapshot.status === "running" || snapshot.status === "reviewing";
  const experiment = snapshot.experiment;
  const parts: WorkspaceParts = {
    heading: <div className={styles.sessionTitle}><div><p className={styles.eyebrow}>Session {snapshot.id.slice(0, 8)} · {snapshot.config.model}</p><h1>{snapshot.problem.title}</h1><p>{snapshot.status} · {snapshot.agents.length} agents · {snapshot.config.maxTurnsPerAgent} turns per agent</p></div><div className={styles.actions}>{snapshot.status === "ready" && <button disabled={busy} onClick={() => void act("start")}>Start session</button>}{active && <button disabled={busy} onClick={() => void act("pause")}>Pause</button>}{snapshot.status === "paused" && <button disabled={busy} onClick={() => void act("resume")}>Resume</button>}{!["completed", "stopped"].includes(snapshot.status) && !snapshot.endedEarly && <button disabled={busy} onClick={() => void act("stop")}>Stop and evaluate</button>}<button disabled={busy} onClick={() => { if (active) { void act("pause").then((ok) => { if (ok) leave(); }); } else leave(); }}>Back to setup</button></div></div>,
    error: <RecordError message={error || connectionError || (["judge_failed", "verify_failed"].includes(snapshot.status) ? "" : snapshot.error) || (!presentation?.workspace ? usageError : "")} />,
    metrics: usage && <section className={styles.topMetrics} aria-label="Session totals"><p className={styles.eyebrow}>Participant totals · {snapshot.agents.length} agents</p><Metrics usage={usage.participants} /><div className={styles.costFooter}><span>Judge: {money(usage.judge.reportedCostUSD + usage.judge.estimatedCostUSD)}</span><span>Session: {money(usage.total.reportedCostUSD + usage.total.estimatedCostUSD)}{usage.total.estimatedCostUSD > 0 ? " including estimates" : ""}</span><span>Wall time: {(usage.wallTimeMs / 1000).toFixed(0)} s</span></div></section>,
    scene: presentation?.scene ? presentation.scene({ snapshot, select: setSelected, selected }) : mode === "nanoville" ? <Scene snapshot={snapshot} select={setSelected} /> : null,
    roster: <ParticipantsRoster snapshot={snapshot} select={setSelected} />,
    board: (
      <Board
        followPosts={presentation?.followPosts}
        snapshot={snapshot}
        select={setSelected}
        onSnapshot={receive}
        externalRecords={council ? sharedBoardFeed : undefined}
        channelFilter={council ? boardChannelFilter : undefined}
        onChannelFilterChange={council ? setBoardChannelFilter : undefined}
      />
    ),
    canvas: experiment ? <ExperimentSpecView snapshot={snapshot} /> : <BenchmarkCanvas snapshot={snapshot} />,
    changes: null,
    report: <Report snapshot={snapshot} />,
    inspector: agent && (council ? (
      <CouncilAgentInspector
        key={agent.id}
        snapshot={snapshot}
        agent={agent}
        usage={usage?.agents[agent.id]}
        usageLoaded={!!usage}
        usageError={usageError}
        retryUsage={retryUsage}
        select={setSelected}
        close={() => setSelected(null)}
      />
    ) : (
      <AgentInspector
        key={agent.id}
        snapshot={snapshot}
        agent={agent}
        usage={usage?.agents[agent.id]}
        usageLoaded={!!usage}
        usageError={usageError}
        retryUsage={retryUsage}
        close={() => setSelected(null)}
      />
    )),
  };
  if (presentation?.workspace) {
    return <AvatarStyleContext.Provider value={presentation.avatars ?? "portrait"}>
      {/* act only consults the command lock when a control invokes it. */}
      {/* eslint-disable-next-line react-hooks/refs */}
      {presentation.workspace(parts, {
        snapshot,
        usage,
        usageError,
        retryUsage,
        busy,
        act,
        leave,
        selectedAgentId: selected,
        selectAgent: setSelected,
        boardChannelFilter,
        setBoardChannelFilter,
        boardRecords: sharedBoardFeed.records,
        prRecords: sharedPrFeed.records,
      })}
    </AvatarStyleContext.Provider>;
  }
  return <>{parts.heading}{parts.error}{parts.metrics}{parts.scene}{parts.roster}<div className={styles.workGrid}>{parts.board}{parts.canvas}</div>{parts.changes}{parts.report}{parts.inspector}</>;

}

const archiveViews = ["Conversation", "Canvas"] as const;
const archiveTurnPage = 50;

export function LegacyArchive({ id, newSessionHref = "/", archiveHref = "/archive" }: { id: string; newSessionHref?: string; archiveHref?: string }) {
  const [state, setState] = useState<{ id: string; value?: LegacySnapshot; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<typeof archiveViews[number]>("Conversation");
  const [turnLimit, setTurnLimit] = useState(archiveTurnPage);
  const conversation = useRef<HTMLElement>(null);
  const current = state?.id === id ? state : undefined;
  const value = current?.value;
  useEffect(() => {
    let active = true;
    void legacyClient.get(id).then((value) => {
      if (active) setState({ id, value });
    }).catch((error: unknown) => {
      if (active) setState({ id, error: error instanceof Error ? error.message : "Could not load this saved run." });
    });
    return () => { active = false; };
  }, [id, attempt]);

  return <section className={styles.historicalRun} aria-label="Historical run">
    <header className={styles.historicalHeader}>
      <div className={styles.historicalTopline}>
        <a href={archiveHref}>‹ Back to archive</a>
        <span>Historical session · read only</span>
      </div>
      {value && <>
        <h2>{value.scenario.title}</h2>
        <div className={styles.historicalMeta}>
          <div>
            <span className={styles.historicalStatus} data-state={value.status}>{value.status}</span>
            <Timestamp value={value.createdAt} format="short" />
            <span>{value.agents.length} {value.agents.length === 1 ? "agent" : "agents"}</span>
          </div>
          <a href={`/api/chorus/sessions/${encodeURIComponent(id)}/export?format=json&includeJournals=true`} download>Export archived session with journals</a>
        </div>
      </>}
    </header>
    {current?.error && <div className={styles.viewError}>
      <RecordError message={current.error} />
      <button type="button" onClick={() => { setState(undefined); setAttempt((value) => value + 1); }}>Retry historical run</button>
    </div>}
    {value ? <>
      <div className={styles.specToolbar}>
        <div className={styles.specViews} role="group" aria-label="Historical views">
          {archiveViews.map((item) => <button type="button" key={item} aria-pressed={view === item} onClick={() => setView(item)}>
            {item}{item === "Conversation" && <small aria-hidden="true">{value.turns.length}</small>}
          </button>)}
        </div>
      </div>
      <section ref={conversation} className={styles.historicalContent} aria-label="Historical conversation" tabIndex={0} hidden={view !== "Conversation"}>
        {value.turns.length ? <>
          <ol className={styles.historicalTurns}>
            {value.turns.slice(0, turnLimit).map((turn, index) => <li key={index}>
              <article tabIndex={-1}>
                <header><strong>{turn.speakerName}</strong><small>Turn {turn.turnNumber}{turn.kind === "skipped" ? " · Skipped" : turn.kind === "judge" ? " · Judge" : ""}</small></header>
                <p>{turn.text}</p>
              </article>
            </li>)}
          </ol>
          {value.turns.length > turnLimit && <button type="button" className={styles.detailButton} onClick={() => {
            setTurnLimit((limit) => limit + archiveTurnPage);
            requestAnimationFrame(() => conversation.current?.querySelectorAll("article")[turnLimit]?.focus());
          }}>Show more turns</button>}
        </> : <p className={styles.empty}>This run has no recorded turns.</p>}
      </section>
      <section className={styles.historicalContent} aria-label="Historical canvas" tabIndex={0} hidden={view !== "Canvas"}>
        {value.canvas ? <Markdown>{value.canvas}</Markdown> : <p className={styles.empty}>This run has no saved canvas.</p>}
      </section>
    </> : !current?.error && <p role="status" className={styles.empty}>Loading saved session…</p>}
    <footer className={styles.historicalFoot}><a href={newSessionHref}>Start a new harness session</a></footer>
  </section>;
}

export function ArchiveBrowser() {
  const [sessions, setSessions] = useState<LegacySnapshot[]>([]);
  const [error, setError] = useState("");
  useEffect(() => { let active = true; void legacyClient.list().then((value) => { if (active) setSessions(value); }).catch((e: unknown) => { if (active) setError(String(e)); }); return () => { active = false; }; }, []);
  return <main className={styles.app}><header className={styles.header}><Link href="/" className={styles.brand}>The Chorus Project<span>Start a new harness session</span></Link></header><div className={styles.intro}><h1>Saved sessions</h1><p>Historical work remains readable and exportable under its original semantics.</p></div><RecordError message={error} />{sessions.map((session) => <article className={styles.panel} key={session.id}><h2><Link href={`/?session=${session.id}`}>{session.scenario.title}</Link></h2><p><Timestamp value={session.createdAt} /> · {session.agents.length} participants · {session.status}</p><small>{session.id}</small></article>)}</main>;
}

export function HarnessApp({ mode = "chorus", presentation }: { mode?: "chorus" | "nanoville"; presentation?: HarnessPresentation }) {
  const [catalog, setCatalog] = useState<HarnessCatalog | null>(null);
  const [problemId, setProblemId] = useState("");
  const [roster, setRoster] = useState<string[]>([]);
  const [adversaries, setAdversaries] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [judgeModel, setJudgeModel] = useState<string | null>(null);
  const [cap, setCap] = useState(10);
  const [judge, setJudge] = useState(false);
  const [profile, setProfile] = useState<string | null>(null);
  const [agentCategory, setAgentCategory] = useState("All");
  const [snapshot, setSnapshot] = useState<HarnessSnapshot | null>(null);
  const [legacyId, setLegacyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const latest = useRef<HarnessSnapshot | null>(null);
  const receive = useCallback((next: HarnessSnapshot) => {
    if (latest.current && (next.id !== latest.current.id || next.revision <= latest.current.revision)) return;
    latest.current = next;
    setSnapshot(next);
    localStorage.setItem(storageKey, next.id);
  }, []);
  useEffect(() => {
    let active = true;
    void client.catalog().then((value) => { if (active) { setCatalog(value); setProblemId(value.problems[0].id); setRoster(value.problems[0].participantIds); setModel(value.defaultModel); } }).catch((e: unknown) => { if (active) setError(String(e)); });
    const id = new URLSearchParams(window.location.search).get("session") || localStorage.getItem(storageKey);
    if (id) { void client.get(id).then((next) => { if (active) receive(next); }).catch((e: unknown) => { if (active) { if (e instanceof HarnessError && e.code === "NOT_FOUND") setLegacyId(id); else setError(String(e)); } }).finally(() => { if (active) setRestoring(false); }); }
    else { queueMicrotask(() => { if (active) setRestoring(false); }); }
    return () => { active = false; };
  }, [receive]);
  async function start() {
    if (!catalog) return;
    setBusy(true); setError("");
    try {
      const created = await client.createRun({ problemId, participantIds: roster, adversaryIds: adversaries, model, judgeModel, maxTurnsPerAgent: cap, judgeEnabled: judge });
      receive(created);
      receive(await client.command(created.id, "start"));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not start the session."); }
    finally { setBusy(false); }
  }
  function leave() { setSnapshot(null); latest.current = null; localStorage.removeItem(storageKey); const url = new URL(window.location.href); url.searchParams.delete("session"); window.history.replaceState({}, "", url); }
  const problem = catalog?.problems.find((p) => p.id === problemId);
  const selectedModel = catalog?.models.find((m) => m.id === model);
  const selectedJudgeModel = catalog?.models.find((m) => m.id === (judgeModel ?? model));
  const modelOptions = (catalog?.models ?? []).filter((m) => !m.hiddenFromPicker)
    .map((m) => ({ value: m.id, label: m.available === false ? `${m.label} · unavailable` : m.label }));
  // Hosts may limit the setup picker to agents that some problem uses; sessions keep their full roster.
  const problemAgentIds = new Set(catalog?.problems.flatMap((p) => p.participantIds) ?? []);
  const controls = presentation?.setupControls ?? {};
  const maxAgents = Math.min(50, controls.maxAgents ?? 50);
  const pickerAgents = (catalog?.agents ?? []).filter((agent) => presentation?.catalogAgents !== "problems" || problemAgentIds.has(agent.id));
  const inspected = pickerAgents.find((a) => a.id === profile);
  const agentCategories = catalog ? ["All", ...Array.from(new Set(pickerAgents.map((agent) => agent.domain).filter(Boolean))).sort()] : [];
  return <PortraitContext.Provider value={presentation?.portrait}><main className={`${styles.app} ${presentation?.className || ""}`}><header className={styles.header}><Link href="/" className={styles.brand}>{presentation?.brand || (mode === "nanoville" ? "nanoville" : "The Chorus Project")}</Link></header>
    {legacyId ? <LegacyArchive id={legacyId} /> : snapshot ? <LiveSession key={snapshot.id} snapshot={snapshot} receive={receive} mode={mode} leave={leave} presentation={presentation} /> : <><div className={styles.intro}><h1>Set up an experiment</h1><p>Choose a problem, assemble a team, and watch independent agents discuss, revise, and build a shared solution.</p></div><RecordError message={error} />{!catalog || restoring ? <p role="status">Connecting to Chorus…</p> : <div className={styles.setup}>{presentation?.setup && <div className={styles.setupPresentation}>{presentation.setup(pickerAgents.filter((agent) => roster.includes(agent.id)))}</div>}<section className={styles.configuration}><h2>01 · Choose a problem</h2><div className={styles.field}>Problem<WorkspaceSelect label="Problem" value={problemId} options={catalog.problems.map((p) => ({ value: p.id, label: p.title }))} onValueChange={(value) => { const p = catalog.problems.find((p) => p.id === value)!; setProblemId(p.id); setRoster(p.participantIds); setAdversaries([]); }} /></div>{problem && controls.problemStatement !== false && <><p className={styles.eyebrow}>{problem.domain}</p><details open><summary>Problem statement</summary><pre className={styles.statement}>{problem.statement}</pre></details></>}<h2>02 · Set the run</h2><div className={styles.field}>Model<WorkspaceSelect label="Model" value={model} onValueChange={setModel} options={modelOptions} /></div>{selectedModel?.available === false && <p role="status" className={styles.warning}>{selectedModel.unavailableReason}</p>}{selectedModel?.compatibilityNote && <p role="status" className={styles.warning}>{selectedModel.compatibilityNote}</p>}{controls.turnChoices ? <div className={styles.field}>Turns per agent<WorkspaceSelect label="Turns per agent" value={String(cap)} onValueChange={(value) => setCap(Number(value))} options={controls.turnChoices.map((turns) => ({ value: String(turns), label: `${turns} turns` }))} /></div> : <label className={styles.field}>Turns per agent<input type="number" aria-label="Turns per agent" min={1} max={100} value={cap} onChange={(e) => setCap(Number(e.target.value))} /></label>}<label className={styles.check}><input type="checkbox" checked={judge} onChange={(e) => setJudge(e.target.checked)} /> Final judge</label>{judge && <div className={styles.field}>Judge model<WorkspaceSelect label="Judge model" value={judgeModel ?? model} onValueChange={setJudgeModel} options={modelOptions} /></div>}<p className={styles.muted}>Judging starts after all agents finish or reach their turn cap.</p><div className={styles.startBox}><strong>{roster.length} agents × {cap} turns</strong><p>At most {roster.length * cap} contribution cycles.</p><button className={styles.primary} disabled={busy || roster.length < 2 || roster.length > maxAgents || !Number.isInteger(cap) || cap < 1 || cap > 100 || selectedModel?.available === false || (judge && selectedJudgeModel?.available === false)} onClick={() => void start()}>{busy ? "Starting…" : "Start session"}</button><small>{roster.length < 2 ? "Select at least two agents." : roster.length > maxAgents ? `Select at most ${maxAgents} agents.` : "A cycle can include up to three concise board posts."}</small></div></section><section><div className={styles.panelHeading}><div><h2>03 · Your team</h2><p className={styles.muted}>Relevant agents are selected for you. Add or remove anyone.</p></div><strong>{roster.length} selected</strong></div>{controls.categoryFilter !== false && <div className={styles.categoryGroup} role="group" aria-label="Filter agents by category">{agentCategories.map((category) => <button type="button" key={category} aria-pressed={agentCategory === category} className={agentCategory === category ? styles.categoryActive : ""} onClick={() => setAgentCategory(category)}>{category}</button>)}</div>}<div className={styles.catalogGrid}>{pickerAgents.filter((agent) => agentCategory === "All" || agent.domain === agentCategory).map((agent) => <article className={`${styles.personaCard} ${roster.includes(agent.id) ? styles.selected : ""}`} key={agent.id} role="button" tabIndex={0} aria-label={`View ${agent.name} profile`} onClick={(event) => { if ((event.target as HTMLElement).closest("input, label")) return; setProfile(agent.id); }} onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !(event.target as HTMLElement).closest("input, label")) { event.preventDefault(); setProfile(agent.id); } }}><div className={styles.personaSelect}><input type="checkbox" aria-label={`Select ${agent.name}`} checked={roster.includes(agent.id)} onChange={(e) => { setRoster(e.target.checked ? [...roster, agent.id] : roster.filter((id) => id !== agent.id)); if (!e.target.checked) setAdversaries(adversaries.filter((id) => id !== agent.id)); }} /><Portrait agent={agent} /><span><strong>{agent.name}</strong><small>{agent.role}</small></span></div>{roster.includes(agent.id) && controls.adversaries !== false && <label className={styles.adversary}><input type="checkbox" aria-label={`${agent.name} private adversary`} checked={adversaries.includes(agent.id)} onChange={(e) => setAdversaries(e.target.checked ? [...adversaries, agent.id] : adversaries.filter((id) => id !== agent.id))} /> Private adversary</label>}</article>)}</div>{inspected && <ProfileDialog agent={inspected} close={() => setProfile(null)} /> }</section></div>}</>}
  </main></PortraitContext.Provider>;
}
