"""Bound nonproductive Build calls while preserving the worker's worktree."""
from __future__ import annotations

import hashlib
import json

from chorus.harness.models import BuildStop
from chorus.storage import now

BUILD_GUARD_VERSION = "+build-guard-v1"
REPEATED_READ_LIMIT = 12
NO_PROGRESS_LIMIT = 32
RECOVERY_CALL_LIMIT = 8

READ_TOOLS = {
    "board_read", "spec_read", "spec_section_read", "spec_history_read", "spec_history_detail",
    "reflection_read", "reflection_detail", "workspace_list", "workspace_read", "workspace_read_more",
    "pr_list", "pr_detail", "deliverable_plan_read", "public_checks_read", "app_checks_read", "app_checks_run",
}


class BuildGuard:
    def __init__(self, progress, updated_at):
        self.progress = progress
        self.last_progress_at = updated_at
        self.calls = 0
        self.repeated = 0
        self.idle_calls = 0
        self.recovery_calls = 0
        self.trigger = None
        self.reads = set()
        self.writes = set()

    def observe(self, progress, results):
        self.calls += 1
        reported_blocker = False
        changed = progress != self.progress
        repeated = bool(results)
        for name, arguments, value in results:
            if "error" in value:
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
            if name in READ_TOOLS:
                evidence = {key: item for key, item in value.items() if key not in {"highWater", "cursor"}}
                fingerprint = hashlib.sha256(json.dumps([name, json.loads(arguments), evidence], sort_keys=True).encode()).digest()
                repeated &= fingerprint in self.reads
                self.reads.add(fingerprint)
            else:
                repeated = False

        if self.trigger:
            self.recovery_calls += 1
            if reported_blocker:
                return self.stop("reported_blocker")
        if changed:
            self.progress = progress
            self.last_progress_at = now()
            self.repeated = self.idle_calls = self.recovery_calls = 0
            self.trigger = None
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
