"""A reserved Plan call can finish a stalled worker or preserve its blocker."""
import asyncio
import json
from types import SimpleNamespace

import pytest

from chorus.harness.experiment import APP_PLAN_VERSION
from chorus.harness.review_handoff import APP_VERSION
from chorus.harness.models import ExperimentConfig
from chorus.harness.service import HarnessService
from tests.test_experiment import command, result, tool, wait_until


@pytest.mark.parametrize(("response", "cap", "repeat_limit", "reason", "qa_calls"), [
    ("complete", 6, 1, "repeated_reads", 3),
    ("ready", 6, 1, "repeated_reads", 3),
    ("blocked", 2, 32, "call_limit", 2),
    ("stale_edit", 2, 32, "call_limit", 2),
    ("no_recovery_budget", 1, 32, "call_limit", 1),
])
async def test_plan_recovery_uses_current_snapshot_and_keeps_completion_gate(store, monkeypatch, response, cap,
                                                                           repeat_limit, reason, qa_calls):
    monkeypatch.setenv("CHORUS_APP_PLAN_CALL_LIMIT", str(cap))
    monkeypatch.setenv("CHORUS_APP_PLAN_REPEAT_LIMIT", str(repeat_limit))
    actor = "qa-engineer"
    peer = "general-agent"
    blocked_reason = "Need agreement on whether page changes must persist after reload."
    qa_task = "Verify that a new page persists after reload."
    allow_qa = asyncio.Event()
    requests = []
    recovery = []

    async def provider(model, messages, **options):
        is_qa = f"Your identifier is {actor}." in messages[0]["content"]
        phase = options["phase"]
        if phase == "build":
            remaining = [{"task": qa_task, "reason": "This fixture cannot run browser checks."}] if is_qa else []
            return result(tool("agent_finish", reason="Finished scripted Build.", remaining=remaining))
        if phase == "judge":
            return result(content="No report.")
        if not is_qa:
            return result(
                tool("spec_edit", section="product", taskOwner="", markdown="A shared workspace supports creating pages.",
                     revision=0, reason="Publish the initial plan.", verification=""),
                tool("board_write", text="Page creation is in scope."),
                tool("plan_complete"),
            )
        await allow_qa.wait()
        requests.append(messages)
        snapshots = [item["content"] for item in messages if item["content"].startswith("Plan recovery.")]
        if not snapshots:
            return result(tool("spec_read"))
        recovery.append(json.loads(snapshots[0].splitlines()[-1]))
        assert [item["role"] for item in messages] == ["system", "user", "user"]
        assert {item["function"]["name"] for item in options["tools"]} == {"spec_edit", "board_write", "plan_complete", "plan_blocked"}
        if response == "blocked":
            # A contradictory completion after reporting a blocker cannot clear it.
            return result(tool("plan_blocked", reason=blocked_reason), tool("plan_complete"))
        if response == "ready":
            return result(tool("plan_complete"))
        revision = recovery[0]["specRevision"] - int(response == "stale_edit")
        return result(tool("spec_edit", section="tasks", taskOwner=actor, markdown=f"- [ ] {qa_task}", revision=revision,
                           reason="Add the primary QA check.", verification=""), tool("plan_complete"))

    model = "gpt-6-luna"
    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id=model, provider="openai")])
    svc = HarnessService(store, provider)
    try:
        created = svc.experiments.create(ExperimentConfig(problemId="notion", participantIds=[peer, actor], model=model, mode="experiment"))
        sid = created.id
        def use_legacy_recovery(current):
            current.engineVersion = current.engineVersion.replace(APP_VERSION, "")
            current.promptVersion = current.promptVersion.replace(APP_VERSION, "")

        created = svc.repo.change(sid, use_legacy_recovery)
        assert APP_PLAN_VERSION in created.engineVersion and APP_PLAN_VERSION in created.promptVersion
        command(svc, sid, "start")
        planned = await wait_until(svc, sid, lambda current: len(current.experiment.planningCompletions) == 1)
        hidden = svc.experiments.handle(sid, actor, planned.generation, "plan", tool("plan_blocked", reason=blocked_reason), "not-recovery")
        assert hidden["code"] == "FORBIDDEN"
        allow_qa.set()
        final = await wait_until(svc, sid, lambda current: current.experiment.phase != "plan" or current.status == "paused")
        assert len(requests) == qa_calls <= cap
        records = svc.repo.all(sid, "activity", actor)
        starts = [row.data for row in records if row.data.get("status") == "planning_recovery_started"]
        stopped = svc.get_worker(final, actor)
        if response == "no_recovery_budget":
            assert recovery == starts == []
            assert stopped.planningStop.calls == 1
            return
        assert starts == [{"status": "planning_recovery_started", "phase": "plan", "reason": reason, "calls": qa_calls - 1}]
        assert recovery == [{
            "reason": reason, "specRevision": 1,
            "product": {"content": "A shared workspace supports creating pages.", "nextOffset": None},
            "ownChecklist": {"content": "", "nextOffset": None},
            "completedPlanners": [peer], "pendingPlanners": [actor],
            "recentBoard": [{"by": peer, "text": "Page creation is in scope."}],
        }]
        if response in {"complete", "ready"}:
            assert final.experiment.phase != "plan"
            assert [item.agentId for item in final.experiment.planningCompletions] == [peer, actor]
            assert (qa_task in final.canvas) == (response == "complete")
            assert stopped.planningStop is None
        else:
            assert final.status == "paused" and final.experiment.phase == "plan"
            assert [item.agentId for item in final.experiment.planningCompletions] == [peer]
            assert qa_task not in final.canvas
            assert stopped.planningStop.calls == qa_calls
            stop = records[-1].data
            assert stop["status"] == "planning_stopped" and stop["recoveryCalls"] == 1
            if response == "blocked":
                assert stop["blocker"] == blocked_reason
                assert blocked_reason in stopped.reason
                transcript = svc.repo.all(sid, "conversation", actor)
                assert json.loads(transcript[-1].data["message"]["content"])["code"] == "INVALID_STATE"
    finally:
        allow_qa.set()
        await svc.close()


async def test_plan_recovery_repairs_a_rejected_heading_with_one_tool_per_response(store, monkeypatch):
    monkeypatch.setenv("CHORUS_APP_PLAN_REPEAT_LIMIT", "1")
    actor = "general-agent"
    prompts = []

    async def provider(model, messages, **options):
        if options["phase"] == "build":
            return result(tool("agent_finish", reason="Finished.", remaining=[]))
        if options["phase"] == "judge":
            return result(content="No report in this fixture.")
        snapshot = next((m["content"] for m in messages if m["content"].startswith("Plan recovery.")), None)
        if snapshot is None:
            return result(tool("spec_read"))
        prompts.append(snapshot)
        current = json.loads(snapshot.splitlines()[-1])
        if len(prompts) >= 3:
            assert {entry["function"]["name"] for entry in options["tools"]} == {"plan_complete", "plan_blocked"}
            assert current["specRevision"] == 1
            if len(prompts) == 3:
                return result(content="The specification is ready.")
            assert "last response sent no tool call" in snapshot
            return result(tool("plan_complete"))
        if len(prompts) == 2:
            reject = current["rejectedEdit"]
            assert reject["issue"] == "invalid_heading_depth" and reject["minimumHeadingDepth"] == 3
        body = "## Invalid section title" if len(prompts) == 1 else "Persist the page after creation."
        return result(tool("spec_edit", section="product", taskOwner="", markdown=body,
                           revision=current["specRevision"], reason="State the required behavior.", verification=""))

    service = HarnessService(store, provider)
    try:
        state = service.experiments.create(ExperimentConfig(problemId="notion", participantIds=[actor], mode="experiment"))
        command(service, state.id, "start")
        reached_build = await wait_until(service, state.id, lambda current: current.experiment.phase != "plan")
        assert len(prompts) == 4 and "Persist the page after creation." in reached_build.canvas
        failures = [row for row in service.repo.all(state.id, "tool", actor) if row.data["result"].get("issue")]
        assert len(failures) == 1 and failures[0].data["recovery"] is True
        assert service.repo.all(state.id, "plan_completion", actor)[0].data["specRevision"] == 1
    finally:
        await service.close()


async def test_focused_plan_retry_gets_an_explicit_action_from_deepseek(store, monkeypatch):
    monkeypatch.setenv("CHORUS_APP_PLAN_CALL_LIMIT", "3")
    model = "deepseek-v4.1-flash-1017"
    plan = []

    async def provider(selected, messages, **options):
        if options["phase"] == "build":
            return result(tool("agent_finish", reason="Finished the fixture.", remaining=[]))
        if options["phase"] == "judge":
            return result(content="No report in this fixture.")
        assert selected == model
        plan.append(messages)
        if len(plan) == 1:
            return result(tool("spec_read"))
        assert {entry["function"]["name"] for entry in options["tools"]} == {"spec_edit", "plan_complete", "plan_blocked"}
        if len(plan) == 2:
            return result(content="The plan looks ready.")
        assert any("The last response did not advance Plan" in entry["content"] for entry in messages)
        return result(tool("plan_complete"))

    service = HarnessService(store, provider)
    try:
        run = service.experiments.create(ExperimentConfig(problemId="notion", participantIds=["general-agent"], model=model, mode="experiment"))
        command(service, run.id, "start")
        final = await wait_until(service, run.id, lambda current: current.experiment.phase != "plan")
        assert len(plan) == 3 and len(final.experiment.planningCompletions) == 1
    finally:
        await service.close()


async def test_interrupted_plan_recovery_cannot_publish_completion_on_resume(store, model):
    actor = "qa-engineer"
    svc = HarnessService(store, model)
    try:
        run = svc.experiments.create(ExperimentConfig(problemId="notion", participantIds=["general-agent", actor], mode="experiment"))
        svc.repo.change(run.id, lambda current: setattr(current, "status", "running"))
        runtime = svc.experiments
        call = tool("plan_complete")
        runtime.conversation(run.id, actor, run.generation, "plan",
                             {"role": "assistant", "content": "", "tool_calls": [call]},
                             model_call_id="interrupted-plan-recovery", plan_recovery=True)

        assert not await runtime.restore_pending(run.id, actor, run.generation, "plan")
        assert svc.repo.get(run.id).experiment.planningCompletions == []
        outcome = svc.repo.all(run.id, "conversation", actor)[-1].data["message"]
        assert outcome["tool_call_id"] == call["id"]
        assert json.loads(outcome["content"])["code"] == "CANCELLED"
    finally:
        await svc.close()
