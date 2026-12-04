"""Regressions for DeepSWE v15 Tier 1 context, provider, recovery, and tool ergonomics."""
import asyncio
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path

import httpx
import pytest

from chorus.harness import deepswe
from chorus.harness.experiment import event
from chorus.harness.experiment_tools import tool_schema, workspace_action
from chorus.harness.models import DeepSWECondition, DeepSWEResult
from chorus.harness.service import HarnessService
from chorus.llm.jarvislabs import JarvisLabsTransport
from chorus.llm.model_ids import DEEPSEEK_FLASH, GLM_FLASH
from chorus.llm.openai import OpenAITransport
from chorus.llm.providers import ProviderRouter
from chorus.harness.catalog import load_catalog
from tests.test_deepswe import profile, study_manifest  # noqa: F401
from tests.test_experiment import command, prior_tools, result, tool, wait_until


def test_tier1_workspace_tools_support_line_ranges_regex_crlf_and_lean_solo_schema(tmp_path):
    root = tmp_path / "worktree"
    for dialect in ("pg", "mysql", "sqlite"):
        folder = root / dialect
        folder.mkdir(parents=True)
        (folder / "select.ts").write_text("\n".join(f"export const WINDOW_{i} = '{dialect}';" for i in range(12)) + "\n")
    crlf = root / "pg" / "crlf.ts"
    crlf.write_bytes(b"line 1\r\nexport const target = 1;\r\nline 3\r\n")

    def run(name, **args):
        return workspace_action(root, name, args, write=True, repository_task=True, targeted_workspace=True, tier1=True)

    hits = run("workspace_search", path=".", query=r"window_\d+", mode="regex", caseSensitive=False)
    dialects_seen = {item["path"].split("/")[0] for item in hits["matches"]}
    assert dialects_seen == {"pg", "mysql", "sqlite"}
    assert len([m for m in hits["matches"] if m["path"] == "pg/select.ts"]) == 8

    sliced = run("workspace_read", path="pg/select.ts", startLine=3, endLine=5, offset=0)
    assert sliced["startLine"] == 3 and sliced["endLine"] == 5 and sliced["totalLines"] == 12
    assert sliced["content"].splitlines() == [
        "export const WINDOW_2 = 'pg';",
        "export const WINDOW_3 = 'pg';",
        "export const WINDOW_4 = 'pg';",
    ]

    edited_1 = run("workspace_edit", path="pg/select.ts", revision="", oldText="WINDOW_2 = 'pg'", newText="WINDOW_2 = 'updated'")
    edited_2 = run("workspace_edit", path="pg/select.ts", revision="stale-revision", oldText="WINDOW_3 = 'pg'", newText="WINDOW_3 = 'updated'")
    assert edited_1["changed"] and edited_2["changed"]

    crlf_edit = run("workspace_edit", path="pg/crlf.ts", revision="", oldText="export const target = 1;\nline 3", newText="export const target = 2;\nline 3")
    assert crlf_edit["changed"] and b"\r\nexport const target = 2;\r\n" in crlf.read_bytes()

    solo_build = set(tool_schema("build", repository_task=True, safe_publication=True, targeted_workspace=True, tier1=True, solo_repository=True))
    assert {"workspace_read", "workspace_edit", "workspace_search", "git_diff", "git_commit", "pr_open", "pr_merge", "agent_finish"} <= solo_build
    assert not ({"board_read", "board_write", "reflection_write", "spec_history_read", "pr_review"} & solo_build)


async def test_tier1_jarvislabs_retains_large_reads_and_uses_append_only_prefix(store, profile, monkeypatch):
    monkeypatch.setenv("JARVISLABS_API_KEY", "jarvis-tier1-test")
    worktree_src = profile.repository / "large.ts"
    worktree_src.write_text("\n".join(f"export const symbol_{i} = {i};" for i in range(450)) + "\n")
    from tests.test_deepswe import commit_all
    from chorus.harness.experiment_git import _git
    base = commit_all(profile.repository)
    tree = _git(profile.repository, "rev-parse", "HEAD^{tree}").stdout.strip()
    profile = deepswe.Profile(
        profile.task.model_copy(update={"baseCommit": base, "baseTree": tree}),
        profile.statement, profile.dataset, profile.repository, profile.pier, profile.manifest,
    )

    payloads = []
    step = 0

    async def handler(request):
        nonlocal step
        step += 1
        body = json.loads(request.content)
        payloads.append(body)
        if step == 1:
            return httpx.Response(200, json={
                "choices": [{"finish_reason": "tool_calls", "message": {"role": "assistant", "content": None, "tool_calls": [tool("plan_complete")]}}],
                "usage": {"prompt_tokens": 300, "completion_tokens": 12},
            })
        if step in {2, 3}:
            # Deliberately omit optional startLine/endLine/offset as JarvisLabs models often do.
            call = {"id": f"read-{step}", "type": "function", "function": {"name": "workspace_read", "arguments": json.dumps({"path": "large.ts"})}}
            return httpx.Response(200, json={
                "choices": [{"finish_reason": "tool_calls", "message": {"role": "assistant", "content": None, "tool_calls": [call]}}],
                "usage": {"prompt_tokens": 2500 * step, "completion_tokens": 20},
            })
        if step == 4:
            # Verify both 12 KB reads stayed in messages and prefix [0..5] is immutable!
            tool_msgs = [m for m in body["messages"] if m["role"] == "tool"]
            assert len(tool_msgs) == 2
            assert "symbol_449" in tool_msgs[0]["content"]
            assert body["messages"][-1]["role"] == "user"
            return httpx.Response(200, json={
                "choices": [{"finish_reason": "tool_calls", "message": {"role": "assistant", "content": None, "tool_calls": [
                    {"id": "fin", "type": "function", "function": {"name": "agent_finish", "arguments": json.dumps({"reason": "Inspected."})}},
                ]}}],
                "usage": {"prompt_tokens": 9000, "completion_tokens": 20},
            })
        pytest.fail("Unexpected step")

    async def grade(self, patch, tree_id):
        return DeepSWEResult(reward=0)

    monkeypatch.setattr(deepswe.Profile, "load", lambda: profile)
    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    router = ProviderRouter(load_catalog(), jarvislabs=JarvisLabsTransport(transport=httpx.MockTransport(handler)))
    svc = HarnessService(store, router)
    try:
        condition = DeepSWECondition.model_validate({
            "name": "GLM Tier1", "model": GLM_FLASH, "reasoningEffort": "high",
            "callLimit": 20, "solvingSeconds": 300, "slots": [{"guidance": "neutral"}],
        })
        run = svc.experiments.create_deepswe(profile, condition)
        assert run.engineVersion == "deepswe-v15"
        command(svc, run.id, "start")
        final = await wait_until(svc, run.id, lambda s: s.status in {"completed", "paused"})
        assert final.status == "completed", (final.error, final.workers, [r.data for r in svc.repo.all(run.id, "call")])
        assert payloads[1]["parallel_tool_calls"] is True
        assert payloads[1]["chat_template_kwargs"] == {"reasoning_effort": "high"}
        # Prefix immutability across Build calls 2 -> 3 -> 4:
        assert payloads[2]["messages"][:4] == payloads[3]["messages"][:4]
    finally:
        await svc.close()


async def test_tier1_premature_partial_finish_gate_and_git_diff_and_short_restore(store, profile, monkeypatch):
    calls = 0

    async def provider(model, messages, **options):
        nonlocal calls
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        calls += 1
        history = prior_tools(messages)
        if calls == 1:
            return result(
                tool("workspace_edit", path="src.ts", revision="", oldText="answer = 0", newText="answer = 41"),
                tool("git_diff", path="", offset=0),
                tool("git_commit", message="Partial work"),
                tool("pr_open", description="Partial PR", tasks=[]),
            )
        if calls == 2:
            assert "+export const answer = 41;" in history[1]["content"]
            return result(tool("pr_merge", id=history[-1]["id"]))
        if calls == 3:
            return result(tool("agent_finish", reason="Partial.", remaining=[{"task": "Handle edge case", "reason": "Not implemented"}]))
        if calls == 4:
            assert history[-1]["code"] == "COMPLETE_REMAINING_WORK"
            # Also exercise short-SHA / 'main' workspace_restore and final fix:
            return result(
                tool("workspace_restore", path="src.ts", revision="main"),
                tool("workspace_edit", path="src.ts", revision="", oldText="answer = 41", newText="answer = 42"),
                tool("git_commit", message="Complete work"),
                tool("pr_open", description="Complete PR", tasks=[]),
            )
        if calls == 5:
            return result(tool("pr_merge", id=history[-1]["id"]), tool("agent_finish", reason="Complete.", remaining=[]))
        pytest.fail("Unexpected call")

    async def grade(self, patch, tree):
        return DeepSWEResult(reward=int(b"answer = 42" in patch))

    monkeypatch.setattr(deepswe.Profile, "load", lambda: profile)
    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    svc = HarnessService(store, provider)
    try:
        condition = DeepSWECondition.model_validate({
            "name": "Solo Complete", "model": "gpt-6-luna", "callLimit": 30, "solvingSeconds": 600,
            "slots": [{"guidance": "neutral"}],
        })
        run = svc.experiments.create_deepswe(profile, condition)
        command(svc, run.id, "start")
        final = await wait_until(svc, run.id, lambda s: s.status == "completed", timeout=20)
        assert final.experiment.deepswe.result.reward == 1
        assert calls == 5
    finally:
        await svc.close()


async def test_tier1_transient_retries_auto_sync_pr_and_board_delivery_on_rejection(store, profile, monkeypatch):
    monkeypatch.setenv("CHORUS_API_KEY", "chorus-tier1-secret")
    monkeypatch.setenv("JARVISLABS_API_KEY", "jarvis-tier1-secret")

    openai_attempts = 0

    async def openai_handler(request):
        nonlocal openai_attempts
        openai_attempts += 1
        body = json.loads(request.content)
        assert body["reasoning"] == {"effort": "xhigh"}
        assert body["max_output_tokens"] == 400 + 32768
        if openai_attempts == 1:
            return httpx.Response(503, json={"error": {"code": "server_error"}})
        return httpx.Response(200, json={
            "status": "completed",
            "output": [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Recovered."}]}],
            "usage": {"input_tokens": 15, "output_tokens": 5},
        })

    transport = OpenAITransport(transport=httpx.MockTransport(openai_handler))
    res = await transport("gpt-6-luna", [{"role": "user", "content": "Hi"}], output=400, reasoning_effort="max", max_retries=1)
    assert res["message"]["content"] == "Recovered." and openai_attempts == 2

    deepseek_payloads = []

    async def jarvis_handler(request):
        deepseek_payloads.append(json.loads(request.content))
        return httpx.Response(200, json={
            "choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": "Thoughtful."}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5},
        })

    jarvis = JarvisLabsTransport(transport=httpx.MockTransport(jarvis_handler))
    await jarvis(DEEPSEEK_FLASH, [{"role": "user", "content": "Hi"}], output=200, reasoning_effort="high")
    assert deepseek_payloads[0]["chat_template_kwargs"] == {"reasoning_effort": "high", "thinking": True}
    assert deepseek_payloads[0]["max_completion_tokens"] == 200 + 24576

    # Verify boardDeliveredThrough does NOT advance when provider fails, and auto_sync merges stale-target PRs cleanly:
    fail_once = True

    async def team_provider(model, messages, **options):
        nonlocal fail_once
        actor = "worker-1" if "Your identifier is worker-1." in messages[0]["content"] else "worker-2"
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        history = prior_tools(messages)
        if actor == "worker-1":
            if fail_once:
                fail_once = False
                from chorus.services.errors import ChorusError
                raise ChorusError("MODEL_UNAVAILABLE", "Transient upstream error.")
            if not history:
                return result(tool("workspace_write", path="a.ts", content="export const a = 1;\n"),
                              tool("git_commit", message="Add a"), tool("pr_open", description="PR A", tasks=[]))
            if history[-1].get("status") == "open":
                return result(tool("pr_merge", id=history[-1]["id"]))
            return result(tool("agent_finish", reason="Done A", remaining=[]))
        if not history:
            return result(tool("workspace_write", path="b.ts", content="export const b = 2;\n"),
                          tool("git_commit", message="Add b"), tool("pr_open", description="PR B", tasks=[]))
        if history[-1].get("status") == "open":
            await wait_until(svc, run.id, lambda s: s.experiment.repository.mainCommit != profile.task.baseCommit, timeout=20)
            # Worker-1 already advanced main, so Worker-2's PR targetCommit is stale — Tier 1 auto_sync merges cleanly!
            return result(tool("pr_merge", id=history[-1]["id"]))
        return result(tool("agent_finish", reason="Done B", remaining=[]))

    async def grade(self, patch, tree):
        return DeepSWEResult(reward=int(b"export const a = 1;" in patch and b"export const b = 2;" in patch))

    monkeypatch.setattr(deepswe.Profile, "load", lambda: profile)
    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    svc = HarnessService(store, team_provider)
    try:
        condition = DeepSWECondition.model_validate({
            "name": "AutoSync", "model": "gpt-6-luna", "callLimit": 30, "solvingSeconds": 300,
            "slots": [{"guidance": "neutral"}, {"guidance": "neutral"}],
        })
        run = svc.experiments.create_deepswe(profile, condition)
        post = event("board", "worker-2", {"text": "@worker-1 Check non-overlapping files.", "mentionedAgentIds": ["worker-1"]})
        svc.repo.change(run.id, lambda s: setattr(s, "boardCount", 1), records=[post])
        svc.repo.change(run.id, lambda s: (
            setattr(s, "status", "running"),
            setattr(s.experiment, "phase", "build"),
            setattr(s.experiment.deepswe, "deadlineAt", (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()),
        ))
        state = svc.repo.get(run.id)
        await svc.experiments.worker(run.id, "worker-1", state.generation, "build")
        after_fail = svc.repo.get(run.id)
        assert after_fail.workers[0].state == "failed"
        assert after_fail.workers[0].boardDeliveredThrough == 0

        # Resume and complete both workers with clean auto-sync PR merge:
        svc.repo.change(run.id, lambda s: (
            setattr(s, "status", "paused"),
            setattr(s.experiment, "phase", "plan"),
            [setattr(w, "state", "paused") for w in s.workers],
        ))
        command(svc, run.id, "resume")
        final = await wait_until(svc, run.id, lambda s: s.status == "completed", timeout=20)
        assert final.experiment.deepswe.result.reward == 1
        assert final.workers[0].boardDeliveredThrough == post.sequence
    finally:
        await svc.close()


async def test_tier1_deepseek_effort_mapping_and_deadline_publication_cue(store, profile, monkeypatch):
    assert JarvisLabsTransport.effective_effort(DEEPSEEK_FLASH, "medium") == "low"
    assert JarvisLabsTransport.effective_effort(DEEPSEEK_FLASH, "xhigh") == "max"
    assert JarvisLabsTransport.effective_effort("glm-5.3-flash", "medium") == "medium"
    transport = JarvisLabsTransport()
    opts = transport.request_options(DEEPSEEK_FLASH, "build", True, reasoning_effort="medium")
    assert opts == {"chat_template_kwargs": {"reasoning_effort": "low", "thinking": True}}

    seen_warnings: list[str] = []
    seen_empty_cues: list[str] = []
    step = 0

    async def scripted(model, messages, **options):
        nonlocal step
        if options["phase"] == "plan":
            return result(tool("plan_complete"))
        texts = "\n".join(m.get("content", "") for m in messages if m.get("role") == "user")
        step += 1
        if step == 1:
            return result()  # empty output -> triggers empty_output_cue on next turn
        if "emitted no tool call or text" in texts:
            seen_empty_cues.append(texts)
        history = prior_tools(messages)
        if not history:
            return result(tool("workspace_write", path="feature.ts", content="export const value = 9;\n"))
        if "DEADLINE WARNING" in texts:
            seen_warnings.append(texts)
        if not any("commit" in item for item in history):
            return result(tool("git_commit", message="Implement feature"),
                          tool("pr_open", description="Publish before deadline", tasks=[]))
        if history[-1].get("status") == "open":
            return result(tool("pr_merge", id=history[-1]["id"]))
        return result(tool("agent_finish", reason="Merged before deadline", remaining=[]))

    async def grade(self, patch, tree):
        return DeepSWEResult(reward=int(b"export const value = 9;" in patch))

    monkeypatch.setattr(deepswe.Profile, "load", lambda: profile)
    monkeypatch.setattr(deepswe.Profile, "grade", grade)
    svc = HarnessService(store, scripted)
    try:
        condition = DeepSWECondition.model_validate({
            "name": "DeadlineCue", "model": DEEPSEEK_FLASH, "callLimit": 20, "solvingSeconds": 120,
            "reasoningEffort": "medium", "slots": [{"guidance": "neutral"}],
        })
        run = svc.experiments.create_deepswe(profile, condition)
        command(svc, run.id, "start")
        final = await wait_until(svc, run.id, lambda s: s.status == "completed", timeout=20)
        assert final.experiment.deepswe.result.reward == 1
        assert len(seen_warnings) >= 1
        assert len(seen_empty_cues) >= 1
    finally:
        await svc.close()
