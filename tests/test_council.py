"""Unit and integration tests for Milestone 1: Flat Council Engine (council-v1)."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import re
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from chorus.api import create_app
from chorus.harness.experiment import COUNCIL_PROMPT_VERSION, COUNCIL_VERSION, is_council
from chorus.harness.models import ExperimentConfig, HarnessCommand, TodoItem
from chorus.harness.service import HarnessService


def tool(name, **args):
    return {"id": str(uuid4()), "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


def result(*tools, content=""):
    return {"message": {"content": content, "tool_calls": list(tools)}, "prompt_eval_count": 20, "eval_count": 10}


def prior_tools(messages):
    return [json.loads(item["content"]) for item in messages if item["role"] == "tool"]


def command(svc, sid, action):
    current = svc.repo.get(sid)
    return svc.command(sid, HarnessCommand(action=action, commandId=str(uuid4()), expectedRevision=current.revision))


async def wait_until(svc, sid, predicate, *, timeout=6):
    async with asyncio.timeout(timeout):
        while True:
            current = svc.repo.get(sid)
            if predicate(current):
                return current
            await asyncio.sleep(0.01)


@pytest.fixture
def starter(tmp_path, monkeypatch):
    scaffold = tmp_path / "starters"
    for folder in ("frontend", "backend"):
        project = scaffold / folder
        project.mkdir(parents=True)
        project.joinpath("package.json").write_text(json.dumps({"name": folder}) + "\n")
    monkeypatch.setenv("CHORUS_EXPERIMENT_SCAFFOLD", str(scaffold))
    monkeypatch.setenv("CHORUS_CLOUD_CONCURRENCY", "4")
    return scaffold


def council_team_payload(workspace_mode="deliverables", entry_path="deliverables/index.html"):
    return {
        "workspaceMode": workspace_mode,
        "entryPath": entry_path,
        "agents": [
            {
                "name": "Maya Lin",
                "role": "Editorial Architect",
                "domain": "Publishing",
                "introduction": "Structures interactive HTML dossiers and narrative outlines.",
                "personality": "Crisp and organized.",
                "traits": ["Structured", "Concise"],
                "strengths": "Clear section architecture and clean markup.",
                "weaknesses": "Can be strict about outlines.",
                "systemPrompt": "Own the primary HTML layout and section skeleton in deliverables/index.html.",
                "ownershipLane": "deliverables/index.html structure and narrative sections",
                "initialTodos": [
                    "Draft deliverables/index.html layout shell",
                    "Write executive overview section",
                ],
            },
            {
                "name": "Devon Brooks",
                "role": "Visual Systems Designer",
                "domain": "Design",
                "introduction": "Creates cohesive visual tokens, typography, and CSS.",
                "personality": "Observant and detail-oriented.",
                "traits": ["Visual", "Systematic"],
                "strengths": "High-contrast typography and responsive styling.",
                "weaknesses": "May over-polish micro-interactions.",
                "systemPrompt": "Own deliverables/styles.css and publish shared CSS tokens on the Board.",
                "ownershipLane": "deliverables/styles.css typography and design tokens",
                "initialTodos": [
                    "Create deliverables/styles.css with palette tokens",
                    "Verify mobile responsive breakpoints",
                ],
            },
            {
                "name": "Priya Nair",
                "role": "Interactive Systems Engineer",
                "domain": "Engineering",
                "introduction": "Builds interactive browser widgets and data tables.",
                "personality": "Pragmatic and direct.",
                "traits": ["Analytical", "Direct"],
                "strengths": "Self-contained vanilla JS interactivity.",
                "weaknesses": "Prefers brevity over prose.",
                "systemPrompt": "Own deliverables/app.js interactive calculator and controls.",
                "ownershipLane": "deliverables/app.js interactive state and controls",
                "initialTodos": [
                    "Implement interactive simulator logic in deliverables/app.js",
                    "Wire keyboard navigation and edge-case validation",
                ],
            },
            {
                "name": "Samira Patel",
                "role": "QA & Accessibility Reviewer",
                "domain": "Quality Assurance",
                "introduction": "Audits browser edge cases, semantics, and accessibility.",
                "personality": "Thorough and constructive.",
                "traits": ["Careful", "Methodical"],
                "strengths": "Catching subtle UI regressions and contrast issues.",
                "weaknesses": "Can be particular about edge cases.",
                "systemPrompt": "Review deliverables for broken states, keyboard accessibility, and clarity.",
                "ownershipLane": "deliverables/qa-notes.md verification and accessibility checks",
                "initialTodos": [
                    "Audit keyboard navigation and ARIA labels across deliverables",
                    "Verify responsive layout and calculation edge cases",
                ],
            },
        ],
    }


def test_council_team_generation_infers_workspace_mode_lanes_and_todos(tmp_path, starter):
    brief = "Build an interactive HTML solar-orbit dossier with a live calculator."
    payload = council_team_payload("deliverables", "deliverables/index.html")

    async def provider(model, messages, **options):
        if model == "qwen3.5:0.8b-mlx" and "bad-entry" in messages[1]["content"]:
            bad = {**payload, "entryPath": "../etc/passwd"}
            return result(content=json.dumps(bad))
        if model == "qwen3.5:0.8b-mlx":
            bad = {**payload, "workspaceMode": "desktop"}
            return result(content=json.dumps(bad))
        return result(content=json.dumps(payload))

    db = str(tmp_path / "team.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        bad_mode = client.post("/api/v2/experiments/teams", json={"problemId": "other", "customStatement": brief, "model": "qwen3.5:0.8b-mlx"})
        assert bad_mode.status_code == 502 and bad_mode.json()["code"] == "INVALID_MODEL_RESPONSE"

        bad_entry = client.post("/api/v2/experiments/teams", json={"problemId": "other", "customStatement": brief + " bad-entry", "model": "qwen3.5:0.8b-mlx"})
        assert bad_entry.status_code == 502 and bad_entry.json()["code"] == "INVALID_MODEL_RESPONSE"

        response = client.post("/api/v2/experiments/teams", json={"problemId": "other", "customStatement": brief, "model": "qwen3.5:4b-mlx"})
        assert response.status_code == 201, response.text
        team = response.json()
        assert team["workspaceMode"] == "deliverables"
        assert team["entryPath"] == "deliverables/index.html"
        assert len(team["agents"]) == 4
        assert team["agents"][0]["ownershipLane"] == "deliverables/index.html structure and narrative sections"
        assert team["agents"][0]["initialTodos"] == [
            "Draft deliverables/index.html layout shell",
            "Write executive overview section",
        ]


def test_council_deliverables_vs_webapp_repo_layout_and_auto_generate(tmp_path, starter):
    brief = "Build an interactive HTML solar-orbit dossier."
    deliverables_payload = council_team_payload("deliverables", "deliverables/index.html")
    webapp_payload = council_team_payload("webapp", "/")

    async def provider(model, messages, **options):
        if "solar-orbit" in messages[1]["content"]:
            return result(content=json.dumps(deliverables_payload))
        return result(content=json.dumps(webapp_payload))

    db = str(tmp_path / "workspaces.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        # 1. Auto-generated deliverables council session
        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": brief,
            "model": "qwen3.5:4b-mlx",
            "autoGenerateTeam": True,
        })
        assert created.status_code == 201, created.text
        snap = created.json()
        sid = snap["id"]
        assert snap["engineVersion"] == COUNCIL_VERSION
        assert snap["promptVersion"] == COUNCIL_PROMPT_VERSION
        assert snap["status"] == "ready"
        assert snap["canvas"] == ""
        assert snap["config"]["judgeEnabled"] is False
        assert snap["experiment"]["phase"] == "build"
        assert snap["experiment"]["rubric"] == "council-v1"
        assert snap["experiment"]["workspaceMode"] == "deliverables"
        assert snap["experiment"]["entryPath"] == "deliverables/index.html"
        assert snap["experiment"]["planningCompletions"] is None

        # Check clean deliverables Git repository (no unused frontend/ or backend/)
        repo_path = Path(snap["experiment"]["repository"]["path"])
        assert (repo_path / "deliverables").is_dir()
        assert not (repo_path / "frontend").exists()
        assert not (repo_path / "backend").exists()

        # Check seeded todos & ownershipLane on Worker and /tasks endpoint
        first_worker = snap["workers"][0]
        assert first_worker["ownershipLane"] == "deliverables/index.html structure and narrative sections"
        assert [item["content"] for item in first_worker["todos"]] == [
            "Draft deliverables/index.html layout shell",
            "Write executive overview section",
        ]
        assert all(item["status"] == "pending" and item["addedBy"] is None for item in first_worker["todos"])

        tasks_resp = client.get(f"/api/v2/sessions/{sid}/agents/{first_worker['agentId']}/tasks")
        assert tasks_resp.status_code == 200
        tasks = tasks_resp.json()
        assert tasks["completed"] == 0 and tasks["total"] == 2
        assert tasks["ownershipLane"] == first_worker["ownershipLane"]
        assert len(tasks["todos"]) == 2
        assert "- [ ] Draft deliverables/index.html layout shell" in tasks["markdown"]

        usage = client.get(f"/api/v2/sessions/{sid}/usage").json()
        assert usage["teamGeneration"]["callCount"] == 1

        # 2. Webapp council session gets frontend/ + backend/ starter scaffold
        webapp_resp = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["frontend-engineer", "backend-engineer"],
            "model": "qwen3.5:4b-mlx",
        })
        assert webapp_resp.status_code == 201, webapp_resp.text
        webapp_snap = webapp_resp.json()
        assert webapp_snap["engineVersion"] == COUNCIL_VERSION
        assert webapp_snap["experiment"]["workspaceMode"] == "webapp"
        assert webapp_snap["experiment"]["entryPath"] == "/"
        webapp_repo = Path(webapp_snap["experiment"]["repository"]["path"])
        assert (webapp_repo / "frontend").is_dir()
        assert (webapp_repo / "backend").is_dir()


async def test_council_tools_todos_board_and_agent_idle_validation(store, starter, model):
    svc = HarnessService(store, model)
    try:
        run = svc.experiments.create(ExperimentConfig(
            problemId="other",
            customStatement="Create a crisp interactive HTML guide.",
            participantIds=["frontend-engineer", "designer"],
            workspaceMode="deliverables",
        ))
        sid = run.id
        assert is_council(run)
        svc.repo.change(sid, lambda s: setattr(s, "status", "running"))
        runtime = svc.experiments
        gen = svc.repo.get(sid).generation

        def call(actor, name, **args):
            return runtime.handle(sid, actor, gen, "build", tool(name, **args), str(uuid4()))

        # Legacy SPEC/Plan/Finish tools are forbidden in council-v1
        for forbidden in ("spec_read", "spec_edit", "plan_complete", "deliverable_plan_set", "agent_finish"):
            assert call("frontend-engineer", forbidden)["code"] == "FORBIDDEN"

        # Deliverables mode rejects writes outside deliverables/
        bad_write = call("frontend-engineer", "workspace_write", path="frontend/index.tsx", content="bad\n")
        assert bad_write["code"] == "INVALID_ACTION"
        assert "deliverables/" in bad_write["error"]

        # todo_write & todo_read work atomically
        written = call("frontend-engineer", "todo_write", todos=[
            {"content": "Build deliverables/index.html", "status": "in_progress"},
            {"content": "Verify layout", "status": "pending"},
        ])
        assert written["total"] == 2 and written["completed"] == 0
        own = call("frontend-engineer", "todo_read", scope="self")
        assert own["ownershipLane"] and len(own["todos"]) == 2
        all_todos = call("designer", "todo_read", scope="all")
        assert len(all_todos["agents"]) == 2
        assert all_todos["agents"][0]["total"] == 2

        # board_write allows up to 2,000 chars and ignores CSS @media/@keyframes
        long_contract = (
            "Shared design tokens for @designer:\n"
            "@media (max-width: 768px) { .grid { display: block; } }\n"
            "@keyframes pulse { from { opacity: 0.6; } to { opacity: 1; } }\n"
            + ("token: #112233;\n" * 90)
        )
        assert 1200 < len(long_contract) <= 2000
        posted = call("frontend-engineer", "board_write", text=long_contract)
        assert "error" not in posted and posted["wokenAgents"] == []
        page = call("designer", "board_read", after=0, limit=5)
        assert page["records"][0]["data"]["text"] == long_contract.strip()

        too_long = call("frontend-engineer", "board_write", text="x" * 2001)
        assert too_long["code"] == "INVALID_ACTION"

        # agent_idle rejects uncommitted work
        assert "error" not in call("frontend-engineer", "workspace_write", path="deliverables/index.html", content="<h1>Hi</h1>\n")
        assert call("frontend-engineer", "agent_idle", summary="Done")["code"] == "WORK_NOT_SUBMITTED"

        # Commit without merging still rejects agent_idle
        assert "error" not in call("frontend-engineer", "git_commit", message="Add index.html")
        assert call("frontend-engineer", "agent_idle", summary="Done")["code"] == "WORK_NOT_SUBMITTED"

        # Open PR without merging rejects with PRS_NOT_INTEGRATED
        pr = call("frontend-engineer", "pr_open", description="Initial index.html", tasks=[])
        assert pr["status"] == "open"
        assert call("frontend-engineer", "agent_idle", summary="Done")["code"] == "PRS_NOT_INTEGRATED"

        # Merge PR, but unfinished todos still reject agent_idle
        merged = call("frontend-engineer", "pr_merge", id=pr["id"])
        assert merged["status"] == "merged"
        incomplete = call("frontend-engineer", "agent_idle", summary="Done")
        assert incomplete["code"] == "TODOS_INCOMPLETE"
        assert len(incomplete["openTodos"]) == 2

        # Mark all todos done -> agent_idle succeeds!
        done_todos = [{"id": item["id"], "content": item["content"], "status": "done"} for item in written["todos"]]
        call("frontend-engineer", "todo_write", todos=done_todos)
        idled = call("frontend-engineer", "agent_idle", summary="Merged deliverables/index.html.")
        assert idled["accepted"] is True and idled["state"] == "idle"
        worker = svc.get_worker(svc.repo.get(sid), "frontend-engineer")
        assert worker.state == "idle" and worker.reason == "Merged deliverables/index.html."
    finally:
        await svc.close()


async def test_council_peer_handoff_wakes_idle_agent_polite_mention_does_not_and_quiesces_without_judge(store, starter):
    alpha, beta = "frontend-engineer", "designer"
    alpha_calls = 0
    beta_calls = 0
    polite_sent = asyncio.Event()

    async def provider(model, messages, **options):
        nonlocal alpha_calls, beta_calls
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        state_msg = next(m["content"] for m in reversed(messages) if m["content"].startswith("Current council state"))
        state_data = json.loads(state_msg.split("\n", 1)[1])
        todos = state_data["todos"]
        past = prior_tools(messages)

        if actor == alpha:
            alpha_calls += 1
            open_todos = [t for t in todos if t["status"] != "done"]
            # Second pass after wakeup by beta's taskRequest
            if any(t.get("addedBy") == beta for t in open_todos):
                if not any(item.get("path") == "deliverables/footer.html" for item in past):
                    return result(
                        tool("workspace_write", path="deliverables/footer.html", content="<footer>Built by council</footer>\n"),
                        tool("git_commit", message="Add requested footer"),
                    )
                opened = next((item for item in reversed(past) if item.get("status") == "open" and "footer" in item.get("description", "")), None)
                if not opened:
                    return result(tool("pr_open", description="Add footer requested by designer", tasks=[]))
                if not any(item.get("status") == "merged" and item.get("id") == opened["id"] for item in past):
                    return result(tool("pr_merge", id=opened["id"]))
                done_list = [{"id": t["id"], "content": t["content"], "status": "done"} for t in todos]
                return result(
                    tool("todo_write", todos=done_list),
                    tool("agent_idle", summary="Added requested footer and merged."),
                )
            # First pass
            if not any(item.get("path") == "deliverables/index.html" for item in past):
                return result(
                    tool("todo_write", todos=[{"content": "Create deliverables/index.html", "status": "in_progress"}]),
                    tool("workspace_write", path="deliverables/index.html", content="<!doctype html><h1>Council</h1>\n"),
                    tool("git_commit", message="Add initial index.html"),
                )
            opened = next((item for item in reversed(past) if item.get("status") == "open"), None)
            if not opened:
                return result(tool("pr_open", description="Initial index.html", tasks=[]))
            if not any(item.get("status") == "merged" for item in past):
                return result(tool("pr_merge", id=opened["id"]))
            done_list = [{"id": t["id"], "content": t["content"], "status": "done"} for t in todos]
            return result(
                tool("todo_write", todos=done_list),
                tool("agent_idle", summary="Merged initial index.html."),
            )

        # Beta waits until alpha is idle, posts polite @mention (must NOT wake alpha), then posts taskRequest (MUST wake alpha)
        beta_calls += 1
        if beta_calls == 1:
            await wait_until(svc, sid, lambda s: svc.get_worker(s, alpha).state == "idle")
            polite_sent.set()
            return result(tool("board_write", text=f"Thanks @{alpha}, the initial index looks super clean!"))
        if beta_calls == 2:
            await asyncio.sleep(0.15)
            # Alpha must STILL be idle after informational @mention!
            assert svc.get_worker(svc.repo.get(sid), alpha).state == "idle"
            return result(
                tool("workspace_write", path="deliverables/styles.css", content="body { font-family: sans-serif; }\n"),
                tool("git_commit", message="Add styles.css"),
                tool("board_write", text=f"@{alpha} please add a footer section matching the styles.", taskRequests=[
                    {"to": alpha, "task": "Add deliverables/footer.html matching styles.css"},
                ]),
            )
        opened = next((item for item in reversed(past) if item.get("status") == "open"), None)
        if not opened:
            return result(tool("pr_open", description="Add styles.css", tasks=[]))
        if not any(item.get("status") == "merged" for item in past):
            return result(tool("pr_merge", id=opened["id"]))
        return result(tool("agent_idle", summary="Merged styles.css and coordinated footer."))

    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create(ExperimentConfig(
            problemId="other",
            customStatement="Create a small interactive HTML page.",
            participantIds=[alpha, beta],
            workspaceMode="deliverables",
        ))
        sid = run.id
        command(svc, sid, "start")
        final = await wait_until(svc, sid, lambda s: s.status == "idle", timeout=10)

        assert final.status == "idle"
        assert final.experiment.phase == "build"
        assert final.experiment.report is None
        assert final.experiment.frozen is None
        assert all(w.state == "idle" for w in final.workers)

        # Alpha completed both its initial todo and beta's added todo!
        alpha_worker = svc.get_worker(final, alpha)
        assert any(t.addedBy == beta and t.status == "done" for t in alpha_worker.todos)
        assert alpha_worker.boardDeliveredThrough > 0

        # Both files are merged on main, zero judge calls occurred
        repo_path = Path(final.experiment.repository.path)
        assert (repo_path / "deliverables" / "index.html").is_file()
        assert (repo_path / "deliverables" / "styles.css").is_file()
        assert (repo_path / "deliverables" / "footer.html").is_file()
        calls = svc.repo.all(sid, "call")
        assert all(c.agentId != "judge" for c in calls)
    finally:
        await svc.close()


async def test_council_atomic_quiescence_requeues_undelivered_handoff_and_enforces_safety_ceilings(store, starter):
    # 1. Test atomic quiescence refuses idle if an actionable handoff wasn't delivered yet
    svc = HarnessService(store, lambda *a, **k: None)
    try:
        run = svc.experiments.create(ExperimentConfig(
            problemId="other",
            customStatement="Test quiescence invariants.",
            participantIds=["frontend-engineer", "designer"],
            workspaceMode="deliverables",
        ))
        sid = run.id
        svc.repo.change(sid, lambda s: setattr(s, "status", "running"))
        gen = svc.repo.get(sid).generation

        # Mark both workers idle manually, but insert an undelivered actionable board post for frontend-engineer
        def mark_idle(current):
            for w in current.workers:
                w.state = "idle"

        svc.repo.change(sid, mark_idle, generation=gen)
        svc.repo.append(sid, "board", "designer", 0, {
            "text": "@frontend-engineer check padding",
            "mentionedAgentIds": ["frontend-engineer"],
            "actionableTargetIds": ["frontend-engineer"],
        }, generation=gen)

        outcome, after_quiesce = svc.repo.quiesce_council(sid, gen)
        assert outcome == "requeued"
        assert after_quiesce.status == "running"
        assert svc.get_worker(after_quiesce, "frontend-engineer").state == "queued"

        # Once delivered and idle, quiesce_council transitions atomically to idle
        def mark_delivered(current):
            w = svc.get_worker(current, "frontend-engineer")
            w.state = "idle"
            w.boardDeliveredThrough = current.sequence

        svc.repo.change(sid, mark_delivered, generation=gen)
        outcome, settled = svc.repo.quiesce_council(sid, gen)
        assert outcome == "idle"
        assert settled.status == "idle"
    finally:
        await svc.close()

    # 2. Test per-epoch call ceiling pauses runaway council cleanly
    async def looping_provider(model, messages, **options):
        return result(tool("todo_read", scope="self"))

    svc2 = HarnessService(store, looping_provider)
    svc2.experiments.council_max_calls_per_worker = 2
    try:
        run2 = svc2.experiments.create(ExperimentConfig(
            problemId="other",
            customStatement="Loop safety test.",
            participantIds=["general-agent"],
            workspaceMode="deliverables",
        ))
        command(svc2, run2.id, "start")
        paused = await wait_until(svc2, run2.id, lambda s: s.status == "paused", timeout=6)
        assert "safety ceiling" in paused.error.lower()
        assert svc2.get_worker(paused, "general-agent").state == "capped"
    finally:
        await svc2.close()


async def test_council_wakeup_ceiling_prevents_infinite_ping_pong(store, starter):
    alpha, beta = "frontend-engineer", "designer"

    async def ping_pong_provider(model, messages, **options):
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        state_msg = next(m["content"] for m in reversed(messages) if m["content"].startswith("Current council state"))
        todos = json.loads(state_msg.split("\n", 1)[1])["todos"]
        past = prior_tools(messages)
        if actor == alpha:
            done_list = [{"id": t["id"], "content": t["content"], "status": "done"} for t in todos]
            if done_list and any(t["status"] != "done" for t in todos):
                return result(tool("todo_write", todos=done_list), tool("agent_idle", summary="Completed."))
            return result(tool("agent_idle", summary="Ready and idle."))
        # Beta repeatedly tries to wake alpha until wakeup limit is rejected, then goes idle
        if any("maximum wakeup limit" in str(item.get("error", "")) for item in past):
            return result(tool("agent_idle", summary="Stopped after wakeup limit."))
        await wait_until(svc, sid, lambda s: svc.get_worker(s, alpha).state == "idle")
        return result(tool("board_write", text=f"@{alpha} ping", taskRequests=[{"to": alpha, "task": f"Ping task {len(past) + 1}"}]))

    svc = HarnessService(store, ping_pong_provider)
    svc.experiments.council_max_wakeups_per_worker = 2
    try:
        run = svc.experiments.create(ExperimentConfig(
            problemId="other",
            customStatement="Ping pong wakeup ceiling test.",
            participantIds=[alpha, beta],
            workspaceMode="deliverables",
        ))
        sid = run.id
        command(svc, sid, "start")
        settled = await wait_until(svc, sid, lambda s: s.status == "idle", timeout=8)
        assert settled.status == "idle"
        alpha_todos = svc.get_worker(settled, alpha).todos
        # Exactly 2 wakeups succeeded before the 3rd was rejected by the ceiling
        assert len(alpha_todos) == 2
        assert all(t.status == "done" for t in alpha_todos)
    finally:
        await svc.close()


async def test_council_restart_recovery_preserves_idle_and_allows_kill(tmp_path, starter):
    async def quick_provider(model, messages, **options):
        return result(tool("agent_idle", summary="Done."))

    db = str(tmp_path / "restart.sqlite3")
    with TestClient(create_app(db, quick_provider, pacing=0)) as client:
        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Quick council check.",
            "participantIds": ["general-agent"],
            "model": "qwen3.5:4b-mlx",
        }).json()
        sid = created["id"]
        started = client.post(f"/api/v2/sessions/{sid}/commands", json={
            "commandId": str(uuid4()), "action": "start", "expectedRevision": created["revision"],
        })
        assert started.status_code == 200
        await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=6)

    # Restart server: idle council session must remain idle (not interrupted to paused)
    with TestClient(create_app(db, quick_provider, pacing=0)) as reopened:
        snap = reopened.get(f"/api/v2/sessions/{sid}").json()
        assert snap["status"] == "idle"
        assert snap["workers"][0]["state"] == "idle"
        # Export works cleanly in idle state (including private records)
        exported = reopened.get(f"/api/v2/sessions/{sid}/export").json()
        assert exported["session"]["status"] == "idle"
        assert len(exported["records"]["tool"]) >= 1
        # Kill from idle succeeds
        killed = reopened.post(f"/api/v2/sessions/{sid}/commands", json={
            "commandId": str(uuid4()), "action": "kill", "expectedRevision": snap["revision"],
        })
        assert killed.status_code == 200
        await wait_until(reopened.app.state.harness, sid, lambda s: s.status == "killed", timeout=6)


async def test_legacy_experiment_mode_backward_compatibility(store, starter, model):
    svc = HarnessService(store, model)
    try:
        legacy = svc.experiments.create(ExperimentConfig(
            problemId="todoist",
            participantIds=["frontend-engineer", "backend-engineer"],
            mode="experiment",
        ))
        assert not is_council(legacy)
        assert legacy.engineVersion.startswith("experiment-v4")
        assert legacy.experiment.phase == "plan"
        assert legacy.experiment.rubric == "application-v1"
        assert legacy.config.judgeEnabled is True
        assert "# SPEC.md" in legacy.canvas
    finally:
        await svc.close()


def test_council_human_mention_resolution():
    from chorus.harness.models import Persona
    from chorus.harness.tools import council_human_board_text

    agents = [
        Persona(
            id="generated-1", name="Parker Vance", role="Designer", domain="Design",
            introduction="Design lead.", personality="Direct.", traits=["Visual"],
            strengths="Layout.", weaknesses="Perfectionist.", avatarBrief="Designer",
        ),
        Persona(
            id="generated-2", name="Mika Sato", role="Engineer", domain="Engineering",
            introduction="UI engineer.", personality="Pragmatic.", traits=["Fast"],
            strengths="JS.", weaknesses="Brief.", avatarBrief="Engineer",
        ),
        Persona(
            id="frontend-engineer", name="Front-end engineer", role="Front-end engineer", domain="Engineering",
            introduction="Web UI.", personality="Helpful.", traits=["Clear"],
            strengths="React.", weaknesses="None.", avatarBrief="Frontend",
        ),
    ]

    # First name (case-insensitive)
    text, mentioned, mention_all = council_human_board_text("@parker, please tighten the hero spacing.", agents)
    assert text == "@parker, please tighten the hero spacing."
    assert mentioned == ["generated-1"] and mention_all is False

    # Full name & multi-agent
    _, mentioned, mention_all = council_human_board_text("Hey @Parker Vance and @mika: check @media queries!", agents)
    assert mentioned == ["generated-1", "generated-2"] and mention_all is False

    # Agent ID
    _, mentioned, mention_all = council_human_board_text("(@frontend-engineer) verify responsive breakpoints", agents)
    assert mentioned == ["frontend-engineer"] and mention_all is False

    # Explicit @all
    _, mentioned, mention_all = council_human_board_text("@ALL ship a quick polish pass", agents)
    assert mentioned == ["generated-1", "generated-2", "frontend-engineer"] and mention_all is True

    # Untagged fallback -> treated as @all (even with email or CSS @media present)
    _, mentioned, mention_all = council_human_board_text("Use warmer colors; contact team@example.com for @keyframes.", agents)
    assert mentioned == ["generated-1", "generated-2", "frontend-engineer"] and mention_all is True


async def test_council_single_agent_wakeup_by_first_name_and_id_leaves_peers_idle(tmp_path, starter):
    team_payload = council_team_payload("deliverables", "deliverables/index.html")
    calls_by_actor: dict[str, int] = {}
    human_texts_seen: dict[str, list[str]] = {}

    async def provider(model, messages, **options):
        system = messages[0]["content"]
        if system.startswith("Assemble a new Chorus experiment team"):
            return result(content=json.dumps(team_payload))
        actor = re.search(r"Your identifier is ([a-z0-9-]+)\.", system)[1]
        calls_by_actor[actor] = calls_by_actor.get(actor, 0) + 1
        state_msg = next(m["content"] for m in reversed(messages) if m["content"].startswith("Current council state"))
        todos = json.loads(state_msg.split("\n", 1)[1])["todos"]
        for m in messages:
            if m["content"].startswith("Unread directed Board posts"):
                posts = json.loads(m["content"].split("\n", 1)[1])
                for post in posts:
                    if post["by"] == "human":
                        human_texts_seen.setdefault(actor, []).append(post["data"]["text"])
        if any(t["status"] != "done" for t in todos):
            done = [{"id": t["id"], "content": t["content"], "status": "done"} for t in todos]
            return result(tool("todo_write", todos=done), tool("agent_idle", summary="Initial todos complete."))
        return result(tool("agent_idle", summary=f"Handled update ({calls_by_actor[actor]})."))

    db = str(tmp_path / "single-wake.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Build a solar-orbit HTML dossier.",
            "model": "qwen3.5:4b-mlx",
            "autoGenerateTeam": True,
        }).json()
        sid = created["id"]
        maya = next(a for a in created["agents"] if a["name"] == "Maya Lin")
        devon = next(a for a in created["agents"] if a["name"] == "Devon Brooks")
        priya = next(a for a in created["agents"] if a["name"] == "Priya Nair")

        client.post(f"/api/v2/sessions/{sid}/commands", json={
            "commandId": str(uuid4()), "action": "start", "expectedRevision": created["revision"],
        })
        await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=8)
        baseline = dict(calls_by_actor)

        # Wake only Maya by case-insensitive first name
        resp = client.post(f"/api/v2/sessions/{sid}/board", json={"text": "@maya tighten the intro copy."})
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["record"]["agentId"] == "human"
        assert body["record"]["data"]["channel"] == "general"
        assert body["record"]["data"]["mentionAll"] is False
        assert body["record"]["data"]["mentionedAgentIds"] == [maya["id"]]
        assert body["wokenAgentIds"] == [maya["id"]]
        assert body["snapshot"]["status"] == "running"

        settled = await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=8)
        assert settled.status == "idle"
        assert calls_by_actor[maya["id"]] == baseline[maya["id"]] + 1
        assert calls_by_actor[devon["id"]] == baseline[devon["id"]]
        assert calls_by_actor[priya["id"]] == baseline[priya["id"]]
        assert human_texts_seen[maya["id"]] == ["@maya tighten the intro copy."]
        assert devon["id"] not in human_texts_seen
        assert priya["id"] not in human_texts_seen

        # Wake only Devon by exact agent ID
        resp2 = client.post(f"/api/v2/sessions/{sid}/board", json={"text": f"@{devon['id']} adjust accent contrast"})
        assert resp2.status_code == 201, resp2.text
        body2 = resp2.json()
        assert body2["wokenAgentIds"] == [devon["id"]]
        await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=8)
        assert calls_by_actor[devon["id"]] == baseline[devon["id"]] + 1
        assert calls_by_actor[maya["id"]] == baseline[maya["id"]] + 1
        assert calls_by_actor[priya["id"]] == baseline[priya["id"]]


async def test_council_multi_agent_all_untagged_ready_and_invalid_state_board_posts(tmp_path, starter):
    team_payload = council_team_payload("deliverables", "deliverables/index.html")
    calls_by_actor: dict[str, int] = {}

    async def provider(model, messages, **options):
        system = messages[0]["content"]
        if system.startswith("Assemble a new Chorus experiment team"):
            return result(content=json.dumps(team_payload))
        actor = re.search(r"Your identifier is ([a-z0-9-]+)\.", system)[1]
        calls_by_actor[actor] = calls_by_actor.get(actor, 0) + 1
        state_msg = next(m["content"] for m in reversed(messages) if m["content"].startswith("Current council state"))
        todos = json.loads(state_msg.split("\n", 1)[1])["todos"]
        if any(t["status"] != "done" for t in todos):
            done = [{"id": t["id"], "content": t["content"], "status": "done"} for t in todos]
            return result(tool("todo_write", todos=done), tool("agent_idle", summary="Done."))
        return result(tool("agent_idle", summary="Done."))

    db = str(tmp_path / "multi-wake.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        # 1. Legacy experiment mode rejects human Board posts
        legacy = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["frontend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "experiment",
        }).json()
        bad_legacy = client.post(f"/api/v2/sessions/{legacy['id']}/board", json={"text": "Hello"})
        assert bad_legacy.status_code == 409 and bad_legacy.json()["code"] == "INVALID_STATE"

        # 2. Council session starts from ready via untagged human Board post
        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Build a solar-orbit HTML dossier.",
            "model": "qwen3.5:4b-mlx",
            "autoGenerateTeam": True,
        }).json()
        sid = created["id"]
        maya = next(a for a in created["agents"] if a["name"] == "Maya Lin")
        devon = next(a for a in created["agents"] if a["name"] == "Devon Brooks")
        priya = next(a for a in created["agents"] if a["name"] == "Priya Nair")
        samira = next(a for a in created["agents"] if a["name"] == "Samira Patel")

        start_post = client.post(f"/api/v2/sessions/{sid}/board", json={"text": "Focus on crisp dark visuals."})
        assert start_post.status_code == 201, start_post.text
        assert start_post.json()["record"]["data"]["mentionAll"] is True
        assert set(start_post.json()["wokenAgentIds"]) == {maya["id"], devon["id"], priya["id"], samira["id"]}
        await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=8)
        after_start = dict(calls_by_actor)

        # 3. Multi-agent wakeup (@Maya @Priya leaves Devon idle)
        multi = client.post(f"/api/v2/sessions/{sid}/board", json={"text": "@Maya @Priya sync the hero calculator."})
        assert multi.status_code == 201
        assert multi.json()["record"]["data"]["mentionAll"] is False
        assert multi.json()["wokenAgentIds"] == [maya["id"], priya["id"]]
        await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=8)
        assert calls_by_actor[maya["id"]] == after_start[maya["id"]] + 1
        assert calls_by_actor[priya["id"]] == after_start[priya["id"]] + 1
        assert calls_by_actor[devon["id"]] == after_start[devon["id"]]
        after_multi = dict(calls_by_actor)

        # 4. Explicit @all wakes entire council
        all_resp = client.post(f"/api/v2/sessions/{sid}/board", json={"text": "@all final QA pass please."})
        assert all_resp.status_code == 201
        assert all_resp.json()["record"]["data"]["mentionAll"] is True
        assert set(all_resp.json()["wokenAgentIds"]) == {maya["id"], devon["id"], priya["id"], samira["id"]}
        await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=8)
        assert all(calls_by_actor[a["id"]] == after_multi[a["id"]] + 1 for a in created["agents"])

        # 5. Killed council rejects human Board posts
        snap = client.get(f"/api/v2/sessions/{sid}").json()
        client.post(f"/api/v2/sessions/{sid}/commands", json={
            "commandId": str(uuid4()), "action": "kill", "expectedRevision": snap["revision"],
        })
        await wait_until(client.app.state.harness, sid, lambda s: s.status == "killed", timeout=6)
        after_kill = client.post(f"/api/v2/sessions/{sid}/board", json={"text": "Still there?"})
        assert after_kill.status_code == 409 and after_kill.json()["code"] == "INVALID_STATE"


async def test_council_mid_run_human_post_resets_epoch_and_wakes_idle_peer(store, starter):
    from chorus.harness.models import HumanBoardPost

    alpha, beta = "frontend-engineer", "designer"
    beta_in_call = asyncio.Event()
    release_beta = asyncio.Event()
    calls_by_actor = {alpha: 0, beta: 0}
    saw_human = {alpha: False, beta: False}

    async def provider(model, messages, **options):
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        calls_by_actor[actor] += 1
        for m in messages:
            if m["content"].startswith("Unread directed Board posts"):
                if any(p["by"] == "human" for p in json.loads(m["content"].split("\n", 1)[1])):
                    saw_human[actor] = True
        if actor == alpha:
            return result(tool("agent_idle", summary=f"Alpha pass {calls_by_actor[alpha]}."))
        # Beta holds turn 1 open while alpha is idle, then makes 2 more calls after human reset (total 3 > maxCallsPerAgent=2!)
        if calls_by_actor[beta] == 1:
            await wait_until(svc, sid, lambda s: svc.get_worker(s, alpha).state == "idle")
            beta_in_call.set()
            await release_beta.wait()
            return result(tool("todo_read", scope="self"))
        if calls_by_actor[beta] == 2:
            return result(tool("todo_read", scope="self"))
        return result(tool("agent_idle", summary="Beta completed after epoch reset."))

    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create(ExperimentConfig(
            problemId="other",
            customStatement="Mid-run human steering test.",
            participantIds=[alpha, beta],
            workspaceMode="deliverables",
            maxCallsPerAgent=2,
            maxTotalCalls=4,
        ))
        sid = run.id
        command(svc, sid, "start")
        await asyncio.wait_for(beta_in_call.wait(), timeout=6)

        # Alpha is idle, beta is actively running on call 1/2
        mid = svc.repo.get(sid)
        assert mid.status == "running"
        assert svc.get_worker(mid, alpha).state == "idle"

        # Send mid-run human message -> wakes alpha AND resets epoch counters so beta can make 2 more calls (3 total)!
        posted = await svc.experiments.post_human_board(sid, HumanBoardPost(text="Add a status badge across the header."))
        assert posted.record.data["mentionAll"] is True
        assert posted.wokenAgentIds == [alpha]
        assert posted.snapshot.status == "running"
        assert svc.get_worker(posted.snapshot, alpha).state == "queued"

        release_beta.set()
        settled = await wait_until(svc, sid, lambda s: s.status == "idle", timeout=8)
        assert settled.status == "idle"
        assert calls_by_actor[alpha] == 2
        assert calls_by_actor[beta] == 3  # Would have hit maxCallsPerAgent=2 without the epoch reset!
        assert saw_human[alpha] is True
        assert saw_human[beta] is True
    finally:
        await svc.close()


async def test_council_configurable_epoch_guardrails_pause_and_wake_fresh_epoch(tmp_path, starter):
    calls = 0

    async def provider(model, messages, **options):
        nonlocal calls
        calls += 1
        saw_human = any(
            m["content"].startswith("Unread directed Board posts")
            and any(p["by"] == "human" for p in json.loads(m["content"].split("\n", 1)[1]))
            for m in messages
        )
        if saw_human:
            return result(tool("agent_idle", summary="Wrapped up in fresh epoch."))
        return result(tool("todo_read", scope="self"))

    db = str(tmp_path / "guardrails.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        # Reject guardrails in legacy experiment mode
        bad = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["general-agent"],
            "model": "qwen3.5:4b-mlx",
            "mode": "experiment",
            "maxCallsPerAgent": 2,
        })
        assert bad.status_code == 400 and bad.json()["code"] == "INVALID_REQUEST"

        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Guardrail test.",
            "participantIds": ["general-agent"],
            "model": "qwen3.5:4b-mlx",
            "workspaceMode": "deliverables",
            "maxCallsPerAgent": 2,
            "maxTotalCalls": 5,
        }).json()
        sid = created["id"]
        assert created["experiment"]["councilMaxCallsPerAgent"] == 2
        assert created["experiment"]["councilMaxTotalCalls"] == 5

        client.post(f"/api/v2/sessions/{sid}/commands", json={
            "commandId": str(uuid4()), "action": "start", "expectedRevision": created["revision"],
        })
        paused = await wait_until(client.app.state.harness, sid, lambda s: s.status == "paused", timeout=6)
        assert "safety ceiling" in paused.error.lower()
        assert "board message" in paused.error.lower()
        assert calls == 2

        # Sending a human Board post starts a fresh epoch and wakes the capped worker
        wake_resp = client.post(f"/api/v2/sessions/{sid}/board", json={"text": "Looks good, wrap up now."})
        assert wake_resp.status_code == 201, wake_resp.text
        assert wake_resp.json()["wokenAgentIds"] == ["general-agent"]
        settled = await wait_until(client.app.state.harness, sid, lambda s: s.status == "idle", timeout=6)
        assert settled.status == "idle"
        assert calls == 3


async def test_council_board_channels_and_merge_service_pr_feed(tmp_path, starter):
    async def noop_provider(model, messages, **options):
        return result(tool("agent_idle", summary="Done."))

    db = str(tmp_path / "channels.sqlite3")
    with TestClient(create_app(db, noop_provider, pacing=0)) as client:
        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Channel and merge-service test.",
            "participantIds": ["frontend-engineer", "designer"],
            "model": "qwen3.5:4b-mlx",
            "workspaceMode": "deliverables",
        }).json()
        sid = created["id"]
        svc = client.app.state.harness
        svc.repo.change(sid, lambda s: setattr(s, "status", "running"))
        gen = svc.repo.get(sid).generation
        runtime = svc.experiments

        def call(actor, name, **args):
            return runtime.handle(sid, actor, gen, "build", tool(name, **args), str(uuid4()))

        # Put designer idle to prove @merge-service never wakes idle peers
        assert call("designer", "agent_idle", summary="Waiting")["accepted"] is True

        # General & build board_write
        general_post = call("frontend-engineer", "board_write", text="Sharing layout tokens on general.")
        build_post = call("frontend-engineer", "board_write", text="Build pipeline note.", channel="build")
        assert "error" not in general_post and "error" not in build_post

        # PR open -> review -> merge -> second PR open -> abandon
        assert "error" not in call("frontend-engineer", "workspace_write", path="deliverables/index.html", content="<h1>Hi</h1>\n")
        assert "error" not in call("frontend-engineer", "git_commit", message="Add index.html")
        pr1 = call("frontend-engineer", "pr_open", description="Add index.html page", tasks=[])
        assert pr1["status"] == "open"
        # Designer must still be idle after pr_open @merge-service post!
        assert svc.get_worker(svc.repo.get(sid), "designer").state == "idle"

        rev = call("frontend-engineer", "pr_review", id=pr1["id"], text="Looks clean and self-contained.")
        assert rev["status"] == "review"
        merged = call("frontend-engineer", "pr_merge", id=pr1["id"])
        assert merged["status"] == "merged"

        assert "error" not in call("frontend-engineer", "workspace_write", path="deliverables/draft.html", content="<p>tmp</p>\n")
        assert "error" not in call("frontend-engineer", "git_commit", message="Draft file")
        pr2 = call("frontend-engineer", "pr_open", description="Draft experiment", tasks=[])
        abandoned = call("frontend-engineer", "pr_abandon", id=pr2["id"], reason="Superseded by cleaner approach")
        assert abandoned["status"] == "abandoned"

        # Designer is STILL idle (no wakeups from @merge-service!)
        assert svc.get_worker(svc.repo.get(sid), "designer").state == "idle"

        # Check tool-level board_read channel filtering
        all_board = call("frontend-engineer", "board_read", after=0, limit=50)
        general_board = call("frontend-engineer", "board_read", after=0, limit=50, channel="general")
        build_board = call("frontend-engineer", "board_read", after=0, limit=50, channel="build")
        assert len(general_board["records"]) == 1
        assert general_board["records"][0]["data"]["channel"] == "general"
        # 1 agent build post + 5 @merge-service events (open, review, merge, open, abandon)
        assert len(build_board["records"]) == 6
        assert len(all_board["records"]) == 7

        merge_posts = [r for r in build_board["records"] if r["agentId"] == "merge-service"]
        assert [r["data"]["prEvent"]["action"] for r in merge_posts] == ["opened", "reviewed", "merged", "opened", "abandoned"]
        assert all(r["data"]["channel"] == "build" and r["data"]["mentionedAgentIds"] == [] for r in merge_posts)
        assert merge_posts[2]["data"]["prEvent"]["commit"] == merged["mergedCommit"]
        assert merge_posts[0]["data"]["prEvent"]["prId"] == pr1["id"]
        assert merge_posts[0]["data"]["prEvent"]["authorId"] == "frontend-engineer"

        # Check HTTP API channel query filtering
        http_general = client.get(f"/api/v2/sessions/{sid}/records?kind=board&channel=general").json()
        http_build = client.get(f"/api/v2/sessions/{sid}/records?kind=board&channel=build").json()
        http_all = client.get(f"/api/v2/sessions/{sid}/records?kind=board").json()
        assert len(http_general["records"]) == 1
        assert len(http_build["records"]) == 6
        assert len(http_all["records"]) == 7


# ---------------------------------------------------------------------------
# Milestone 3: Zero-Docker Deliverables Preview, Council Starters & Webapp Smoke
# ---------------------------------------------------------------------------


def test_deliverables_preview_api_entry_resolution_mime_and_sandbox_safety(tmp_path, starter):
    async def provider(model, messages, **options):
        return result(tool("agent_idle", summary="Ready."))

    db = str(tmp_path / "preview.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Create an interactive browser game and notes.",
            "participantIds": ["frontend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "council-v1",
            "workspaceMode": "deliverables",
        })
        assert created.status_code == 201, created.text
        snap = created.json()
        sid = snap["id"]
        svc = client.app.state.harness

        # 1. Empty deliverables before first merge (.gitkeep excluded)
        initial = client.get(f"/api/v2/sessions/{sid}/deliverables")
        assert initial.status_code == 200
        assert initial.json()["entryPath"] is None
        assert initial.json()["files"] == []

        # Activate running state so tool dispatch can commit/merge cleanly
        def mark_running(current):
            current.status = "running"
            current.workers[0].state = "running"
            current.generation = 1

        svc.repo.change(sid, mark_running)

        def call(name, **args):
            return svc.experiments.handle(sid, "frontend-engineer", 1, "build", tool(name, **args), str(uuid4()))

        # 2. First merge: Markdown only -> entryPath falls back to first .md
        assert "error" not in call("workspace_write", path="deliverables/notes.md", content="# Design Notes\n\n| A | B |\n| - | - |\n| 1 | 2 |\n")
        assert "error" not in call("git_commit", message="Add markdown notes")
        pr1 = call("pr_open", description="Add notes", tasks=[])
        m1 = call("pr_merge", id=pr1["id"])
        assert m1["status"] == "merged"

        md_list = client.get(f"/api/v2/sessions/{sid}/deliverables").json()
        assert md_list["revision"] == m1["mergedCommit"]
        assert md_list["entryPath"] == "deliverables/notes.md"
        assert [(f["path"], f["kind"], f["mime"]) for f in md_list["files"]] == [
            ("deliverables/notes.md", "markdown", "text/markdown; charset=utf-8"),
        ]

        # 3. Second merge: Multi-file HTML + ES module + CSS + JSON + SVG
        assert "error" not in call(
            "workspace_write",
            path="deliverables/index.html",
            content='<!doctype html><link rel="stylesheet" href="./styles.css"><script type="module" src="./game.js"></script><h1>Game</h1>\n',
        )
        assert "error" not in call("workspace_write", path="deliverables/game.js", content='export const score = 42;\n')
        assert "error" not in call("workspace_write", path="deliverables/styles.css", content="body { color: #111; }\n")
        assert "error" not in call("workspace_write", path="deliverables/data.json", content='{"level": 1}\n')
        assert "error" not in call("workspace_write", path="deliverables/icon.svg", content='<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
        assert "error" not in call("git_commit", message="Add multi-file HTML deliverable")
        pr2 = call("pr_open", description="Add HTML game", tasks=[])
        m2 = call("pr_merge", id=pr2["id"])
        assert m2["status"] == "merged"
        rev2 = m2["mergedCommit"]

        listed = client.get(f"/api/v2/sessions/{sid}/deliverables").json()
        assert listed["revision"] == rev2
        assert listed["entryPath"] == "deliverables/index.html"
        assert {item["path"]: item["mime"] for item in listed["files"]} == {
            "deliverables/index.html": "text/html; charset=utf-8",
            "deliverables/game.js": "application/javascript; charset=utf-8",
            "deliverables/styles.css": "text/css; charset=utf-8",
            "deliverables/data.json": "application/json; charset=utf-8",
            "deliverables/icon.svg": "image/svg+xml",
            "deliverables/notes.md": "text/markdown; charset=utf-8",
        }

        # Verify HTML blob headers: strict CSP sandbox + CORS + no-referrer + nosniff
        html_resp = client.get(f"/api/v2/sessions/{sid}/preview/{rev2}/deliverables/index.html")
        assert html_resp.status_code == 200
        assert html_resp.headers["content-type"] == "text/html; charset=utf-8"
        assert html_resp.headers["content-security-policy"] == "sandbox allow-scripts allow-downloads"
        assert html_resp.headers["access-control-allow-origin"] == "*"
        assert html_resp.headers["cross-origin-resource-policy"] == "cross-origin"
        assert html_resp.headers["x-content-type-options"] == "nosniff"
        assert html_resp.headers["referrer-policy"] == "no-referrer"

        # Opaque origin ("Origin: null" from sandboxed iframe) MUST work for preview GETs...
        js_resp = client.get(
            f"/api/v2/sessions/{sid}/preview/{rev2}/deliverables/game.js",
            headers={"Origin": "null"},
        )
        assert js_resp.status_code == 200
        assert js_resp.headers["content-type"] == "application/javascript; charset=utf-8"
        assert js_resp.headers["access-control-allow-origin"] == "*"
        assert "export const score = 42;" in js_resp.text

        # ...and MUST be blocked with 403 on Chorus control API routes!
        blocked_read = client.get(f"/api/v2/sessions/{sid}", headers={"Origin": "null"})
        assert blocked_read.status_code == 403
        blocked_post = client.post(
            f"/api/v2/sessions/{sid}/board",
            json={"text": "evil"},
            headers={"Origin": "null"},
        )
        assert blocked_post.status_code == 403

        # Security boundary: reject paths outside deliverables/, traversal, and invalid revisions
        outside = client.get(f"/api/v2/sessions/{sid}/preview/{rev2}/README.md")
        assert outside.status_code == 403
        traversal = client.get(f"/api/v2/sessions/{sid}/preview/{rev2}/deliverables/%2e%2e/secret.txt")
        assert traversal.status_code in {400, 403, 404}
        bad_rev = client.get(f"/api/v2/sessions/{sid}/preview/not-a-sha/deliverables/index.html")
        assert bad_rev.status_code == 400
        missing = client.get(f"/api/v2/sessions/{sid}/preview/{rev2}/deliverables/missing.js")
        assert missing.status_code == 404

        # Preferred entryPath overrides deliverables/index.html when present
        svc.repo.change(sid, lambda s: setattr(s.experiment, "entryPath", "deliverables/notes.md"))
        preferred = client.get(f"/api/v2/sessions/{sid}/deliverables").json()
        assert preferred["entryPath"] == "deliverables/notes.md"


def test_council_webapp_uses_council_starters_while_legacy_uses_starters(tmp_path, monkeypatch):
    monkeypatch.delenv("CHORUS_EXPERIMENT_SCAFFOLD", raising=False)
    monkeypatch.setenv("CHORUS_EXPERIMENT_ROOT", str(tmp_path / "runs"))

    async def provider(model, messages, **options):
        return result(tool("agent_idle", summary="Ready."))

    db = str(tmp_path / "starters.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        # 1. council-v1 webapp uses bundled chorus/harness/council_starters
        council_resp = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["frontend-engineer", "backend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "council-v1",
            "workspaceMode": "webapp",
        })
        assert council_resp.status_code == 201, council_resp.text
        council_repo = Path(council_resp.json()["experiment"]["repository"]["path"])
        fe_pkg = json.loads((council_repo / "frontend/package.json").read_text())
        be_pkg = json.loads((council_repo / "backend/package.json").read_text())
        assert "react" in fe_pkg["dependencies"] and "lucide-react" in fe_pkg["dependencies"]
        assert "vite" in fe_pkg["devDependencies"] and "tailwindcss" in fe_pkg["devDependencies"]
        assert (council_repo / "frontend/vite.config.ts").is_file()
        assert (council_repo / "frontend/package-lock.json").is_file()
        assert "express" in be_pkg["dependencies"]
        assert (council_repo / "backend/package-lock.json").is_file()
        assert "node:sqlite" in (council_repo / "backend/db.mjs").read_text()

        # 2. Legacy experiment mode STILL uses chorus/harness/starters unchanged
        legacy_resp = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["general-agent"],
            "model": "qwen3.5:4b-mlx",
            "mode": "experiment",
        })
        assert legacy_resp.status_code == 201, legacy_resp.text
        legacy_repo = Path(legacy_resp.json()["experiment"]["repository"]["path"])
        assert (legacy_repo / "frontend/server.mjs").is_file()
        assert not (legacy_repo / "frontend/vite.config.ts").exists()
        legacy_be = json.loads((legacy_repo / "backend/package.json").read_text())
        assert not legacy_be.get("dependencies")

    # 3. Doctor verifies council starters alongside legacy starters
    from chorus.cli.doctor import inspect_setup

    checks = dict((label, ok) for ok, label in inspect_setup())
    assert checks.get("Frontend and backend starters are available") is True
    assert checks.get("Council web app starters (Vite/React/Express) are available") is True


def test_council_instructions_craft_guidance_and_webapp_stack(tmp_path, starter):
    async def provider(model, messages, **options):
        return result(tool("agent_idle", summary="Done."))

    db = str(tmp_path / "instructions.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        svc = client.app.state.harness
        deliv = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Build a retro arcade game.",
            "participantIds": ["frontend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "council-v1",
            "workspaceMode": "deliverables",
        }).json()
        deliv_prompt = svc.experiments.council_instructions(svc.repo.get(deliv["id"]), "frontend-engineer")
        assert "requestAnimationFrame" in deliv_prompt
        assert "WebAudio" in deliv_prompt
        assert "localStorage" in deliv_prompt and "try/catch" in deliv_prompt
        assert "CSS custom properties" in deliv_prompt

        webapp = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["frontend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "council-v1",
            "workspaceMode": "webapp",
        }).json()
        webapp_prompt = svc.experiments.council_instructions(svc.repo.get(webapp["id"]), "frontend-engineer")
        assert "Vite + React 19 + Tailwind CSS + Lucide Icons" in webapp_prompt
        assert "Express 5 + Node 24 built-in node:sqlite" in webapp_prompt
        assert "app_checks_run" in webapp_prompt and "app_checks_read" in webapp_prompt


@pytest.mark.asyncio
async def test_council_webapp_app_checks_pass_fail_and_graceful_unavailable(tmp_path, starter, monkeypatch):
    monkeypatch.delenv("CHORUS_RUNTIME_SOCKET", raising=False)
    from chorus.harness.experiment_tools import tool_schema

    async def provider(model, messages, **options):
        return result(tool("agent_idle", summary="Done."))

    db = str(tmp_path / "app-checks.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        svc = client.app.state.harness
        assert "app_checks_run" not in tool_schema("build", council=True, workspace_mode="deliverables", app_checks=False)

        webapp = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["frontend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "council-v1",
            "workspaceMode": "webapp",
        }).json()
        sid = webapp["id"]
        assert "app_checks_run" in tool_schema("build", council=True, workspace_mode="webapp", app_checks=True)
        assert "app_checks_read" in tool_schema("build", council=True, workspace_mode="webapp", app_checks=True)

        svc.repo.change(sid, lambda s: (setattr(s, "status", "running"), setattr(s.workers[0], "state", "running"), setattr(s, "generation", 1)))
        main_sha = svc.repo.get(sid).experiment.repository.mainCommit

        # 1. With CHORUS_RUNTIME_SOCKET unset, app_checks_run gracefully returns status="unavailable" without crashing
        unavail = await svc.experiments.handle_participant(
            sid, "frontend-engineer", 1, "build", tool("app_checks_run", commit=main_sha), str(uuid4()),
        )
        assert unavail["status"] == "unavailable"
        assert "Docker Compose" in unavail["detail"]
        assert unavail["check"]["startup"]["id"] == "webapp_smoke"

        # 2. When runtime webapp_smoke succeeds, app_checks_run returns passed and persists it
        async def passing_smoke(session_id, revision):
            return {"revision": revision, "status": "passed", "detail": "Frontend built and loaded with zero console errors."}

        svc.experiments.webapp_smoke = passing_smoke
        passed = await svc.experiments.handle_participant(
            sid, "frontend-engineer", 1, "build", tool("app_checks_run", commit=main_sha), str(uuid4()),
        )
        assert passed["status"] == "passed"
        assert passed["current"] is True
        assert passed["check"]["startup"]["id"] == "webapp_smoke"
        assert passed["check"]["startup"]["status"] == "passed"

        read_back = svc.experiments.handle(sid, "frontend-engineer", 1, "build", tool("app_checks_read"), str(uuid4()))
        assert read_back["current"] is True
        assert read_back["check"]["startup"]["status"] == "passed"

        # 3. After a new merge with a failing smoke verdict, app_checks_run surfaces bounded diagnostics
        svc.experiments.handle(sid, "frontend-engineer", 1, "build", tool("workspace_write", path="frontend/src/bad.ts", content="export const x = 1;\n"), str(uuid4()))
        svc.experiments.handle(sid, "frontend-engineer", 1, "build", tool("git_commit", message="Break app"), str(uuid4()))
        pr = svc.experiments.handle(sid, "frontend-engineer", 1, "build", tool("pr_open", description="Update", tasks=[]), str(uuid4()))
        merged = svc.experiments.handle(sid, "frontend-engineer", 1, "build", tool("pr_merge", id=pr["id"]), str(uuid4()))
        new_sha = merged["mergedCommit"]

        async def failing_smoke(session_id, revision):
            return {"revision": revision, "status": "failed", "detail": "console.error: TypeError: Cannot read properties of undefined"}

        svc.experiments.webapp_smoke = failing_smoke
        failed = await svc.experiments.handle_participant(
            sid, "frontend-engineer", 1, "build", tool("app_checks_run", commit=new_sha), str(uuid4()),
        )
        assert failed["status"] == "failed"
        assert "console.error" in failed["detail"]
        assert failed["check"]["startup"]["status"] == "failed"


@pytest.mark.asyncio
async def test_council_live_record_visibility_vs_legacy_experiment(tmp_path, starter):
    from chorus.harness.routes import visible

    async def provider(model, messages, **options):
        return result(tool("agent_idle", summary="Done."))

    db = str(tmp_path / "visibility.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        svc = client.app.state.harness
        council_snap = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Build a live dashboard.",
            "participantIds": ["frontend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "council-v1",
        }).json()
        legacy_snap = client.post("/api/v2/experiments", json={
            "problemId": "todoist",
            "participantIds": ["frontend-engineer", "backend-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "experiment",
        }).json()
        csid, lsid = council_snap["id"], legacy_snap["id"]

        for sid in (csid, lsid):
            svc.repo.change(sid, lambda s: (setattr(s, "status", "running"), setattr(s, "generation", 1)))
            svc.repo.append(sid, "tool", "frontend-engineer", 0, {"name": "workspace_list", "result": {"entries": []}}, generation=1)
            svc.repo.append(sid, "summary", "frontend-engineer", 0, {"status": "available", "decision": "Plan."}, generation=1)
            svc.repo.append(sid, "conversation", "frontend-engineer", 0, {"role": "assistant", "content": "Working"}, generation=1)
            svc.repo.append(sid, "output", "frontend-engineer", 0, {"text": "Done"}, generation=1)
            svc.repo.append(sid, "request", "frontend-engineer", 0, {"messages": []}, generation=1)

        # Council exposes tool, summary, conversation, output live while running (and paused), keeping request hidden
        c_state = svc.repo.get(csid)
        for kind in ("tool", "summary", "conversation", "output"):
            assert visible(c_state, kind) is True
            page = client.get(f"/api/v2/sessions/{csid}/records?kind={kind}").json()
            assert len(page["records"]) == 1, f"expected live {kind} record for council-v1"
        assert visible(c_state, "request") is False
        assert client.get(f"/api/v2/sessions/{csid}/records?kind=request").json()["records"] == []

        svc.repo.change(csid, lambda s: setattr(s, "status", "paused"))
        assert visible(svc.repo.get(csid), "tool") is True
        assert len(client.get(f"/api/v2/sessions/{csid}/records?kind=tool").json()["records"]) == 1

        # Legacy experiment-v4 strictly hides PRIVATE_DURING_EXPERIMENT while running and reviewing
        l_state = svc.repo.get(lsid)
        for kind in ("tool", "summary", "conversation", "output", "request"):
            assert visible(l_state, kind) is False
            page = client.get(f"/api/v2/sessions/{lsid}/records?kind={kind}").json()
            assert page["records"] == [], f"legacy running experiment must hide {kind}"

        svc.repo.change(lsid, lambda s: setattr(s, "status", "reviewing"))
        assert visible(svc.repo.get(lsid), "tool") is False
        assert client.get(f"/api/v2/sessions/{lsid}/records?kind=tool").json()["records"] == []

        svc.repo.change(lsid, lambda s: setattr(s, "status", "completed"))
        assert visible(svc.repo.get(lsid), "tool") is True
        assert len(client.get(f"/api/v2/sessions/{lsid}/records?kind=tool").json()["records"]) == 1


@pytest.mark.asyncio
async def test_council_tool_trace_metadata_and_bounded_diffs(tmp_path, starter):
    async def provider(model, messages, **options):
        return result(tool("agent_idle", summary="Done."))

    db = str(tmp_path / "trace.sqlite3")
    with TestClient(create_app(db, provider, pacing=0)) as client:
        svc = client.app.state.harness
        created = client.post("/api/v2/experiments", json={
            "problemId": "other",
            "customStatement": "Build a canvas game.",
            "participantIds": ["frontend-engineer", "qa-engineer"],
            "model": "qwen3.5:4b-mlx",
            "mode": "council-v1",
            "workspaceMode": "deliverables",
        }).json()
        sid = created["id"]
        svc.repo.change(sid, lambda s: (
            setattr(s, "status", "running"),
            setattr(s, "generation", 1),
            setattr(s.workers[0], "state", "running"),
        ))

        # 1. workspace_write -> addedLines + unified diff
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("workspace_write", path="deliverables/game.js", content="const fps = 60;\nfunction tick() {\n  requestAnimationFrame(tick);\n}\n"),
            str(uuid4()),
        )
        # 2. workspace_read with line range
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("workspace_read", path="deliverables/game.js", startLine=1, endLine=3),
            str(uuid4()),
        )
        # 3. workspace_list
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("workspace_list", path="deliverables"),
            str(uuid4()),
        )
        # 4. workspace_search
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("workspace_search", path="deliverables", query="requestAnimationFrame", mode="text"),
            str(uuid4()),
        )
        # 5. workspace_edit -> before/after diff with + and - lines
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("workspace_edit", path="deliverables/game.js", oldText="const fps = 60;", newText="const fps = 120;\nconst paused = false;"),
            str(uuid4()),
        )
        # 6. Large file write -> diff bounded <= 8000 bytes with diffTruncated=True
        big_lines = "\n".join(f"export const item_{i} = 'value-{i:04d}-padding-for-size-check';" for i in range(250)) + "\n"
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("workspace_write", path="deliverables/big.js", content=big_lines),
            str(uuid4()),
        )
        # 7. todo_write & todo_read
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("todo_write", todos=[
                {"id": "t1", "content": "Build loop", "status": "done"},
                {"id": "t2", "content": "Polish HUD", "status": "in_progress"},
            ]),
            str(uuid4()),
        )
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("todo_read", scope="all"),
            str(uuid4()),
        )
        # 8. board_write with channel, mention, and taskRequests
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("board_write", text="Loop ready @qa-engineer please verify.", channel="general",
                 taskRequests=[{"to": "qa-engineer", "task": "Verify loop frame timing"}]),
            str(uuid4()),
        )
        # 9. git_commit -> pr_open -> pr_merge
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("git_commit", message="Add game loop and assets"),
            str(uuid4()),
        )
        pr = svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("pr_open", description="Initial game loop PR", tasks=[]),
            str(uuid4()),
        )
        svc.experiments.handle(
            sid, "frontend-engineer", 1, "build",
            tool("pr_merge", id=pr["id"]),
            str(uuid4()),
        )

        # Fetch live tool records via HTTP API while session is still running!
        tool_records = client.get(f"/api/v2/sessions/{sid}/records?kind=tool&agent=frontend-engineer").json()["records"]
        by_name = {}
        for rec in tool_records:
            by_name.setdefault(rec["data"]["name"], []).append(rec["data"])

        write_small, write_big = by_name["workspace_write"]
        assert write_small["trace"]["path"] == "deliverables/game.js"
        assert write_small["trace"]["addedLines"] == 4
        assert write_small["trace"]["removedLines"] == 0
        assert "+const fps = 60;" in write_small["trace"]["diff"]
        assert write_small["trace"]["diffTruncated"] is False

        assert write_big["trace"]["path"] == "deliverables/big.js"
        assert write_big["trace"]["addedLines"] == 250
        assert write_big["trace"]["diffTruncated"] is True
        assert len(write_big["trace"]["diff"].encode("utf-8")) <= 8_000

        read_trace = by_name["workspace_read"][0]["trace"]
        assert read_trace["path"] == "deliverables/game.js"
        assert read_trace["startLine"] == 1
        assert read_trace["endLine"] == 3
        assert read_trace["offset"] == 0

        list_trace = by_name["workspace_list"][0]["trace"]
        assert list_trace["path"] == "deliverables"
        assert list_trace["entryCount"] >= 1

        search_trace = by_name["workspace_search"][0]["trace"]
        assert search_trace["query"] == "requestAnimationFrame"
        assert search_trace["mode"] == "text"
        assert search_trace["matchCount"] == 1

        edit_trace = by_name["workspace_edit"][0]["trace"]
        assert edit_trace["path"] == "deliverables/game.js"
        assert edit_trace["addedLines"] == 2
        assert edit_trace["removedLines"] == 1
        assert "-const fps = 60;" in edit_trace["diff"]
        assert "+const fps = 120;" in edit_trace["diff"]
        assert edit_trace["diffTruncated"] is False

        assert by_name["todo_write"][0]["trace"] == {"completed": 1, "total": 2}
        assert by_name["todo_read"][0]["trace"]["scope"] == "all"

        board_trace = by_name["board_write"][0]["trace"]
        assert board_trace["channel"] == "general"
        assert "qa-engineer" in board_trace["mentionedAgentIds"]
        assert board_trace["taskRequests"][0]["to"] == "qa-engineer"
        assert "Loop ready" in board_trace["preview"]

        commit_trace = by_name["git_commit"][0]["trace"]
        assert commit_trace["subject"] == "Add game loop and assets"
        assert commit_trace["changedFileCount"] == 2
        assert len(commit_trace["commit"]) == 40

        merge_trace = by_name["pr_merge"][0]["trace"]
        assert merge_trace["prId"] == pr["id"]
        assert merge_trace["status"] == "merged"
        assert len(merge_trace["commit"]) == 40
