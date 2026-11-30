import shutil
from pathlib import Path
from uuid import uuid4

from httpx import ASGITransport, AsyncClient

from chorus.api import create_app
from chorus.harness.models import ExperimentConfig, FrozenExperiment
from chorus.harness.service import HarnessService


async def test_export_keeps_git_integration_evidence_after_worktrees_disappear(store, model):
    service = HarnessService(store, model)
    app = create_app(call=model)
    app.state.harness = service
    try:
        runtime = service.experiments
        state = runtime.create(ExperimentConfig(
            problemId="linear", participantIds=["frontend-engineer", "backend-engineer", "qa-engineer"],
        ))
        sid = state.id
        repository = state.experiment.repository
        worktrees = {worktree.agentId: Path(worktree.path) for worktree in repository.worktrees}
        main = Path(repository.path)

        def building(current):
            current.status, current.experiment.phase = "running", "build"

        service.repo.change(sid, building)

        def git_action(actor, action, **arguments):
            return runtime.git_action(service.repo.get(sid), actor, action, arguments, str(uuid4()))

        frontend = worktrees["frontend-engineer"]
        (frontend / "frontend" / "published.js").write_text("export const published = true;\n")
        published = git_action("frontend-engineer", "git_commit", message="Publish the frontend increment")["commit"]
        merged_pr = git_action("frontend-engineer", "pr_open", description="Publish frontend", tasks=[])["id"]
        git_action("frontend-engineer", "pr_merge", id=merged_pr)

        backend = worktrees["backend-engineer"]
        (backend / "backend" / "private.js").write_text("export const unpublished = true;\n")
        git_action("backend-engineer", "git_commit", message="Draft backend increment")
        (backend / "backend" / "private.js").write_text("export const unpublished = false;\n")
        unpublished = git_action("backend-engineer", "git_commit", message="Extend backend draft")["commit"]
        open_pr = git_action("backend-engineer", "pr_open", description="Backend draft", tasks=[])["id"]
        git_action("qa-engineer", "pr_review", id=open_pr, text="Backend review remains in progress.")

        (backend / "backend" / "private.js").write_text("Uncommitted edit.\n")
        notes = backend / "backend" / "notes"
        notes.mkdir()
        (notes / "one.txt").touch()
        (notes / "two.txt").touch()
        (Path(repository.metadataPath) / "sync-backend-engineer.json").write_text('{"state":"saved"}')
        (main / "untracked-main.txt").touch()
        shutil.rmtree(worktrees["qa-engineer"])

        runtime.freeze(sid, state.generation)
        assert (backend / "backend" / "private.js").read_text() == "Uncommitted edit.\n"
        assert (Path(repository.metadataPath) / "sync-backend-engineer.json").is_file()
        assert (main / "untracked-main.txt").exists()
        for worktree in (frontend, backend):
            shutil.rmtree(worktree)
        (main / "untracked-main.txt").unlink()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            response = await client.get(f"/api/v2/sessions/{sid}/export")
            assert response.status_code == 200
            exported = response.json()
        frozen = exported["session"]["experiment"]["frozen"]
        assert frozen["mainCommit"] == published
        integration = frozen.pop("repositoryIntegration")
        assert "repositoryIntegration" not in FrozenExperiment.model_validate(frozen).model_dump()
        assert integration["mainChanges"] == {"trackedChangeCount": 0, "untrackedFileCount": 1}
        assert integration["worktrees"] == [
            {"agentId": "frontend-engineer", "branch": "agents/frontend-engineer", "tipCommit": published,
             "aheadOfMainCount": 0, "changes": {"trackedChangeCount": 0, "untrackedFileCount": 0}, "syncPending": False},
            {"agentId": "backend-engineer", "branch": "agents/backend-engineer", "tipCommit": unpublished,
             "aheadOfMainCount": 2, "changes": {"trackedChangeCount": 1, "untrackedFileCount": 2}, "syncPending": True},
            {"agentId": "qa-engineer", "branch": "agents/qa-engineer", "tipCommit": repository.baselineCommit,
             "aheadOfMainCount": 0, "changes": None, "syncPending": False},
        ]
        dispositions = {
            record["data"]["id"]: record["data"]["status"]
            for record in exported["records"]["pr"]
            if record["sequence"] <= frozen["evidenceThrough"] and record["data"]["status"] != "review"
        }
        assert dispositions == {merged_pr: "merged", open_pr: "open"}
    finally:
        await service.close()
