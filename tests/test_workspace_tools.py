"""Search and revision-checked text edits stay within the assigned worktree."""

import json
from pathlib import Path

import pytest

from chorus.harness.experiment_tools import tool_schema, workspace_action
from chorus.harness.models import ExperimentConfig
from chorus.harness.review_handoff import APP_VERSION
from chorus.harness.service import HarnessService
from chorus.services.errors import ChorusError
from tests.test_experiment import command, result, tool, wait_until


def test_search_and_targeted_edit_validate_paths_and_revisions(tmp_path):
    root = tmp_path / "worktree"
    path = root / "deliverables" / "guide.md"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"First line\r\nName: before\r\nSame\r\nSame\r\n")
    path.chmod(0o755)
    nearby = tmp_path / "outside.md"
    nearby.write_text("Name: outside")
    (root / "escape").symlink_to(tmp_path)
    (root / "node_modules").mkdir()
    (root / "node_modules/internal.md").write_text("Name: dependency")
    (root / "SPEC.md").write_text("Name: managed")

    def action(name, **args):
        return workspace_action(root, name, args, write=True, targeted_workspace=True, custom=True)

    assert action("workspace_search", path=".", query="Name:", mode="text")["matches"] == [
        {"path": "deliverables/guide.md", "line": 2, "excerpt": "Name: before"},
    ]
    assert action("workspace_search", path=".", query="GUIDE", mode="path")["matches"] == [{"path": "deliverables/guide.md"}]
    for forbidden in ("escape", "../outside.md", "node_modules"):
        with pytest.raises(ValueError):
            action("workspace_search", path=forbidden, query="Name:", mode="text")
    old = action("workspace_read", path="deliverables/guide.md")
    with pytest.raises(ValueError, match="exactly once"):
        action("workspace_edit", path="deliverables/guide.md", revision=old["revision"], oldText="Same", newText="Found")
    new = action("workspace_edit", path="deliverables/guide.md", revision=old["revision"], oldText="Name: before", newText="Name: after")
    assert new["revision"] != old["revision"]
    assert new["changed"] and path.read_bytes() == b"First line\r\nName: after\r\nSame\r\nSame\r\n"
    assert path.stat().st_mode & 0o777 == 0o755
    with pytest.raises(ChorusError) as conflict:
        action("workspace_edit", path="deliverables/guide.md", revision=old["revision"], oldText="First line", newText="Stale edit")
    assert conflict.value.code == "CONFLICT"
    assert action("workspace_edit", path="deliverables/guide.md", revision=new["revision"],
                  oldText="Name: after", newText="Name: after")["changed"] is False
    assert "workspace_edit" not in tool_schema("plan", targeted_workspace=True)
    assert "workspace_search" not in tool_schema("judge", targeted_workspace=True)
    assert "workspace_edit" not in tool_schema("build")


async def test_recovery_directs_dirty_work_through_commit_pr_and_merge(store, monkeypatch):
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 2)
    path = "frontend/guide.md"
    calls = []

    async def provider(model, messages, **options):
        phase = options["phase"]
        if phase == "plan":
            return result(tool("plan_complete"))
        if phase == "judge":
            return result(content="No judge report in this fixture.")
        names = {item["function"]["name"] for item in options["tools"]}
        calls.append(names)
        if len(calls) == 1:
            return result(tool("workspace_write", path=path, content="A usable draft.\n"))
        if len(calls) <= 4:
            return result(tool("workspace_read", path=path))
        if len(calls) == 5:
            assert names == {"git_commit", "agent_status"}
            return result(tool("workspace_read", path=path))
        if len(calls) == 6:
            return result(tool("git_commit", message="Publish the existing draft"))
        if len(calls) == 7:
            assert names == {"pr_open", "agent_status"}
            return result(tool("pr_open", description="Publish the guide", tasks=[]))
        if len(calls) == 8:
            assert "pr_merge" in names and "workspace_list" not in names
            opened = next(json.loads(item["content"]) for item in reversed(messages)
                          if item["role"] == "tool" and '"targetCommit"' in item["content"])
            return result(tool("pr_merge", id=opened["id"]))
        assert "workspace_read" in names
        return result(tool("agent_finish", reason="The guide was merged.", remaining=[]))

    service = HarnessService(store, provider)
    try:
        created = service.experiments.create(ExperimentConfig(
            problemId="notion", participantIds=["general-agent"], model="qwen3.5:4b-mlx", mode="experiment",
        ))
        command(service, created.id, "start")
        final = await wait_until(service, created.id, lambda state: state.experiment.phase == "judge" or state.status == "paused", timeout=20)
        assert final.experiment.phase == "judge", final.workers
        assert final.experiment.frozen.mainCommit != final.experiment.repository.baselineCommit
        assert final.experiment.frozen.repositoryIntegration.worktrees[0].aheadOfMainCount == 0
        starts = [row for row in service.repo.all(created.id, "activity") if row.data.get("status") == "build_recovery_started"]
        assert len(starts) == 1 and starts[0].data["requirePublication"] is True
        rejection, = [entry for entry in service.repo.all(created.id, "tool")
                      if entry.data.get("name") == "workspace_read" and entry.data.get("recovery")]
        assert rejection.data["result"]["code"] == "FORBIDDEN"
        assert Path(created.experiment.repository.worktrees[0].path, path).read_text() == "A usable draft.\n"
    finally:
        await service.close()


async def test_build_recovery_exhausts_inspection_allowance_without_resetting_deadline(store, monkeypatch):
    from chorus.harness.build_guard import RECOVERY_DISCOVERY_TOOLS

    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 1)
    monkeypatch.setattr("chorus.harness.build_guard.RECOVERY_DISCOVERY_LIMIT", 1)
    observed = []
    path = "frontend/guide.md"

    async def provider(model, messages, **options):
        phase = options["phase"]
        if phase == "plan":
            return result(tool("plan_complete"))
        if phase == "judge":
            return result(content="No judge report in this fixture.")
        focus = next(m["content"] for m in messages if m["content"].startswith("Build handoff"))
        if "Build recovery:" not in focus:
            return result(tool("workspace_list", path=".")) if not observed else result(
                tool("agent_finish", reason="Completed without a change.", remaining=[]),
            )
        names = {item["function"]["name"] for item in options["tools"]}
        saved = service.get_worker(service.repo.get(run.id), "general-agent").buildRecovery
        observed.append((saved.deadlineAt, saved.discoveryRemaining, names & RECOVERY_DISCOVERY_TOOLS))
        if len(observed) == 1:
            assert "workspace_search" in names
            return result(tool("workspace_search", path=".", query="frontend", mode="path"),
                          tool("workspace_read", path=path))
        assert not names & RECOVERY_DISCOVERY_TOOLS and "Recent search matches" in focus
        return result(tool("agent_status", task="Update the guide", status="blocked", reason="The referenced guide is absent."))

    service = HarnessService(store, provider)
    try:
        run = service.experiments.create(ExperimentConfig(problemId="notion", participantIds=["general-agent"], mode="experiment"))
        command(service, run.id, "start")
        final = await wait_until(service, run.id, lambda state: state.status == "paused")
        assert final.workers[0].buildStop.reason == "reported_blocker"
        assert len(observed) == 2 and observed[0][0] == observed[1][0]
        assert [step[1] for step in observed] == [1, 0]
        rejection, = [record for record in service.repo.all(run.id, "tool") if record.data.get("recovery")]
        assert rejection.data["name"] == "workspace_read" and rejection.data["result"]["code"] == "FORBIDDEN"
    finally:
        await service.close()


def test_publication_checkpoint_keeps_its_deadline_across_private_edits(monkeypatch):
    from datetime import datetime, timedelta, timezone

    from chorus.harness.build_guard import BuildGuard

    start = datetime.now(timezone.utc)
    clock = start
    monkeypatch.setattr("chorus.harness.build_guard.now", lambda: clock.isoformat())
    guard = BuildGuard(None, start.isoformat(), repository_task=True, recovery_seconds=60, limit_discovery=True)
    guard.trigger = "repeated_reads"
    recovery = guard.start_recovery(require_publication=True)
    clock = start + timedelta(seconds=5)
    assert guard.observe(None, [("workspace_write", '{"path":"draft.md","content":"A draft"}', {"changed": True})]) is None
    assert guard.remaining_seconds() == 55 and guard.trigger == "repeated_reads"
    assert guard.recovery_checkpoint().deadlineAt == recovery.deadlineAt
    clock = start + timedelta(seconds=12)
    assert guard.observe(None, [("git_commit", "{}", {"commit": "b" * 40})]) is None
    assert guard.remaining_seconds() == 48
    clock = start + timedelta(seconds=60)
    stop = guard.observe(None, [("workspace_write", '{"path":"draft.md","content":"Another draft"}', {"changed": True})])
    assert stop.reason == "repeated_reads" and stop.recoveryCalls == 3

    guard.start_recovery(require_publication=True)
    assert guard.observe(None, [("pr_merge", "{}", {"status": "merged", "mergedCommit": "c" * 40})]) is None
    assert not guard.trigger and guard.remaining_seconds() is None


async def test_repeated_recovery_escalates_to_publication_and_preserves_the_draft(store, monkeypatch):
    import asyncio
    from datetime import datetime, timedelta, timezone

    clock = datetime.now(timezone.utc)
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 1)
    monkeypatch.setattr("chorus.harness.build_guard.now", lambda: clock.isoformat())
    writes = []

    async def provider(model, messages, **options):
        nonlocal clock
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        handoff = next(item["content"] for item in messages if item["content"].startswith("Build handoff"))
        if "Build recovery:" not in handoff:
            return result(tool("workspace_search", path=".", query="frontend", mode="path"))
        if "has already resumed private work after two stalls" in handoff:
            clock += timedelta(seconds=30)
        writes.append(f"Private revision {len(writes) + 1}.\n")
        return result(tool("workspace_write", path="frontend/draft.md", content=writes[-1]))

    service = HarnessService(store, provider)
    try:
        run = service.experiments.create(ExperimentConfig(problemId="notion", participantIds=["general-agent"], mode="experiment"))
        def use_legacy_recovery(current):
            current.engineVersion = current.engineVersion.replace(APP_VERSION, "")
            current.promptVersion = current.promptVersion.replace(APP_VERSION, "")

        service.repo.change(run.id, use_legacy_recovery)
        command(service, run.id, "start")
        await asyncio.wait_for(service.experiments.tasks[run.id], 20)
        final = service.repo.get(run.id)
        assert final.status == "paused" and final.experiment.frozen is None
        records = [row.data for row in service.repo.all(run.id, "activity", "general-agent")]
        starts = [row for row in records if row["status"] == "build_recovery_started"]
        assert [row.get("requirePublication", False) for row in starts] == [False, False, True]
        assert sum(row["status"] == "build_recovery_progress" for row in records) == 2
        assert final.workers[0].buildStop.recoveryCalls == 2
        worktree = Path(final.experiment.repository.worktrees[0].path)
        assert (worktree / "frontend/draft.md").read_text() == writes[-1]
    finally:
        await service.close()
