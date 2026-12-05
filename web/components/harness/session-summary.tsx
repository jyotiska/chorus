"use client";

import { useEffect, useState } from "react";
import { Clock3 } from "lucide-react";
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
  const failed = snapshot.workers.filter(({ state }) => state === "failed").length;
  let progress: string;

  if (!experiment) {
    const completed = snapshot.workers.reduce((sum, worker) => sum + worker.turnsCompleted, 0);
    const cap = snapshot.config.maxTurnsPerAgent * snapshot.agents.length;
    progress = `${completed} / ${cap} turns`;
  } else if (council) {
    const idleCount = snapshot.workers.filter(({ state }) => state === "idle").length;
    const todos = snapshot.workers.flatMap((worker) => worker.todos ?? []);
    const doneTodos = todos.filter((item) => item.status === "done").length;
    progress = todos.length
      ? `${idleCount} / ${snapshot.agents.length} idle · ${doneTodos} / ${todos.length} todos`
      : `${idleCount} / ${snapshot.agents.length} idle`;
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
      {experiment && council && (
        <span className="run-progress" title={experiment.entryPath ? `Entry: ${experiment.entryPath}` : undefined}>
          {experiment.workspaceMode === "deliverables" ? "Deliverables" : "Web app"}
        </span>
      )}
      {experiment && !council && (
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
