"use client";

import { useEffect, useState } from "react";
import { CircleDashed, CircleStop, Clock3, Pause } from "lucide-react";
import type {
  HarnessSnapshot,
  HarnessUsage,
} from "@/lib/api/chorus/harness-client";
import { isCouncilSession } from "@/lib/api/chorus/harness-workspace";

function Elapsed({ ms, ticking }: { ms?: number; ticking: boolean }) {
  const [sample, setSample] = useState<{
    base: number;
    elapsed: number;
  } | null>(null);
  useEffect(() => {
    if (ms === undefined || !ticking) return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      setSample({ base: ms, elapsed: ms + performance.now() - start });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [ms, ticking]);
  if (ms === undefined) return <>—</>;
  const seconds = Math.floor(
    (ticking && sample?.base === ms ? sample.elapsed : ms) / 1000,
  );
  const minutes = Math.floor(seconds / 60);
  return (
    <>
      {minutes >= 60 ? Math.floor(minutes / 60) + ":" : ""}
      {String(minutes % 60).padStart(2, "0")}:
      {String(seconds % 60).padStart(2, "0")}
    </>
  );
}

function formatCompactTokens(total: number): string {
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (total >= 1_000) return `${Math.round(total / 1_000)}k`;
  return String(total);
}

function formatCompactCost(usd: number): string {
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatUsagePill(usage: HarnessUsage | null): string {
  if (!usage) return "Usage";
  const total = usage.total;
  const parts: string[] = [];
  const tokens = (total.inputTokens ?? 0) + (total.outputTokens ?? 0);
  if (tokens > 0) parts.push(formatCompactTokens(tokens));
  const reported = total.reportedCostUSD ?? 0;
  const estimated = total.estimatedCostUSD ?? 0;
  if (reported > 0 && estimated > 0) {
    parts.push(`≈${formatCompactCost(reported + estimated)}`);
  } else if (reported > 0) {
    parts.push(formatCompactCost(reported));
  } else if (estimated > 0) {
    parts.push(`≈${formatCompactCost(estimated)}`);
  }
  return parts.length ? parts.join(" · ") : "Usage";
}

export function CouncilStudioStatus({ snapshot }: { snapshot: HarnessSnapshot }) {
  const experiment = snapshot.experiment;
  const workingCount = snapshot.workers.filter(
    ({ state }) => state === "running" || state === "waiting_model" || state === "waiting_lock",
  ).length;
  const failed = snapshot.workers.filter(({ state }) => state === "failed").length;
  const workspaceLabel =
    experiment?.workspaceMode === "deliverables" ? "HTML / Deliverables" : "Web App";

  return (
    <div className="studio-status-cluster">
      <span
        className="studio-workspace-badge"
        title={experiment?.entryPath ? `Entry: ${experiment.entryPath}` : undefined}
      >
        {workspaceLabel}
      </span>
      {snapshot.status === "running" || snapshot.status === "reviewing" ? (
        <span className="studio-status-pill studio-status-running" role="status">
          <span className="status-dot running" aria-hidden="true" />
          <span className="status-shimmer">
            {workingCount > 0 ? `${workingCount} working` : "Working…"}
          </span>
        </span>
      ) : snapshot.status === "idle" ? (
        <span className="studio-status-pill studio-status-idle" role="status">
          <span className="status-ring-idle" aria-hidden="true" />
          Ready for follow-up
        </span>
      ) : snapshot.status === "paused" || snapshot.status === "stopping" ? (
        <span className="studio-status-pill studio-status-paused" role="status">
          <Pause aria-hidden="true" />
          {snapshot.status === "stopping" ? "Stopping" : "Paused"}
        </span>
      ) : snapshot.status === "killed" ? (
        <span className="studio-status-pill studio-status-muted" role="status">
          <CircleStop aria-hidden="true" />
          Stopped
        </span>
      ) : (
        <span className="studio-status-pill studio-status-muted" role="status">
          <CircleDashed aria-hidden="true" />
          Ready
        </span>
      )}
      {failed > 0 && (
        <span className="run-failures" role="status">
          {failed} {failed === 1 ? "agent" : "agents"} failed
        </span>
      )}
    </div>
  );
}

export function RunProgress({
  snapshot,
  usage,
  active,
}: {
  snapshot: HarnessSnapshot;
  usage: HarnessUsage | null;
  active: boolean;
}) {
  const experiment = snapshot.experiment;
  const council = isCouncilSession(snapshot);
  if (council) return null;
  const failed = snapshot.workers.filter(({ state }) => state === "failed").length;
  let progress: string;

  if (!experiment) {
    const completed = snapshot.workers.reduce((sum, worker) => sum + worker.turnsCompleted, 0);
    const cap = snapshot.config.maxTurnsPerAgent * snapshot.agents.length;
    progress = `${completed} / ${cap} turns`;
  } else if (experiment.phase === "plan") {
    progress = experiment.planningCompletions
      ? `${experiment.planningCompletions.length} / ${snapshot.agents.length} finished`
      : `${experiment.votes.length} / ${experiment.majority} votes`;
  } else if (experiment.phase === "verify") {
    progress = snapshot.status === "reviewing" ? "Grading patch" : "Patch frozen";
  } else {
    const stopped = snapshot.workers.filter(({ state, buildStop }) => buildStop || ["finished", "failed", "capped"].includes(state)).length;
    progress = `${stopped} / ${snapshot.agents.length} stopped`;
  }

  return (
    <>
      {experiment && (
        <div className="run-phases" role="group" aria-label="Experiment phase">
          {(() => {
            const phases = ["plan", "build", experiment.deepswe ? "verify" : "judge"];
            const current = snapshot.status === "completed" ? phases.length : phases.indexOf(experiment.phase);
            return phases.map((phase, index) => (
              <span
                key={phase}
                data-phase={index < current ? "done" : index === current ? "current" : "todo"}
                aria-current={experiment.phase === phase ? "step" : undefined}
              >
                <i aria-hidden="true" />
                {phase[0].toUpperCase() + phase.slice(1)}
              </span>
            ));
          })()}
        </div>
      )}
      <span className="run-progress">{progress}</span>
      <span className="run-elapsed" title="Elapsed time">
        <Clock3 aria-hidden="true" />
        <span className="sr-only">Elapsed time </span>
        <Elapsed ms={usage?.wallTimeMs} ticking={active} />
      </span>
      {failed > 0 && (
        <span className="run-failures" role="status">
          {failed} {failed === 1 ? "agent" : "agents"} failed
        </span>
      )}
    </>
  );
}
