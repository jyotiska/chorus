"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  BookOpen,
  CheckCheck,
  CircleStop,
  Code2,
  Columns2,
  Ellipsis,
  FileText,
  Gauge,
  GitBranch,
  Globe,
  Link as LinkIcon,
  MessagesSquare,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Terminal,
  Users,
} from "lucide-react";
import {
  AgentAvatar,
  CouncilInteractionMap,
  SessionUsageView,
  ExperimentRepositoryView,
  OpenCanvasContext,
  OpenCodeBranchContext,
  isCouncilSession,
  type WorkspaceParts,
  type RunControls,
} from "@/lib/api/chorus/harness-workspace";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { harness, message, sessionHref, Shell, Sheet } from "./shell";
import { CouncilStudioStatus, formatUsagePill, RunProgress } from "./session-summary";
import { RepositoryRuntime } from "./runtime";
import { modKey, type Command } from "./command-palette";

type Tab = "Board" | "Split" | "Canvas" | "Repository" | "Results" | "Browser" | "Terminal";
type SideTab = "Canvas" | "Participants" | "Usage";
// Kept from the earlier split view, so a reader's open or closed choice carries over.
const sidePreferenceKey = "chorus.harness.boardSplit";
const sideTabKey = "chorus.harness.sideTab";
const splitRatioKey = "chorus.studio.splitRatio";
// The side pane needs room for a readable main pane beside its 396px.
const sidePaneRoom = 860;
// Studio Split (Observatory + Live Preview) is available on desktop widths >= 960px.
const splitViewRoom = 960;

/** The side pane sits beside the Board/Observatory; Split, Preview, Code, Results and Terminal need the width. */
const besideSide = (tab: Tab) => tab === "Board";

function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

export function LiveWorkspace({
  parts,
  controls,
  initialError,
}: {
  parts: WorkspaceParts;
  controls: RunControls;
  initialError: string;
}) {
  const {
    snapshot,
    usage,
    usageError,
    retryUsage,
    act,
    busy,
    leave,
    selectedAgentId,
    selectAgent,
    boardChannelFilter,
    setBoardChannelFilter,
    boardRecords,
    prRecords,
  } = controls;
  const experiment = snapshot.experiment;
  const deepswe = experiment?.deepswe;
  const council = isCouncilSession(snapshot);
  const isDeliverablesCouncil = council && experiment?.workspaceMode === "deliverables";
  const documentName = experiment ? "SPEC.md" : "Canvas";
  const finished =
    !council && ["completed", "stopped", "killed", "judge_failed", "verify_failed"].includes(snapshot.status);
  let outcome = "Run finished";
  if (snapshot.status === "idle") outcome = "Idle";
  else if (snapshot.status === "killed") outcome = "Killed";
  else if (snapshot.status === "judge_failed") outcome = "Judge failed";
  else if (snapshot.status === "verify_failed") outcome = "Ungraded";
  else if (deepswe?.result) outcome = deepswe.result.reward === 1 ? "Passed" : "Failed";
  else if (experiment) outcome = "Report ready";
  else if (snapshot.verification) outcome = `Solution ${snapshot.verification.status}`;
  const active =
    snapshot.status === "running" || snapshot.status === "reviewing";
  const canPauseExperiment = snapshot.status === "running" && !deepswe &&
    (experiment?.phase === "plan" || experiment?.phase === "build");
  const canKill = experiment &&
    (active || ["idle", "paused", "judge_failed", "verify_failed"].includes(snapshot.status));
  const [tab, setTab] = useState<Tab>(() => (finished && !council ? "Results" : "Board"));
  const [repositoryOpened, setRepositoryOpened] = useState(false);
  const [runtimeOpened, setRuntimeOpened] = useState(() => isDeliverablesCouncil);
  const [terminalOpened, setTerminalOpened] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [drawer, setDrawer] = useState<"Participants" | "Usage" | "Problem statement" | null>(null);
  const [codeTarget, setCodeTarget] = useState<{ branch?: string; path?: string; nonce: number }>({ nonce: 0 });
  const [notice, setNotice] = useState("");
  const canvasOpener = useRef<HTMLButtonElement | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const confirmKill = useRef(false);
  const killDialog = useRef<HTMLDialogElement>(null);
  const boardButton = useRef<HTMLButtonElement>(null);
  const canvasButton = useRef<HTMLButtonElement>(null);
  const panes = useRef<HTMLDivElement>(null);
  const [roomForSide, setRoomForSide] = useState(false);
  const [roomForSplit, setRoomForSplit] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= splitViewRoom : true,
  );
  const [splitRatio, setSplitRatio] = useState(() => {
    if (typeof window === "undefined") return 48;
    const saved = Number(localStorage.getItem(splitRatioKey));
    return Number.isFinite(saved) && saved >= 30 && saved <= 70 ? saved : 48;
  });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [sideChoice, setSideChoice] = useState(
    () => typeof window === "undefined" || localStorage.getItem(sidePreferenceKey) !== "closed",
  );
  const [sideTab, setSideTab] = useState<SideTab>(() => {
    const saved = typeof window === "undefined" ? null : localStorage.getItem(sideTabKey);
    if (council) return saved === "Usage" ? "Usage" : "Participants";
    return saved === "Participants" || saved === "Usage" ? saved : "Canvas";
  });
  const effectiveSideTab: SideTab = council && sideTab === "Canvas" ? "Participants" : sideTab;

  useEffect(() => {
    if (!panes.current) return;
    const updateSizes = (width: number) => {
      setRoomForSide(width >= sidePaneRoom);
      setRoomForSplit(window.innerWidth >= splitViewRoom);
    };
    updateSizes(panes.current.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => updateSizes(entry.contentRect.width));
    observer.observe(panes.current);
    return () => observer.disconnect();
  }, []);

  const mainCommit = experiment?.frozen?.mainCommit ?? experiment?.repository.mainCommit ?? "";

  // Lightweight deliverables probe when council deliverables runtime isn't yet mounted.
  useEffect(() => {
    if (!isDeliverablesCouncil || runtimeOpened || !mainCommit) return;
    let cancelled = false;
    harness
      .deliverables(snapshot.id, mainCommit)
      .then((list) => {
        if (!cancelled) {
          setPreviewReady(list.files.some((file) => file.kind === "html" || file.kind === "markdown"));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isDeliverablesCouncil, mainCommit, runtimeOpened, snapshot.id]);

  const effectiveTab: Tab = tab === "Split" && (!council || !roomForSplit) ? "Board" : tab;
  const sideAvailable = roomForSide && besideSide(effectiveTab);
  const sideVisible = sideAvailable && sideChoice;
  const sideLabel = sideVisible ? "Hide side pane" : "Show side pane";
  const inSplit = council && effectiveTab === "Split";
  const showBoard = effectiveTab === "Board" || inSplit;
  const showBrowser = effectiveTab === "Browser" || inSplit;
  const runtimeView: "Browser" | "Terminal" | null =
    showBrowser ? "Browser" : effectiveTab === "Terminal" ? "Terminal" : null;

  const handlePreviewReady = useCallback((ready: boolean) => {
    setPreviewReady(ready);
  }, []);

  function openCodeBranch(branch: string, path?: string) {
    setRepositoryOpened(true);
    setCodeTarget((prev) => ({ branch, path, nonce: prev.nonce + 1 }));
    setTab("Repository");
    selectAgent(null);
    setDrawer(null);
  }

  function chooseSide(open: boolean) {
    setSideChoice(open);
    localStorage.setItem(sidePreferenceKey, open ? "open" : "closed");
  }
  function showSideTab(next: SideTab) {
    setSideTab(next);
    localStorage.setItem(sideTabKey, next);
  }
  /** Participants and Usage open in the side pane when it fits, otherwise in a sheet. */
  function inspect(next: "Participants" | "Usage") {
    if (sideAvailable) {
      chooseSide(true);
      showSideTab(next);
    } else setDrawer(next);
  }
  const view = (next: Tab) => () => {
    if (next === "Repository") setRepositoryOpened(true);
    if (next === "Browser" || next === "Split" || next === "Terminal") setRuntimeOpened(true);
    if (next === "Terminal") setTerminalOpened(true);
    setTab(next);
  };

  function startSplitDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!panes.current) return;
    event.preventDefault();
    const container = panes.current;
    const rect = container.getBoundingClientRect();
    setDraggingSplit(true);
    function onMove(moveEvent: PointerEvent) {
      const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(30, Math.min(70, Math.round(pct)));
      setSplitRatio(clamped);
      localStorage.setItem(splitRatioKey, String(clamped));
    }
    function onUp() {
      setDraggingSplit(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const mainTabs: { id: Tab; label: string; icon: ReactNode; count?: number; readyDot?: boolean }[] = council
    ? [
        { id: "Board", label: "Observatory", icon: <MessagesSquare />, count: snapshot.boardCount },
        ...(roomForSplit ? [{ id: "Split" as Tab, label: "Split", icon: <Columns2 /> }] : []),
        { id: "Browser", label: "Preview", icon: <Globe />, readyDot: previewReady },
        { id: "Repository", label: "Code", icon: <Code2 /> },
      ]
    : [
        { id: "Board", label: "Board", icon: <MessagesSquare />, count: snapshot.boardCount },
        ...(!sideVisible ? [{ id: "Canvas" as Tab, label: documentName, icon: <FileText /> }] : []),
        ...(experiment ? [{ id: "Repository" as Tab, label: "Repository", icon: <GitBranch /> }] : []),
        { id: "Results", label: "Results", icon: <CheckCheck /> },
      ];
  const mod = modKey();
  const viewKey = (index: number) => (mod === "⌘" ? ["⌃", String(index + 1)] : ["Alt", String(index + 1)]);

  // Keyboard: Cmd/Ctrl+\ toggles the side pane, Ctrl+1–4 (Alt+1–4 off macOS) picks a view,
  // and J/K move between Board posts when no field has focus. Browsers keep Cmd+1–9 for tabs.
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (event) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === "\\") {
        if (!sideAvailable) return;
        event.preventDefault();
        chooseSide(!sideVisible);
        return;
      }
      const digit = /^Digit([1-9])$/.exec(event.code);
      const viewChord = mod === "⌘" ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey;
      if (digit && viewChord && !event.shiftKey && !event.metaKey) {
        const target = mainTabs[Number(digit[1]) - 1];
        if (!target) return;
        event.preventDefault();
        view(target.id)();
        return;
      }
      if ((event.key === "j" || event.key === "k") && !event.metaKey && !event.ctrlKey && !event.altKey
        && showBoard && !isTyping(event.target) && !document.querySelector("dialog[open]")) {
        const posts = [...document.querySelectorAll<HTMLElement>(".board-pane article[id]")];
        if (!posts.length) return;
        const current = posts.findIndex((post) => post.contains(document.activeElement));
        const index = current < 0 ? 0 : current + (event.key === "j" ? 1 : -1);
        const next = posts[Math.max(0, Math.min(posts.length - 1, index))];
        event.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
      }
    };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(
        new URL(sessionHref(snapshot.id), location.origin).href,
      );
      setNotice("Session link copied");
    } catch (e) {
      setNotice(`Could not copy link. ${message(e)}`);
    }
  }
  async function newSession() {
    if (experiment || !active || (await act("pause"))) leave();
  }

  const usagePillText = formatUsagePill(usage);
  const workingCount = snapshot.workers.filter(
    ({ state }) => state === "running" || state === "waiting_model" || state === "waiting_lock",
  ).length;

  const actions = (
    <>
      {council && (
        <button
          type="button"
          className="studio-usage-pill"
          aria-label={`Session usage: ${usagePillText}`}
          title="View token usage and cost"
          onClick={() => inspect("Usage")}
        >
          <Gauge aria-hidden="true" />
          <span>{usagePillText}</span>
        </button>
      )}
      {snapshot.status === "ready" && (
        <button disabled={busy} onClick={() => void act("start")}>
          <Play />
          {deepswe ? "Start DeepSWE run" : experiment ? "Start experiment" : "Start session"}
        </button>
      )}
      {active && !experiment && (
        <button disabled={busy} onClick={() => void act("pause")}>
          <Pause />
          Pause
        </button>
      )}
      {snapshot.status === "paused" && (
        <button disabled={busy} onClick={() => void act("resume")}>
          <Play />
          Resume
        </button>
      )}
      {experiment && snapshot.status === "judge_failed" && (
        <button disabled={busy} onClick={() => void act("retry_judge")}>Retry judge</button>
      )}
      {deepswe && snapshot.status === "verify_failed" && (
        <button disabled={busy} onClick={() => { setTab("Results"); void act("retry_verification"); }}>Retry verification</button>
      )}
      <DropdownMenu onOpenChangeComplete={(open) => {
        if (!open && confirmKill.current) {
          confirmKill.current = false;
          menuTrigger.current?.focus();
          killDialog.current?.showModal();
        }
      }}>
        <DropdownMenuTrigger ref={menuTrigger} className="icon-btn" aria-label="Run actions" title="Run actions">
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="run-actions-menu">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="run-menu-model" title={snapshot.config.model}>
              Model <code>{snapshot.config.model}</code>
            </DropdownMenuLabel>
            <DropdownMenuItem onClick={() => void copy()}><LinkIcon /> Copy session link</DropdownMenuItem>
            {(council || experiment?.rubric === "deliverable-v1" || deepswe) && (
              <DropdownMenuItem onClick={() => setDrawer("Problem statement")}><FileText /> View problem statement</DropdownMenuItem>
            )}
            {!experiment && !finished && !snapshot.endedEarly && (
              <DropdownMenuItem disabled={busy} onClick={() => void act("stop")}>Stop and evaluate</DropdownMenuItem>
            )}
            {canPauseExperiment && (
              <DropdownMenuItem disabled={busy} onClick={() => void act("pause")}>
                <Pause /> {council ? "Pause" : "Pause experiment"}
              </DropdownMenuItem>
            )}
            {council && snapshot.status === "paused" && (
              <DropdownMenuItem disabled={busy} onClick={() => void act("resume")}>
                <Play /> Resume
              </DropdownMenuItem>
            )}
            {canKill && <DropdownMenuItem variant="destructive" disabled={busy} onClick={() => { confirmKill.current = true; }}>
              <CircleStop /> {council ? "Stop / Kill" : "Kill experiment"}
            </DropdownMenuItem>}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  const commands: Command[] = [
    ...(snapshot.status === "ready" ? [{ id: "start", group: "Run", label: council ? "Start" : deepswe ? "Start DeepSWE run" : experiment ? "Start experiment" : "Start session", icon: <Play />, disabled: busy, run: () => void act("start") }] : []),
    ...(active && !experiment ? [{ id: "pause", group: "Run", label: "Pause", icon: <Pause />, disabled: busy, run: () => void act("pause") }] : []),
    ...(canPauseExperiment ? [{ id: "pause", group: "Run", label: council ? "Pause" : "Pause experiment", icon: <Pause />, disabled: busy, run: () => void act("pause") }] : []),
    ...(snapshot.status === "paused" ? [{ id: "resume", group: "Run", label: "Resume", icon: <Play />, disabled: busy, run: () => void act("resume") }] : []),
    ...(experiment && snapshot.status === "judge_failed" ? [{ id: "retry-judge", group: "Run", label: "Retry judge", disabled: busy, run: () => void act("retry_judge") }] : []),
    { id: "copy", group: "Run", label: "Copy session link", icon: <LinkIcon />, run: () => void copy() },
    ...(canKill ? [{ id: "kill", group: "Run", label: council ? "Stop / Kill…" : "Kill experiment…", icon: <CircleStop />, danger: true, disabled: busy, run: () => killDialog.current?.showModal() }] : []),
    ...mainTabs.map((item, index) => ({ id: `view-${item.id}`, group: "Views", label: item.label, icon: item.icon, keys: viewKey(index), hint: item.id === "Results" && finished ? outcome : undefined, run: view(item.id) })),
    ...(!council && sideVisible ? [{ id: "view-canvas", group: "Views", label: `${documentName} in side pane`, icon: <FileText />, run: () => showSideTab("Canvas") }] : []),
    ...(experiment && !deepswe ? [
      ...(!council ? [{ id: "view-browser", group: "Views", label: "Browser", icon: <Globe />, run: view("Browser") }] : []),
      ...(!isDeliverablesCouncil ? [{ id: "view-terminal", group: "Views", label: "Terminal", icon: <Terminal />, run: view("Terminal") }] : []),
    ] : []),
    ...(sideAvailable ? [{ id: "side", group: "Views", label: sideLabel, icon: sideVisible ? <PanelRightClose /> : <PanelRightOpen />, keys: [mod, "\\"], run: () => chooseSide(!sideVisible) }] : []),
    { id: "participants", group: "Views", label: "Participants", icon: <Users />, hint: `${snapshot.agents.length} agents`, run: () => inspect("Participants") },
    { id: "usage", group: "Views", label: "Usage", icon: <Gauge />, run: () => inspect("Usage") },
  ];

  const sideTabs: { id: SideTab; label: string; icon: ReactNode; count?: number }[] = [
    ...(!council ? [{ id: "Canvas" as SideTab, label: documentName, icon: <FileText /> }] : []),
    { id: "Participants", label: "Participants", icon: <Users />, count: snapshot.agents.length },
    { id: "Usage", label: "Usage", icon: <Gauge /> },
  ];

  const councilInspecting = council && Boolean(selectedAgentId);
  const panesClass = [
    "work-panes",
    sideVisible ? "beside" : "",
    sideVisible && councilInspecting ? "council-inspecting" : "",
    inSplit ? "studio-split" : "",
    draggingSplit ? "studio-split-dragging" : "",
  ].filter(Boolean).join(" ");

  const panesStyle = inSplit
    ? ({ "--split-left": `${splitRatio}%` } as CSSProperties)
    : undefined;

  return (
    <OpenCodeBranchContext.Provider value={openCodeBranch}>
    <Shell
      title={snapshot.problem.title}
      commands={commands}
      snapshot={snapshot}
      council={council}
      customStatus={council ? <CouncilStudioStatus snapshot={snapshot} /> : undefined}
      headerDetails={council ? undefined : <RunProgress snapshot={snapshot} usage={usage} active={active} />}
      actions={actions}
      onNew={() => void newSession()}
      busy={busy}
    >
      <div className={`workspace-tabs${council ? " studio-workspace-tabs" : ""}`}>
        <nav aria-label="Session views" className={council ? "studio-view-switcher" : undefined}>
          {mainTabs.map((item, index) => (
            <button
              key={item.id}
              ref={item.id === "Board" ? boardButton : item.id === "Canvas" ? canvasButton : undefined}
              className={item.id === "Results" ? "results-tab" : undefined}
              aria-label={item.label}
              title={`${item.id === "Results" && finished ? outcome : item.label} (${viewKey(index).join("")})`}
              aria-current={effectiveTab === item.id ? "page" : undefined}
              onClick={() => {
                if (item.id === "Canvas") canvasOpener.current = null;
                view(item.id)();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.count !== undefined && <small className="tab-count" aria-hidden="true">{item.count}</small>}
              {item.readyDot && (
                <span className="preview-ready-dot" aria-hidden="true" title="Preview ready" />
              )}
              {item.id === "Results" && finished && effectiveTab !== "Results" && (
                <span className="result-outcome" data-state={snapshot.status} role="status">
                  <span className="sr-only">{outcome}</span>
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className="inspect-buttons">
          {!sideVisible && <>
            <button
              aria-label={`Participants (${snapshot.agents.length})`}
              aria-haspopup={sideAvailable ? undefined : "dialog"}
              title="Participants"
              onClick={() => inspect("Participants")}
            >
              <Users />
            </button>
            <button aria-label="Usage" aria-haspopup={sideAvailable ? undefined : "dialog"} title="Usage" onClick={() => inspect("Usage")}>
              <Gauge />
            </button>
          </>}
          {experiment && !deepswe && (!council || !isDeliverablesCouncil) && <>
            <span className="inspect-divider" aria-hidden="true" />
            {!council && (
              <button aria-label="Browser" title="Browser" aria-pressed={effectiveTab === "Browser"} onClick={view("Browser")}>
                <Globe />
              </button>
            )}
            <button aria-label="Terminal" title="Terminal" aria-pressed={effectiveTab === "Terminal"} onClick={view("Terminal")}>
              <Terminal />
            </button>
          </>}
          {sideAvailable && (
            <button aria-label={sideLabel} title={`${sideLabel} (${mod}\\)`} aria-pressed={sideVisible} onClick={() => chooseSide(!sideVisible)}>
              {sideVisible ? <PanelRightClose /> : <PanelRightOpen />}
            </button>
          )}
        </div>
      </div>
      {initialError && snapshot.status === "ready" && (
        <p role="alert">{initialError}</p>
      )}
      {parts.error}
      {notice && (
        <p className="inline-notice" role="status">
          {notice}
        </p>
      )}
      {council && effectiveTab === "Board" && (
        <div className="studio-observatory-map">
          <CouncilInteractionMap
            key={`observatory-${snapshot.id}`}
            snapshot={snapshot}
            usage={usage}
            boardRecords={boardRecords}
            prRecords={prRecords}
            selectedAgentId={selectedAgentId}
            activeChannelFilter={boardChannelFilter}
            onSelectAgent={(id) => selectAgent(id)}
            onSelectChannel={(channel) => setBoardChannelFilter(channel)}
            onOpenMainCode={() => openCodeBranch("main")}
          />
        </div>
      )}
      <div ref={panes} className={panesClass} style={panesStyle}>
        <div className="board-pane" hidden={!showBoard}>
          {inSplit && (
            <>
              <div className="studio-council-strip" aria-label="Council roster strip">
                <div className="studio-strip-avatars">
                  {snapshot.agents.map((agent) => {
                    const worker = snapshot.workers.find((item) => item.agentId === agent.id);
                    const working = worker?.state === "running" || worker?.state === "waiting_model" || worker?.state === "waiting_lock";
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        className="studio-strip-avatar-btn"
                        aria-label={`Inspect ${agent.name}`}
                        title={`${agent.name}${agent.role ? ` · ${agent.role}` : ""}`}
                        onClick={() => selectAgent(agent.id)}
                      >
                        <AgentAvatar agent={agent} agents={snapshot.agents} size={22} working={working} />
                      </button>
                    );
                  })}
                </div>
                <span className="studio-strip-meta">
                  {snapshot.agents.length} {snapshot.agents.length === 1 ? "agent" : "agents"}
                  {workingCount > 0 ? ` · ${workingCount} working` : ""}
                </span>
                <button
                  type="button"
                  className="studio-strip-btn"
                  onClick={() => setDrawer("Participants")}
                >
                  Council
                </button>
              </div>
              <div className="studio-split-map">
                <CouncilInteractionMap
                  key={`split-${snapshot.id}`}
                  snapshot={snapshot}
                  usage={usage}
                  boardRecords={boardRecords}
                  prRecords={prRecords}
                  selectedAgentId={selectedAgentId}
                  activeChannelFilter={boardChannelFilter}
                  onSelectAgent={(id) => selectAgent(id)}
                  onSelectChannel={(channel) => setBoardChannelFilter(channel)}
                  onOpenMainCode={() => openCodeBranch("main")}
                  compact
                  defaultCollapsed
                />
              </div>
            </>
          )}
          <OpenCanvasContext.Provider
            value={
              council
                ? null
                : sideVisible
                ? (opener) => {
                    canvasOpener.current = opener;
                    showSideTab("Canvas");
                  }
                : (opener) => {
                    canvasOpener.current = opener;
                    setTab("Canvas");
                    requestAnimationFrame(() => canvasButton.current?.focus());
                  }
            }
          >
            {parts.board}
          </OpenCanvasContext.Provider>
        </div>
        {inSplit && (
          <div
            className="studio-split-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize split panes"
            aria-valuemin={30}
            aria-valuemax={70}
            aria-valuenow={splitRatio}
            tabIndex={0}
            onPointerDown={startSplitDrag}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                setSplitRatio((v) => Math.max(30, v - 4));
              } else if (event.key === "ArrowRight") {
                event.preventDefault();
                setSplitRatio((v) => Math.min(70, v + 4));
              }
            }}
          />
        )}
        {/* One SPEC.md container for both places, so its view and open changes survive moving between them. */}
        {!council && (
          <div className={`canvas-pane spec-pane${sideVisible ? " in-side" : ""}`}
            hidden={!(effectiveTab === "Canvas" || (sideVisible && effectiveSideTab === "Canvas"))}>
            {effectiveTab === "Canvas" && (
              <div className="pane-tools">
                <button
                  onClick={() => {
                    setTab("Board");
                    const opener = canvasOpener.current;
                    canvasOpener.current = null;
                    requestAnimationFrame(() =>
                      (opener?.isConnected ? opener : boardButton.current)?.focus(
                        { preventScroll: true },
                      ),
                    );
                  }}
                >
                  <BookOpen />
                  Back to board
                </button>
              </div>
            )}
            {parts.canvas}
            {parts.changes}
          </div>
        )}
        {!council && (
          <div className="report-pane" hidden={effectiveTab !== "Results"}>
            {parts.report}
          </div>
        )}
        {experiment && repositoryOpened && (
          <div className="repository-pane" hidden={effectiveTab !== "Repository"}>
            <ExperimentRepositoryView
              snapshot={snapshot}
              visible={effectiveTab === "Repository"}
              requestedBranch={codeTarget.branch}
              requestedPath={codeTarget.path}
              requestNonce={codeTarget.nonce}
            />
          </div>
        )}
        {experiment && runtimeOpened && (
          <RepositoryRuntime
            key={snapshot.id}
            id={snapshot.id}
            view={runtimeView}
            terminalOpened={terminalOpened}
            workspaceMode={experiment.workspaceMode ?? null}
            mainCommit={mainCommit}
            runtimeReset={() => setTerminalOpened(false)}
            onPreviewReady={handlePreviewReady}
          />
        )}
        {sideVisible && (
          <aside className={`side-pane${effectiveSideTab === "Canvas" ? " tabs-only" : ""}${councilInspecting ? " council-inspector-pane" : ""}`} aria-label="Side pane">
            {councilInspecting ? (
              parts.inspector
            ) : (
              <>
                <nav className="side-tabs" aria-label="Side pane views">
                  {sideTabs.map((item) => (
                    <button key={item.id} aria-label={item.label} aria-current={effectiveSideTab === item.id ? "page" : undefined} onClick={() => showSideTab(item.id)}>
                      {item.icon}
                      {item.label}
                      {item.count !== undefined && <small className="tab-count" aria-hidden="true">{item.count}</small>}
                    </button>
                  ))}
                </nav>
                {effectiveSideTab !== "Canvas" && <div className={`side-content side-${effectiveSideTab.toLowerCase()}`} role="region" aria-label={effectiveSideTab}>
                  {effectiveSideTab === "Participants" ? parts.roster
                    : <SessionUsageView usage={usage} error={usageError} retry={retryUsage} />}
                </div>}
              </>
            )}
          </aside>
        )}
      </div>
      {councilInspecting && !sideVisible && (
        <aside className="council-inspector-slideover" aria-label="Agent inspector">
          {parts.inspector}
        </aside>
      )}
      {drawer && !(councilInspecting && drawer === "Participants") && (
        <Sheet key={drawer} title={drawer} className={drawer === "Participants" ? "participants-sheet" : undefined}
          close={() => setDrawer((current) => current === drawer ? null : current)}>
          {drawer === "Participants" ? parts.roster : drawer === "Problem statement"
            ? <p className="saved-statement">{snapshot.problem.statement}</p>
            : <SessionUsageView usage={usage} error={usageError} retry={retryUsage} />}
        </Sheet>
      )}
      {experiment && (
        <dialog
          ref={killDialog}
          className="kill-confirmation"
          aria-labelledby="kill-title"
          aria-describedby="kill-description"
          role="alertdialog"
        >
          <h2 id="kill-title">{council ? "Stop council session?" : "Kill experiment?"}</h2>
          <p id="kill-description">Active work will stop. The repository and recorded activity will be preserved.</p>
          <form method="dialog">
            <button className="subtle-btn" autoFocus>Cancel</button>
            <button
              className="danger-btn"
              type="button"
              disabled={!canKill || busy}
              onClick={() => {
                killDialog.current?.close();
                void act("kill");
              }}
            >
              {council ? "Stop / Kill" : "Kill experiment"}
            </button>
          </form>
        </dialog>
      )}
      {!council && parts.inspector}
    </Shell>
    </OpenCodeBranchContext.Provider>
  );
}
