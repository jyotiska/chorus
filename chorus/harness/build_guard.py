"""Bound nonproductive Build calls while preserving the worker's worktree."""
from __future__ import annotations

import hashlib
import json

from chorus.harness.models import BuildStop
from chorus.storage import now

BUILD_GUARD_VERSIONS = ("+build-guard-v1", "+build-guard-v2")
BUILD_GUARD_VERSION = BUILD_GUARD_VERSIONS[-1]
REPEATED_READ_LIMIT = 12
NO_PROGRESS_LIMIT = 32
RECOVERY_CALL_LIMIT = 8

READ_TOOLS = {
    "board_read", "spec_read", "spec_section_read", "spec_history_read", "spec_history_detail",
    "reflection_read", "reflection_detail", "workspace_list", "workspace_read", "workspace_read_more",
    "pr_list", "pr_detail", "deliverable_plan_read", "public_checks_read", "app_checks_read", "app_checks_run",
}
REPOSITORY_READS = READ_TOOLS | {"main_read", "submission_status"}
SOURCE_READS = {"main_read", "workspace_read", "workspace_read_more"}


class BuildGuard:
    def __init__(self, progress, updated_at, *, repository_task=False, publication_recovery=False):
        self.progress = progress
        self.last_progress_at = updated_at
        self.calls = 0
        self.repeated = 0
        self.idle_calls = 0
        self.recovery_calls = 0
        self.trigger = None
        self.reads = set()
        self.writes = set()
        self.repository_task = repository_task
        self.publication_recovery = publication_recovery
        self.rejected_finish = None
        self.rejected_count = 0
        self.evidence = set()
        self.source_excerpts = {}

    def observe(self, progress, results):
        self.calls += 1
        reported_blocker = False
        rejection = None
        changed = progress != self.progress
        repeated = bool(results)
        for name, arguments, value in results:
            if "error" in value:
                if name == "agent_finish" and value.get("code") in {"PRS_NOT_INTEGRATED", "WORK_NOT_SUBMITTED"}:
                    rejection = {key: item for key, item in value.items() if key != "mainCommit"}
                repeated = False
                continue
            if name == "agent_status" and json.loads(arguments)["status"] == "blocked":
                reported_blocker = True
            if name == "workspace_write":
                args = json.loads(arguments)
                fingerprint = (args["path"], hashlib.sha256(args["content"].encode()).digest())
                changed |= fingerprint not in self.writes
                self.writes.add(fingerprint)
            if name in {"git_commit", "git_resolve"} and value.get("commit"):
                fingerprint = ("commit", value["commit"])
                changed |= fingerprint not in self.writes
                self.writes.add(fingerprint)
            if name == "pr_open":
                fingerprint = ("pr", value["sourceCommit"], value["targetCommit"])
                changed |= fingerprint not in self.writes
                self.writes.add(fingerprint)
            if self.publication_recovery and name in {"pr_abandon", "workspace_restore"}:
                fingerprint = (name, value.get("sourceCommit") or value["path"], value.get("revision"))
                changed |= fingerprint not in self.writes
                self.writes.add(fingerprint)
            if name in (REPOSITORY_READS if self.repository_task else READ_TOOLS):
                args = json.loads(arguments)
                evidence = {key: item for key, item in value.items() if key not in {"highWater", "cursor"}}
                fingerprint = hashlib.sha256(json.dumps([name, args, evidence], sort_keys=True).encode()).digest()
                repeated &= fingerprint in self.reads
                self.reads.add(fingerprint)
                if self.repository_task:
                    observed = hashlib.sha256(json.dumps([name, evidence], sort_keys=True).encode()).digest()
                    if observed not in self.evidence:
                        self.evidence.add(observed)
                        # Fresh evidence can make exploration useful. It does not
                        # restart a recovery that already asked for an action.
                        changed |= not self.trigger
                    if name in SOURCE_READS and isinstance(value.get("content"), str):
                        key = (name, args["path"], args.get("offset", 0))
                        self.source_excerpts.pop(key, None)
                        self.source_excerpts[key] = {
                            "source": name, "path": args["path"], "offset": args.get("offset", 0),
                            "content": value["content"][:1200],
                        }
                        if len(self.source_excerpts) > 2:
                            del self.source_excerpts[next(iter(self.source_excerpts))]
            else:
                repeated = False

        if self.publication_recovery:
            self.rejected_count = self.rejected_count + 1 if rejection and rejection == self.rejected_finish else int(rejection is not None)
            self.rejected_finish = rejection
            if self.rejected_count >= 3:
                if self.trigger:
                    self.recovery_calls += 1
                    return self.stop("publication_blocked")
                self.trigger = "publication_blocked"
                self.recovery_calls = 0
                self.rejected_count = 0
                return None
        if self.trigger:
            self.recovery_calls += 1
            if reported_blocker:
                return self.stop("reported_blocker")
        if changed:
            self.progress = progress
            self.last_progress_at = now()
            self.repeated = self.idle_calls = self.recovery_calls = 0
            self.trigger = None
            if not self.repository_task:
                self.reads.clear()
            return None
        self.repeated = self.repeated + 1 if repeated else 0
        self.idle_calls += 1
        if self.trigger:
            return self.stop(self.trigger) if self.recovery_calls >= RECOVERY_CALL_LIMIT else None
        if self.repeated >= REPEATED_READ_LIMIT:
            self.trigger = "repeated_reads"
        elif self.idle_calls >= NO_PROGRESS_LIMIT:
            self.trigger = "no_progress"
        return None

    def stop(self, reason):
        return BuildStop(reason=reason, calls=self.calls, recoveryCalls=self.recovery_calls, lastProgressAt=self.last_progress_at)
