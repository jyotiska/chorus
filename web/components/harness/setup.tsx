"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  FlaskConical,
  Gamepad2,
  GitBranch,
  KanbanSquare,
  LineChart,
  Search,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import {
  type ExperimentCatalog,
  type ExperimentConfig,
  type GeneratedPersona,
  type HarnessCatalog,
  type HarnessSnapshot,
  type Persona,
  type TeamGeneration,
} from "@/lib/api/chorus/harness-client";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Portrait, ProfileDialog } from "@/lib/api/chorus/harness-workspace";
import { Kbd, modKey } from "./command-palette";
import { harness, Mark, message, Sheet } from "./shell";
import { TeamReviewStep } from "./team-review";

const noSubscription = () => () => {};

type ReasoningChoice = "" | NonNullable<ExperimentConfig["reasoningEffort"]>;

const reasoningOptions: { value: ReasoningChoice; label: string; shortLabel: string }[] = [
  { value: "", label: "Default reasoning", shortLabel: "Default" },
  { value: "none", label: "None", shortLabel: "None" },
  { value: "low", label: "Low", shortLabel: "Low" },
  { value: "medium", label: "Medium", shortLabel: "Medium" },
  { value: "high", label: "High", shortLabel: "High" },
  { value: "xhigh", label: "Extra high", shortLabel: "Extra high" },
];

type ShowcaseStarter = {
  id: string;
  badge: string;
  title: string;
  prompt: string;
  icon: "game" | "pricing" | "rfc" | "retro";
};

const SHOWCASE_STARTERS: ShowcaseStarter[] = [
  {
    id: "arcade-roguelite",
    badge: "Arcade Game · HTML5 Canvas",
    title: "Neon Asteroid-Mining Roguelite",
    prompt:
      "Build a polished neon asteroid-mining roguelite in HTML5 Canvas with WebAudio synth SFX, upgrade shop between waves, particle effects, and high-score HUD.",
    icon: "game",
  },
  {
    id: "pricing-simulator",
    badge: "Pricing Simulator · Interactive HTML",
    title: "B2B SaaS Pricing & GTM Dossier",
    prompt:
      "Create an interactive B2B SaaS pricing & unit-economics simulator + executive GTM proposal as a designed multi-section HTML dossier.",
    icon: "pricing",
  },
  {
    id: "migration-rfc",
    badge: "Migration RFC · Doc + Diagram",
    title: "Event-Streaming Architecture RFC",
    prompt:
      "Draft a battle-tested engineering RFC and interactive architecture explainer for migrating a monolith to multi-tenant event streaming, including a skeptical SRE pre-mortem.",
    icon: "rfc",
  },
  {
    id: "retro-tracker",
    badge: "Retro Tracker · Full-Stack App",
    title: "Collaborative Sprint Retro Board",
    prompt:
      "Build a collaborative sprint retro & action-item board with voting, columns, filters, and SQLite persistence.",
    icon: "retro",
  },
];

function StarterIcon({ icon }: { icon: ShowcaseStarter["icon"] }) {
  switch (icon) {
    case "game":
      return <Gamepad2 aria-hidden="true" />;
    case "pricing":
      return <LineChart aria-hidden="true" />;
    case "rfc":
      return <GitBranch aria-hidden="true" />;
    case "retro":
      return <KanbanSquare aria-hidden="true" />;
  }
}

function ModelPicker({
  id,
  label,
  value,
  selectedLabel,
  select,
  warning,
  note,
  sharedWarning,
  options,
}: {
  id: string;
  label: string;
  value: string;
  selectedLabel?: string;
  select: (value: string) => void;
  warning?: string;
  note?: string | null;
  sharedWarning?: string;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="setting-field">
      <label htmlFor={id}>{label}</label>
      <Select value={value} items={options} onValueChange={(next) => next !== null && select(next)}>
        <SelectTrigger
          id={id}
          aria-invalid={Boolean(warning || sharedWarning) || undefined}
          aria-describedby={[
            warning ? `${id}-warning` : sharedWarning,
            note ? `${id}-note` : undefined,
          ].filter(Boolean).join(" ") || undefined}
        >
          <SelectValue>{selectedLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end" alignItemWithTrigger={false} className="w-auto min-w-(--anchor-width) max-w-(--available-width)">
          {options.map((item) => (
            <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {warning && <p id={`${id}-warning`} role="status" className="notice">{warning}</p>}
      {note && <p id={`${id}-note`} role="status" className="notice">{note}</p>}
    </div>
  );
}

function CouncilLauncher({
  catalog,
  previousRun,
  start,
}: {
  catalog: ExperimentCatalog;
  previousRun: HarnessSnapshot | null;
  start: (run: HarnessSnapshot) => Promise<void>;
}) {
  const previous = previousRun?.config;
  const mod = useSyncExternalStore(noSubscription, modKey, () => "⌘");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(previous?.model ?? catalog.defaultModel);
  const [reasoning, setReasoning] = useState<ReasoningChoice>(previous?.reasoningEffort ?? "medium");
  const [teamInfoOpen, setTeamInfoOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [workspaceOverride, setWorkspaceOverride] = useState<"" | "deliverables" | "webapp">("");
  const [maxBudgetUSD, setMaxBudgetUSD] = useState("");
  const [publicChecks, setPublicChecks] = useState(false);
  const [assembled, setAssembled] = useState<{
    team: TeamGeneration;
    agents: GeneratedPersona[];
    dirty: boolean;
    statement: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const generationRequest = useRef<AbortController | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => {
    generationRequest.current?.abort();
    generationRequest.current = null;
  }, []);

  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(88, Math.min(el.scrollHeight, 260))}px`;
  }, [prompt, assembled]);

  const checkProfile = catalog.publicCheckProfile;
  const selectedModel = catalog.models.find((item) => item.id === model);
  const supportsReasoning = Boolean(selectedModel && selectedModel.provider !== "ollama");
  const modelOptions = catalog.models
    .filter((item) => !item.hiddenFromPicker)
    .map((item) => ({
      value: item.id,
      label: item.label + (item.available === false ? " · unavailable" : ""),
    }));
  const modelWarning = selectedModel?.available === false
    ? selectedModel.unavailableReason || "This model is unavailable."
    : undefined;

  const trimmedPrompt = prompt.trim();
  const statementLimit = catalog.customStatementMaxBytes;
  const statementBytes = new TextEncoder().encode(prompt).length;
  const statementError =
    statementLimit > 0 && statementBytes > statementLimit
      ? "Shorten the prompt to fit the limit."
      : "";
  const parsedBudget = maxBudgetUSD.trim() ? Number(maxBudgetUSD) : undefined;
  const invalidBudget =
    parsedBudget !== undefined && (!Number.isFinite(parsedBudget) || parsedBudget <= 0 || parsedBudget > 1000);

  const canAssemble =
    !busy &&
    !generating &&
    Boolean(trimmedPrompt) &&
    !statementError &&
    Boolean(selectedModel) &&
    !modelWarning &&
    !invalidBudget;

  function cancelGeneration() {
    generationRequest.current?.abort();
    generationRequest.current = null;
    setGenerating(false);
  }

  function applyStarter(starter: ShowcaseStarter) {
    if (generating) cancelGeneration();
    setPrompt(starter.prompt);
    setError("");
    requestAnimationFrame(() => {
      const el = promptRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(starter.prompt.length, starter.prompt.length);
      }
    });
  }

  async function assembleTeam() {
    if (!canAssemble || !selectedModel || generationRequest.current) return;
    const controller = new AbortController();
    generationRequest.current = controller;
    setGenerating(true);
    setError("");
    try {
      const team = await harness.generateTeam(
        { problemId: "other", customStatement: prompt, model: selectedModel.id },
        controller.signal,
      );
      if (generationRequest.current !== controller) return;
      setAssembled({
        team,
        agents: team.agents,
        dirty: false,
        statement: prompt,
      });
    } catch (err) {
      if (generationRequest.current !== controller) return;
      setError(
        err instanceof DOMException && err.name === "TimeoutError"
          ? "Team assembly took too long. Try again."
          : message(err),
      );
    } finally {
      if (generationRequest.current === controller) {
        generationRequest.current = null;
        setGenerating(false);
      }
    }
  }

  async function buildSession() {
    if (!assembled || busy || generating || assembled.agents.length === 0) return;
    setBusy(true);
    setError("");
    try {
      if (assembled.dirty) {
        await harness.updateTeam(assembled.team.id, {
          agents: assembled.agents.map((agent) => ({
            id: agent.id,
            name: agent.name,
            role: agent.role,
            domain: agent.domain,
            introduction: agent.introduction,
            personality: agent.personality,
            traits: agent.traits,
            strengths: agent.strengths,
            weaknesses: agent.weaknesses,
            systemPrompt: agent.systemPrompt,
            ownershipLane: agent.ownershipLane ?? null,
            initialTodos: agent.initialTodos ?? [],
          })),
        });
      }
      const run = await harness.createExperiment({
        problemId: "other",
        customStatement: assembled.statement,
        model,
        mode: "council-v1",
        teamGenerationId: assembled.team.id,
        participantIds: assembled.agents.map((agent) => agent.id),
        ...(supportsReasoning && reasoning ? { reasoningEffort: reasoning } : {}),
        ...(workspaceOverride ? { workspaceMode: workspaceOverride } : {}),
        ...(parsedBudget !== undefined ? { maxBudgetUSD: parsedBudget } : {}),
        ...(publicChecks && checkProfile ? { publicChecks: checkProfile.digest } : {}),
      });
      await start(run);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const reasoningEntry = reasoningOptions.find((item) => item.value === reasoning) ?? reasoningOptions[0];
  const hasAdvancedOverrides = Boolean(
    workspaceOverride || maxBudgetUSD.trim() || publicChecks,
  );

  if (assembled) {
    return (
      <TeamReviewStep
        prompt={assembled.statement}
        modelLabel={selectedModel?.label ?? model}
        reasoningLabel={supportsReasoning ? (reasoning ? `Reasoning: ${reasoningEntry.shortLabel}` : "Default reasoning") : undefined}
        budgetLabel={parsedBudget !== undefined ? `Budget: $${parsedBudget}` : undefined}
        agents={assembled.agents}
        busy={busy}
        regenerating={generating}
        error={error}
        mod={mod}
        onBack={() => {
          setError("");
          setAssembled(null);
        }}
        onRegenerate={() => void assembleTeam()}
        onUpdateAgent={(updated) => {
          setAssembled((current) =>
            current
              ? {
                  ...current,
                  dirty: true,
                  agents: current.agents.map((item) => (item.id === updated.id ? updated : item)),
                }
              : current,
          );
        }}
        onRemoveAgent={(id) => {
          setAssembled((current) =>
            current && current.agents.length > 1
              ? {
                  ...current,
                  dirty: true,
                  agents: current.agents.filter((item) => item.id !== id),
                }
              : current,
          );
        }}
        onBuild={() => void buildSession()}
      />
    );
  }

  return (
    <section className="studio-home" aria-label="New team session">
      <div className="studio-home-inner">
        <header className="studio-hero">
          <div className="studio-hero-brand">
            <Mark />
            <strong>Chorus</strong>
          </div>
          <h1>Build anything with your own agent team</h1>
        </header>

        <div className="studio-composer-card">
          <label htmlFor="council-prompt" className="sr-only">
            Prompt
          </label>
          <textarea
            id="council-prompt"
            ref={promptRef}
            className="studio-composer-input"
            rows={3}
            value={prompt}
            placeholder="Describe an interactive HTML tool, browser game, proposal, or full-stack web app…"
            aria-invalid={Boolean(statementError) || undefined}
            aria-describedby={statementError ? "council-prompt-error" : undefined}
            onChange={(event) => {
              if (generating) cancelGeneration();
              setPrompt(event.target.value);
              setError("");
            }}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                void assembleTeam();
              }
            }}
          />

          <div className="studio-composer-toolbar">
            <div className="studio-composer-controls">
              <div className="studio-pill-select">
                <Select
                  value={model}
                  items={modelOptions}
                  onValueChange={(next) => {
                    if (next === null) return;
                    if (next !== model) cancelGeneration();
                    setModel(next);
                  }}
                >
                  <SelectTrigger
                    id="run-model"
                    aria-label="Agent model"
                    aria-invalid={Boolean(modelWarning) || undefined}
                    aria-describedby={
                      [
                        modelWarning ? "run-model-warning" : undefined,
                        selectedModel?.compatibilityNote ? "run-model-note" : undefined,
                      ].filter(Boolean).join(" ") || undefined
                    }
                    className="studio-pill-trigger"
                  >
                    <SelectValue>{selectedModel?.hiddenFromPicker ? selectedModel.label : undefined}</SelectValue>
                  </SelectTrigger>
                  <SelectContent align="start" alignItemWithTrigger={false} className="w-auto min-w-(--anchor-width) max-w-(--available-width)">
                    {modelOptions.map((item) => (
                      <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {supportsReasoning && (
                <div className="studio-pill-select">
                  <Select
                    value={reasoning}
                    items={reasoningOptions.map((item) => ({ value: item.value, label: item.label }))}
                    onValueChange={(next) => setReasoning((next ?? "") as ReasoningChoice)}
                  >
                    <SelectTrigger
                      id="reasoning-effort"
                      aria-label="Reasoning effort"
                      className="studio-pill-trigger"
                    >
                      <SelectValue>
                        {reasoning ? `Reasoning: ${reasoningEntry.shortLabel}` : "Reasoning"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent align="start" alignItemWithTrigger={false}>
                      {reasoningOptions.map((item) => (
                        <SelectItem key={item.value || "default"} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <button
                type="button"
                className={`studio-pill-btn${teamInfoOpen ? " active" : ""}`}
                aria-expanded={teamInfoOpen}
                aria-controls="council-studio-panel"
                onClick={() => {
                  setTeamInfoOpen((open) => !open);
                  setAdvancedOpen(false);
                }}
              >
                <span>Team: Auto</span>
                <ChevronDown className="studio-pill-chevron" aria-hidden="true" />
              </button>

              <button
                type="button"
                className={`studio-pill-icon${advancedOpen ? " active" : ""}${hasAdvancedOverrides ? " has-dot" : ""}`}
                aria-label="Advanced options"
                aria-expanded={advancedOpen}
                aria-controls="advanced-options-panel"
                title="Advanced options"
                onClick={() => {
                  setAdvancedOpen((open) => !open);
                  setTeamInfoOpen(false);
                }}
              >
                <SlidersHorizontal aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              className="studio-launch-btn"
              disabled={!canAssemble}
              onClick={() => void assembleTeam()}
            >
              <span>{generating ? "Assembling…" : "Assemble team"}</span>
              {!generating && <Kbd keys={[mod, "↵"]} />}
              {!generating && <ArrowUp aria-hidden="true" className="studio-launch-arrow" />}
            </button>
          </div>

          {teamInfoOpen && (
            <section
              id="council-studio-panel"
              className="studio-drawer-panel"
              aria-label="Team configuration"
            >
              <p className="studio-drawer-copy">
                {selectedModel?.label ?? model} will assemble 4–6 tailored specialist agents for your prompt.
                You can inspect and edit every agent’s role, personality, and starter tasks before building.
              </p>
            </section>
          )}

          {advancedOpen && (
            <section
              id="advanced-options-panel"
              className="studio-drawer-panel studio-advanced-panel"
              aria-label="Advanced options"
            >
              <div className="studio-advanced-grid">
                <div className="studio-adv-field">
                  <span className="studio-adv-label">Workspace</span>
                  <div className="studio-mode-switch" role="group" aria-label="Workspace mode">
                    {([
                      ["", "Auto"],
                      ["deliverables", "HTML / Deliverables"],
                      ["webapp", "Web App"],
                    ] as const).map(([value, label]) => (
                      <button
                        key={value || "auto"}
                        type="button"
                        aria-pressed={workspaceOverride === value}
                        onClick={() => setWorkspaceOverride(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="studio-adv-numbers">
                  <label>
                    <span>Budget limit (USD)</span>
                    <input
                      type="number"
                      min={0.01}
                      max={1000}
                      step={0.5}
                      placeholder="No limit"
                      value={maxBudgetUSD}
                      onChange={(event) => setMaxBudgetUSD(event.target.value)}
                    />
                  </label>
                </div>
              </div>

              {invalidBudget && (
                <p role="status" className="notice">
                  Use a budget between $0.01 and $1,000 USD.
                </p>
              )}

              {checkProfile && (
                <label className="studio-adv-check">
                  <input
                    type="checkbox"
                    checked={publicChecks}
                    onChange={(event) => setPublicChecks(event.target.checked)}
                  />
                  <span>Allow agents to run public checks · {checkProfile.profile.name}</span>
                </label>
              )}

              <div className="studio-adv-foot">
                <Link href="/deepswe" className="studio-deepswe-link">
                  <FlaskConical aria-hidden="true" />
                  <span>DeepSWE benchmark</span>
                  <ArrowUpRight aria-hidden="true" />
                </Link>
              </div>
            </section>
          )}
        </div>

        {(statementError || modelWarning || selectedModel?.compatibilityNote || error) && (
          <div className="studio-notices">
            {statementError && (
              <p id="council-prompt-error" role="status" className="notice">
                {statementError}
              </p>
            )}
            {modelWarning && (
              <p id="run-model-warning" role="status" className="notice">
                {modelWarning}
              </p>
            )}
            {selectedModel?.compatibilityNote && (
              <p id="run-model-note" role="status" className="notice">
                {selectedModel.compatibilityNote}
              </p>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        )}

        <section className="studio-starters" aria-label="Starter prompts">
          <div className="studio-starters-grid">
            {SHOWCASE_STARTERS.map((starter) => (
              <button
                key={starter.id}
                type="button"
                className="studio-starter-card"
                onClick={() => applyStarter(starter)}
              >
                <span className="studio-starter-badge">
                  <StarterIcon icon={starter.icon} />
                  {starter.badge}
                </span>
                <strong className="studio-starter-title">{starter.title}</strong>
                <span className="studio-starter-preview">{starter.prompt}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </section>
  );
}

function BenchmarkLauncher({
  catalog,
  previousRun,
  start,
}: {
  catalog: HarnessCatalog;
  previousRun: HarnessSnapshot | null;
  start: (run: HarnessSnapshot) => Promise<void>;
}) {
  const previous = previousRun?.config;
  const [problem, setProblem] = useState(
    catalog.problems.find((item) => item.id === previous?.problemId) ?? catalog.problems[0],
  );
  const [roster, setRoster] = useState(previous?.participantIds ?? problem.participantIds);
  const [adversaries, setAdversaries] = useState<string[]>(previous?.adversaryIds ?? []);
  const [model, setModel] = useState(previous?.model ?? catalog.defaultModel);
  const [cap, setCap] = useState(String(previous?.maxTurnsPerAgent ?? 10));
  const [judgeModel, setJudgeModel] = useState<string | null>(previous?.judgeModel ?? null);
  const [judge, setJudge] = useState(previous?.judgeEnabled ?? false);
  const [sheet, setSheet] = useState<"problem" | "team" | null>(null);
  const [query, setQuery] = useState("");
  const [domain, setDomain] = useState("");
  const [profile, setProfile] = useState<Persona | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const teamDialog = useRef<HTMLDialogElement>(null);

  const selectedModel = catalog.models.find((item) => item.id === model);
  const selectedJudgeModel = catalog.models.find((item) => item.id === (judgeModel ?? model));
  const modelOptions = catalog.models
    .filter((item) => !item.hiddenFromPicker)
    .map((item) => ({
      value: item.id,
      label: item.label + (item.available === false ? " · unavailable" : ""),
    }));
  const modelWarning = selectedModel?.available === false
    ? selectedModel.unavailableReason || "This model is unavailable."
    : undefined;
  const judgeUsesAgentModel = selectedJudgeModel?.id === selectedModel?.id;
  const judgeWarning = judge && !judgeUsesAgentModel && selectedJudgeModel?.available === false
    ? selectedJudgeModel.unavailableReason || "This model is unavailable."
    : undefined;
  const selected = catalog.agents.filter((agent) => roster.includes(agent.id));
  const invalidCap = !Number.isInteger(Number(cap)) || Number(cap) < 1 || Number(cap) > 100;
  const invalidRoster = roster.length < 2 || roster.length > 50;
  const reason = invalidRoster
    ? "Choose between 2 and 50 agents."
    : invalidCap
      ? "Choose 1–100 turns per agent."
      : "";
  const unavailable =
    selectedModel?.available === false ||
    (judge && selectedJudgeModel?.available === false);
  const agentCount = `${roster.length} ${roster.length === 1 ? "agent" : "agents"}`;
  const visible = catalog.agents
    .filter(
      (agent) =>
        (!domain || agent.domain === domain) &&
        `${agent.name} ${agent.role}`.toLowerCase().includes(query.trim().toLowerCase()),
    )
    .toSorted((a, b) => Number(roster.includes(b.id)) - Number(roster.includes(a.id)));
  const matches = catalog.problems.filter((item) =>
    `${item.title} ${item.domain}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  function open(next: "problem" | "team") {
    setQuery("");
    setDomain("");
    setSheet(next);
  }
  function toggle(id: string) {
    if (roster.includes(id)) {
      setRoster(roster.filter((value) => value !== id));
      setAdversaries(adversaries.filter((value) => value !== id));
    } else setRoster([...roster, id]);
  }
  async function submit() {
    if (busy || reason || unavailable) return;
    setBusy(true);
    setError("");
    try {
      const run = await harness.createRun({
        problemId: problem.id,
        participantIds: roster,
        model,
        judgeModel,
        adversaryIds: adversaries,
        maxTurnsPerAgent: Number(cap),
        judgeEnabled: judge,
      });
      await start(run);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="launcher">
      <div className="setup-single">
        <div className="setup-main">
          <div className="launcher-intro">
            <h2>Set up a session</h2>
            <p>Choose a problem and the agents who will work on it.</p>
          </div>
          <section className="problem-field" aria-labelledby="problem-heading">
            <span id="problem-heading" className="field-label">Problem</span>
            <Button
              variant="outline"
              aria-haspopup="dialog"
              id="choose-problem"
              className="problem-trigger"
              aria-label={`Choose problem: ${problem.title}`}
              onClick={() => open("problem")}
            >
              <span>{problem.title}</span>
              <ChevronDown aria-hidden="true" />
            </Button>
            <p>{problem.statement}</p>
          </section>
          <div className="team-line">
            <span className="field-label">
              <Users />
              Team
            </span>
            <div className="team-preview" aria-hidden="true">
              {selected.slice(0, 4).map((agent) => (
                <Portrait key={agent.id} agent={agent} />
              ))}
            </div>
            <span>{agentCount}</span>
            <button className="subtle-btn" onClick={() => open("team")}>
              Edit team
            </button>
          </div>
        </div>
        <div className="setup-settings">
          <section className="run-settings" aria-labelledby="model-heading">
            <h3 id="model-heading"><SlidersHorizontal /> Run settings</h3>
            <div className="settings-fields">
              <ModelPicker
                id="run-model"
                label="Model"
                value={model}
                selectedLabel={selectedModel?.hiddenFromPicker ? selectedModel.label : undefined}
                select={setModel}
                warning={modelWarning}
                note={selectedModel?.compatibilityNote}
                options={modelOptions}
              />
              <label>
                Turns per agent
                <input
                  type="number"
                  aria-label="Turns per agent"
                  min="1"
                  max="100"
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                />
              </label>
            </div>
            <label className="judge">
              <input
                type="checkbox"
                checked={judge}
                onChange={(e) => setJudge(e.target.checked)}
              />{" "}
              Final judge
            </label>
            {judge && (
              <ModelPicker
                id="judge-model"
                label="Judge model"
                value={judgeModel ?? model}
                selectedLabel={selectedJudgeModel?.hiddenFromPicker ? selectedJudgeModel.label : undefined}
                select={setJudgeModel}
                warning={judgeWarning}
                note={judgeUsesAgentModel ? undefined : selectedJudgeModel?.compatibilityNote}
                sharedWarning={judgeUsesAgentModel && modelWarning ? "run-model-warning" : undefined}
                options={modelOptions}
              />
            )}
          </section>
          {reason && <p role="status" className="notice">{reason}</p>}
          {error && <p role="alert">{error}</p>}
          <div className="launch-foot">
            <span>{invalidCap ? "Turn limit required" : `Up to ${roster.length * Number(cap)} contribution cycles`}</span>
            <button
              type="button"
              className="primary-btn"
              disabled={busy || !!reason || unavailable}
              onClick={() => void submit()}
            >
              {busy ? "Starting…" : "Start session"}
              <ArrowUpRight />
            </button>
          </div>
        </div>
      </div>

      {sheet && (
        <Sheet
          title={sheet === "team" ? "Edit team" : "Choose a problem"}
          dialogRef={teamDialog}
          close={() => setSheet(null)}
        >
          <label className="search">
            <Search />
            <input
              autoFocus
              aria-label={sheet === "team" ? "Search agents" : "Search problems"}
              value={query}
              placeholder={sheet === "team" ? "Search agents…" : "Search problems…"}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {sheet === "problem" ? (
            <div className="problem-list">
              {matches.map((item) => (
                <button
                  key={item.id}
                  onClick={(event) => {
                    setError("");
                    if (item.id !== problem.id) {
                      setProblem(item);
                      setRoster(item.participantIds);
                      setAdversaries([]);
                    }
                    event.currentTarget.closest("dialog")?.close();
                  }}
                >
                  <span>
                    <b>{item.title}</b>
                    <small>{item.domain}</small>
                  </span>
                  {item.id === problem.id && <Check />}
                </button>
              ))}
              {!matches.length && <p>No matching problems.</p>}
            </div>
          ) : (
            <>
              <div className="filter-row">
                <div className="domain-field">
                  <label htmlFor="team-domain">Domain</label>
                  <Select value={domain} onValueChange={(value) => setDomain(value ?? "")}>
                    <SelectTrigger id="team-domain">
                      <SelectValue>{domain || "All domains"}</SelectValue>
                    </SelectTrigger>
                    <SelectContent container={teamDialog} alignItemWithTrigger={false}>
                      <SelectItem value="">All domains</SelectItem>
                      {[...new Set(catalog.agents.map((agent) => agent.domain))]
                        .filter(Boolean)
                        .sort()
                        .map((value) => (
                          <SelectItem key={value} value={value}>{value}</SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <span>{roster.length} selected</span>
              </div>
              <div className="roster-list">
                {visible.map((agent) => (
                  <div key={agent.id} className="persona">
                    <input
                      type="checkbox"
                      aria-label={`Select ${agent.name}`}
                      checked={roster.includes(agent.id)}
                      onChange={() => toggle(agent.id)}
                    />
                    <button
                      className="persona-info"
                      aria-label={`View ${agent.name} profile`}
                      onClick={() => setProfile(agent)}
                    >
                      <Portrait agent={agent} />
                      <span>
                        <b>{agent.name}</b>
                        {agent.role && agent.role !== agent.name && <small>{agent.role}</small>}
                      </span>
                    </button>
                    {roster.includes(agent.id) && (
                      <label className="adversary">
                        <input
                          type="checkbox"
                          aria-label={`${agent.name} private adversary`}
                          checked={adversaries.includes(agent.id)}
                          onChange={(e) =>
                            setAdversaries(
                              e.target.checked
                                ? [...adversaries, agent.id]
                                : adversaries.filter((id) => id !== agent.id),
                            )
                          }
                        />
                        Private adversary
                      </label>
                    )}
                  </div>
                ))}
                {!visible.length && <p>No matching agents.</p>}
              </div>
            </>
          )}
        </Sheet>
      )}
      {profile && <ProfileDialog agent={profile} close={() => setProfile(null)} />}
    </section>
  );
}

export function Launcher({
  catalog,
  experiment,
  start,
  previousRun,
}: {
  catalog: HarnessCatalog | ExperimentCatalog;
  experiment: boolean;
  previousRun: HarnessSnapshot | null;
  start: (run: HarnessSnapshot) => Promise<void>;
}) {
  if (experiment && "customStatementMaxBytes" in catalog) {
    return <CouncilLauncher catalog={catalog} previousRun={previousRun} start={start} />;
  }
  return <BenchmarkLauncher catalog={catalog} previousRun={previousRun} start={start} />;
}
