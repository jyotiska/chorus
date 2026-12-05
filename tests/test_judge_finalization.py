"""Repository judge validation and its reserved correction call."""
import json
from types import SimpleNamespace

import pytest

from chorus.harness import acceptance, app_coordination
from chorus.harness.experiment import APPLICATION_JUDGE_PROMPT_VERSION, JUDGE_CALL_LIMIT, JUDGE_CITATION_VERSION, event
from chorus.harness.models import ExperimentConfig
from chorus.harness.service import HarnessService
from tests.test_experiment import command, prior_tools, result, tool, wait_until


ACTOR = "general-agent"
MODEL = "gpt-6-luna"
PRIVATE_DRAFT = "PRIVATE-JUDGE-DRAFT"


def report(runnability="not_assessable"):
    criterion = {"score": "not_assessable", "explanation": "No observation.", "evidenceIds": []}
    return json.dumps({
        "summary": PRIVATE_DRAFT,
        "application": [dict(criterion, score=runnability)] + [criterion] * 4,
        "agents": [{"agentId": ACTOR, "criteria": [criterion] * 5}],
        "collaboration": [criterion] * 5,
        "missingWork": [],
    })


@pytest.mark.parametrize("correction_valid", [True, False])
async def test_luna_uses_final_reserved_call_for_non_citation_validation(store, correction_valid):
    calls = []

    async def provider(model, messages, **options):
        assert model == MODEL and options["phase"] == "judge"
        calls.append(options)
        if len(calls) <= JUDGE_CALL_LIMIT - 2:
            assert options["tools"]
            return result(tool("evidence_read", kind="commit", after=0, limit=1))
        assert "tools" not in options
        assert prior_tools(messages)[-1]["records"] == []
        if len(calls) == JUDGE_CALL_LIMIT - 1:
            return result(content=report(runnability=4))
        assert 'Set application[0].score to the literal "not_assessable"' in messages[-1]["content"]
        assert any(message == {"role": "assistant", "content": report(runnability=4)} for message in messages)
        return result(content=report() if correction_valid else PRIVATE_DRAFT)

    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id=MODEL, provider="openai")])
    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create(ExperimentConfig(problemId="todoist", participantIds=[ACTOR], model=MODEL, mode="experiment"))
        def legacy_judge(state):
            state.status = "running"
            state.engineVersion = state.engineVersion.replace(JUDGE_CITATION_VERSION, "")
            state.promptVersion = state.promptVersion.replace(JUDGE_CITATION_VERSION, "")

        svc.repo.change(run.id, legacy_judge)
        svc.experiments.freeze(run.id, run.generation)
        await svc.experiments.judge(run.id, run.generation)

        final = svc.repo.get(run.id)
        records = svc.repo.all(run.id, "call", "judge")
        assert len(calls) == len(records) == JUDGE_CALL_LIMIT
        assert all(call.data["promptVersion"].endswith("+" + APPLICATION_JUDGE_PROMPT_VERSION) for call in records)
        if correction_valid:
            assert final.status == "completed"
            assert final.experiment.report.application[0].score == "not_assessable"
        else:
            assert final.status == "judge_failed"
            failure = svc.repo.all(run.id, "assessment", "judge")[-1].data
            assert failure == {
                "attempt": 1, "status": "failed", "code": "JUDGE_CALL_BUDGET",
                "stage": "report_repair", "validationIssue": "invalid_json",
                "initialValidationIssue": "unobserved_runnability", "evidenceCalls": JUDGE_CALL_LIMIT - 2,
                "budgetExhausted": True, "draftCallId": records[-2].id, "rejectedCallId": records[-1].id,
            }
            assert PRIVATE_DRAFT not in json.dumps(failure) + final.error
            draft = svc.repo.record(run.id, records[-2].data["outputRecordId"])
            assert draft.data["message"]["content"] == report(runnability=4)
    finally:
        await svc.close()


async def test_application_judge_keeps_planning_evidence_after_long_inspection_and_on_retry(store):
    actors = ["general-agent", "frontend-engineer", "backend-engineer", "technical-architect", "designer", "qa-engineer"]
    board = event("board", actors[0], {"text": "Original planning message", "mentionedAgentIds": [actors[1]]})
    response = event("board", actors[1], {"text": "Original acknowledgement", "mentionedAgentIds": [actors[0]]})
    spec = event("change", actors[1], {"markdown": "Original plan", "section": "product"})
    plan = [event("plan_completion", actor, {"specRevision": 1}) for actor in actors]
    ledger = []
    for actor in actors:
        for phase in ("plan", "plan", "build"):
            call = event("call", actor, {"phase": phase, "outcome": "success"})
            ledger.extend([call, event("tool", actor, {"modelCallId": call.id, "result": {"message": "PRIVATE-TOOL"}})])
    long_detail = " ".join(str(number) for number in range(250))
    long_trail = [event("activity", actors[0], {"status": "progress", "text": long_detail}) for _ in range(180)]
    private = event("summary", actors[0], {"decision": "PRIVATE-REFLECTION"})
    calls = []

    async def provider(model, messages, **options):
        inventory = json.loads(messages[1]["content"])["frozenEvidenceInventory"]
        calls.append(inventory)
        assert model == MODEL and options["phase"] == "judge"
        assert "PRIVATE-REFLECTION" not in messages[1]["content"] and "PRIVATE-TOOL" not in messages[1]["content"]
        if len(calls) == 1:
            return result(*(tool("evidence_read", kind=kind, after=0, limit=8) for kind in ("board", "change", "plan_completion")))
        if len(calls) <= JUDGE_CALL_LIMIT - 2:
            after = 0 if len(calls) == 2 else prior_tools(messages)[-1]["cursor"]
            return result(tool("evidence_read", kind="activity", after=after, limit=8))
        if len(calls) <= JUDGE_CALL_LIMIT:
            assert "tools" not in options
            # Planning pages fell out of the rolling history, but the
            # fixed inventory still carries their short citation IDs.
            assert all("Original planning message" not in message["content"] for message in messages)
            assert prior_tools(messages)[-1]["records"][0]["kind"] == "activity"
            return result(content="Invalid synthetic draft")
        worker = inventory["workers"][actors[1]]
        assert inventory["totals"]["boardPosts"] == 2
        criterion = {"score": "not_assessable", "explanation": "No runtime observed.", "evidenceIds": []}
        planning = {"score": 3, "explanation": "Edited the plan and replied to a peer.",
                    "evidenceIds": [worker["planSpecEdit"], worker["planBoardPost"], worker["planCompletion"]]}
        return result(content=json.dumps({
            "summary": "The team planned and attempted Build. There were no commits or merges.",
            "application": [criterion] * 5,
            "agents": [{"agentId": actor, "criteria": [planning if actor == actors[1] else criterion] + [criterion] * 4}
                       for actor in actors],
            "collaboration": [criterion] * 5,
            "missingWork": ["Application implementation"],
        }))

    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id=MODEL, provider="openai")])
    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create(ExperimentConfig(problemId="linear", participantIds=actors, model=MODEL, mode="experiment"))

        def failed_build(state):
            state.status = "running"
            state.experiment.phase = "build"
            state.engineVersion = acceptance.without_version(state.engineVersion).removesuffix(app_coordination.VERSION)
            state.promptVersion = acceptance.without_version(state.promptVersion).removesuffix(app_coordination.VERSION)
            state.engineVersion = state.engineVersion.replace(JUDGE_CITATION_VERSION, "")
            state.promptVersion = state.promptVersion.replace(JUDGE_CITATION_VERSION, "")
            for worker in state.workers:
                worker.state = "failed"

        svc.repo.change(run.id, failed_build, records=[board, response, spec, *plan, *ledger, *long_trail, private])
        svc.experiments.freeze(run.id, run.generation)
        frozen = svc.repo.get(run.id).experiment.frozen
        await svc.experiments.judge(run.id, run.generation)
        assert svc.repo.get(run.id).status == "judge_failed"
        assert len(calls) == JUDGE_CALL_LIMIT
        assert calls[0]["totals"] == {
            "planCompletions": 6, "boardPosts": 2, "specEdits": 1, "commitRecords": 0, "mergedPrRecords": 0, "prReviewRecords": 0,
        }
        assert all(worker["planCalls"] == worker["planToolRecords"] == 2 for worker in calls[0]["workers"].values())
        assert all(worker["buildCalls"] == worker["buildToolRecords"] == 1 for worker in calls[0]["workers"].values())
        assert calls[0]["directedBoardExamples"][-1] == {"id": f"board:{response.sequence}", "author": actors[1], "mentions": [actors[0]]}
        assert len(json.dumps(calls[0])) < 3000

        svc.repo.append(run.id, "board", actors[0], 0, {"text": "Unfrozen board entry"})
        svc.repo.append(run.id, "call", actors[0], 0, {"phase": "build", "outcome": "success"})
        command(svc, run.id, "retry_judge")
        final = await wait_until(svc, run.id, lambda state: state.status != "reviewing")
        assert final.status == "completed", final.error
        assert final.experiment.frozen == frozen
        assert final.experiment.report.agents[1].criteria[0].evidenceIds == [spec.id, response.id, plan[1].id]
        assert calls == [calls[0]] * (JUDGE_CALL_LIMIT + 1)
    finally:
        await svc.close()


async def test_custom_judge_stops_repeat_inspection_and_rewrites_invalid_citations(store):
    commit = event("commit", ACTOR, {"subject": "Save operator guide"})
    private = event("summary", ACTOR, {"decision": "PRIVATE-REFLECTION"})
    calls = []

    async def provider(model, messages, **options):
        inventory = json.loads(messages[2]["content"])["frozenEvidenceInventory"]
        assert inventory["workers"][ACTOR]["commit"] == f"commit:{commit.sequence}"
        assert "PRIVATE-REFLECTION" not in messages[2]["content"]
        calls.append(options)
        if len(calls) <= 3:
            assert options["tools"]
            return result(tool("evidence_read", kind="commit", after=0, limit=10))
        if len(calls) != 5:
            assert [item["function"]["name"] for item in options["tools"]] == ["submit_judge_report"]
        else:
            assert "tools" not in options
        draft = json.loads(report())
        draft["agents"][0]["criteria"][1] = {
            "score": 3, "explanation": "Committed a guide.", "evidenceIds": [
                inventory["workers"][ACTOR]["commit"] if len(calls) == 6 else "commit:invented",
            ],
        }
        if len(calls) == 5:
            assert "JSON array" in messages[-1]["content"]
            return result(content='["commit:still-invalid"]')
        if len(calls) == 6:
            assert "complete corrected JSON report" in messages[-1]["content"]
            return result(tool("submit_judge_report", **draft))
        return result(content=json.dumps(draft))

    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id=MODEL, provider="openai")])
    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create(ExperimentConfig(
            problemId="other", customStatement="Write an operator guide.", participantIds=[ACTOR], model=MODEL, mode="experiment",
        ))
        svc.repo.change(run.id, lambda state: setattr(state, "status", "running"), records=[commit, private])
        svc.experiments.freeze(run.id, run.generation)
        await svc.experiments.judge(run.id, run.generation)
        final = svc.repo.get(run.id)
        assert len(calls) == 6
        assert final.status == "completed", final.error
        assert final.experiment.report.agents[0].criteria[1].evidenceIds == [commit.id]
    finally:
        await svc.close()


async def test_ready_judge_report_marks_scores_with_only_invalid_citations_unassessable(store):
    commit = event("commit", ACTOR, {"subject": "Update a guide"})
    calls = []

    def draft(alias, bad_ref):
        payload = json.loads(report())
        supported = {"score": 3, "explanation": "Saved the guide.", "evidenceIds": [alias, bad_ref]}
        unsupported = {"score": 4, "explanation": "Unsupported claim.", "evidenceIds": [bad_ref]}
        payload["application"][1] = unsupported
        payload["agents"][0]["criteria"][1] = supported
        payload["agents"][0]["criteria"][2] = unsupported
        return json.dumps(payload)

    async def provider(model, messages, **options):
        anchor = json.loads(messages[2]["content"])["frozenEvidenceInventory"]["workers"][ACTOR]["commit"]
        calls.append(options)
        if len(calls) == 1:
            return result(content=draft(anchor, "commit:invented"))
        if len(calls) == 2:
            return result(content='["commit:still-invalid"]')
        return result(content=draft(anchor, "commit:unresolved"))

    provider.catalog = SimpleNamespace(models=[SimpleNamespace(id=MODEL, provider="openai")])
    svc = HarnessService(store, provider)
    try:
        run = svc.experiments.create(ExperimentConfig(
            problemId="other", customStatement="Write a guide.", participantIds=[ACTOR], model=MODEL, mode="experiment",
        ))
        svc.repo.change(run.id, lambda state: setattr(state, "status", "running"), records=[commit])
        svc.experiments.freeze(run.id, run.generation)
        await svc.experiments.judge(run.id, run.generation)
        final = svc.repo.get(run.id)
        assert len(calls) == 3 and final.status == "completed", final.error
        reviewed = final.experiment.report
        assert reviewed.application[1].score == "not_assessable"
        assert reviewed.agents[0].criteria[1].score == 3
        assert reviewed.agents[0].criteria[1].evidenceIds == [commit.id]
        assert reviewed.agents[0].criteria[2].score == "not_assessable"
        recovery = final.experiment.judgeEvidenceRepair.model_dump()
        assert recovery == {"removedCitations": 3, "unassessedScores": 2}
        assert svc.repo.all(run.id, "assessment", "judge")[-1].data["evidenceRepair"] == recovery
    finally:
        await svc.close()
