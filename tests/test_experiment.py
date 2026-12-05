"""Repository experiment phase, authority, and cancellation regressions."""
import asyncio
import json
from pathlib import Path
import re
from uuid import uuid4
from types import SimpleNamespace

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from fastapi.testclient import TestClient

from chorus.api import create_app
from chorus.harness import acceptance, app_coordination, review_handoff
from chorus.harness.build_guard import BUILD_GUARD_VERSION, BUILD_GUARD_VERSIONS, BuildGuard
from chorus.harness.models import CUSTOM_STATEMENT_MAX_BYTES, ExperimentConfig, HarnessCommand
from chorus.harness.experiment import APP_PLAN_VERSION, BUILD_CONTEXT_VERSION, EXPERIMENT_OUTPUT_LIMIT, JUDGE_CITATION_VERSION, event
from chorus.harness.experiment_tools import definitions
from chorus.harness.service import HarnessService
from chorus.llm.jarvislabs import JarvisLabsTransport
from chorus.llm.transport import CONTEXT_TOKENS, input_estimate, tool_input_format
from chorus.services.errors import ChorusError


PARTICIPANTS = ["general-agent", "frontend-engineer", "backend-engineer"]


def tool(name, **args):
    return {"id": str(uuid4()), "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


def result(*tools, content=""):
    return {"message": {"content": content, "tool_calls": list(tools)}, "prompt_eval_count": 20, "eval_count": 10}


def prior_tools(messages):
    return [json.loads(item["content"]) for item in messages if item["role"] == "tool"]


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


def create(svc, participants=PARTICIPANTS):
    return svc.experiments.create(ExperimentConfig(problemId="todoist", participantIds=participants, mode="experiment"))


def test_custom_brief_request_and_archive_round_trip(tmp_path, starter, model):
    database = str(tmp_path / "api.sqlite3")
    selection = {"problemId": "other", "participantIds": ["general-agent"], "model": "qwen3.5:4b-mlx",
                 "judgeModel": "qwen3.5:0.8b-mlx"}
    brief = "\n  Plan a low-walking trip to Bangkok.\r\n\r\n Include rest breaks and local transit.  \n"
    with TestClient(create_app(database, model, pacing=0)) as client:
        catalog = client.get("/api/v2/experiments/catalog").json()
        assert catalog["defaultModel"] == "deepseek-v4.1-flash-1017"
        assert [problem["id"] for problem in catalog["problems"]] == ["todoist", "linear", "notion", "typeform", "other"]
        assert catalog["customStatementMaxBytes"] == CUSTOM_STATEMENT_MAX_BYTES
        benchmarks = client.get("/api/v2/catalog").json()
        assert "customStatementMaxBytes" not in benchmarks
        assert "other" not in [problem["id"] for problem in benchmarks["problems"]]
        for invalid in (selection, {**selection, "customStatement": " \n "},
                        {**selection, "customStatement": "é" * (CUSTOM_STATEMENT_MAX_BYTES // 2 + 1)},
                        {**selection, "problemId": "linear", "customStatement": brief}):
            response = client.post("/api/v2/experiments", json=invalid)
            assert response.status_code == 400, response.text
            assert response.json()["code"] == "INVALID_REQUEST"
        assert client.get("/api/v2/sessions").json() == []
        response = client.post("/api/v2/experiments", json={**selection, "customStatement": brief, "mode": "experiment"})
        assert response.status_code == 201, response.text
        created = response.json()
        sid = created["id"]
        assert created["problem"]["title"] == "Plan a low-walking trip to Bangkok."
        assert created["problem"]["statement"] == brief
        assert {key: created["config"][key] for key in selection} == selection
        assert "customStatement" not in created["config"]
        assert created["experiment"]["rubric"] == "deliverable-v1"
        assert client.get(f"/api/v2/sessions/{sid}/artifacts/download", params={"path": "deliverables/itinerary.md"}).status_code == 404

    with TestClient(create_app(database, model, pacing=0)) as reopened:
        session = reopened.get(f"/api/v2/sessions/{sid}").json()
        assert session["problem"]["statement"] == brief
        assert reopened.get(f"/api/v2/sessions/{sid}/export").json()["session"]["problem"] == created["problem"]


def test_generated_team_uses_selected_model_and_survives_restart(tmp_path, starter):
    calls = []
    brief = "Plan a family trip to Bangkok.\nInclude rest breaks and accessible local transit."
    roles = [("Lucía", "Itinerary planner"), ("Arun", "Transit researcher"), ("Sam O’Neil", "Accessibility reviewer")]
    roster = {"agents": [dict(name=name, role=role, domain="Travel", introduction=f"Works as {role.lower()}.",
                             personality="Collaborative and thorough.", traits=["Curious", "Methodical"],
                             strengths="Checking practical constraints.", weaknesses="Can spend too long on details.",
                             systemPrompt=f"As {role.lower()}, propose options that fit the brief and review the itinerary.")
                         for name, role in roles]}

    async def provider(model, messages, **options):
        calls.append((model, messages, options))
        if model == "qwen3.5:0.8b-mlx":
            return result(content=json.dumps({"agents": roster["agents"][:2]}))
        return result(content="```json\n" + json.dumps(roster) + "\n```")

    database = str(tmp_path / "generated.sqlite3")
    model = "qwen3.5:4b-mlx"
    setup = {"problemId": "other", "customStatement": brief, "model": model}
    with TestClient(create_app(database, provider, pacing=0)) as client:
        invalid = client.post("/api/v2/experiments/teams", json={**setup, "customStatement": " "})
        assert invalid.status_code == 400
        assert not calls
        invalid = client.post("/api/v2/experiments/teams", json={**setup, "model": "qwen3.5:0.8b-mlx"})
        assert invalid.status_code == 502 and invalid.json()["code"] == "INVALID_MODEL_RESPONSE"
        failed_id = calls[-1][2]["run_id"]
        failed = client.app.state.harness.repo.experiment_team(failed_id)
        assert failed["call"]["outcome"] == "INVALID_MODEL_RESPONSE" and failed["call"]["inputTokens"] == 20

        response = client.post("/api/v2/experiments/teams", json=setup)
        assert response.status_code == 201, response.text
        team = response.json()
        assert calls[-1][0] == model and calls[-1][2]["phase"] == "team_generation"
        assert calls[-1][1][1] == {"role": "user", "content": brief}
        assert len(calls) == 2
        assert client.get("/api/v2/sessions").json() == []
        assert len({agent["avatarId"] for agent in team["agents"]}) == 3
        assert [agent["name"] for agent in team["agents"]] == [name for name, _ in roles]
        for agent in team["agents"]:
            assert client.get(f"/api/v2/assets/{agent['avatarId']}/portrait.svg").status_code == 200

    with TestClient(create_app(database, provider, pacing=0)) as client:
        selection = {**setup, "teamGenerationId": team["id"], "participantIds": [team["agents"][0]["id"], "general-agent"], "mode": "experiment"}
        stale = client.post("/api/v2/experiments", json={**selection, "customStatement": brief + " Add a budget."})
        assert stale.status_code == 409
        forged = client.post("/api/v2/experiments", json={**selection, "participantIds": ["fake-id"]})
        assert forged.status_code == 400
        response = client.post("/api/v2/experiments", json=selection)
        assert response.status_code == 201, response.text
        created = response.json()
        sid = created["id"]
        assert [agent["id"] for agent in created["agents"]] == selection["participantIds"]
        assert created["agents"][0] == team["agents"][0]
        assert created["problem"]["statement"] == brief
        usage = client.get(f"/api/v2/sessions/{sid}/usage").json()
        assert usage["teamGeneration"]["callCount"] == usage["total"]["callCount"] == 1
        assert usage["participants"]["callCount"] == 0

    with TestClient(create_app(database, provider, pacing=0)) as client:
        record = client.get(f"/api/v2/sessions/{sid}/export").json()
        assert record["session"]["agents"] == created["agents"]
        assert record["records"]["call"][0]["data"]["model"] == model
        assert len(calls) == 2


def command(svc, sid, action):
    current = svc.repo.get(sid)
    return svc.command(sid, HarnessCommand(action=action, commandId=str(uuid4()), expectedRevision=current.revision))


async def wait_until(svc, sid, predicate, *, timeout=6):
    async with asyncio.timeout(timeout):
        while True:
            current = svc.repo.get(sid)
            if predicate(current):
                return current
            await asyncio.sleep(.01)


async def test_preset_app_team_reads_merged_contract_from_a_stale_worktree(store, starter, model):
    svc = HarnessService(store, model)
    frontend, backend = app_coordination.FRONTEND, app_coordination.BACKEND
    path = app_coordination.CONTRACT_PATH
    content = "POST /api/tasks requires x-user-id and a title.\n"
    try:
        run = create(svc, [frontend, backend])
        assert app_coordination.VERSION in run.engineVersion
        runtime = svc.experiments

        def handle(actor, phase, name, **args):
            return runtime.handle(run.id, actor, run.generation, phase, tool(name, **args), str(uuid4()))

        svc.repo.change(run.id, lambda state: setattr(state, "status", "running"))
        assert handle(frontend, "plan", "submission_status")["code"] == "FORBIDDEN"
        assert "owns frontend runtime code" in runtime.instructions(run, frontend, "plan")
        svc.repo.change(run.id, lambda state: setattr(state.experiment, "phase", "build"))
        assert handle(backend, "build", "workspace_write", path=path, content=content).get("error") is None
        assert handle(backend, "build", "git_commit", message="Implement and document the task contract").get("error") is None
        pr = handle(backend, "build", "pr_open", description="Publish task contract", tasks=[])
        assert "error" not in pr
        assert handle(backend, "build", "pr_merge", id=pr["id"])["status"] == "merged"
        status = handle(frontend, "build", "submission_status")
        assert status["workerCommit"] != status["mainCommit"]
        assert handle(frontend, "build", "workspace_read", path=path)["code"] == "INVALID_ACTION"
        shared = handle(frontend, "build", "main_read", path=path, revision=status["mainCommit"], offset=0)
        assert shared["content"] == content
        assert shared["revision"] == status["mainCommit"]
        assert app_coordination.VERSION not in create(svc, [frontend]).engineVersion
    finally:
        await svc.close()


@pytest.mark.parametrize("expire_revisit", [False, True])
async def test_app_build_rechecks_late_merge_and_bounds_owner_followup(store, starter, monkeypatch, expire_revisit):
    frontend, backend = app_coordination.FRONTEND, app_coordination.BACKEND
    revisits = {frontend: 0, backend: 0}
    startup_runs, workflow_runs = [], []
    finish = tool("agent_finish", reason="Reviewed the merged application.", remaining=[])
    resumed = False

    async def provider(model, messages, **options):
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        check_handoff = next((m["content"] for m in messages if m["content"].startswith("A peer merged")), "")
        previous = prior_tools(messages)
        if check_handoff:
            revisits[actor] += 1
            if actor == backend:
                assert "frontend changes" in check_handoff
                return result(finish)
            assert "backend changes" in check_handoff
            if expire_revisit and not resumed:
                return result(tool("app_checks_read"))
            if not previous or previous[-1].get("current"):
                evidence = next(m["content"] for m in messages if m["content"].startswith("Merged-main application check"))
                assert '"current": true' in evidence
                assert "Inbox returned HTTP 401." in evidence
                return result(tool("workspace_write", path="frontend/client.js", content="sendIdentity()\n"),
                              tool("git_commit", message="Send the agreed Inbox identity"),
                              tool("pr_open", description="Repair the Inbox request", tasks=[]))
            if previous[-1].get("status") == "open":
                return result(tool("pr_merge", id=previous[-1]["id"]))
            assert previous[-1]["applicationCheck"]["check"]["workflow"]["status"] == "passed"
            assert "Startup and the workflow now pass" in check_handoff
            assert {entry["function"]["name"] for entry in options["tools"]} == {"agent_finish", "agent_status", "spec_edit"}
            return result(finish)
        if actor == frontend:
            return result(finish)
        if not previous:
            await wait_until(svc, sid, lambda state: svc.get_worker(state, frontend).state == "finished")
            return result(tool("workspace_write", path="backend/API.md", content="Inbox requires an identity header.\n"),
                          tool("git_commit", message="Publish the Inbox contract"),
                          tool("pr_open", description="Publish workflow dependency", tasks=[]))
        if previous[-1].get("status") == "open":
            return result(tool("pr_merge", id=previous[-1]["id"]))
        assert previous[-1]["applicationCheck"]["check"]["workflow"]["status"] == "failed"
        return result(finish)

    async def startup(sid, revision):
        assert svc.repo.get(sid).experiment.phase == "build"
        startup_runs.append(revision)
        return {"revision": revision, "status": "passed", "detail": "Both services started."}

    async def workflow(sid, revision):
        assert svc.repo.get(sid).experiment.phase == "build"
        workflow_runs.append(revision)
        try:
            svc.experiments.git.artifact_bytes(sid, revision, "frontend/client.js")
        except ChorusError as error:
            assert error.code == "NOT_FOUND"
            return {"revision": revision, "status": "failed", "detail": "Inbox returned HTTP 401."}
        return {"revision": revision, "status": "passed", "detail": "Created an Inbox task."}

    async def judge(sid, generation):
        snapshot = svc.repo.get(sid)
        assert snapshot.experiment.frozen.acceptanceCheck.status == "passed"

    svc = HarnessService(store, provider)
    try:
        sid = create(svc, [frontend, backend]).id
        engine = svc.experiments
        engine.startup_smoke, engine.inbox_smoke = startup, workflow
        monkeypatch.setattr(engine, "judge", judge)
        command(svc, sid, "start")
        await engine.tasks[sid]
        if expire_revisit:
            paused = svc.repo.get(sid)
            assert paused.status == "paused" and paused.experiment.frozen is None
            stopped = svc.get_worker(paused, frontend).buildStop
            assert stopped.reason == "revisit_limit"
            assert stopped.calls == revisits[frontend] == app_coordination.REVISIT_CALL_LIMIT
            resumed = True
            command(svc, sid, "resume")
            await engine.tasks[sid]

        snapshot = svc.repo.get(sid)
        checked = snapshot.experiment.buildApplicationChecks
        assert [item.workflow.status for item in checked] == ["failed", "passed"]
        assert startup_runs == workflow_runs == [item.revision for item in checked]
        frozen = snapshot.experiment.frozen
        assert frozen.mainCommit == checked[-1].revision
        assert frozen.acceptanceCheck == checked[-1].workflow
        assert [item.aheadOfMainCount for item in frozen.repositoryIntegration.worktrees] == [0, 0]
        markers = [row for row in svc.repo.all(sid, "activity") if row.data.get("status") == "application_revisit"]
        assert [row.agentId for row in markers] == [frontend]
        assert markers[0].data["mergeRevision"] == checked[0].revision
        assert markers[0].data["checkRevision"] == checked[0].revision
    finally:
        await svc.close()


async def test_app_build_checkpoint_checks_latest_main_after_interim_limit(store, starter, model, monkeypatch):
    monkeypatch.setattr(app_coordination, "INTERIM_CHECK_LIMIT", 1)
    frontend, backend = app_coordination.FRONTEND, app_coordination.BACKEND
    first_started, release_first = asyncio.Event(), asyncio.Event()
    checked = []
    svc = HarnessService(store, model)
    engine = svc.experiments
    state = engine.create(ExperimentConfig(problemId="linear", participantIds=[frontend, backend], mode="experiment"))
    sid, generation = state.id, state.generation

    async def startup(sid, revision):
        checked.append(revision)
        if len(checked) == 1:
            first_started.set()
            await release_first.wait()
            return {"revision": revision, "status": "failed", "detail": "Backend exited."}
        return {"revision": revision, "status": "passed", "detail": "Both services started."}

    def begin_build(current):
        current.status, current.experiment.phase = "running", "build"

    async def call(actor, name, **args):
        return await engine.handle_participant(sid, actor, generation, "build", tool(name, **args), str(uuid4()))

    async def open_pr(actor, path):
        assert "error" not in await call(actor, "workspace_write", path=path, content="test content")
        assert "error" not in await call(actor, "git_commit", message="Write " + path)
        pr = await call(actor, "pr_open", description="Publish " + path, tasks=[])
        return pr["id"]

    first = second = None
    try:
        svc.repo.change(sid, begin_build)
        engine.startup_smoke = startup
        doc = await open_pr(frontend, "frontend/README.md")
        docs_merge = await call(frontend, "pr_merge", id=doc)
        assert docs_merge["applicationAreas"] == []
        assert not checked

        prior = await open_pr(frontend, "frontend/client.js")
        first = asyncio.create_task(call(frontend, "pr_merge", id=prior))
        await asyncio.wait_for(first_started.wait(), timeout=3)
        current = await open_pr(backend, "backend/server.js")
        second = asyncio.create_task(call(backend, "pr_merge", id=current))
        await wait_until(svc, sid, lambda snapshot: snapshot.experiment.repository.mainCommit != checked[0])
        release_first.set()
        superseded, limited = await asyncio.gather(first, second)
        assert superseded["applicationCheck"]["status"] == "stale"
        assert not superseded["applicationCheck"]["current"]
        assert limited["applicationCheck"]["status"] == "interim_limit"
        main = limited["mergedCommit"]
        preceding = await call(backend, "app_checks_run", commit=superseded["mergedCommit"])
        assert preceding["status"] == "stale"
        assert len(checked) == 1

        await engine.finish_app_build(sid, generation)
        evidence = await call(backend, "app_checks_read")
        assert evidence["current"] and evidence["check"]["checkpoint"]
        assert evidence["check"]["startup"]["status"] == "passed"
        assert evidence["check"]["workflow"]["id"] == acceptance.LINEAR
        assert evidence["check"]["workflow"]["revision"] == main
        engine.freeze(sid, generation)
        await engine.check_acceptance(sid, generation)
        frozen = svc.repo.get(sid).experiment.frozen
        assert checked == [superseded["mergedCommit"], main]
        assert frozen.mainCommit == frozen.acceptanceCheck.revision == main
    finally:
        release_first.set()
        await asyncio.gather(*(task for task in (first, second) if task is not None), return_exceptions=True)
        await svc.close()


async def test_todoist_acceptance_survives_failed_judge_and_export(store, starter, model, monkeypatch):
    svc = HarnessService(store, model)
    app = create_app(call=model)
    app.state.harness = svc
    checks = []
    judgments = 0

    async def smoke(sid, revision):
        state = svc.repo.get(sid)
        assert state.status == "reviewing"
        assert state.experiment.frozen.mainCommit == revision
        checks.append((sid, revision))
        return {"revision": revision, "status": "failed", "detail": "The backend exited during the Inbox smoke test."}

    async def judge_report(state, generation, checkout):
        nonlocal judgments
        judgments += 1
        assert state.experiment.frozen.acceptanceCheck.status == "failed"
        raise ValueError("Invalid judge report")

    svc.experiments.inbox_smoke = smoke
    monkeypatch.setattr(svc.experiments, "judge_report", judge_report)
    try:
        run = create(svc, ["general-agent"])
        svc.repo.change(run.id, lambda state: setattr(state, "status", "running"))
        svc.experiments.freeze(run.id, run.generation)
        await svc.experiments.run(run.id, run.generation)
        failed = svc.repo.get(run.id)
        assert failed.status == "judge_failed"
        frozen = failed.experiment.frozen
        assert frozen.acceptanceCheck.id == acceptance.INBOX
        assert frozen.acceptanceCheck.revision == frozen.mainCommit
        command(svc, run.id, "retry_judge")
        final = await wait_until(svc, run.id, lambda state: state.status == "judge_failed")
        assert final.experiment.frozen == frozen
        assert judgments == 2
        assert checks == [(run.id, frozen.mainCommit)]
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            response = await client.get(f"/api/v2/sessions/{run.id}/export")
            assert response.status_code == 200
            assert response.json()["session"]["experiment"]["frozen"]["acceptanceCheck"] == frozen.acceptanceCheck.model_dump()
    finally:
        await svc.close()


@pytest.mark.parametrize(("table", "status", "gap"), [
    ("| 10:00 | — | Clinic |\n| 10:30 | Q&A | — |", "failed", 30),
    ("| 10:00 | Q&A | Clinic |", "passed", 0),
    ("| 10:00 | Clinic | Q&A |", "failed", None),
])
def test_workshop_acceptance_checks_feasibility_and_optimality(table, status, gap):
    artifact = ("| Start | Hall | Lab |\n| --- | --- | --- |\n"
                "| 09:00 | Intro | — |\n| 09:30 | — | Demo |\n" + table).encode()
    check = acceptance.workshop_result("frozen-sha", artifact)
    assert (check.status, check.feasible, check.optimalityGapMinutes) == (status, gap is not None, gap)


async def test_custom_travel_experiment_checks_frozen_deliverables_and_retries_judge(store, starter):
    brief = "Make a three-day Bangkok travel plan.\nInclude a downloadable PDF and allow for minimal walking."
    actor = "general-agent"
    itinerary = "# Bangkok\n\n- Day 1: River ferry\n- Day 2: Palace\n- Day 3: Rest\n"
    outputs = [
        dict(kind="file", path="deliverables/itinerary.md", format="Markdown", formatSource="inferred",
             description="Three-day itinerary", primary=True, required=True),
        dict(kind="unavailable", path="", format="PDF", formatSource="explicit",
             description="A PDF renderer is unavailable.", primary=False, required=True),
        dict(kind="file", path="deliverables/transit.md", format="Markdown", formatSource="inferred",
             description="Transit reference", primary=False, required=True),
        dict(kind="file", path="deliverables/budget.json", format="JSON", formatSource="inferred",
             description="Estimated budget", primary=False, required=False),
    ]
    plan = dict(outputs=outputs, acceptanceCriteria=["Three days with low walking"], assumptions=["Flexible travel dates"])
    judge_reads = []
    plan_reads = []
    judge_attempts = 0

    async def provider(model, messages, **options):
        nonlocal judge_attempts
        phase = options["phase"]
        assert brief not in messages[0]["content"]
        assert messages[1] == {"role": "user", "content": brief}
        past = prior_tools(messages)
        if phase == "plan":
            assert model == "qwen3.5:4b-mlx"
            if not past:
                return result(tool("plan_complete"), tool("deliverable_plan_set", revision=1, reason="Stale edit.", **plan),
                              tool("deliverable_plan_set", revision=0, reason="Plan the itinerary and record a PDF gap.", **plan))
            assert [item.get("code") for item in past] == ["INVALID_STATE", "CONFLICT", None]
            return result(tool("plan_complete"))
        if phase == "build":
            if not past:
                return result(tool("deliverable_plan_read"), tool("deliverable_plan_set", revision=1, reason="Late edit.", **plan),
                              tool("workspace_write", path=outputs[0]["path"], content=itinerary),
                              tool("workspace_write", path=outputs[3]["path"], content="{invalid_json"),
                              tool("git_commit", message="Draft itinerary and budget"),
                              tool("pr_open", description="Draft the trip itinerary.", tasks=[]))
            if len(past) == 6:
                plan_reads.append(past[0]["plan"])
                assert past[1]["code"] == "FORBIDDEN"
                opened = next(item for item in past if item.get("status") == "open")
                return result(tool("pr_merge", id=opened["id"]),
                              tool("workspace_write", path=outputs[2]["path"], content="Worktree-only notes."),
                              tool("git_commit", message="Draft transit notes outside the merged result"))
            return result(tool("agent_finish", reason="Transit draft remains to be reviewed.", remaining=[]))
        assert model == "qwen3.5:0.8b-mlx"
        assert "Deliverable criteria in order" in messages[0]["content"]
        if not past:
            judge_attempts += 1
            return result(tool("deliverable_plan_read"), tool("workspace_read", path=outputs[0]["path"]))
        judge_reads.append(past)
        if judge_attempts == 1:
            return result(content="Invalid first review.")
        content = {"score": 3, "explanation": "The itinerary covers all three days.", "evidenceIds": ["plan_completion:general-agent"]}
        return result(content=json.dumps({"summary": "The itinerary is available. The PDF and transit guide remain open.",
            "application": [content] * 5, "agents": [{"agentId": actor, "criteria": [content] * 5}],
            "collaboration": [content] * 5, "missingWork": ["PDF and transit guide", "Invalid budget JSON"]}))

    svc = HarnessService(store, provider)
    app = create_app(call=provider)
    app.state.harness = svc
    try:
        run = svc.experiments.create(ExperimentConfig(problemId="other", customStatement=brief, participantIds=[actor],
                                                     model="qwen3.5:4b-mlx", judgeModel="qwen3.5:0.8b-mlx", mode="experiment"))
        command(svc, run.id, "start")
        failed = await wait_until(svc, run.id, lambda state: state.status in {"judge_failed", "paused", "completed"}, timeout=20)
        assert failed.status == "judge_failed", failed.error
        frozen = failed.experiment.frozen
        assert "## Deliverable plan" in failed.canvas and "Three days with low walking" in failed.canvas
        assert plan_reads == [plan]
        assert [check.status for check in frozen.artifactChecks] == ["ready", "unavailable", "missing", "invalid"]
        assert frozen.artifactChecks[0].size == len(itinerary.encode())
        assert svc.experiments.git.artifact_bytes(run.id, frozen.mainCommit, outputs[0]["path"]) == itinerary.encode()
        Path(failed.experiment.repository.path, outputs[0]["path"]).write_text("Uncommitted changes after freeze.")
        command(svc, run.id, "retry_judge")
        final = await wait_until(svc, run.id, lambda state: state.status != "reviewing", timeout=20)
        assert final.status == "completed", final.error
        assert final.experiment.frozen == frozen
        assert final.experiment.report.application[0].score == 3
        assert [scorecard.agentId for scorecard in final.experiment.report.agents] == [actor]
        assert judge_reads == [judge_reads[0]] * 3
        assert judge_reads[0][1]["content"] == itinerary
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            url = f"/api/v2/sessions/{run.id}/artifacts/download"
            download = await client.get(url, params={"path": outputs[0]["path"]})
            assert download.status_code == 200
            assert download.content == itinerary.encode()
            assert download.headers["content-disposition"] == "attachment; filename*=UTF-8''itinerary.md"
            assert download.headers["x-content-type-options"] == "nosniff"
            for path in (outputs[2]["path"], outputs[3]["path"], "../SPEC.md", "frontend/package.json"):
                assert (await client.get(url, params={"path": path})).status_code == 404
    finally:
        await svc.close()


class LifecycleProvider:
    def __init__(self):
        self.allow_second = asyncio.Event()
        self.allow_last = asyncio.Event()
        self.prompts = {}
        self.judge_attempts = 0
        self.judge_observed = []

    async def __call__(self, model, messages, **options):
        phase = options["phase"]
        if phase == "judge":
            return self.judge(messages)
        prompt = messages[0]["content"]
        actor = re.search(r"Your identifier is ([a-z-]+)\.", prompt)[1]
        self.prompts[(actor, phase)] = prompt
        if phase == "plan":
            return await self.plan(actor)
        if actor != "general-agent":
            remaining = [{"task": "Add the task list view.", "reason": "The frontend view was not implemented."}] if actor == "frontend-engineer" else []
            return result(tool("agent_finish", reason="No further implementation work.", remaining=remaining))
        past = prior_tools(messages)
        if not past:
            return result(tool("spec_edit", section="tasks", taskOwner=actor, markdown="- [ ] Implement the task API.",
                               revision=2, reason="Record work during Build.", verification=""),
                          tool("workspace_write", path="backend/api.js", content="export const tasks = [];\n"),
                          tool("workspace_read", path="backend/api.js"),
                          tool("git_commit", message="Add a task API module"),
                          tool("pr_open", description="Add the task API module.", tasks=["Implement the task API."]))
        opened = next((entry for entry in past if entry.get("status") == "open"), None)
        assert opened, past
        return result(tool("pr_merge", id=opened["id"]),
                      tool("spec_edit", section="tasks", taskOwner=actor, markdown="- [x] Implement the task API.",
                           revision=3, reason="Record the verified module.", verification="Read backend/api.js and confirmed that it exports tasks."),
                      tool("agent_finish", reason="Merged the task API module.", remaining=[]))

    async def plan(self, actor):
        if actor == "general-agent":
            return result(tool("workspace_write", path="backend/premature.js", content="// Invalid planning write.\n"),
                          tool("spec_edit", section="product", taskOwner="", markdown="Create and list tasks.",
                               revision=0, reason="Define the core workflow.", verification=""),
                          tool("plan_complete"))
        if actor == "frontend-engineer":
            await self.allow_second.wait()
            return result(tool("spec_edit", section="tasks", taskOwner=actor, markdown="- [ ] Add the task list view.",
                               revision=1, reason="Record the frontend commitment.", verification=""), tool("plan_complete"))
        await self.allow_last.wait()
        return result(tool("plan_complete"))

    def judge(self, messages):
        outputs = prior_tools(messages)
        if not outputs:
            self.judge_attempts += 1
            return result(tool("workspace_read", path="backend/api.js"))
        self.judge_observed.append(outputs[-1]["content"])
        if self.judge_attempts == 1:
            return result(content="Invalid report from first attempt.")
        criterion = {"score": "not_assessable", "explanation": "This check was not observed.", "evidenceIds": []}
        planning = {"score": 3, "explanation": "The general agent contributed before finishing Plan.", "evidenceIds": ["plan_completion:general-agent"]}
        return result(content=json.dumps({
            "summary": "Participants independently developed and integrated a small portion of the planned application.",
            "application": [criterion] * 5,
            "agents": [{"agentId": actor, "criteria": ([planning] + [criterion] * 4 if actor == "general-agent" else [criterion] * 5)}
                       for actor in PARTICIPANTS],
            "collaboration": [criterion] * 5,
            "missingWork": ["The task list view was not delivered."],
        }))


async def test_all_planners_finish_before_build_and_retry_uses_frozen_snapshot(store, starter):
    provider = LifecycleProvider()
    svc = HarnessService(store, provider)
    try:
        created = create(svc)
        sid = created.id
        assert created.experiment.planningCompletions == []
        command(svc, sid, "start")
        planned = await wait_until(svc, sid, lambda s: len(s.experiment.planningCompletions) == 1)
        assert planned.experiment.phase == "plan"
        assert planned.experiment.planningCompletions[0].agentId == "general-agent"
        assert planned.canvasVersion == 1
        assert planned.workers[0].state == "finished"
        runtime = svc.experiments
        blocked = runtime.handle(sid, "general-agent", planned.generation, "plan", tool(
            "spec_edit", section="product", taskOwner="", markdown="Attempt a late edit.", revision=1,
            reason="Already finished planning.", verification=""), "blocked")
        assert blocked["code"] == "FORBIDDEN"
        duplicate = runtime.handle(sid, "general-agent", planned.generation, "plan", tool("plan_complete"), "duplicate")
        assert duplicate["code"] == "FORBIDDEN"
        readable = runtime.handle(sid, "general-agent", planned.generation, "plan", tool("spec_read"), "read")
        assert readable["revision"] == 1

        provider.allow_second.set()
        second = await wait_until(svc, sid, lambda s: len(s.experiment.planningCompletions) == 2)
        assert second.experiment.phase == "plan"
        assert not any(phase == "build" for _, phase in provider.prompts)
        provider.allow_last.set()
        failed = await wait_until(svc, sid, lambda s: s.status in {"judge_failed", "completed", "paused"})
        assert failed.status == "judge_failed", failed.error
        assert failed.canvasVersion == 4
        assert [item.agentId for item in failed.experiment.planningCompletions] == PARTICIPANTS
        assert all(worker.state == "finished" for worker in failed.workers)
        assert failed.workers[1].remainingTasks[0].task == "Add the task list view."
        assert failed.workers[1].remainingTasks[0].reason == "The frontend view was not implemented."
        assert svc.repo.all(sid, "change")[-1].data["verification"] == "Read backend/api.js and confirmed that it exports tasks."
        assert svc.repo.all(sid, "commit")[0].agentId == "general-agent"
        assert [entry.data["status"] for entry in svc.repo.all(sid, "pr")] == ["open", "merged"]
        repo = failed.experiment.repository
        assert repo.mainCommit != repo.baselineCommit
        assert repo.mainCommit == failed.experiment.frozen.mainCommit
        assert Path(repo.path, "backend", "api.js").exists()
        assert not Path(repo.path, "backend", "premature.js").exists()
        assert not starter.joinpath("backend", "api.js").exists()
        assert "Role:" not in provider.prompts[("general-agent", "plan")]
        assert "Background:" not in provider.prompts[("general-agent", "build")]
        assert "Role: Front-end engineer" in provider.prompts[("frontend-engineer", "plan")]
        with pytest.raises(ChorusError, match="phase authority"):
            runtime.handle(sid, "general-agent", planned.generation, "plan", tool("board_write", text="Late post."), "late")

        frozen = failed.experiment.frozen
        Path(repo.path, "backend", "api.js").write_text("// Uncommitted work after freezing.\n")
        command(svc, sid, "retry_judge")
        final = await wait_until(svc, sid, lambda s: s.status != "reviewing")
        assert final.status == "completed", final.error
        assert final.experiment.frozen == frozen
        assert final.experiment.report.application[0].score == "not_assessable"
        assert provider.judge_observed == ["export const tasks = [];\n"] * 3
        assert final.experiment.judgeAttempts == 2
        calls = svc.repo.all(sid, "call")
        assert {call.data["phase"] for call in calls} == {"plan", "build", "judge"}
        assert {call.data["model"] for call in calls} == {"deepseek-v4.1-flash-1017"}
        assert [entry.data["status"] for entry in svc.repo.all(sid, "assessment")] == ["started", "failed", "started", "completed"]
    finally:
        await svc.close()


async def test_luna_build_replays_complete_exchanges_beyond_old_history_limit(store, starter):
    observed = []

    async def provider(model, messages, **options):
        observed.extend(messages)
        return result(tool("agent_finish", reason="Build checked.", remaining=[]))

    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id="gpt-6-luna", provider="openai")])
    svc = HarnessService(store, provider)
    try:
        sid = svc.experiments.create(ExperimentConfig(
            problemId="todoist", participantIds=["general-agent"], model="gpt-6-luna", mode="experiment",
        )).id
        def start_build(state):
            state.status = "running"
            state.experiment.phase = "build"

        state = svc.repo.change(sid, start_build)
        runtime = svc.experiments
        actor = "general-agent"
        runtime.conversation(sid, actor, state.generation, "plan", {"role": "assistant", "content": "Old phase."})
        history = []
        for index in range(51):
            call = tool("workspace_read", path=f"frontend/file-{index}.js")
            history.extend([
                {"role": "assistant", "content": "", "tool_calls": [call]},
                {"role": "tool", "tool_call_id": call["id"], "content": "const application = {};" * 50},
            ])
        for message in history:
            runtime.conversation(sid, actor, state.generation, "build", message)
        await runtime.worker(sid, actor, state.generation, "build")
        assert "Build handoff" in observed[2]["content"]
        assert observed[3:] == history
        assert svc.repo.get(sid).workers[0].state == "finished"
        assert svc.repo.all(sid, "call")[0].data["outcome"] == "success"
        assert len(svc.repo.all(sid, "conversation", actor)) > len(history)
    finally:
        await svc.close()


@pytest.mark.parametrize("route,legacy", [("jarvislabs", False), ("openrouter", False), ("ollama", False),
                                           ("jarvislabs", True)])
async def test_preset_build_fits_complete_history_to_admission_budget(store, starter, route, legacy):
    received = []
    model = "deepseek-v4.1-flash-1017"

    async def provider(model, messages, **options):
        received.append(messages)
        return result(tool("agent_finish", reason="Build checked.", remaining=[]))

    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id=model, provider=route)])
    svc = HarnessService(store, provider)
    try:
        created = svc.experiments.create(ExperimentConfig(
            problemId="todoist", participantIds=["frontend-engineer"], model=model, mode="experiment",
        ))
        suffix = BUILD_GUARD_VERSION + review_handoff.APP_VERSION + acceptance.VERSION
        assert created.engineVersion.endswith(BUILD_CONTEXT_VERSION + suffix)
        assert created.promptVersion.endswith(BUILD_CONTEXT_VERSION + suffix)
        sid = created.id

        def setup(state):
            state.status = "running"
            state.experiment.phase = "build"
            state.engineVersion = state.engineVersion.removesuffix(suffix)
            state.promptVersion = state.promptVersion.removesuffix(suffix)
            if legacy:
                state.engineVersion = state.engineVersion.removesuffix(BUILD_CONTEXT_VERSION)
                state.promptVersion = state.promptVersion.removesuffix(BUILD_CONTEXT_VERSION)

        state = svc.repo.change(sid, setup)
        runtime = svc.experiments
        actor = "frontend-engineer"
        history = []
        for index in range(4):
            action = tool("workspace_read", path=f"frontend/file-{index}.js")
            history.extend([
                {"role": "assistant", "content": "", "tool_calls": [action]},
                {"role": "tool", "tool_call_id": action["id"], "content": "é" * 1500},
            ])
        for message in history:
            runtime.conversation(sid, actor, state.generation, "build", message)

        await runtime.worker(sid, actor, state.generation, "build")
        call = svc.repo.all(sid, "call")[0]
        if legacy:
            assert not received
            assert call.data["outcome"] == "CONTEXT_LIMIT"
        else:
            assert call.data["outcome"] == "success"
            assert svc.repo.get(sid).workers[0].state == "finished"
            sent_history = received[0][2:]
            assert 0 < len(sent_history) < len(history)
            assert len(sent_history) % 2 == 0
            if route == "ollama":
                assert json.loads(sent_history[-2]["content"])["arguments"]["path"] == "frontend/file-3.js"
                assert sent_history[-1]["content"].endswith(history[-1]["content"])
            else:
                assert sent_history == history[-len(sent_history):]
        saved = svc.repo.all(sid, "conversation", actor)
        assert [entry.data["message"] for entry in saved[:len(history)]] == history
    finally:
        await svc.close()


async def test_preset_build_fits_jarvis_transport_at_the_meter_boundary(store, starter, monkeypatch):
    monkeypatch.setenv("JARVISLABS_API_KEY", "test-jarvis-key")
    shipped = []
    finished = tool("agent_finish", reason="Build checked.", remaining=[])
    model = "deepseek-v4.1-flash-1017"

    async def handler(request):
        shipped.extend(json.loads(request.content)["messages"])
        return httpx.Response(200, json={"choices": [{
            "finish_reason": "tool_calls", "message": {"role": "assistant", "content": None, "tool_calls": [finished]},
        }]})

    provider = JarvisLabsTransport(transport=httpx.MockTransport(handler))
    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id=model, provider="jarvislabs")])
    svc = HarnessService(store, provider)
    try:
        actor = "frontend-engineer"
        sid = svc.experiments.create(ExperimentConfig(
            problemId="todoist", participantIds=[actor], model=model, mode="experiment",
        )).id

        def start_build(state):
            state.status = "running"
            state.experiment.phase = "build"
            suffix = BUILD_GUARD_VERSION + review_handoff.APP_VERSION + acceptance.VERSION
            state.engineVersion = state.engineVersion.removesuffix(suffix)
            state.promptVersion = state.promptVersion.removesuffix(suffix)

        state = svc.repo.change(sid, start_build)
        runtime = svc.experiments
        tools = definitions("build")
        fixed = runtime.context(sid, actor, state.generation, "build", tools)
        older = {"role": "assistant", "content": ""}
        action = tool("spec_read")
        newest = [
            {"role": "assistant", "content": "", "tool_calls": [action]},
            {"role": "tool", "tool_call_id": action["id"], "content": "Newest SPEC."},
        ]
        old_schema = {"tools": tools}
        remaining = CONTEXT_TOKENS - EXPERIMENT_OUTPUT_LIMIT - input_estimate(fixed + [older] + newest, old_schema)
        assert remaining > 0
        older["content"] = "x" * remaining
        full = fixed + [older] + newest
        assert input_estimate(full, old_schema) + EXPERIMENT_OUTPUT_LIMIT == CONTEXT_TOKENS
        assert input_estimate(full, tool_input_format(tools)) + EXPERIMENT_OUTPUT_LIMIT > CONTEXT_TOKENS
        for message in [older, *newest]:
            runtime.conversation(sid, actor, state.generation, "build", message)

        await runtime.worker(sid, actor, state.generation, "build")
        assert shipped == fixed + newest
        assert svc.repo.all(sid, "call")[0].data["outcome"] == "success"
        assert svc.repo.get(sid).workers[0].state == "finished"
    finally:
        await svc.close()


@pytest.mark.parametrize("valid_report", [True, False])
async def test_judge_reserves_final_call_and_carries_evidence_pages(store, starter, monkeypatch, valid_report):
    monkeypatch.setattr("chorus.harness.experiment.JUDGE_CALL_LIMIT", 4)
    requests = []
    criterion = {"score": "not_assessable", "explanation": "No observation.", "evidenceIds": []}

    async def provider(model, messages, **options):
        requests.append((messages, options))
        if options.get("tools"):
            return result(tool("evidence_read", kind="commit", after=0, limit=50))
        if not valid_report:
            return result(content="Incomplete report.")
        return result(content=json.dumps({
            "summary": "No merged changes.", "application": [criterion] * 5,
            "agents": [{"agentId": "general-agent", "criteria": [criterion] * 5}],
            "collaboration": [criterion] * 5, "missingWork": ["Application implementation"],
        }))

    svc = HarnessService(store, provider)
    try:
        sid = create(svc, ["general-agent"]).id
        def start_build(state):
            state.status = "running"
            state.experiment.phase = "build"
            state.engineVersion = state.engineVersion.replace(JUDGE_CITATION_VERSION, "")
            state.promptVersion = state.promptVersion.replace(JUDGE_CITATION_VERSION, "")

        state = svc.repo.change(sid, start_build)
        svc.experiments.freeze(sid, state.generation)
        await svc.experiments.judge(sid, state.generation)
        assert len(requests) == (3 if valid_report else 4)
        assert all(options["tools"] == definitions("judge") for _, options in requests[:2])
        assert all("tools" not in options for _, options in requests[2:])
        first_report = requests[2][0][-1]["content"]
        assert "Submit the complete JSON report now" in first_report
        assert first_report.count("commit after 0: end") == 1
        final = svc.repo.get(sid)
        if valid_report:
            assert final.status == "completed" and final.experiment.report
        else:
            assert final.status == "judge_failed" and "after its 2 evidence calls" in final.error
            assert "previous draft did not pass validation" in requests[-1][0][-1]["content"]
            assert svc.repo.all(sid, "assessment")[-1].data["validationIssue"] == "invalid_json"
    finally:
        await svc.close()


@pytest.mark.parametrize("repair_succeeds", [True, False])
async def test_judge_uses_short_evidence_ids_and_repairs_corrupted_citations(store, starter, monkeypatch, repair_succeeds):
    monkeypatch.setattr("chorus.harness.experiment.JUDGE_CALL_LIMIT", 4)
    actor = "general-agent"
    change_ids = ["change:" + digit * 64 for digit in ("1", "2")]
    invalid_ids = [change_ids[0][:-9], change_ids[1][:-3] + "abc"]
    seen = []

    async def provider(model, messages, **options):
        seen.append(options)
        number = len(seen)
        if number == 1:
            return result(tool("evidence_read", kind="change", after=0, limit=8))

        page, *details = prior_tools(messages)
        assert [record["id"] for record in page["records"]] == aliases
        assert page["highWater"] == cutoff
        if number == 2:
            return result(tool("evidence_detail", id=aliases[0], offset=0),
                          tool("evidence_detail", id=f"change:{late.sequence}", offset=0))

        assert json.loads(details[0]["content"])["id"] == aliases[0]
        assert details[1]["code"] == "NOT_FOUND"
        assert "tools" not in options
        if number == 3:
            criterion = {"score": 4, "explanation": "Published and verified the handoff.", "evidenceIds": [invalid_ids[0]]}
            return result(content=json.dumps({
                "summary": "Published the agreed handoff.",
                "application": [criterion] * 5,
                "agents": [{"agentId": actor, "criteria": [dict(criterion, evidenceIds=[invalid_ids[1], aliases[0]])] * 5}],
                "collaboration": [dict(criterion, evidenceIds=invalid_ids)] * 5,
                "missingWork": [],
            }))

        assert number == 4
        instruction = messages[-1]["content"]
        repair = json.loads(instruction.splitlines()[-1])
        assert [entry["invalidId"] for entry in repair] == invalid_ids
        replacements = aliases if repair_succeeds else [aliases[0], f"change:{late.sequence}"]
        return result(content=json.dumps(replacements))

    svc = HarnessService(store, provider)
    try:
        sid = svc.experiments.create(ExperimentConfig(
            problemId="other", customStatement="Write a handoff checklist.", participantIds=[actor], mode="experiment",
        )).id

        def start_build(state):
            state.status = "running"
            state.experiment.phase = "build"
            state.engineVersion = state.engineVersion.replace(JUDGE_CITATION_VERSION, "")
            state.promptVersion = state.promptVersion.replace(JUDGE_CITATION_VERSION, "")

        state = svc.repo.change(sid, start_build, records=[
            event("change", actor, {"reason": reason, "markdown": "Checklist"}, id=record_id)
            for reason, record_id in zip(("Publish the plan.", "Verify the final checklist."), change_ids)
        ])
        svc.experiments.freeze(sid, state.generation)
        cutoff = svc.repo.get(sid).frozenSequence
        changes = svc.repo.all(sid, "change")
        aliases = [f"change:{record.sequence}" for record in changes]
        late = svc.repo.append(sid, "change", actor, 0, {"reason": "Unfrozen change."})

        await svc.experiments.judge(sid, state.generation)

        final = svc.repo.get(sid)
        assert len(seen) == 4
        calls = svc.repo.all(sid, "call")
        assert len(calls) == 4
        assert all(call.data["promptVersion"].endswith("+judge-finalization-v2") for call in calls)
        if repair_succeeds:
            assert final.status == "completed", final.error
            report = final.experiment.report
            assert report.summary == "Published the agreed handoff."
            assert report.application[0].evidenceIds == [change_ids[0]]
            assert report.collaboration[0].evidenceIds == change_ids
            assert report.agents[0].criteria[0].evidenceIds == change_ids[::-1]
            assert report.agents[0].criteria[0].score == 4
        else:
            assert final.status == "judge_failed"
            assert final.experiment.report is None
            assert svc.repo.all(sid, "assessment")[-1].data["code"] == "JUDGE_INVALID_REPORT"
    finally:
        await svc.close()


async def test_judge_resolves_only_matching_frozen_citation_aliases(store, starter):
    async def provider(*args, **options):
        pytest.fail("A valid saved judge draft should be reused before calling the model.")

    svc = HarnessService(store, provider)
    try:
        actor = "general-agent"
        sid = svc.experiments.create(ExperimentConfig(
            problemId="other", customStatement="Write a short handoff checklist.", participantIds=[actor], mode="experiment",
        )).id

        def start_build(state):
            state.status = "running"
            state.experiment.phase = "build"

        state = svc.repo.change(sid, start_build, records=[
            event("board", actor, {"text": "Agreed on scope."}),
            event("conversation", actor, {"phase": "build", "message": {"role": "assistant", "content": "Checked the format."}}),
            event("conversation", actor, {"phase": "build", "message": {"role": "assistant", "content": "Verified the word count."}}),
        ])
        svc.experiments.freeze(sid, state.generation)
        before = svc.repo.all(sid, "board")[0]
        conversation_ids = [record.id for record in svc.repo.all(sid, "conversation")]
        after = svc.repo.append(sid, "board", actor, 0, {"text": "Late evidence."})
        late_conversation = svc.repo.append(sid, "conversation", actor, 0, {"phase": "judge"})
        other_session = create(svc, [actor]).id
        other_conversation = svc.repo.append(other_session, "conversation", actor, 0, {"phase": "build"})
        state = svc.repo.get(sid)
        assert before.sequence <= state.frozenSequence < after.sequence
        criterion = {"score": "not_assessable", "explanation": "No observation.", "evidenceIds": []}

        def payload(evidence_ids, *, handoff_ids=None):
            handoff = criterion
            if handoff_ids:
                handoff = {"score": 3, "explanation": "The agent checked the checklist.", "evidenceIds": handoff_ids}
            return json.dumps({
                "summary": "Inspected the frozen project.", "application": [criterion] * 5,
                "agents": [{"agentId": actor, "criteria": [criterion] * 3 + [handoff, criterion]}],
                "collaboration": [dict(criterion, evidenceIds=evidence_ids)] + [criterion] * 4,
                "missingWork": [],
            })

        report = svc.experiments.validate_report(state, [actor], payload([f"board:{before.sequence}", before.id]))
        assert report.collaboration[0].evidenceIds == [before.id]
        for alias in (f"change:{before.sequence}", f"board:{after.sequence}", "board:99999"):
            with pytest.raises(ValueError, match="invalid evidence citation"):
                svc.experiments.validate_report(state, [actor], payload([alias]))
        for alias in (
            f"board:{conversation_ids[0]}",
            f"conversation:{late_conversation.id}",
            f"conversation:{other_conversation.id}",
            f"conversation:{uuid4()}",
        ):
            with pytest.raises(ValueError, match="invalid evidence citation"):
                svc.experiments.validate_report(state, [actor], payload([], handoff_ids=[alias]))

        def mark_failed(current):
            current.status = "judge_failed"
            current.experiment.judgeAttempts = 1

        handoff_ids = [f"conversation:{record_id}" for record_id in conversation_ids] + conversation_ids[:1]
        content = payload([f"board:{before.sequence}"], handoff_ids=handoff_ids)
        report = svc.experiments.validate_report(state, [actor], content)
        assert report.agents[0].criteria[3].evidenceIds == conversation_ids
        draft = svc.repo.append(sid, "output", "judge", 0, {"message": {"content": content}})
        svc.repo.append(sid, "output", "judge", 0, {"message": {"content": payload([f"board:{after.sequence}"])}})
        svc.repo.change(sid, mark_failed)
        command(svc, sid, "retry_judge")
        final = await wait_until(svc, sid, lambda current: current.status != "reviewing")
        assert final.status == "completed"
        assert final.experiment.report.collaboration[0].evidenceIds == [before.id]
        assert final.experiment.report.agents[0].criteria[3].evidenceIds == conversation_ids
        assert svc.repo.all(sid, "assessment")[-1].data["reusedDraftId"] == draft.id
        assert svc.repo.all(sid, "call") == []
    finally:
        await svc.close()


async def test_finish_waits_for_own_prs_through_conflict_and_replacement(store, starter, model):
    svc = HarnessService(store, model)
    try:
        sid = create(svc, PARTICIPANTS[:2]).id
        owner, peer = PARTICIPANTS[:2]

        def start_build(state):
            state.status = "running"
            state.experiment.phase = "build"

        state = svc.repo.change(sid, start_build)
        runtime = svc.experiments

        def run(actor, name, **args):
            return runtime.handle(sid, actor, state.generation, "build", tool(name, **args), "test")

        def open_pr(actor):
            run(actor, "workspace_write", path="backend/shared.txt", content=f"{actor}\n")
            assert "commit" in run(actor, "git_commit", message="Add shared file")
            return run(actor, "pr_open", description="Add the shared file.", tasks=[])["id"]

        first = open_pr(owner)
        second = open_pr(peer)
        denied = run(owner, "agent_finish", reason="Ready to finish.", remaining=[])
        assert denied["code"] == "PRS_NOT_INTEGRATED"
        assert [pr["id"] for pr in denied["pendingPullRequests"]] == [first]
        assert svc.repo.get(sid).workers[0].state != "finished"

        assert run(peer, "pr_merge", id=second)["status"] == "merged"
        assert run(peer, "agent_finish", reason="Merged my own PR.", remaining=[]) == {"accepted": True}
        merge = tool("pr_merge", id=first)
        feedback = runtime.handle(sid, owner, state.generation, "build", merge, "test")
        assert feedback["code"] == "PR_STALE_TARGET" and feedback["id"] == first
        assert "Reconcile" in feedback["error"]
        assert runtime.handle(sid, owner, state.generation, "build", merge, "test") == feedback
        blocked = run(owner, "agent_finish", reason="Ready to finish.", remaining=[])
        assert blocked["pendingPullRequests"][0]["status"] == "stale"

        conflict = run(owner, "git_commit", message="Sync with main")
        assert conflict["code"] == "GIT_CONFLICT"
        assert "backend/shared.txt" in conflict["error"]
        run(owner, "workspace_write", path="backend/shared.txt", content="reconciled\n")
        assert "commit" in run(owner, "git_resolve", message="Resolve shared file")
        replacement = run(owner, "pr_open", description="Integrate the reconciled file.", tasks=[])["id"]
        assert run(owner, "pr_merge", id=replacement)["status"] == "merged"
        assert run(owner, "agent_finish", reason="Merged the replacement PR.", remaining=[]) == {"accepted": True}
        assert all(worker.state == "finished" for worker in svc.repo.get(sid).workers)
    finally:
        await svc.close()


async def test_deliverables_require_verification_and_open_items_require_explanations(store, starter, model):
    svc = HarnessService(store, model)
    try:
        owner, peer = PARTICIPANTS[:2]
        sid = create(svc, [owner, peer]).id
        svc.repo.change(sid, lambda state: setattr(state, "status", "running"))
        runtime = svc.experiments

        def run(actor, name, **args):
            state = svc.repo.get(sid)
            return runtime.handle(sid, actor, state.generation, state.experiment.phase, tool(name, **args), "checklist")

        def edit(markdown, verification="", actor=owner):
            return run(actor, "spec_edit", section="tasks", taskOwner=owner, markdown=markdown,
                       revision=svc.repo.get(sid).canvasVersion, reason="Update the checklist.", verification=verification)

        open_list = "- [ ] Add search\n- [ ] Add filters"
        one_checked = "- [x] Add search\n- [ ] Add filters"
        assert edit("- Add search")["code"] == "INVALID_ACTION"
        assert edit(one_checked, "Read the search module.")["code"] == "INVALID_ACTION"
        assert edit(open_list)["version"] == 1
        run(owner, "plan_complete")
        run(peer, "plan_complete")

        assert edit(one_checked)["code"] == "INVALID_ACTION"
        assert edit("- [x] Add search\n- [x] Add filters", "Read both modules.")["code"] == "INVALID_ACTION"
        assert edit(one_checked, "Read the search module.", actor=peer)["code"] == "FORBIDDEN"
        assert edit(one_checked, "Inspected search and confirmed it matches case-insensitively.")["version"] == 2
        assert edit("- [x] Add search")["code"] == "INVALID_ACTION"
        assert run(owner, "agent_finish", reason="Search is ready.", remaining=[])["code"] == "INVALID_ACTION"
        assert svc.repo.get(sid).workers[0].state != "finished"

        gaps = [{"task": "Add filters", "reason": "The data source does not provide categories."}]
        assert run(owner, "agent_finish", reason="Search is ready.", remaining=gaps) == {"accepted": True}
        saved = svc.repo.get(sid)
        assert saved.workers[0].state == "finished"
        assert [gap.model_dump() for gap in saved.workers[0].remainingTasks] == gaps
        assert runtime.spec.agent_tasks(saved, saved.agents[0]) == one_checked
    finally:
        await svc.close()


async def test_resume_retries_only_unfinished_planners(store, starter):
    plan_calls = {}

    async def provider(model, messages, **options):
        phase = options["phase"]
        if phase == "judge":
            return result(content="No report.")
        if phase == "build":
            return result(tool("agent_finish", reason="No further implementation work.", remaining=[]))
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        plan_calls[actor] = plan_calls.get(actor, 0) + 1
        if actor == "frontend-engineer" and plan_calls[actor] == 1:
            raise ValueError("Planning provider failed once.")
        return result(tool("plan_complete"))

    svc = HarnessService(store, provider)
    try:
        sid = create(svc, PARTICIPANTS[:2]).id
        command(svc, sid, "start")
        paused = await wait_until(svc, sid, lambda state: state.status == "paused")
        assert paused.experiment.phase == "plan"
        assert [item.agentId for item in paused.experiment.planningCompletions] == ["general-agent"]
        assert [worker.state for worker in paused.workers] == ["finished", "failed"]

        command(svc, sid, "resume")
        built = await wait_until(svc, sid, lambda state: state.experiment.phase != "plan")
        assert [item.agentId for item in built.experiment.planningCompletions] == PARTICIPANTS[:2]
        assert plan_calls == {"general-agent": 1, "frontend-engineer": 2}
    finally:
        await svc.close()


async def test_app_plan_guard_stops_repeated_pages_and_resumes_unfinished_planner(store, starter, monkeypatch):
    monkeypatch.setenv("CHORUS_APP_PLAN_REPEAT_LIMIT", "3")
    participants = [*PARTICIPANTS, "technical-architect", "designer", "qa-engineer"]
    allow_qa = asyncio.Event()
    plan_calls = {}
    resume_qa = False

    async def provider(model, messages, **options):
        phase = options["phase"]
        if phase == "judge":
            return result(content="No report.")
        if phase == "build":
            return result(tool("agent_finish", reason="No further work.", remaining=[]))
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        index = plan_calls.get(actor, 0)
        plan_calls[actor] = index + 1
        if actor == "general-agent":
            return result(*(tool("board_write", text=f"This is planning note {number}.") for number in range(3)),
                          tool("spec_edit", section="product", taskOwner="", markdown="Plan survives resume.",
                               revision=0, reason="Set the plan.", verification=""), tool("plan_complete"))
        if actor != "qa-engineer" or resume_qa:
            return result(tool("plan_complete"))
        await allow_qa.wait()
        notes = svc.repo.all(sid, "board")
        reads = [tool("board_read", after=after, limit=1) for after in (0, notes[0].sequence, notes[1].sequence)]
        reads.extend([tool("spec_read"), tool("spec_section_read", taskOwner="", offset=0)])
        return result(reads[index % len(reads)])

    svc = HarnessService(store, provider)
    try:
        created = create(svc, participants)
        sid = created.id
        def use_old_guard(state):
            state.engineVersion = state.engineVersion.replace(APP_PLAN_VERSION + JUDGE_CITATION_VERSION, "+plan-guard-v1").replace(review_handoff.APP_VERSION, "")
            state.promptVersion = state.promptVersion.replace(APP_PLAN_VERSION + JUDGE_CITATION_VERSION, "+plan-guard-v1").replace(review_handoff.APP_VERSION, "")
        created = svc.repo.change(sid, use_old_guard)
        assert created.engineVersion.endswith(
            "+plan-guard-v1" + BUILD_CONTEXT_VERSION + BUILD_GUARD_VERSION + app_coordination.VERSION + acceptance.VERSION
        )
        assert created.experiment.appPlanLimits.repeatedReadCalls == 3
        command(svc, sid, "start")
        await wait_until(svc, sid, lambda s: len(s.experiment.planningCompletions) == 5)
        allow_qa.set()
        paused = await wait_until(svc, sid, lambda s: s.status == "paused")
        assert paused.experiment.phase == "plan"
        assert "QA engineer" in paused.error
        assert plan_calls["qa-engineer"] == 8
        stopped = svc.get_worker(paused, "qa-engineer")
        assert stopped.state == "paused"
        assert stopped.planningStop.reason == "repeated_reads"
        assert stopped.planningStop.calls == 8
        assert stopped.planningStop.lastProgressAt
        record = svc.repo.all(sid, "activity", "qa-engineer")[-1]
        assert record.data["status"] == "planning_stopped" and record.data["calls"] == 8
        assert "recoveryCalls" not in record.data
        assert "Plan survives resume." in paused.canvas
        assert not svc.repo.all(sid, "assessment")

        resume_qa = True
        command(svc, sid, "resume")
        built = await wait_until(svc, sid, lambda s: s.experiment.phase != "plan")
        assert svc.get_worker(built, "qa-engineer").planningStop is None
        assert "Plan survives resume." in built.canvas
        assert plan_calls == {actor: 9 if actor == "qa-engineer" else 1 for actor in participants}
    finally:
        allow_qa.set()
        await svc.close()


def test_build_guard_bounds_nonproductive_calls_without_repeated_reads(monkeypatch):
    monkeypatch.setattr("chorus.harness.build_guard.NO_PROGRESS_LIMIT", 3)
    monkeypatch.setattr("chorus.harness.build_guard.RECOVERY_CALL_LIMIT", 2)
    guard = BuildGuard(("assigned", "base"), "2026-11-30T10:00:00+00:00")
    for index in range(4):
        assert guard.observe(("assigned", "base"), [
            ("workspace_write", "{}", {"error": f"Different error {index}"}),
        ]) is None
    stop = guard.observe(("assigned", "base"), [])
    assert (stop.reason, stop.calls, stop.recoveryCalls) == ("no_progress", 5, 2)


def test_build_guard_bounds_identical_finish_rejections_with_a_recovery_window():
    progress = ("assigned", "base")
    guard = BuildGuard(progress, "2026-11-30T10:00:00+00:00", publication_recovery=True)
    result = [("agent_finish", "{}", {"error": "Publish first.", "code": "PRS_NOT_INTEGRATED", "pendingCount": 1})]
    for _ in range(3):
        assert guard.observe(progress, result) is None
    assert guard.trigger == "publication_blocked"
    for _ in range(2):
        assert guard.observe(progress, result) is None
    stop = guard.observe(progress, result)
    assert (stop.reason, stop.calls, stop.recoveryCalls) == ("publication_blocked", 6, 3)


async def test_app_build_guard_recovers_work_and_pauses_without_losing_unmerged_changes(store, starter, monkeypatch):
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 3)
    monkeypatch.setattr("chorus.harness.build_guard.NO_PROGRESS_LIMIT", 8)
    monkeypatch.setattr("chorus.harness.build_guard.RECOVERY_CALL_LIMIT", 2)
    merged = asyncio.Event()
    published = {}
    progressing = {}
    calls = {actor: 0 for actor in PARTICIPANTS}
    resumed = False

    async def provider(model, messages, **options):
        phase = options["phase"]
        if phase == "judge":
            return result(content="No judge report for this fixture.")
        actor = re.search(r"Your identifier is ([a-z-]+)\.", messages[0]["content"])[1]
        if phase == "plan":
            return result(tool("plan_complete"))
        calls[actor] += 1
        checkpoint = next(m["content"] for m in messages if m["content"].startswith("Build handoff"))
        recovering = "Build recovery:" in checkpoint
        if actor == "general-agent":
            if resumed:
                return result(tool("agent_finish", reason="No work assigned.", remaining=[]))
            return result(tool("spec_read"))
        if actor == "frontend-engineer":
            if recovering and actor not in progressing:
                assert not prior_tools(messages)
                progressing[actor] = "write"
                return result(tool("workspace_write", path="frontend/tasks.js", content="export const view = []"),
                              tool("git_commit", message="Add task view"),
                              tool("pr_open", description="Add task view.", tasks=[]))
            if progressing.get(actor) == "write":
                assert "Build recovery:" not in checkpoint
                request = next(row for row in prior_tools(messages) if row.get("status") == "open")
                assert f"Merge current PR {request['id']} with pr_merge" in checkpoint
                progressing[actor] = "merge"
                return result(tool("pr_merge", id=request["id"]))
            if progressing.get(actor) == "merge":
                merged.set()
                return result(tool("agent_finish", reason="Merged the task view.", remaining=[]))
            return result(tool("spec_read"))

        await merged.wait()
        if resumed:
            if not progressing.get(actor):
                assert published[actor] in checkpoint and "backend/notes.md" in checkpoint
                progressing[actor] = "done"
                return result(tool("pr_merge", id=published[actor]),
                              tool("git_commit", message="Add worktree notes"),
                              tool("pr_open", description="Add worktree notes.", tasks=[]))
            request = next(row for row in reversed(prior_tools(messages)) if row.get("status") == "open")
            return result(tool("pr_merge", id=request["id"]),
                          tool("agent_finish", reason="Merged the API and notes.", remaining=[]))
        if actor not in published:
            opened = next((row for row in prior_tools(messages) if row.get("status") == "open"), None)
            if not opened:
                return result(tool("workspace_write", path="backend/api.js", content="export const tasks = []"),
                              tool("git_commit", message="Add API draft"),
                              tool("pr_open", description="Add API draft.", tasks=[]))
            published[actor] = opened["id"]
            return result(tool("workspace_write", path="backend/notes.md", content="Uncommitted notes"),
                          tool("agent_finish", reason="Try to finish early.", remaining=[]))
        if recovering:
            assert published[actor] in checkpoint and "backend/notes.md" in checkpoint
            assert "Commit a coherent usable increment with git_commit." in checkpoint
            return result(tool("agent_status", task="Integrate API draft", status="blocked", reason="Need review for the API."))
        return result(tool("spec_read"))

    svc = HarnessService(store, provider)
    try:
        sid = create(svc).id

        def pin_legacy_coordination(state):
            state.engineVersion = state.engineVersion.replace(app_coordination.VERSION, app_coordination.LEGACY_VERSION)
            state.promptVersion = state.promptVersion.replace(app_coordination.VERSION, app_coordination.LEGACY_VERSION)
            state.engineVersion = state.engineVersion.replace(APP_PLAN_VERSION + JUDGE_CITATION_VERSION, "+plan-guard-v2")
            state.promptVersion = state.promptVersion.replace(APP_PLAN_VERSION + JUDGE_CITATION_VERSION, "+plan-guard-v2")
            state.engineVersion = state.engineVersion.replace(BUILD_GUARD_VERSION, BUILD_GUARD_VERSIONS[1])
            state.promptVersion = state.promptVersion.replace(BUILD_GUARD_VERSION, BUILD_GUARD_VERSIONS[1])

        svc.repo.change(sid, pin_legacy_coordination)
        command(svc, sid, "start")
        paused = await wait_until(svc, sid, lambda state: state.status == "paused", timeout=20)
        assert paused.experiment.phase == "build"
        assert paused.experiment.frozen is None
        assert "Worktrees and pull requests are saved" in paused.error
        stalled = svc.get_worker(paused, "general-agent").buildStop
        assert (stalled.reason, stalled.calls, stalled.recoveryCalls) == ("repeated_reads", 6, 2)
        backend = svc.get_worker(paused, "backend-engineer")
        assert backend.buildStop.reason == "reported_blocker"
        assert backend.reason == "Need review for the API."
        assert svc.get_worker(paused, "frontend-engineer").state == "finished"
        private = svc.experiments.git.submission_status(sid, "backend-engineer")
        assert private["unmergedCommits"] and private["changes"] == ["?? backend/notes.md"]
        assert [row.data["id"] for row in svc.repo.all(sid, "pr", "backend-engineer")] == [published["backend-engineer"]]
        assert any(row.data.get("result", {}).get("code") == "WORK_NOT_SUBMITTED"
                   for row in svc.repo.all(sid, "tool", "backend-engineer"))
        assert [row.data.get("status") for row in svc.repo.all(sid, "activity", "general-agent")].count("build_stopped") == 1
        completed_calls = calls["frontend-engineer"]

        resumed = True
        command(svc, sid, "resume")
        final = await wait_until(svc, sid, lambda state: state.status in {"completed", "judge_failed"}, timeout=20)
        assert calls["frontend-engineer"] == completed_calls
        assert all(worker.state == "finished" and worker.buildStop is None for worker in final.workers)
        assert final.experiment.frozen.mainCommit == final.experiment.repository.mainCommit
        final_root = Path(final.experiment.repository.path)
        assert (final_root / "frontend/tasks.js").is_file()
        assert (final_root / "backend/api.js").is_file()
        assert (final_root / "backend/notes.md").read_text() == "Uncommitted notes"
    finally:
        merged.set()
        await svc.close()


async def test_app_plan_guard_enforces_a_pinned_call_limit_without_duplicate_reads(store, starter, monkeypatch):
    monkeypatch.setenv("CHORUS_APP_PLAN_CALL_LIMIT", "2")
    calls = 0

    async def provider(model, messages, **options):
        nonlocal calls
        calls += 1
        return result(tool("board_write", text=f"New planning evidence {calls}."))

    svc = HarnessService(store, provider)
    try:
        created = create(svc, ["general-agent"])
        assert created.experiment.appPlanLimits.callsPerAttempt == 2
        command(svc, created.id, "start")
        paused = await wait_until(svc, created.id, lambda s: s.status == "paused")
        assert paused.boardCount == 1 and calls == 2
        assert paused.workers[0].planningStop.reason == "call_limit"
        assert paused.workers[0].planningStop.repeatedReadCalls == 0
        assert len(svc.repo.all(created.id, "call")) == 2
    finally:
        await svc.close()


@pytest.mark.parametrize("active_phase", ["plan", "build"])
async def test_app_pause_and_resume_preserve_plan_and_fence_late_responses(store, starter, active_phase):
    dispatched = asyncio.Event()
    cancelled = asyncio.Event()
    release = asyncio.Event()
    wrote_plan = False

    async def provider(model, messages, **options):
        nonlocal wrote_plan
        phase = options["phase"]
        if phase == "judge":
            return result(content="No report.")
        if phase == "plan" and not wrote_plan:
            wrote_plan = True
            return result(tool("spec_edit", section="product", taskOwner="", markdown="Published plan.", revision=0,
                               reason="Set the plan.", verification=""))
        if phase == active_phase and not dispatched.is_set():
            dispatched.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                cancelled.set()
                await release.wait()
                return result(tool("spec_edit", section="product", taskOwner="", markdown="Late edit.", revision=1,
                                   reason="Late provider response.", verification=""))
        return (result(tool("plan_complete")) if phase == "plan"
                else result(tool("agent_finish", reason="Done building.", remaining=[])))

    svc = HarnessService(store, provider)
    try:
        sid = create(svc, ["general-agent"]).id
        command(svc, sid, "start")
        await asyncio.wait_for(dispatched.wait(), 3)
        original_task = svc.experiments.tasks[sid]
        paused = command(svc, sid, "pause")
        assert paused.status == "paused" and paused.experiment.phase == active_phase
        assert paused.canvasVersion == 1 and "Published plan." in paused.canvas
        await asyncio.wait_for(cancelled.wait(), 3)
        release.set()
        await asyncio.wait_for(asyncio.gather(original_task, return_exceptions=True), 3)
        assert svc.repo.all(sid, "call")[-1].data["outcome"] == "cancelled"
        assert len(svc.repo.all(sid, "change")) == 1
        command(svc, sid, "resume")
        finished = await wait_until(svc, sid, lambda s: s.status == "judge_failed")
        assert finished.canvasVersion == 1 and "Late edit." not in finished.canvas
        assert [entry.data["action"] for entry in svc.repo.all(sid, "command")] == ["start", "pause", "resume"]
    finally:
        release.set()
        await svc.close()


@pytest.mark.parametrize("active_phase", ["plan", "judge"])
async def test_kill_fences_a_cancellation_resistant_provider(store, starter, active_phase):
    dispatched = asyncio.Event()
    cancellation_received = asyncio.Event()
    release_response = asyncio.Event()

    async def provider(model, messages, **options):
        phase = options["phase"]
        if phase != active_phase:
            if phase == "plan":
                return result(tool("plan_complete"))
            assert phase == "build"
            return result(tool("agent_finish", reason="No more work.", remaining=[]))
        dispatched.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            cancellation_received.set()
            await release_response.wait()
            return result(tool("spec_edit", section="product", taskOwner="", markdown="Late cancelled edit.", revision=0,
                               reason="This response ignored cancellation.", verification=""), tool("plan_complete"))

    svc = HarnessService(store, provider)
    try:
        sid = create(svc, ["general-agent"]).id
        command(svc, sid, "start")
        await asyncio.wait_for(dispatched.wait(), 3)
        assert command(svc, sid, "kill").status == "stopping"
        await asyncio.wait_for(cancellation_received.wait(), 3)
        assert svc.repo.get(sid).status == "stopping"
        release_response.set()
        killed = await wait_until(svc, sid, lambda s: s.status == "killed")
        assert killed.canvasVersion == 0
        assert killed.experiment.phase == active_phase
        assert len(killed.experiment.planningCompletions) == (1 if active_phase == "judge" else 0)
        assert killed.experiment.judgeAttempts == (1 if active_phase == "judge" else 0)
        assert killed.experiment.report is None
        assert not svc.repo.all(sid, "change")
        late_call = next(entry for entry in svc.repo.all(sid, "call") if entry.data["phase"] == active_phase)
        assert late_call.data["outcome"] == "cancelled"
        assert "outputRecordId" not in late_call.data
        assert Path(killed.experiment.repository.path).is_dir()
    finally:
        release_response.set()
        await svc.close()


async def test_build_recovery_deadline_survives_engine_restart(store, monkeypatch):
    from datetime import datetime, timedelta, timezone

    clock = datetime.now(timezone.utc)
    monkeypatch.setattr("chorus.harness.build_guard.now", lambda: clock.isoformat())
    monkeypatch.setattr("chorus.harness.build_guard.REPEATED_READ_LIMIT", 1)
    monkeypatch.setattr("chorus.harness.experiment.RECOVERY_SECONDS", 10)
    waiting = asyncio.Event()
    dispatched = []

    async def provider(model, messages, **options):
        dispatched.append(options["phase"])
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        if any("Build recovery:" in item["content"] for item in messages):
            waiting.set()
            await asyncio.Event().wait()
        return result(tool("spec_read"))

    running = HarnessService(store, provider)
    try:
        state = running.experiments.create(ExperimentConfig(problemId="notion", participantIds=["general-agent"], mode="experiment"))
        command(running, state.id, "start")
        await asyncio.wait_for(waiting.wait(), timeout=6)
        saved = running.repo.get(state.id).workers[0].buildRecovery
        assert saved is not None
    finally:
        await running.close()

    clock = datetime.fromisoformat(saved.deadlineAt) + timedelta(seconds=1)
    before_resume = len(dispatched)
    restarted = HarnessService(store, provider)
    try:
        paused = restarted.repo.get(state.id)
        assert paused.status == "paused" and paused.workers[0].buildRecovery == saved
        command(restarted, state.id, "resume")
        stopped = await wait_until(restarted, state.id, lambda current: current.workers[0].buildStop is not None)
        assert len(dispatched) == before_resume
        assert stopped.workers[0].buildStop.reason == "repeated_reads"
        assert stopped.workers[0].buildRecovery is None
    finally:
        await restarted.close()
