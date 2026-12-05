from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from chorus.harness import acceptance
from chorus.harness.models import AcceptanceCheck, ExperimentConfig, HarnessCommand
from chorus.harness.service import HarnessService


@pytest.mark.parametrize(("preset", "check", "callback", "version"), [
    ("notion", acceptance.NOTION, "notion_smoke", acceptance.VERSION),
    ("linear", acceptance.LINEAR, "linear_smoke", acceptance.LINEAR_VERSION),
    ("typeform", acceptance.TYPEFORM, "typeform_smoke", acceptance.TYPEFORM_VERSION),
])
async def test_new_app_acceptance_uses_frozen_revision(store, model, preset, check, callback, version):
    service = HarnessService(store, model)
    try:
        engine = service.experiments
        state = engine.create(ExperimentConfig(problemId=preset, participantIds=["frontend-engineer", "backend-engineer"], mode="experiment"))
        assert state.engineVersion.endswith(version)
        assert state.promptVersion.endswith(version)
        sid = state.id
        service.repo.change(sid, lambda current: setattr(current, "status", "running"))
        engine.freeze(sid, state.generation)
        revision = service.repo.get(sid).experiment.frozen.mainCommit
        smoke = AsyncMock(return_value={"revision": revision, "status": "passed", "detail": "The check passed."})
        setattr(engine, callback, smoke)

        await engine.check_acceptance(sid, state.generation)
        recorded = service.repo.get(sid).experiment.frozen.acceptanceCheck
        assert (recorded.id, recorded.revision, recorded.status) == (check, revision, "passed")
        smoke.assert_awaited_once_with(sid, revision)
    finally:
        await service.close()


async def test_archived_typeform_startup_verdict_survives_judge_retry(store, model, monkeypatch):
    service = HarnessService(store, model)
    try:
        engine = service.experiments
        state = engine.create(ExperimentConfig(
            problemId="typeform", participantIds=["frontend-engineer", "backend-engineer"], mode="experiment",
        ))
        sid = state.id

        def start_legacy(current):
            current.status = "running"
            current.engineVersion = acceptance.without_version(current.engineVersion) + acceptance.VERSION
            current.promptVersion = acceptance.without_version(current.promptVersion) + acceptance.VERSION

        service.repo.change(sid, start_legacy)
        engine.freeze(sid, state.generation)
        assert acceptance.check_id(state.problem, acceptance.VERSION) == acceptance.STARTUP

        def archive(current):
            current.status = "judge_failed"
            frozen = current.experiment.frozen
            frozen.acceptanceCheck = AcceptanceCheck(
                id=acceptance.STARTUP, revision=frozen.mainCommit, status="passed", detail="Startup only.",
            )

        saved = service.repo.change(sid, archive)
        startup, workflow, judge = AsyncMock(), AsyncMock(), AsyncMock()
        monkeypatch.setattr(engine, "startup_smoke", startup)
        monkeypatch.setattr(engine, "typeform_smoke", workflow)
        monkeypatch.setattr(engine, "judge", judge)
        retry = service.command(sid, HarnessCommand(
            action="retry_judge", commandId=str(uuid4()), expectedRevision=saved.revision,
        ))
        await engine.tasks[sid]

        startup.assert_not_awaited()
        workflow.assert_not_awaited()
        judge.assert_awaited_once_with(sid, retry.generation)
        assert service.repo.get(sid).experiment.frozen.acceptanceCheck == saved.experiment.frozen.acceptanceCheck
    finally:
        await service.close()
