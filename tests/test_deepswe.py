"""DeepSWE task selection, submission, verification and recovery."""
import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time
import tomllib

from fastapi.testclient import TestClient
import pytest

from chorus.api import create_app
from chorus.harness import deepswe, review_handoff
from chorus.harness.build_guard import BuildGuard
from chorus.harness.experiment_catalog import DEFAULT_PARTICIPANT_IDS
from chorus.harness.experiment import event
from chorus.harness.experiment_git import _git
from chorus.harness.models import DeepSWECondition, DeepSWEFailureDiagnostic, DeepSWEResult, DeepSWETask
from chorus.harness.service import HarnessService
from chorus.services.errors import ChorusError
from tests.test_experiment import command, prior_tools, result, tool, wait_until


IMAGE = "fixture/task:1@sha256:" + "a" * 64
VERIFIER_IMAGE = "fixture/verifier:1@sha256:" + "b" * 64
PUBLIC_INSTRUCTION = "Implement the public repository task."


def git_repo(path):
    path.mkdir()
    _git(path, "init", "--template=", "--initial-branch=main")
    return path


def commit_all(path):
    _git(path, "add", "--all")
    _git(path, "commit", "-m", "Fixture baseline")
    return _git(path, "rev-parse", "HEAD").stdout.strip()


@pytest.fixture
def profile(tmp_path, monkeypatch):
    repository = git_repo(tmp_path / "repo")
    repository.joinpath("SPEC.md").write_text("Repository-owned document.\n")
    repository.joinpath("src.ts").write_text("export const answer = 0;\n")
    base = commit_all(repository)
    tree = _git(repository, "rev-parse", "HEAD^{tree}").stdout.strip()
    dataset = git_repo(tmp_path / "dataset")
    task_dir = dataset / deepswe.TASK_DIR
    task_dir.mkdir(parents=True)
    task_dir.joinpath("instruction.md").write_text(PUBLIC_INSTRUCTION)
    task_dir.joinpath("task.toml").write_text(f"""
[metadata]
base_commit_hash = "{base}"
[environment]
docker_image = "fixture/task:1"
allow_internet = true
[[verifier.collect]]
from = "agent"
[verifier.environment]
docker_image = "fixture/verifier:1"
""")
    revision = commit_all(dataset)
    task = DeepSWETask(id=deepswe.TASK_ID, datasetCommit=revision, baseCommit=base, baseTree=tree,
                       image=IMAGE, verifierImage=VERIFIER_IMAGE, platform="linux/amd64", pierVersion=deepswe.PIER_VERSION)
    fixture = deepswe.Profile(task, PUBLIC_INSTRUCTION, dataset, repository, tmp_path / "pier",
                              task_dir.joinpath("task.toml").read_text())
    monkeypatch.setattr(deepswe.Profile, "load", lambda: fixture)
    monkeypatch.setattr(deepswe.Profile, "check_docker", lambda self: None)
    return fixture


class DefaultTeamProvider:
    def __init__(self):
        self.calls = []

    async def __call__(self, model, messages, **options):
        phase = options["phase"]
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        self.calls.append((actor, phase))
        if phase == "plan":
            assert messages[1]["content"] == PUBLIC_INSTRUCTION
            return result(tool("plan_complete"))
        if actor != DEFAULT_PARTICIPANT_IDS[0]:
            return result(tool("agent_finish", reason="Ready.", remaining=[]))
        if not prior_tools(messages):
            return result(tool("workspace_write", path="src.ts", content="export const answer = 42;\n"),
                          tool("workspace_write", path="SPEC.md", content="Updated repository document.\n"),
                          tool("git_commit", message="Implement the task."),
                          tool("pr_open", description="Complete the reference task.", tasks=[]))
        opened = next(entry for entry in prior_tools(messages) if entry.get("status") == "open")
        return result(tool("pr_merge", id=opened["id"]))


def start_api(client, sid, action, revision):
    return client.post(f"/api/v2/sessions/{sid}/commands", json={
        "commandId": action, "expectedRevision": revision, "action": action,
    })


def wait_api(client, sid, status):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        current = client.get(f"/api/v2/sessions/{sid}").json()
        if current["status"] == status:
            return current
        time.sleep(0.025)
    pytest.fail(f"Expected {status}, got {current['status']}: {current['error']}")


def test_default_team_merges_last_admitted_call_and_retries_frozen_patch(tmp_path, profile, monkeypatch):
    monkeypatch.setattr(deepswe, "CALL_LIMIT", 13)
    provider = DefaultTeamProvider()
    attempts = []

    async def grade(self, patch, tree):
        attempts.append((patch, tree))
        if len(attempts) == 1:
            raise deepswe.unavailable("Fixture verifier failed.")
        return DeepSWEResult(reward=1, tests=2, passed=2, failed=0)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    db = str(tmp_path / "chorus.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        catalog = client.get("/api/v2/deepswe/catalog").json()
        assert catalog["problem"]["statement"] == PUBLIC_INSTRUCTION
        assert catalog["problem"]["participantIds"] == list(DEFAULT_PARTICIPANT_IDS)
        response = client.post("/api/v2/deepswe/sessions")
        assert response.status_code == 201
        created = response.json()
        sid = created["id"]
        assert created["config"]["participantIds"] == list(DEFAULT_PARTICIPANT_IDS)
        assert created["experiment"]["repository"]["baselineCommit"] == profile.task.baseCommit
        assert client.get(f"/api/v2/sessions/{sid}/runtime").status_code == 404
        assert start_api(client, sid, "start", created["revision"]).status_code == 200
        ungraded = wait_api(client, sid, "verify_failed")
        state = ungraded["experiment"]["deepswe"]
        patch = client.get(f"/api/v2/sessions/{sid}/deepswe/patch")
        assert patch.status_code == 200
        assert sha256(patch.content).hexdigest() == state["patchDigest"]
        assert b"+export const answer = 42;" in patch.content
        assert b"+Updated repository document." in patch.content
        assert b"Product specification" not in patch.content
        assert state["result"] is None
        assert state["callsReserved"] == len(provider.calls) == 13
        assert state["stopReason"] == "call_limit"
        assert ungraded["experiment"]["report"] is None
        assert client.get(f"/api/v2/sessions/{sid}/usage").json()["participants"]["callCount"] == 13

    with TestClient(create_app(db, provider, pacing=0)) as client:
        restored = client.get(f"/api/v2/sessions/{sid}").json()
        assert restored["experiment"]["deepswe"]["patchDigest"] == state["patchDigest"]
        assert start_api(client, sid, "retry_verification", restored["revision"]).status_code == 200
        completed = wait_api(client, sid, "completed")
        final = completed["experiment"]["deepswe"]
        assert final["result"] == {"reward": 1, "tests": 2, "passed": 2, "failed": 0, "compilationFailure": None}
        assert final["verificationAttempts"] == 2
        assert len(provider.calls) == 13
        assert attempts == [(patch.content, state["submittedTree"])] * 2


async def test_deadline_fences_provider_output_and_grades_the_empty_patch(store, profile, monkeypatch):
    monkeypatch.setattr(deepswe, "SOLVING_SECONDS", 1)
    entered = asyncio.Event()

    async def provider(model, messages, **options):
        entered.set()
        try:
            await asyncio.sleep(20)
        except asyncio.CancelledError:
            return result(tool("board_write", text="Late publication."))

    async def grade(self, patch, tree):
        assert patch == b""
        assert tree == profile.task.baseTree
        return DeepSWEResult(reward=0)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    svc = HarnessService(store, provider)
    try:
        state = svc.experiments.create_deepswe(profile)
        command(svc, state.id, "start")
        await asyncio.wait_for(entered.wait(), 2)
        completed = await wait_until(svc, state.id, lambda current: current.status == "completed")
        assert completed.experiment.deepswe.stopReason == "deadline"
        assert completed.experiment.deepswe.result.reward == 0
        assert completed.boardCount == 0
    finally:
        await svc.close()


async def test_sleep_past_persisted_deadline_fences_the_inflight_call(store, profile, monkeypatch):
    now = datetime.now(timezone.utc)
    in_flight = asyncio.Event()
    cancelled = asyncio.Event()

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz)

    async def provider(model, messages, **options):
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        in_flight.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            cancelled.set()
            return result(tool("workspace_write", path="src.ts", content="late response"))

    async def grade(self, patch, tree):
        assert patch == b"" and tree == profile.task.baseTree
        return DeepSWEResult(reward=0)

    monkeypatch.setattr("chorus.harness.experiment.datetime", Clock)
    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create_deepswe(profile, DeepSWECondition.model_validate(study_manifest(profile)["conditions"][0]))
        command(svc, run.id, "start")
        task = svc.experiments.tasks[run.id]
        await asyncio.wait_for(in_flight.wait(), 5)
        deadline = datetime.fromisoformat(svc.repo.get(run.id).experiment.deepswe.deadlineAt)
        now = deadline + timedelta(seconds=1)
        await asyncio.wait_for(task, 3)
        final = svc.repo.get(run.id)
        assert cancelled.is_set() and final.status == "completed"
        assert final.experiment.deepswe.stopReason == "deadline"
        assert final.experiment.frozen.mainCommit == profile.task.baseCommit
        assert not any(row.data["name"] == "workspace_write" for row in svc.repo.all(run.id, "tool"))
    finally:
        await svc.close()


def test_deepswe_build_guard_distinguishes_new_file_evidence_from_repeat_reads(monkeypatch):
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 2)
    monkeypatch.setattr("chorus.harness.build_guard.NO_PROGRESS_LIMIT", 3)
    checkpoint = (5, "base")
    guard = BuildGuard(checkpoint, "2026-11-30T10:00:00+00:00", repository_task=True)

    def see_source(content):
        return guard.observe(checkpoint, [("workspace_read", '{"path":"src.ts"}', {"content": content})])

    for version in range(5):
        see_source(str(version))
        see_source(str(version))
        assert guard.trigger is None
    see_source("4")
    assert guard.trigger == "repeated_reads"
    see_source("5")
    assert guard.trigger == "repeated_reads" and guard.recovery_calls == 1


@pytest.mark.parametrize(("worker_count", "recovers"), [(1, False), (1, True), (3, True)])
async def test_deepswe_build_recovery_freezes_and_grades_without_pausing(store, profile, monkeypatch, worker_count, recovers):
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 2)
    monkeypatch.setattr("chorus.harness.build_guard.NO_PROGRESS_LIMIT", 4)
    monkeypatch.setattr("chorus.harness.build_guard.RECOVERY_CALL_LIMIT", 2)
    content = "export const answer = 42;\n"
    writes = set()
    grades = []

    async def provider(model, messages, **options):
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        actor = re.search(r"Your identifier is ([\w-]+)\.", messages[0]["content"])[1]
        handoff = next(message["content"] for message in messages if message["content"].startswith("Build handoff"))
        assert "already created your branch" in handoff
        if actor in writes:
            opened = next(record for record in prior_tools(messages) if record.get("status") == "open")
            return result(tool("pr_merge", id=opened["id"]), tool("agent_finish", reason="Published.", remaining=[]))
        if "Build recovery:" in handoff:
            assert "export const answer = 0;" in handoff
            if actor == "worker-1" and recovers:
                assert not prior_tools(messages)
                writes.add(actor)
                return result(tool("workspace_write", path="src.ts", content=content),
                              tool("git_commit", message="Implement task"), tool("pr_open", description="Publish fix", tasks=[]))
        return result(tool("workspace_read", path="src.ts"))

    async def grade(self, patch, tree):
        grades.append((patch, tree))
        return DeepSWEResult(reward=int(content.encode() in patch))

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = {**study_manifest(profile)["conditions"][0], "slots": [{"guidance": "neutral"}] * worker_count,
                 "callLimit": 100}
    svc = HarnessService(store, provider)
    try:
        state = svc.experiments.create_deepswe(
            profile, DeepSWECondition.model_validate(condition),
            campaign_versions=(deepswe.PREVIOUS_TEAM_VERSION, deepswe.PREVIOUS_TEAM_PROMPT),
        )
        command(svc, state.id, "start")
        await asyncio.wait_for(svc.experiments.tasks[state.id], 20)
        completed = svc.repo.get(state.id)
        assert completed.status == "completed", completed.error
        benchmark = completed.experiment.deepswe
        assert benchmark.result.reward == int(recovers)
        assert len(grades) == 1 and grades[0][1] == benchmark.submittedTree
        assert benchmark.callsReserved < benchmark.callLimit
        assert benchmark.stopReason == (None if recovers and worker_count == 1 else "build_stalled")
        assert sum(worker.buildStop is not None for worker in completed.workers) == worker_count - int(recovers)
        for worker in completed.workers:
            activity = svc.repo.all(state.id, "activity", worker.agentId)
            statuses = [row.data.get("status") for row in activity]
            assert "build_recovery_started" in statuses
            if worker.buildStop:
                assert worker.buildStop.recoveryCalls == 2
                assert activity[-1].data["status"] == "build_stopped"
                assert activity[-1].sequence <= completed.experiment.frozen.evidenceThrough
            else:
                assert worker.state == "finished"
    finally:
        await svc.close()


@pytest.mark.parametrize("publishes", [True, False], ids=["merges-fix", "preserves-blocked-draft"])
async def test_deepswe_publication_checkpoint_grades_merged_main(store, profile, monkeypatch, publishes):
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 1)
    solution = "export const answer = 42;\n"
    drafts = iter(["export const answer = 1;\n", "export const answer = 2;\n"])
    publication_steps = []
    recovery_deadlines = []
    submissions = []

    async def provider(model, messages, **options):
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        handoff = next(message["content"] for message in messages if message["content"].startswith("Build handoff"))
        if publication_steps and publication_steps[-1] == "merge":
            return result(tool("agent_finish", reason="Published the fix.", remaining=[]))
        if "Build recovery:" not in handoff:
            return result(tool("workspace_read", path="src.ts"))
        if "after two stalls without merging" not in handoff:
            return result(tool("workspace_write", path="src.ts", content=next(drafts)))

        recovery_deadlines.append(svc.repo.get(state.id).workers[0].buildRecovery.deadlineAt)
        names = {item["function"]["name"] for item in options["tools"]}
        if not publication_steps:
            publication_steps.append("edit")
            return result(tool("workspace_write", path="src.ts", content=solution))
        if publication_steps == ["edit"]:
            assert "git_commit" in names and "Commit a coherent usable increment" in handoff
            if not publishes:
                publication_steps.append("blocked")
                return result(tool("agent_status", task="Publish the fix", status="blocked",
                                   reason="The required review is unavailable."))
            publication_steps.append("commit")
            return result(tool("git_commit", message="Publish the usable fix"))
        if publication_steps == ["edit", "commit"]:
            assert names == {"pr_open", "agent_status"} and "Publish the committed branch tip" in handoff
            publication_steps.append("open")
            return result(tool("pr_open", description="Publish the fix", tasks=[]))
        assert publication_steps == ["edit", "commit", "open"]
        opened = next(entry for entry in prior_tools(messages) if entry.get("status") == "open")
        assert "pr_merge" in names and f"Merge current PR {opened['id']}" in handoff
        publication_steps.append("merge")
        return result(tool("pr_merge", id=opened["id"]))

    async def grade(self, patch, tree):
        submissions.append((patch, tree))
        content = _git(worktree, "show", f"{tree}:src.ts").stdout
        return DeepSWEResult(reward=int(content == solution))

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    svc = HarnessService(store, provider)
    try:
        condition = DeepSWECondition.model_validate(study_manifest(profile)["conditions"][0])
        state = svc.experiments.create_deepswe(profile, condition, campaign_versions=(
            deepswe.CHECKPOINT_TEAM_VERSION, deepswe.CHECKPOINT_TEAM_PROMPT,
        ))
        worktree = Path(state.experiment.repository.worktrees[0].path)
        command(svc, state.id, "start")
        await asyncio.wait_for(svc.experiments.tasks[state.id], 20)
        final = svc.repo.get(state.id)
        assert final.status == "completed", (final.error, final.workers, publication_steps)
        benchmark = final.experiment.deepswe
        assert len(submissions) == 1
        patch, tree = submissions[0]
        assert tree == benchmark.submittedTree and sha256(patch).hexdigest() == benchmark.patchDigest
        frozen = final.experiment.frozen
        assert tree == _git(worktree, "rev-parse", f"{frozen.mainCommit}^{{tree}}").stdout.strip()
        starts = [record.data for record in svc.repo.all(state.id, "activity", "worker-1")
                  if record.data.get("status") == "build_recovery_started"]
        assert [start.get("requirePublication", False) for start in starts] == [False, False, True]
        assert set(recovery_deadlines) == {starts[-1]["deadlineAt"]}
        assert benchmark.result.reward == int(publishes)
        if publishes:
            assert publication_steps == ["edit", "commit", "open", "merge"]
            assert solution.encode() in patch
            merged = next(record.data for record in svc.repo.all(state.id, "pr") if record.data["status"] == "merged")
            assert merged["mergedCommit"] == frozen.mainCommit
        else:
            assert publication_steps == ["edit", "blocked"]
            assert final.workers[0].buildStop.reason == "reported_blocker"
            assert tree == profile.task.baseTree and patch == b""
            assert (worktree / "src.ts").read_text() == solution
    finally:
        await svc.close()


def test_missing_verifier_leaves_other_launchers_available(tmp_path, model):
    with TestClient(create_app(str(tmp_path / "chorus.sqlite3"), model, pacing=0)) as client:
        catalog = client.get("/api/v2/deepswe/catalog").json()
        assert catalog["task"] is None
        assert "CHORUS_DEEPSWE_PROFILE" in catalog["unavailableReason"]
        assert client.post("/api/v2/deepswe/sessions").status_code == 503
        assert client.post("/api/v2/experiments", json={"problemId": "other", "customStatement": "Plan a trip.",
                           "participantIds": ["general-agent"]}).status_code == 201


def test_patch_replay_commits_the_expected_tree(tmp_path, profile):
    origin = profile.repository
    origin.joinpath("src.ts").write_text("export const answer = 42;\n")
    _git(origin, "add", "src.ts")
    patch = _git(origin, "diff", "--cached", "--binary", binary=True).stdout
    tree = _git(origin, "write-tree").stdout.strip()
    checkout = git_repo(tmp_path / "replay")
    _git(checkout, "fetch", str(origin), profile.task.baseCommit)
    _git(checkout, "checkout", "--detach", "FETCH_HEAD")
    # A prepared task image can have a dirty worktree or stale index stat data.
    (checkout / "src.ts").write_text("Image preparation modified this copy.")
    task = tmp_path / "task"
    task.mkdir()
    deepswe.install_replay(task, patch, profile.task.baseCommit, tree)
    script = task / "solution" / "solve.sh"
    script.write_text(script.read_text().replace("cd /app", "cd " + shlex.quote(str(checkout))))
    subprocess.run([str(script)], check=True, capture_output=True)
    assert _git(checkout, "rev-parse", "HEAD^{tree}").stdout.strip() == tree
    assert _git(checkout, "rev-parse", "HEAD^").stdout.strip() == profile.task.baseCommit


async def test_pier_subprocess_gets_pinned_offline_task_and_replay_files(profile, monkeypatch):
    monkeypatch.setenv("CHORUS_API_KEY", "do-not-forward")
    manifest = deepswe.pin_environment(profile.manifest, "environment", IMAGE)
    manifest = deepswe.pin_environment(manifest, "verifier.environment", VERIFIER_IMAGE)
    verifier = tomllib.loads(manifest)["verifier"]
    assert verifier["collect"] == [{"from": "agent"}]
    assert verifier["environment"] == {"docker_image": VERIFIER_IMAGE, "allow_internet": False}
    profile.pier.write_text(f"#!{sys.executable}\n" + '''
import json
import os
from pathlib import Path
import sys
import tomllib

args = sys.argv[1:]
assert args[0] == "run" and args[args.index("--agent") + 1] == "oracle"
assert "CHORUS_API_KEY" not in os.environ
assert os.environ["DOCKER_DEFAULT_PLATFORM"] == "linux/amd64"
task = Path(args[args.index("-p") + 1])
manifest = tomllib.loads((task / "task.toml").read_text())
assert manifest["environment"]["allow_internet"] is False
assert manifest["environment"]["docker_image"].startswith("fixture/task:1@sha256:")
assert (task / "solution" / "submission.patch").read_bytes() == b""
assert (task / "solution" / "solve.sh").exists()
trial = Path(args[args.index("--jobs-dir") + 1]) / args[args.index("--job-name") + 1] / "trial"
verifier = trial / "verifier"
verifier.mkdir(parents=True)
(trial / "artifacts").mkdir()
(trial / "artifacts" / "model.patch").write_bytes(b"")
(trial / "result.json").write_text(json.dumps({"verifier_result": {"rewards": {"reward": 0}}}))
(verifier / "reward.json").write_text(json.dumps({"reward": 0}))
(verifier / "ctrf.json").write_text(json.dumps({"results": {"summary": {"tests": 2, "passed": 1, "failed": 1}}}))
''')
    profile.pier.chmod(0o700)
    result = await replace(profile, manifest=manifest).grade(b"", profile.task.baseTree)
    assert result == DeepSWEResult(
        reward=0, tests=2, passed=1, failed=1,
        failureDiagnostic=DeepSWEFailureDiagnostic(phase="execution", category="Test failures"),
    )


@pytest.mark.parametrize(("reward", "reported", "exception", "accepted"), [
    (1, 1, None, 1), (0.0, 0, None, 0), (-1, -1, None, None), (0, 0, {"message": "crash"}, None),
    (True, 1, None, None), (1, 0, None, None), (None, 0, None, None),
])
def test_result_only_accepts_official_binary_rewards(tmp_path, reward, reported, exception, accepted):
    trial = tmp_path / "trial"
    verifier = trial / "verifier"
    verifier.mkdir(parents=True)
    trial.joinpath("result.json").write_text(json.dumps({
        "verifier_result": {"rewards": {"reward": reported}}, "exception_info": exception,
    }))
    if reward is not None:
        verifier.joinpath("reward.json").write_text(json.dumps({"reward": reward}))
    if accepted is None:
        with pytest.raises(ChorusError, match="valid binary reward"):
            deepswe.read_result(tmp_path)
    else:
        assert deepswe.read_result(tmp_path).reward == accepted


def study_manifest(profile, repeats=3):
    neutral = {"guidance": "neutral"}
    common = {"model": "gpt-6-luna", "callLimit": 24, "solvingSeconds": 120}
    return {
        "name": "Solo vs team", "requestId": "trial-study", "task": profile.task.model_dump(), "repeats": repeats,
        "conditions": [
            {**common, "name": "Solo", "slots": [neutral]},
            {**common, "name": "Team", "slots": [neutral, {**neutral, "model": "qwen3.5:4b-mlx"}, neutral]},
        ],
    }


def test_finished_submission_is_graded_without_solver_feedback(tmp_path, profile, monkeypatch):
    calls = []

    async def provider(model, messages, **options):
        calls.append(options["phase"])
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        if len(calls) == 2:
            return result(tool("workspace_write", path="src.ts", content="export const answer = 1;"),
                          tool("git_commit", message="Update feature"), tool("pr_open", description="Feature", tasks=[]))
        assert len(calls) == 3
        return result(tool("pr_merge", id=prior_tools(messages)[-1]["id"]),
                      tool("agent_finish", reason="Submitted.", remaining=[]))

    async def grade(self, patch, tree):
        assert b"+export const answer = 1;" in patch
        return DeepSWEResult(reward=0, compilationFailure="Observer-only diagnostic.")

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = study_manifest(profile)["conditions"][0]
    with TestClient(create_app(str(tmp_path / "clean.sqlite3"), provider, pacing=0)) as client:
        created = client.post("/api/v2/deepswe/sessions", json={"task": profile.task.model_dump(),
                              "condition": condition}).json()
        sid = created["id"]
        assert start_api(client, sid, "start", created["revision"]).status_code == 200
        completed = wait_api(client, sid, "completed")
        assert completed["experiment"]["deepswe"]["result"]["reward"] == 0
        assert calls == ["plan", "build", "build"]
        assert "Observer-only diagnostic." not in str(client.get(f"/api/v2/sessions/{sid}/export").json()["records"]["request"])


def test_verifier_reports_compile_failure_without_exposing_test_body(tmp_path):
    out = tmp_path / "test-stdout.txt"
    assert deepswe.compilation_failure(tmp_path) is None
    out.write_text("PASS baseline.test.ts\nFAIL feature.test.ts\n  ● Test suite failed to run\n"
                   "  src/example.ts:1:2 - \x1b[91merror\x1b[0m TS2394: incompatible overload.\n"
                   "  private test body\nTest Suites: 1 failed\nTests: 0 total\n")
    detail = deepswe.compilation_failure(tmp_path)
    assert "TS2394" in detail and "feature.test.ts" not in detail and "private test body" not in detail
    out.write_text("FAIL feature.test.ts\nAssertion failed\nTest Suites: 1 failed\nTests: 1 failed\n")
    assert deepswe.compilation_failure(tmp_path) is None


@pytest.mark.parametrize(("sample", "phase", "category"), [
    ("ERROR collecting tests/test_internal.py\nImportError: cannot import private_reference\n1 error during collection",
     "collection", "Python import error"),
    ("SyntaxError: Unexpected token 'PRIVATE_SOURCE'\nNode.js v24", "startup", "JavaScript syntax error"),
    ("Error: Cannot find module '/private/test_runner'\n", "startup", "Node module load error"),
    ("    E   AssertionError: expected PRIVATE_VALUE", "execution", "Failing assertion"),
])
def test_verifier_failure_categories_never_export_log_text(tmp_path, sample, phase, category):
    trial = tmp_path / "trial"
    verifier = trial / "verifier"
    verifier.mkdir(parents=True)
    (trial / "result.json").write_text(json.dumps({"verifier_result": {"rewards": {"reward": 0}}}))
    (verifier / "reward.json").write_text('{"reward": 0}')
    (verifier / "test-stderr.txt").write_text(sample)
    saved = deepswe.read_result(tmp_path)
    assert saved.reward == 0
    assert saved.failureDiagnostic.model_dump() == {"phase": phase, "category": category}
    assert not any(value in saved.model_dump_json() for value in ("PRIVATE", "private_reference", "test_internal", "test_runner"))


@pytest.mark.parametrize("recovers", [False, True])
async def test_deepswe_plan_budget_keeps_finished_peers_and_grades(store, profile, monkeypatch, recovers):
    dispatched = []

    async def provider(model, messages, **options):
        actor = re.search(r"Your identifier is ([\w-]+)\.", messages[0]["content"])[1]
        phase = options["phase"]
        recovery = any("Plan recovery." in message["content"] for message in messages)
        dispatched.append((actor, phase, recovery))
        if phase == "build":
            return result(tool("agent_finish", reason="No changes.", remaining=[]))
        if actor != "worker-3":
            return result(tool("plan_complete"))
        if recovery:
            assert {item["function"]["name"] for item in options["tools"]} == {"spec_edit", "plan_complete", "plan_blocked"}
            data = next(message["content"] for message in messages if "Plan recovery." in message["content"])
            assert '"completedPlanners": ["worker-1", "worker-2"]' in data
            return result(tool("plan_complete")) if recovers else result(tool("plan_blocked", reason="A dependency is unresolved."))
        return result(tool("workspace_read", path="src.ts"))

    async def grade(self, patch, tree):
        assert patch == b""
        return DeepSWEResult(reward=0)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = {**study_manifest(profile)["conditions"][0], "slots": [{"guidance": "neutral"}] * 3, "callLimit": 12}
    svc = HarnessService(store, provider)
    try:
        state = svc.experiments.create_deepswe(profile, DeepSWECondition.model_validate(condition))
        command(svc, state.id, "start")
        completed = await wait_until(svc, state.id, lambda current: current.status == "completed")
        benchmark = completed.experiment.deepswe
        assert benchmark.planCallsReserved == {"worker-1": 1, "worker-2": 1, "worker-3": 2}
        assert benchmark.callsReserved == len(dispatched) == (7 if recovers else 4)
        assert benchmark.stopReason == (None if recovers else "plan_stalled")
        assert len(completed.experiment.planningCompletions) == (3 if recovers else 2)
        assert benchmark.verificationAttempts == 1
    finally:
        await svc.close()


async def test_structured_review_reopens_finished_builder_and_is_delivered_once(store, profile, monkeypatch):
    finding = "The return type hides .over(); expose it on the builder type."
    rejected = "x" * 606
    solution = "export const answer = 42;\n"
    builder_requests = []
    review_attempts = 0

    async def provider(model, messages, **options):
        nonlocal review_attempts
        names = {item["function"]["name"] for item in options["tools"]}
        if options["phase"] == "plan":
            if model == "glm-5.3-flash":
                assert names == {"plan_complete"}
            return result(tool("plan_complete"))
        history = prior_tools(messages)
        if model == "glm-5.3-flash":
            if "review_submit" not in names:
                return result(tool("agent_finish", reason="Submitted the finding.", remaining=[]))
            await wait_until(svc, run.id, lambda state: state.workers[0].state == "finished")
            review_attempts += 1
            assert any(profile.task.baseCommit in m["content"] for m in messages)
            if review_attempts == 1:
                return result(tool("review_submit", finding=rejected))
            assert "Shorten it" in history[-1]["error"] and "560" in history[-1]["error"]
            return result(tool("review_submit", finding=finding))
        received = [m["content"] for m in messages if m["content"].startswith("Unread directed Board posts")]
        builder_requests.append(received)
        if len(builder_requests) == 1:
            return result(tool("agent_finish", reason="Initial inspection finished.", remaining=[]))
        if received:
            assert finding in received[0] and profile.task.baseCommit in received[0]
            return result(tool("workspace_write", path="src.ts", content=solution),
                          tool("git_commit", message="Repair the public type"),
                          tool("pr_open", description="Apply the review finding", tasks=[]))
        if history[-1].get("status") == "open":
            return result(tool("pr_merge", id=history[-1]["id"]))
        return result(tool("agent_finish", reason="Merged the fix.", remaining=[]))

    async def grade(self, patch, tree):
        assert solution.encode() in patch
        assert _git(worktree, "show", f"{tree}:src.ts").stdout == solution
        return DeepSWEResult(reward=1)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = DeepSWECondition.model_validate({**study_manifest(profile)["conditions"][0], "slots": [
        {"guidance": "neutral"}, {"guidance": "neutral", "model": "glm-5.3-flash",
                                "review": {"recipientSlot": 1, "path": "src.ts", "question": "Check .over()."}},
    ]})
    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create_deepswe(profile, condition)
        worktree = Path(run.experiment.repository.worktrees[0].path)
        # More unrelated posts than the regular Board page size should not hide direct feedback.
        svc.repo.change(run.id, lambda current: setattr(current, "boardCount", 105), records=[
            event("board", "worker-2", {"text": f"Unrelated {index}", "mentionedAgentIds": []}) for index in range(105)
        ])
        command(svc, run.id, "start")
        await asyncio.wait_for(svc.experiments.tasks[run.id], 15)
        final = svc.repo.get(run.id)
        assert final.status == "completed", (final.error, final.workers)
        assert review_attempts == 2 and [bool(batch) for batch in builder_requests] == [False, True, False, False]
        feedback, = [row for row in svc.repo.all(run.id, "board") if "review" in row.data]
        assert feedback.data["review"] == {"commit": profile.task.baseCommit, "path": "src.ts", "recipientId": "worker-1"}
        followup = svc.repo.record(run.id, "review-followup:worker-1")
        requests = svc.repo.all(run.id, "request", "worker-1")
        exposure, = [row for row in requests if row.data.get("boardPostIds")]
        assert exposure.data["boardPostIds"] == [feedback.id]
        assert feedback.sequence < followup.sequence < exposure.sequence
        assert final.workers[0].boardDeliveredThrough == feedback.sequence
        assert not any(row.data["name"] == "board_read" for row in svc.repo.all(run.id, "tool", "worker-1"))
        assert final.experiment.deepswe.result.reward == 1
    finally:
        await svc.close()


async def test_queued_model_call_includes_a_post_arriving_before_dispatch(store, profile):
    inbox = []

    async def provider(model, messages, **options):
        inbox.extend(m["content"] for m in messages if m["content"].startswith("Unread directed Board posts"))
        return result(tool("agent_finish", reason="Reviewed the update.", remaining=[]))

    svc = HarnessService(store, provider)
    try:
        condition = DeepSWECondition.model_validate({**study_manifest(profile)["conditions"][0],
                                                    "slots": [{"guidance": "neutral"}] * 2})
        runtime = svc.experiments
        run = runtime.create_deepswe(profile, condition)

        def start(current):
            current.status = "running"
            current.experiment.phase = "build"
            current.experiment.deepswe.deadlineAt = (datetime.now(timezone.utc) + timedelta(minutes=1)).isoformat()

        state = svc.repo.change(run.id, start)
        gate = svc.meter.slots["cloud"] = asyncio.Semaphore(0)
        task = asyncio.create_task(runtime.worker(run.id, "worker-1", state.generation, "build"))
        await wait_until(svc, run.id, lambda current: current.workers[0].state == "waiting_model")
        posts = [event("board", "worker-2", {"text": "@worker-1 The contract changed.", "mentionedAgentIds": ["worker-1"]})]
        svc.repo.change(run.id, lambda current: setattr(current, "boardCount", 1), records=posts)
        gate.release()
        await asyncio.wait_for(task, 5)
        request, = svc.repo.all(run.id, "request", "worker-1")
        assert request.data["boardPostIds"] == [posts[0].id]
        assert "The contract changed." in inbox[0]
    finally:
        await svc.close()


@pytest.mark.parametrize("resolution", ["restore", "abandon", "abandon_repair", "confirm"])
async def test_destructive_deepswe_pr_requires_recovery_or_confirmation(store, profile, monkeypatch, resolution):
    action = 0
    pr_id = ""
    original = profile.repository.joinpath("src.ts").read_bytes()

    async def provider(model, messages, **options):
        nonlocal action, pr_id
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        action += 1
        if action == 1:
            change = tool("workspace_delete", path="src.ts") if resolution == "confirm" else tool("workspace_write", path="src.ts", content="")
            return result(change, tool("git_commit", message="Publish candidate"), tool("pr_open", description="Candidate", tasks=[]))
        if action == 2:
            pr_id = prior_tools(messages)[-1]["id"]
            return result(tool("pr_merge", id=pr_id))
        if action == 3:
            blocked = prior_tools(messages)[-1]
            assert blocked["code"] == "PR_DESTRUCTIVE_CHANGE"
            assert blocked["paths"] == ["src.ts"]
            if resolution in {"abandon", "abandon_repair"}:
                return result(tool("pr_abandon", id=pr_id, reason="The deletion was accidental."))
            if resolution == "restore":
                return result(tool("workspace_restore", path="src.ts", revision=profile.task.baseCommit),
                              tool("git_commit", message="Restore original file"), tool("pr_open", description="Restore safely", tasks=[]))
            return result(tool("pr_merge_confirmed", id=pr_id, paths=["wrong.ts"], reason="Reviewed."))
        if action == 4 and resolution in {"abandon", "abandon_repair"}:
            names = {entry["function"]["name"] for entry in options["tools"]}
            assert {"agent_finish", "workspace_restore"} <= names and "pr_open" not in names
            handoff = next(item["content"] for item in messages if item["content"].startswith("Build handoff"))
            assert f"current main {profile.task.baseCommit}" in handoff
            if resolution == "abandon_repair":
                return result(tool("workspace_restore", path="src.ts", revision=profile.task.baseCommit))
            return result(tool("pr_open", description="Reject reopening the abandoned tip", tasks=[]),
                          tool("agent_finish", reason="Unsafe work abandoned.", remaining=[]))
        if action == 4 and resolution == "restore":
            restored = next(row for row in prior_tools(messages) if row.get("revision") == profile.task.baseCommit)
            assert restored["bytes"] == len(original)
            return result(tool("pr_merge", id=prior_tools(messages)[-1]["id"]),
                          tool("agent_finish", reason="Original restored.", remaining=[]))
        if resolution == "abandon_repair":
            if action == 5:
                return result(tool("workspace_write", path="note.md", content="A safe follow-up.\n"),
                              tool("git_commit", message="Repair the abandoned draft"))
            if action == 6:
                return result(tool("pr_open", description="Publish the repaired draft", tasks=[]))
            if action == 7:
                return result(tool("pr_merge", id=prior_tools(messages)[-1]["id"]))
            assert action == 8
            return result(tool("agent_finish", reason="Repaired and published.", remaining=[]))
        assert action == 4 and prior_tools(messages)[-1]["code"] == "PR_DESTRUCTIVE_CHANGE"
        return result(tool("pr_merge_confirmed", id=pr_id, paths=["src.ts"], reason="The task requires removal."),
                      tool("agent_finish", reason="Reviewed deletion.", remaining=[]))

    async def grade(self, patch, tree):
        assert bool(patch) == (resolution in {"confirm", "abandon_repair"})
        if resolution == "abandon_repair":
            assert b"note.md" in patch and b"diff --git a/src.ts" not in patch
        return DeepSWEResult(reward=0)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = DeepSWECondition.model_validate(study_manifest(profile)["conditions"][0])
    svc = HarnessService(store, provider)
    try:
        state = svc.experiments.create_deepswe(profile, condition)
        command(svc, state.id, "start")
        await asyncio.wait_for(svc.experiments.tasks[state.id], 20)
        saved = svc.repo.get(state.id)
        assert saved.status == "completed", (saved.error, action, [item.data for item in svc.repo.all(state.id, "tool")])
        statuses = [record.data for record in svc.repo.all(state.id, "pr")]
        assert saved.workers[0].state == "finished"
        assert action == (8 if resolution == "abandon_repair" else 4)
        assert saved.experiment.deepswe.stopReason is None
        if resolution == "abandon":
            assert statuses[-1]["status"] == "abandoned"
            assert saved.experiment.frozen.mainCommit == profile.task.baseCommit
            assert svc.experiments.git.submission_status(state.id, "worker-1")["workerCommit"] == statuses[-1]["sourceCommit"]
        elif resolution == "confirm":
            assert statuses[-1]["confirmedDestructivePaths"] == ["src.ts"]
        else:
            worktree = saved.experiment.repository.worktrees[0]
            assert (Path(worktree.path) / "src.ts").read_bytes() == original
    finally:
        await svc.close()


def test_private_edits_and_unpublished_commits_cannot_finish(tmp_path, profile, monkeypatch):
    def finish():
        return tool("agent_finish", reason="Done.", remaining=[])
    integrated = asyncio.Event()
    content = "export const matchEach = 42;\n"

    async def provider(model, messages, **options):
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        history = prior_tools(messages)
        if "Your identifier is worker-2." in messages[0]["content"]:
            if not history:
                await asyncio.wait_for(integrated.wait(), 5)
                return result(tool("submission_status"))
            if "mainCommit" in history[-1]:
                # This reviewer's checkout still points at the original tree.
                assert history[-1]["workerCommit"] == profile.task.baseCommit
                return result(tool("main_read", path="new.ts", revision=history[-1]["mainCommit"], offset=0))
            assert history[-1]["content"] == content
            return result(finish())
        if not history:
            return result(tool("workspace_write", path="new.ts", content=content), finish())
        last = history[-1]
        if last.get("changedFileCount"):
            assert last["code"] == "WORK_NOT_SUBMITTED" and last["changes"] == ["?? new.ts"]
            return result(tool("git_commit", message="Implement feature"), finish())
        if last.get("unmergedCommits"):
            assert last["code"] == "WORK_NOT_SUBMITTED"
            return result(tool("main_read", path="new.ts", revision=last["workerCommit"], offset=0),
                          tool("pr_open", description="Publish feature", tasks=[]), finish())
        if last.get("code") == "PRS_NOT_INTEGRATED":
            assert history[-3]["code"] == "NOT_FOUND"
            return result(tool("pr_merge", id=history[-2]["id"]))
        assert last["status"] == "merged"
        integrated.set()
        return result(finish())

    async def grade(self, patch, tree):
        assert content.encode() in patch
        return DeepSWEResult(reward=1)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = study_manifest(profile)["conditions"][0]
    condition["slots"] = [{"guidance": "neutral"}] * 2
    payload = {"task": profile.task.model_dump(), "condition": condition}
    with TestClient(create_app(str(tmp_path / "finish.sqlite3"), provider, pacing=0)) as client:
        created = client.post("/api/v2/deepswe/sessions", json=payload).json()
        sid = created["id"]
        assert start_api(client, sid, "start", created["revision"]).status_code == 200
        completed = wait_api(client, sid, "completed")
        assert [w["state"] for w in completed["workers"]] == ["finished", "finished"]
        assert completed["experiment"]["deepswe"]["result"]["reward"] == 1


async def test_deepswe_board_review_reaches_builder_and_changes_graded_patch(store, profile, monkeypatch):
    profile = replace(profile, statement="Implement isEligible so that values of 10 and above qualify.")
    path = "src.ts"
    draft = "export const isEligible = (value: number) => value > 10;\n"
    solution = "export const isEligible = (value: number) => value >= 10;\n"
    review_requested = asyncio.Event()
    feedback_posted = asyncio.Event()
    graded = []

    async def reviewer(history):
        if not history:
            await asyncio.wait_for(review_requested.wait(), 5)
            return result(tool("board_read", after=0, limit=1))
        last = history[-1]
        if "records" in last:
            request, = last["records"]
            assert request["data"]["mentionedAgentIds"] == ["worker-2"]
            revision = re.search(r"[0-9a-f]{40}", request["data"]["text"])[0]
            return result(tool("main_read", path=path, revision=revision, offset=0))
        if "content" in last:
            assert last["content"] == draft
            return result(tool("board_write", text=f"@worker-1 Reviewed {last['revision']} and found that {path} "
                                                    "rejects 10, so replace `value > 10` with `value >= 10`."))
        assert last["text"].startswith("@worker-1 Reviewed ")
        feedback_posted.set()
        return result(tool("agent_finish", reason="Posted the boundary finding.", remaining=[]))

    async def builder(history):
        if not history:
            return result(tool("workspace_write", path=path, content=draft),
                          tool("git_commit", message="Implement eligibility"),
                          tool("pr_open", description="Add eligibility", tasks=[]))
        last = history[-1]
        if last.get("status") == "open":
            return result(tool("pr_merge", id=last["id"]))
        if last.get("status") == "merged":
            if any("records" in row for row in history):
                return result(tool("agent_finish", reason="Merged the boundary fix.", remaining=[]))
            return result(tool("board_write", text=f"@worker-2 Review {path} on main {last['mergedCommit']}."))
        if last.get("text", "").startswith("@worker-2 "):
            review_requested.set()
            await asyncio.wait_for(feedback_posted.wait(), 5)
            return result(tool("board_read", after=last["sequence"], limit=1))
        if "records" in last:
            feedback, = last["records"]
            initial_merge = next(row for row in history if row.get("status") == "merged")
            assert initial_merge["mergedCommit"] in feedback["data"]["text"]
            assert feedback["data"]["mentionedAgentIds"] == ["worker-1"]
            return result(tool("workspace_read", path=path))
        assert last["content"] == draft
        feedback, = history[-2]["records"]
        old_text, new_text = re.findall(r"`([^`]+)`", feedback["data"]["text"])
        return result(tool("workspace_edit", path=path, revision=last["revision"], oldText=old_text, newText=new_text),
                      tool("git_commit", message="Fix the boundary found in review"),
                      tool("pr_open", description="Include 10 in the eligibility check", tasks=[]))

    async def provider(model, messages, **options):
        is_reviewer = "Your identifier is worker-2." in messages[0]["content"]
        assert model == ("glm-5.3-flash" if is_reviewer else "gpt-6-luna")
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        assert options["phase"] == "build"
        return await (reviewer if is_reviewer else builder)(prior_tools(messages))

    async def grade(self, patch, tree):
        graded.append((patch, tree))
        actual = _git(builder_worktree, "show", f"{tree}:{path}").stdout
        return DeepSWEResult(reward=int(actual == solution))

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = DeepSWECondition.model_validate({**study_manifest(profile)["conditions"][0], "slots": [
        {"guidance": "neutral"}, {"guidance": "neutral", "model": "glm-5.3-flash"},
    ]})
    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create_deepswe(profile, condition)
        builder_worktree = Path(run.experiment.repository.worktrees[0].path)
        command(svc, run.id, "start")
        await asyncio.wait_for(svc.experiments.tasks[run.id], 20)
        final = svc.repo.get(run.id)
        assert final.status == "completed", (final.error, final.workers)
        assert [worker.state for worker in final.workers] == ["finished", "finished"]
        request, feedback = svc.repo.all(run.id, "board")
        assert (request.agentId, feedback.agentId) == ("worker-1", "worker-2")
        reviewed, = [row for row in svc.repo.all(run.id, "tool", "worker-2") if row.data["name"] == "main_read"]
        edit, = [row for row in svc.repo.all(run.id, "tool", "worker-1") if row.data["name"] == "workspace_edit"]
        exposure = next(row for row in svc.repo.all(run.id, "request", "worker-1") if row.data["callId"] == edit.data["modelCallId"])
        assert any(message["role"] == "tool" and feedback.data["text"] in message["content"]
                   for message in exposure.data["messages"])
        assert not svc.repo.all(run.id, "commit", "worker-2")
        initial, repaired = [row for row in svc.repo.all(run.id, "pr") if row.data["status"] == "merged"]
        assert reviewed.data["result"]["revision"] == initial.data["mergedCommit"]
        assert initial.sequence < request.sequence < reviewed.sequence < feedback.sequence
        assert feedback.sequence < exposure.sequence < edit.sequence < repaired.sequence
        assert final.experiment.frozen.mainCommit == repaired.data["mergedCommit"]
        assert final.experiment.deepswe.result.reward == 1
        (patch, tree), = graded
        assert solution.encode() in patch and tree == final.experiment.deepswe.submittedTree
    finally:
        await svc.close()


@pytest.mark.parametrize("limit", [24, None])
def test_configurable_campaign_routes_models_and_compares_frozen_trials(tmp_path, profile, monkeypatch, limit):
    seen = []
    async def provider(model, messages, **options):
        instructions = messages[0]["content"]
        assert "Background:" not in instructions and "Traits:" not in instructions
        actor = re.search(r"Your identifier is ([\w-]+)\.", instructions)[1]
        seen.append((actor, model))
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        if actor == "worker-2":
            if not prior_tools(messages):
                return result(tool("workspace_write", path="src.ts", content="export const answer = 42;\n"),
                              tool("git_commit", message="Implement feature"), tool("pr_open", description="Add feature", tasks=[]))
            records = prior_tools(messages)
            if not any(r.get("status") == "merged" for r in records):
                opened = next(r for r in records if r.get("status") == "open")
                return result(tool("pr_merge", id=opened["id"]))
        return result(tool("agent_finish", reason="Done.", remaining=[]))

    async def grade(self, patch, tree):
        return DeepSWEResult(reward=int(b"answer = 42" in patch))
    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    manifest = study_manifest(profile)
    for condition in manifest["conditions"]:
        condition["callLimit"] = limit
    base = "/api/v2/deepswe/campaigns"
    db = str(tmp_path / "study.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        created = client.post(base, json=manifest)
        assert created.status_code == 201, created.text
        assert created.json()["callCeiling"] == (None if limit is None else 144)
        saved = client.get(base + "/" + manifest["requestId"], params={"download": 1})
        assert saved.headers["content-disposition"] == f'attachment; filename="{manifest["requestId"]}.json"'

        assert client.post(base, json=manifest).json()["id"] == manifest["requestId"]
        assert client.post(base, json={**manifest, "repeats": 1}).status_code == 409
        endpoint = base + "/" + manifest["requestId"]
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            report = client.get(endpoint).json()
            if report["status"] != "running":
                break
            time.sleep(.1)
        assert report["status"] == "finished", report
        assert len({t["sessionId"] for t in report["trials"]}) == 6
        solo, team = report["scores"]
        assert [solo["passed"], solo["graded"], team["passed"], team["graded"]] == [0, 3, 3, 3]
        assert team["deltaPoints"] == 100 and team["pairedCount"] == 3
        comparison = client.get(endpoint + "/comparison", params={"other": manifest["requestId"], "candidate": "Team",
                                                                  "baseline": "Solo"}).json()
        assert (comparison["wins"], comparison["losses"], comparison["ties"], comparison["deltaPoints"]) == (3, 0, 0, 100)
        assert ("worker-2", "qwen3.5:4b-mlx") in seen and ("worker-1", "gpt-6-luna") in seen
        assert all(t["usage"]["callCount"] == t["calls"] for t in report["trials"])
    with TestClient(create_app(db, provider, pacing=0)) as client:
        assert client.get(endpoint).json() == report
        assert client.get(base).json()[0]["name"] == manifest["name"]


def test_deepswe_condition_guidance_and_task_validation(tmp_path, profile, model):
    condition = study_manifest(profile)["conditions"][0]
    condition["slots"] = [{"guidance": "role", "profileId": "frontend-engineer"},
                          {"guidance": "full", "profileId": "frontend-engineer"}]
    payload = {"task": profile.task.model_dump(), "condition": condition}
    with TestClient(create_app(str(tmp_path / "slots.sqlite3"), model, pacing=0)) as client:
        url = "/api/v2/deepswe/sessions"
        assert client.post(url, json={**payload, "task": {**payload["task"], "datasetCommit": "changed"}}).status_code == 409
        assert client.post(url, json={**payload, "condition": {**condition, "model": "unknown"}}).status_code == 400
        response = client.post(url, json=payload)
        assert response.status_code == 201, response.text
        state = response.json()
        assert state["engineVersion"] == deepswe.TEAM_VERSION
        role, full = state["agents"]
        assert role["role"] == full["role"] and role["id"] != full["id"]
        assert role["traits"] == [] and not role["introduction"] and full["traits"]


def test_registered_task_uses_its_own_pins_for_campaign_and_verification(tmp_path, profile, monkeypatch):
    task_id = "other-repository-task"
    repository = git_repo(tmp_path / "other-repo")
    repository.joinpath("feature.py").write_text("answer = 0\n")
    base_commit = commit_all(repository)
    source = profile.dataset / "tasks" / task_id
    source.mkdir()
    statement = "Implement the second repository task."
    source.joinpath("instruction.md").write_text(statement)
    source.joinpath("task.toml").write_text(profile.manifest.replace(profile.task.baseCommit, base_commit).replace(
        "[metadata]", f'[metadata]\ntask_id = "{task_id}"\ndisplay_title = "Second task"\nlanguage = "python"',
    ))
    dataset_commit = commit_all(profile.dataset)
    profile.pier.touch(mode=0o755)
    python = profile.pier.with_name("python")
    python.write_text(f"#!/bin/sh\nprintf '%s\\n' {deepswe.PIER_VERSION}\n")
    python.chmod(0o755)
    which = deepswe.shutil.which
    monkeypatch.setattr(deepswe.shutil, "which", lambda name: "/fake/docker" if name == "docker" else which(name))
    registry = tmp_path / "profiles"
    registry.mkdir()
    profile_path = registry / f"{task_id}.toml"
    settings = dict(task_id=task_id, dataset=str(profile.dataset), dataset_commit=dataset_commit,
                    repository=str(repository), base_commit=base_commit, image=IMAGE, verifier_image=VERIFIER_IMAGE,
                    platform=profile.task.platform, pier=str(profile.pier))
    profile_path.write_text("".join(f"{key} = {json.dumps(value)}\n" for key, value in settings.items()))
    monkeypatch.setenv("CHORUS_DEEPSWE_PROFILES_DIR", str(registry))
    selected = deepswe.Profile.from_file(profile_path)
    copied = selected.copy_task(tmp_path / "verifier")
    assert copied.name == task_id and copied.joinpath("instruction.md").read_text() == statement

    async def provider(model, messages, **options):
        if options["phase"] == "plan":
            assert messages[1]["content"] == statement
            return result(tool("plan_complete"))
        return result(tool("agent_finish", reason="Done.", remaining=[]))

    attempts = []

    async def grade(self, patch, tree):
        attempts.append(self.task)
        assert patch == b"" and tree == selected.task.baseTree
        if len(attempts) == 1:
            raise deepswe.unavailable("Fixture verifier failed.")
        return DeepSWEResult(reward=0)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    with TestClient(create_app(str(tmp_path / "registry.sqlite3"), provider, pacing=0)) as client:
        base = "/api/v2/deepswe"
        catalog = client.get(f"{base}/catalog").json()
        assert catalog["task"] == profile.task.model_dump()
        assert [entry["task"]["id"] for entry in catalog["tasks"]] == [deepswe.TASK_ID, task_id]
        option = catalog["tasks"][1]
        assert option["problem"]["domain"] == "DeepSWE · Python"
        assert option["problem"]["title"] == "Second task"

        manifest = study_manifest(selected, repeats=1)
        manifest["conditions"] = manifest["conditions"][:1]
        wrong = {**manifest, "task": {**option["task"], "baseTree": profile.task.baseTree}}
        assert client.post(f"{base}/campaigns", json=wrong).status_code == 409
        campaign = client.post(f"{base}/campaigns", json=manifest)
        assert campaign.status_code == 201, campaign.text
        endpoint = f"{base}/campaigns/{manifest['requestId']}"
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            report = client.get(endpoint).json()
            if report["status"] == "finished":
                break
            time.sleep(0.025)
        assert report["status"] == "finished", report
        sid = report["trials"][0]["sessionId"]
        failed = wait_api(client, sid, "verify_failed")
        assert failed["experiment"]["repository"]["baselineCommit"] == base_commit
        assert start_api(client, sid, "retry_verification", failed["revision"]).status_code == 200
        assert wait_api(client, sid, "completed")["experiment"]["deepswe"]["result"]["reward"] == 0
        assert attempts == [selected.task, selected.task]

        missing_default = tmp_path / "missing-default.toml"
        monkeypatch.setenv("CHORUS_DEEPSWE_PROFILE", str(missing_default))
        monkeypatch.setattr(deepswe.Profile, "load", lambda: deepswe.Profile.from_file(missing_default))
        catalog = client.get(f"{base}/catalog").json()
        assert catalog["task"] is None and catalog["tasks"] == [option]
        assert client.post(f"{base}/sessions").status_code == 503
        monkeypatch.delenv("CHORUS_DEEPSWE_PROFILE")
        assert client.get(f"{base}/catalog").json()["task"] == option["task"]


@pytest.mark.parametrize("saved_v13", [False, True], ids=["current", "saved-v13"])
def test_campaign_recovers_without_recreating_trial(tmp_path, profile, monkeypatch, saved_v13):
    async def working(model, messages, **options):
        await asyncio.sleep(60)
    async def finished(model, messages, **options):
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        return result(tool("agent_finish", reason="Done", remaining=[]))
    async def grade(self, patch, tree):
        return DeepSWEResult(reward=0)
    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    manifest = study_manifest(profile, 1)
    db = str(tmp_path / "recovery.sqlite3")
    base = "/api/v2/deepswe/campaigns"
    endpoint = base + "/" + manifest["requestId"]
    with monkeypatch.context() as saved_settings:
        if saved_v13:
            saved_settings.setattr(deepswe, "TEAM_VERSION", deepswe.CHECKPOINT_TEAM_VERSION)
            saved_settings.setattr(deepswe, "TEAM_PROMPT", deepswe.CHECKPOINT_TEAM_PROMPT)
        with TestClient(create_app(db, working, pacing=0)) as client:
            launched = client.post(base, json=manifest)
            assert launched.status_code == 201
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                first = client.get(endpoint).json()["trials"][0]
                if first["calls"]:
                    break
                time.sleep(.05)
            assert first["sessionId"] and first["calls"] > 0
    with TestClient(create_app(db, finished, pacing=0)) as client:
        assert client.get(endpoint).json()["status"] == "paused"
        assert client.post(endpoint + "/resume").status_code == 200
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            report = client.get(endpoint).json()
            if report["status"] == "finished":
                break
            time.sleep(.1)
        assert report["status"] == "finished", report
        assert report["trials"][0]["sessionId"] == first["sessionId"]
        assert report["trials"][0]["calls"] > first["calls"]
        assert report["engineVersion"] == launched.json()["engineVersion"]
        assert report["promptVersion"] == launched.json()["promptVersion"]
        assert len(client.get("/api/v2/sessions").json()) == 2


def test_cancel_campaign_keeps_one_observation_and_coverage(tmp_path, profile):
    async def working(model, messages, **options):
        await asyncio.sleep(60)
    base = "/api/v2/deepswe/campaigns"
    manifest = study_manifest(profile, 2)
    with TestClient(create_app(str(tmp_path / "cancel.sqlite3"), working, pacing=0)) as client:
        assert client.post(base, json=manifest).status_code == 201
        endpoint = base + "/" + manifest["requestId"]
        cancelled = client.post(endpoint + "/cancel").json()
        assert cancelled["status"] == "cancelled"
        assert all(s["ratePercent"] is None and s["graded"] == 0 for s in cancelled["scores"])
        assert all(t["status"] == "cancelled" for t in cancelled["trials"] if t["sessionId"] is None)
        assert client.post(endpoint + "/resume").status_code == 409
        comparison = client.get(endpoint + "/comparison", params={"other": manifest["requestId"], "candidate": "Team",
                                                                 "baseline": "Solo"}).json()
        assert comparison["paired"] == 0 and comparison["deltaPoints"] is None
        assert "Effective roster" in comparison["changedSettings"]


def test_separate_verifier_builds_official_tests_on_pinned_base(tmp_path):
    source = "[environment]\ndocker_image = 'fixture/task:1'\n[verifier.environment]\ncpus = 2\n"
    manifest = deepswe.pin_environment(source, "verifier.environment", IMAGE, inherited=IMAGE)
    assert tomllib.loads(manifest)["verifier"]["environment"] == {"cpus": 2, "allow_internet": False}
    dockerfile = tmp_path / "Dockerfile"
    dockerfile.write_text("FROM fixture/task:1\nCOPY test.sh /tests/test.sh\n")
    deepswe.pin_verifier_base(dockerfile, IMAGE)
    assert dockerfile.read_text() == f"FROM {IMAGE}\nCOPY test.sh /tests/test.sh\n"
    with pytest.raises(ChorusError):
        deepswe.pin_verifier_base(dockerfile, VERIFIER_IMAGE)


def test_replay_errors_never_become_negative_scores(tmp_path, profile):
    trial = tmp_path / "trial-record"
    for folder in ("agent", "artifacts", "verifier"):
        (trial / folder).mkdir(parents=True)
    (trial / "agent/exit-code.txt").write_text("1")
    (trial / "result.json").write_text(json.dumps({"verifier_result": {"rewards": {"reward": 0}}}))
    (trial / "verifier/reward.json").write_text('{"reward":0}')
    with pytest.raises(ChorusError, match="submission agent failed"):
        deepswe.read_result(tmp_path)
    (trial / "agent/exit-code.txt").unlink()
    (trial / "artifacts/model.patch").write_bytes(b"")
    with pytest.raises(ChorusError, match="differs from the frozen submission"):
        deepswe.read_result(tmp_path, replay=(profile.repository, profile.task.baseCommit, "a" * 40))


async def test_uncapped_recovery_stops_an_identical_read_loop_before_solving_deadline(store, profile, monkeypatch):
    from datetime import datetime, timedelta, timezone

    clock = datetime.now(timezone.utc)
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 2)
    monkeypatch.setattr("chorus.harness.experiment.RECOVERY_SECONDS", 10)
    monkeypatch.setattr("chorus.harness.build_guard.now", lambda: clock.isoformat())

    async def provider(model, messages, **options):
        nonlocal clock
        clock += timedelta(seconds=5)
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        return result(tool("workspace_list", path="."))

    async def grade(self, patch, tree):
        assert patch == b""
        return DeepSWEResult(reward=0)

    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    condition = DeepSWECondition.model_validate({**study_manifest(profile)["conditions"][0], "callLimit": None})
    service = HarnessService(store, provider)
    try:
        state = service.experiments.create_deepswe(profile, condition)
        command(service, state.id, "start")
        final = await wait_until(service, state.id, lambda current: current.status in {"completed", "paused", "verify_failed"})
        assert final.status == "completed", (final.error, final.experiment.phase, final.workers)
        assert final.experiment.deepswe.callLimit is None
        assert final.experiment.deepswe.stopReason == "build_stalled"
        worker = final.workers[0]
        assert worker.buildStop.recoveryCalls == 2 and worker.buildRecovery is None
        assert final.experiment.frozen.repositoryIntegration.worktrees[0].aheadOfMainCount == 0
        assert final.experiment.deepswe.result.reward == 0
    finally:
        await service.close()
