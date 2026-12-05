import asyncio
import json
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest

from chorus.harness.models import WorkspaceAction
from chorus.runtime import controller
from chorus.runtime.service import RuntimeService
from chorus.services.errors import ChorusError


def harness_state(frozen=None, main="a" * 40):
    return SimpleNamespace(experiment=SimpleNamespace(repository=SimpleNamespace(mainCommit=main), frozen=frozen, deepswe=None))


async def test_runtime_uses_frozen_pin_and_preserves_an_existing_scratch_copy():
    snapshot = Mock(return_value=b"archive")
    repo = Mock()
    repo.get.return_value = harness_state(frozen=SimpleNamespace(mainCommit="b" * 40))
    harness = SimpleNamespace(repo=repo, experiments=SimpleNamespace(git=SimpleNamespace(runtime_snapshot=snapshot)))
    runtime = RuntimeService(harness)
    calls = []
    existing = {}

    def controller(request):
        calls.append(request.url.path)
        if request.url.path.endswith("/prepare"):
            assert request.headers["X-Chorus-Revision"] == "b" * 40
            assert request.content == b"archive"
            existing["revision"] = "b" * 40
        if request.url.path.endswith("/run"):
            return httpx.Response(200, json={**existing, "state": "starting"})
        return httpx.Response(200, json=existing)

    runtime.controller = httpx.AsyncClient(base_url="http://localhost", transport=httpx.MockTransport(controller))
    try:
        result = await runtime.action("exp", WorkspaceAction(action="run"))
        assert result.revision == result.availableRevision == "b" * 40
        repo.get.return_value = harness_state(main="c" * 40)
        result = await runtime.action("exp", WorkspaceAction(action="run"))
        assert result.revision == "b" * 40 and result.availableRevision == "c" * 40
        snapshot.assert_called_once_with("exp", "b" * 40)
        assert calls.count("/workspaces/exp/prepare") == 1
    finally:
        await runtime.close()


async def test_source_install_and_sessions_without_repositories_have_no_runtime():
    repo = Mock()
    repo.get.return_value = harness_state()
    runtime = RuntimeService(SimpleNamespace(repo=repo))
    assert not (await runtime.status("experiment")).enabled
    with pytest.raises(ChorusError, match="Docker Compose"):
        await runtime.action("experiment", WorkspaceAction(action="run"))
    repo.get.return_value = SimpleNamespace(experiment=None)
    with pytest.raises(ChorusError, match="no application repository"):
        await runtime.status("benchmark")


@pytest.mark.parametrize(("method", "action"), [
    ("inbox_smoke", "inbox-smoke"),
    ("notion_smoke", "notion-smoke"),
    ("startup_smoke", "startup-smoke"),
    ("typeform_smoke", "typeform-smoke"),
    ("linear_smoke", "linear-smoke"),
    ("webapp_smoke", "webapp-smoke"),
])
async def test_smoke_sends_frozen_archive_to_a_separate_runner(method, action):
    revision = "b" * 40
    snapshot = Mock(return_value=b"frozen archive")
    repo = Mock()
    repo.get.return_value = harness_state(main="c" * 40)
    harness = SimpleNamespace(repo=repo, experiments=SimpleNamespace(git=SimpleNamespace(runtime_snapshot=snapshot)))
    runtime = RuntimeService(harness)
    verdict = {"revision": revision, "status": "passed", "detail": "The check passed."}

    def mock_controller(request):
        assert request.method == "POST"
        assert request.url.path == f"/workspaces/exp/{action}"
        assert request.headers["X-Chorus-Revision"] == revision
        assert request.content == b"frozen archive"
        return httpx.Response(200, json=verdict)

    runtime.controller = httpx.AsyncClient(base_url="http://localhost", transport=httpx.MockTransport(mock_controller))
    try:
        assert await getattr(runtime, method)("exp", revision) == verdict
        snapshot.assert_called_once_with("exp", revision)
    finally:
        await runtime.close()


@pytest.mark.parametrize("backend_stops", [False, True])
async def test_startup_smoke_uses_regular_workspace_and_detects_a_service_exit(monkeypatch, backend_stops):
    monkeypatch.setenv("CHORUS_RUNTIME_GROUP", "chorus-test")
    monkeypatch.setenv("CHORUS_WORKSPACE_IMAGE", "regular-runner")
    monkeypatch.setenv("CHORUS_REGISTRY_VOLUME", "test-registry")
    monkeypatch.setenv("CHORUS_RUNTIME_ORIGINS", "http://127.0.0.1:43189")
    revision = "c" * 40
    events = []

    class Workspace:
        def __init__(self, workspace_revision, port):
            assert workspace_revision == revision
            self.jobs = {}

        async def create(self, archive, image, group, registry):
            assert (archive, image) == (b"exact revision", "regular-runner")
            events.append("create")

        async def start_service(self, role, port):
            events.append((role, port))
            self.jobs[role] = (asyncio.get_running_loop().create_future(), None)
            if role == "frontend" and backend_stops:
                self.jobs["backend"][0].set_result(1)

        async def close(self):
            events.append("close")
            for job, _ in self.jobs.values():
                if not job.done():
                    job.cancel()

    async def unexpected_browser(*args, **kwargs):
        pytest.fail("Startup-only smoke started Chromium")

    async def read():
        return b"exact revision"

    monkeypatch.setattr(controller, "Workspace", Workspace)
    monkeypatch.setattr(controller, "docker", unexpected_browser)
    request = SimpleNamespace(headers={"X-Chorus-Revision": revision}, read=read)
    response = await controller.Controller().smoke(request, "startup-smoke")
    result = json.loads(response.text)
    assert result["revision"] == revision
    assert result["status"] == ("failed" if backend_stops else "passed")
    assert result["detail"].startswith("The backend exited" if backend_stops else "Startup only.")
    assert events == ["create", ("backend", 3001), ("frontend", 3000), "close"]


@pytest.mark.parametrize("scenario", ["build_fail", "console_fail", "pass"])
async def test_webapp_smoke_runs_frontend_build_services_and_headless_check(monkeypatch, scenario):
    monkeypatch.setenv("CHORUS_RUNTIME_GROUP", "chorus-test")
    monkeypatch.setenv("CHORUS_WORKSPACE_IMAGE", "regular-runner")
    monkeypatch.setenv("CHORUS_SMOKE_IMAGE", "smoke-runner")
    monkeypatch.setenv("CHORUS_REGISTRY_VOLUME", "test-registry")
    monkeypatch.setenv("CHORUS_RUNTIME_ORIGINS", "http://127.0.0.1:43189")
    revision = "d" * 40
    events = []

    class Workspace:
        def __init__(self, workspace_revision, port):
            assert workspace_revision == revision
            self.name = "ws-smoke-1"
            self.jobs = {}
            self.logs = {"frontend": "", "backend": ""}

        async def create(self, archive, image, group, registry):
            assert (archive, image) == (b"webapp archive", "smoke-runner")
            events.append("create")

        async def start_service(self, role, port):
            events.append((role, port))
            self.jobs[role] = (asyncio.get_running_loop().create_future(), None)

        async def close(self):
            events.append("close")
            for job, _ in self.jobs.values():
                if not job.done():
                    job.cancel()

    async def fake_docker(*args, **kwargs):
        if "build" in args:
            events.append("build")
            if scenario == "build_fail":
                return 1, b"", b"vite build error: Unexpected token in src/App.tsx"
            return 0, b"built in 600ms", b""
        if "/opt/chorus/webapp-smoke.mjs" in args:
            events.append("browser")
            if scenario == "console_fail":
                return 0, json.dumps({"status": "failed", "detail": "console.error: ReferenceError: boom"}).encode(), b""
            return 0, json.dumps({"status": "passed", "detail": "All clear."}).encode(), b""
        raise AssertionError(f"Unexpected docker call: {args}")

    async def read():
        return b"webapp archive"

    monkeypatch.setattr(controller, "Workspace", Workspace)
    monkeypatch.setattr(controller, "docker", fake_docker)
    request = SimpleNamespace(headers={"X-Chorus-Revision": revision}, read=read)
    response = await controller.Controller().smoke(request, "webapp-smoke")
    result = json.loads(response.text)
    assert result["revision"] == revision
    if scenario == "build_fail":
        assert result["status"] == "failed"
        assert "Frontend build failed" in result["detail"] and "Unexpected token" in result["detail"]
        assert events == ["create", "build", "close"]
    elif scenario == "console_fail":
        assert result["status"] == "failed"
        assert "ReferenceError: boom" in result["detail"]
        assert events == ["create", "build", ("backend", 3001), ("frontend", 3000), "browser", "close"]
    else:
        assert result["status"] == "passed"
        assert events == ["create", "build", ("backend", 3001), ("frontend", 3000), "browser", "close"]


def test_runner_reuses_cached_council_starter_deps_and_falls_back_on_lock_change(tmp_path, monkeypatch):
    from chorus.runtime import runner

    cache_root = tmp_path / "cache"
    cached_fe = cache_root / "frontend"
    (cached_fe / "node_modules" / "vite").mkdir(parents=True)
    (cached_fe / "package-lock.json").write_text('{"lockfileVersion": 3, "name": "fe"}\n')

    ws_fe = tmp_path / "workspace" / "frontend"
    ws_fe.mkdir(parents=True)
    (ws_fe / "package-lock.json").write_text('{"lockfileVersion": 3, "name": "fe"}\n')

    monkeypatch.setattr(runner, "STARTER_DEPS", cache_root)
    npm_calls = []
    monkeypatch.setattr(runner.subprocess, "run", lambda cmd, **kw: npm_calls.append(cmd))

    # Matching lockfile -> shallow-symlinks cached node_modules without invoking npm ci
    runner.ensure_dependencies("frontend", ws_fe, {"devDependencies": {"vite": "^6.0.0"}}, {})
    assert (ws_fe / "node_modules").is_dir() and not (ws_fe / "node_modules").is_symlink()
    assert (ws_fe / "node_modules" / "vite").is_symlink()
    assert npm_calls == []

    # Modified lockfile -> falls back to npm ci
    ws_fe_mod = tmp_path / "workspace2" / "frontend"
    ws_fe_mod.mkdir(parents=True)
    (ws_fe_mod / "package-lock.json").write_text('{"lockfileVersion": 3, "name": "fe-modified"}\n')
    runner.ensure_dependencies("frontend", ws_fe_mod, {"devDependencies": {"vite": "^6.0.0"}}, {})
    assert npm_calls == [["npm", "ci"]]
