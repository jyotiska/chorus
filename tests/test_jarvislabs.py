import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from chorus.api import create_app
from chorus.harness.accounting import Meter, call_data, record_usage
from chorus.llm.jarvislabs import GLM_REASONING_ALLOWANCE, JarvisLabsTransport
from chorus.llm.model_ids import DEEPSEEK_FLASH, GLM_FLASH, LEGACY_DEEPSEEK_FLASH, LEGACY_GLM_FLASH
from chorus.llm.providers import ProviderRouter
from chorus.llm.transport import OllamaTransport
from chorus.services.catalog import load_catalog
from chorus.services.errors import ChorusError
from chorus.services.telemetry import TrackedCall
from tests.conftest import CONFIG


@pytest.fixture
def jarvis_key(monkeypatch):
    monkeypatch.setenv("JARVISLABS_API_KEY", "jarvis-test-key")


@pytest.mark.usefixtures("jarvis_key")
@pytest.mark.parametrize("model,template,price", [
    (DEEPSEEK_FLASH, {"thinking": False}, (0.07, 0.003, 0.49)),
    (GLM_FLASH, {"reasoning_effort": "low"}, (0.075, 0.015, 0.25)),
])
async def test_jarvislabs_chat_tools_schema_and_usage(model, template, price):
    call = {"id": "call_jarvis", "type": "function", "function": {"name": "read_board", "arguments": "{}"}}
    tools = [{"type": "function", "function": {"name": "read_board", "parameters": {"type": "object"}}}]
    schema = {"type": "object", "properties": {"done": {"type": "boolean"}}}
    usage = {"prompt_tokens": 100, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 40}}
    messages = [{"role": "user", "content": "Check the board."}]

    async def handler(request):
        assert str(request.url) == "https://models.jarvislabs.net/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer jarvis-test-key"
        assert not any(name.startswith("x-openrouter-") for name in request.headers)
        payload = json.loads(request.content)
        assert payload["model"] == model
        reserve = 65 + (GLM_REASONING_ALLOWANCE if model == GLM_FLASH else 0)
        assert payload["max_completion_tokens"] == reserve == Meter.reserved_output("jarvislabs", model, 65)
        assert payload["chat_template_kwargs"] == template
        assert not {"session_id", "provider", "reasoning", "max_tokens"} & payload.keys()
        assert payload["tools"] == tools and payload["parallel_tool_calls"] is False
        if "response_format" in payload:
            response_schema = payload["response_format"]["json_schema"]["schema"]
            assert response_schema["properties"]["result"]["required"] == ["done"]
            assert payload["messages"][-1] == {
                "role": "tool",
                "tool_call_id": "call_jarvis",
                "content": "Ready",
            }
            message = {"role": "assistant", "content": '{"result":{"done":true}}'}
            finish = "stop"
        else:
            message = {
                "role": "assistant",
                "content": None,
                "tool_calls": [call],
                "reasoning_content": "private",
            }
            finish = "tool_calls"
        return httpx.Response(
            200,
            json={
                "id": "chat-jarvis",
                "choices": [{"finish_reason": finish, "message": message}],
                "usage": usage,
            },
        )

    transport = JarvisLabsTransport(transport=httpx.MockTransport(handler))
    first = await transport(model, messages, output=65, tools=tools)
    assert first["message"] == {"content": "", "tool_calls": [call]}
    assert first["usage_details"] == {"cachedInput": 40, "requestId": "chat-jarvis"}

    messages += [
        {"role": "assistant", **first["message"]},
        {"role": "tool", "tool_call_id": "call_jarvis", "content": "Ready"},
    ]
    second = await transport(model, messages, output=65, tools=tools, format=schema)
    assert json.loads(second["message"]["content"]) == {"done": True}
    data = call_data("call-1", "agent", model, "jarvislabs", "test")
    assert data.get("reasoningEffort") == template.get("reasoning_effort")
    record_usage(data, second)
    assert data["cachedTokens"] == 40
    assert data["costSource"] == "estimated"
    input_rate, cache_rate, output_rate = price
    assert data["costUSD"] == pytest.approx((60 * input_rate + 40 * cache_rate + 20 * output_rate) / 1e6)


@pytest.mark.usefixtures("jarvis_key")
async def test_jarvislabs_rejection_and_cancellation(caplog):
    async def unauthorized(request):
        return httpx.Response(401, json={"error": {"message": "jarvis-test-key"}})

    transport = JarvisLabsTransport(transport=httpx.MockTransport(unauthorized))
    with pytest.raises(ChorusError) as failure:
        await transport(DEEPSEEK_FLASH, [])
    assert failure.value.code == "MODEL_REQUEST_FAILED"
    assert "Jarvis Labs rejected JARVISLABS_API_KEY" in str(failure.value)
    assert "jarvis-test-key" not in str(failure.value) + caplog.text

    started = asyncio.Event()

    async def wait_for_cancel(request):
        started.set()
        await asyncio.Future()

    transport = JarvisLabsTransport(transport=httpx.MockTransport(wait_for_cancel))
    task = asyncio.create_task(transport(DEEPSEEK_FLASH, []))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


def test_both_catalogs_and_experiment_validation_use_jarvislabs(tmp_path, monkeypatch):
    async def installed_models(self):
        return {"qwen3.5:4b-mlx"}

    monkeypatch.setattr(OllamaTransport, "models", installed_models)
    monkeypatch.setenv("CHORUS_ENABLE_LEGACY_WRITES", "1")
    with TestClient(create_app(str(tmp_path / "jarvis.sqlite3"))) as client:
        config = {"problemId": "todoist", "participantIds": ["general-agent"], "model": DEEPSEEK_FLASH}
        monkeypatch.setenv("OPENROUTER_API_KEY", "openrouter-test-key")
        for model in (DEEPSEEK_FLASH, GLM_FLASH, LEGACY_GLM_FLASH):
            response = client.post("/api/v2/experiments", json={**config, "model": model})
            assert response.json()["code"] == "MODEL_UNAVAILABLE"
            assert "JARVISLABS_API_KEY" in response.json()["error"]
        monkeypatch.delenv("OPENROUTER_API_KEY")
        monkeypatch.setenv("JARVISLABS_API_KEY", "jarvis-test-key")

        for path in ("/api/v1/catalog", "/api/v2/experiments/catalog"):
            response = client.get(path)
            assert response.status_code == 200
            assert "jarvis-test-key" not in response.text
            models = {model["id"]: model for model in response.json()["models"]}
            for model in (DEEPSEEK_FLASH, GLM_FLASH):
                assert models[model]["provider"] == "jarvislabs"
                assert models[model]["available"]
            assert not {LEGACY_DEEPSEEK_FLASH, LEGACY_GLM_FLASH} & models.keys()
            assert models["minimax/minimax-m3.1-flash"]["provider"] == "openrouter"
            assert not models["minimax/minimax-m3.1-flash"]["available"]
            for local_model in ("qwen3.5:0.8b-mlx", "qwen3.5:4b-mlx"):
                assert models[local_model]["provider"] == "ollama"
                assert models[local_model]["hiddenFromPicker"] is True
            assert models["qwen3.5:4b-mlx"]["available"] is True

        for model in (DEEPSEEK_FLASH, LEGACY_DEEPSEEK_FLASH, GLM_FLASH, LEGACY_GLM_FLASH):
            response = client.post("/api/v2/experiments", json={**config, "model": model, "judgeModel": model})
            assert response.status_code == 201
            assert response.json()["config"]["model"] == model
            assert client.post("/api/v1/sessions", json={**CONFIG, "model": model}).status_code == 201


@pytest.mark.usefixtures("jarvis_key")
@pytest.mark.parametrize("model,provider_model,reasoning_reserve", [
    (DEEPSEEK_FLASH, DEEPSEEK_FLASH, 0),
    (LEGACY_DEEPSEEK_FLASH, DEEPSEEK_FLASH, 0),
    (GLM_FLASH, GLM_FLASH, GLM_REASONING_ALLOWANCE),
    (LEGACY_GLM_FLASH, GLM_FLASH, GLM_REASONING_ALLOWANCE),
])
async def test_saved_and_current_ids_dispatch_with_jarvislabs_telemetry(snapshot, model, provider_model, reasoning_reserve):
    async def handler(request):
        assert request.url.host == "models.jarvislabs.net"
        payload = json.loads(request.content)
        assert payload["model"] == provider_model
        assert payload["max_completion_tokens"] == 16 + reasoning_reserve
        return httpx.Response(
            200,
            json={
                "choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": "Ready"}}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 4},
            },
        )

    jarvis = JarvisLabsTransport(transport=httpx.MockTransport(handler))
    tracked = TrackedCall(ProviderRouter(load_catalog(), jarvislabs=jarvis), snapshot, snapshot.agents[0].id)
    result = await tracked(model, [{"role": "user", "content": "Say ready."}], output=16)
    assert result["message"]["content"] == "Ready"
    record = tracked.calls[0]
    assert (record.model, record.route, record.input, record.output) == (model, "jarvislabs", 12, 4)
    assert record.context.modelWindowTokens == 1_048_576
    assert record.context.completionReserveTokens == 16 + reasoning_reserve
    meter = Meter(None, tracked.call, {})
    assert meter.route(model) == "jarvislabs"
    assert meter.reserved_output(meter.route(model), model, 16) == record.context.completionReserveTokens
