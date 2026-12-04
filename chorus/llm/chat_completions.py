"""Shared request and response handling for Chat Completions providers."""

from __future__ import annotations

import asyncio
import json
import os
import time
from typing import Any

import httpx

from chorus import PROMPT_VERSION
from chorus.llm.openai import gpt6_input_estimate
from chorus.llm.structured import strict_schema, unwrap_result
from chorus.llm.usage import details as usage_details
from chorus.llm.transport import CALL_TIMEOUT, assert_budget, input_estimate, logger, tool_input_format
from chorus.services.errors import ChorusError

CLOUD_CONTEXT_TOKENS = 128_000
TRANSIENT_HTTP_STATUSES = {408, 429, 500, 502, 503, 504}


def assert_cloud_budget(
    messages: list[dict[str, str]], completion_allowance: int, *, format: dict[str, Any] | None = None
) -> None:
    if gpt6_input_estimate(messages, format) + completion_allowance > CLOUD_CONTEXT_TOKENS:
        raise ChorusError(
            "CONTEXT_LIMIT",
            "This request exceeds Chorus's cloud input budget for the selected model.",
        )


def request_error(status: int, provider: str, key_variable: str) -> ChorusError:
    code, message = {
        401: ("MODEL_REQUEST_FAILED", f"{provider} rejected {key_variable}. Check the backend credential."),
        402: (
            "MODEL_REQUEST_FAILED",
            f"{provider} credits are exhausted. Add credits, then resume to retry.",
        ),
        403: (
            "MODEL_REQUEST_FAILED",
            f"{provider} denied this request. Check account access and provider restrictions.",
        ),
        404: ("MODEL_NOT_FOUND", f"The selected {provider} model or route is unavailable."),
        408: ("TIMEOUT", f"{provider} took too long. Resume to retry."),
        429: ("MODEL_REQUEST_FAILED", f"{provider} rate limit reached. Wait, then resume to retry."),
    }.get(
        status,
        (
            "MODEL_UNAVAILABLE" if status >= 500 else "MODEL_REQUEST_FAILED",
            f"{provider} could not complete the request. Saved work is preserved; resume to retry.",
        ),
    )
    return ChorusError(code, message)


def embedded_error(value: Any, provider: str, key_variable: str) -> ChorusError:
    status = value.get("code") if isinstance(value, dict) else None
    if isinstance(status, str) and status.isdigit():
        status = int(status)
    return request_error(
        status if type(status) is int and 400 <= status <= 599 else 502, provider, key_variable
    )


def normalize_response(
    raw: Any, structured: bool, allow_tools: bool, *, provider: str, route: str, key_variable: str
) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ChorusError("INVALID_MODEL_RESPONSE", f"{provider} returned an invalid response.")
    if raw.get("error") is not None:
        raise embedded_error(raw["error"], provider, key_variable)
    choices = raw.get("choices")
    if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
        raise ChorusError("INVALID_MODEL_RESPONSE", f"{provider} returned invalid choices.")
    choice = choices[0]
    if choice.get("error") is not None:
        raise embedded_error(choice["error"], provider, key_variable)
    reason, message = choice.get("finish_reason"), choice.get("message")
    if (
        not isinstance(reason, str)
        or reason not in ({"stop", "length", "tool_calls"} if allow_tools else {"stop", "length"})
        or not isinstance(message, dict)
        or message.get("role") != "assistant"
    ):
        raise ChorusError("INVALID_MODEL_RESPONSE", f"{provider} could not complete a valid text response.")
    if message.get("refusal") or message.get("tool_calls") and not allow_tools:
        raise ChorusError(
            "INVALID_MODEL_RESPONSE",
            f"{provider} returned a refusal or unexpected tool call. Saved work is preserved.",
        )
    content = message.get("content")
    if content is None and (reason == "length" or allow_tools and message.get("tool_calls")):
        content = ""
    if (
        not isinstance(content, str)
        or not content.strip()
        and reason != "length"
        and not (allow_tools and message.get("tool_calls"))
    ):
        raise ChorusError("INVALID_MODEL_RESPONSE", f"{provider} returned invalid or empty text.")
    result: dict[str, Any] = {
        "message": {"content": unwrap_result(content) if structured and reason != "length" else content},
        "done_reason": reason,
    }
    if allow_tools and message.get("tool_calls"):
        calls = message["tool_calls"]
        if (
            not isinstance(calls, list)
            or len(calls) > 16
            or any(
                not isinstance(c, dict)
                or not isinstance(c.get("id"), str)
                or not isinstance(c.get("function"), dict)
                or not isinstance(c["function"].get("name"), str)
                or not isinstance(c["function"].get("arguments"), str)
                for c in calls
            )
        ):
            raise ChorusError("INVALID_MODEL_RESPONSE", f"{provider} returned invalid tool calls.")
        result["message"]["tool_calls"] = [
            {
                "id": c["id"],
                "type": "function",
                "function": {"name": c["function"]["name"], "arguments": c["function"]["arguments"]},
            }
            for c in calls
        ]
    usage = raw.get("usage")
    if usage is not None:
        if not isinstance(usage, dict):
            raise ChorusError("INVALID_MODEL_RESPONSE", f"{provider} returned invalid usage metadata.")
        for source, target in (("prompt_tokens", "prompt_eval_count"), ("completion_tokens", "eval_count")):
            count = usage.get(source)
            if type(count) is not int or count < 0:
                raise ChorusError("INVALID_MODEL_RESPONSE", f"{provider} returned invalid usage metadata.")
            result[target] = count
    telemetry = usage_details(raw, route, result.get("prompt_eval_count"), result.get("eval_count"))
    if telemetry:
        result["usage_details"] = telemetry
    return result


class ChatCompletionsTransport:
    provider: str
    route: str
    key_variable: str
    endpoint: str
    extra_headers: dict[str, str] = {}
    token_limit_field = "max_completion_tokens"

    def reasoning_allowance(self, model: str, reasoning_effort: str | None = None) -> int:
        return 0

    def request_options(
        self, model: str, phase: str, requires_parameters: bool, reasoning_effort: str | None = None
    ) -> dict[str, Any]:
        return {}

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None):
        self.http_transport = transport

    @property
    def api_key(self) -> str:
        return os.getenv(self.key_variable, "").strip()

    def require_key(self) -> str:
        key = self.api_key
        if not key:
            raise ChorusError(
                "MODEL_UNAVAILABLE",
                f"Set {self.key_variable} in the Chorus backend environment and restart Chorus to use {self.provider}.",
            )
        return key

    async def __call__(
        self,
        model: str,
        messages: list[dict[str, str]],
        *,
        output: int = 300,
        format: dict[str, Any] | None = None,
        phase: str = "",
        attempt: int = 1,
        run_id: str = "",
        tools: list[dict] | None = None,
        reasoning_effort: str | None = None,
        parallel_tool_calls: bool = False,
        token_budget: bool = False,
        max_retries: int = 0,
        **_: Any,
    ) -> dict[str, Any]:
        key = self.require_key()
        reasoning_allowance = self.reasoning_allowance(model, reasoning_effort)
        completion_allowance = output + reasoning_allowance
        schema = strict_schema(format) if format is not None else None
        budget_format = tool_input_format(tools, format) if tools else schema
        if token_budget or reasoning_effort is not None:
            estimated_input = gpt6_input_estimate(messages, budget_format)
            if estimated_input + output <= CLOUD_CONTEXT_TOKENS < estimated_input + completion_allowance:
                completion_allowance = max(output, CLOUD_CONTEXT_TOKENS - estimated_input)
            assert_cloud_budget(messages, completion_allowance, format=budget_format)
        else:
            assert_budget(messages, completion_allowance, format=budget_format)
        started, outcome = time.monotonic(), "success"
        result: dict[str, Any] = {}
        payload = {
            "model": model,
            "messages": messages,
            self.token_limit_field: completion_allowance,
            "stream": False,
            **self.request_options(
                model, phase, bool(tools) or schema is not None, reasoning_effort=reasoning_effort
            ),
        }
        if tools:
            payload["tools"], payload["parallel_tool_calls"] = tools, parallel_tool_calls
        if schema is not None:
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "chorus_result", "strict": True, "schema": schema},
            }
        headers = {"Authorization": f"Bearer {key}", **self.extra_headers}
        try:
            for retry in range(max_retries + 1):
                try:
                    async with (
                        asyncio.timeout(CALL_TIMEOUT),
                        httpx.AsyncClient(timeout=CALL_TIMEOUT, transport=self.http_transport) as client,
                    ):
                        response = await client.post(self.endpoint, headers=headers, json=payload)
                    if not response.is_success:
                        if retry < max_retries and response.status_code in TRANSIENT_HTTP_STATUSES:
                            await asyncio.sleep(min(4.0, 1.0 * (2 ** retry)))
                            continue
                        raise request_error(response.status_code, self.provider, self.key_variable)
                    try:
                        raw = response.json()
                    except ValueError as error:
                        raise ChorusError(
                            "INVALID_MODEL_RESPONSE", f"{self.provider} returned unreadable JSON."
                        ) from error
                    result = normalize_response(
                        raw,
                        schema is not None,
                        bool(tools),
                        provider=self.provider,
                        route=self.route,
                        key_variable=self.key_variable,
                    )
                    return result
                except (TimeoutError, httpx.TimeoutException, httpx.HTTPError):
                    if retry < max_retries:
                        await asyncio.sleep(min(4.0, 1.0 * (2 ** retry)))
                        continue
                    raise
        except (TimeoutError, httpx.TimeoutException) as error:
            outcome = "TIMEOUT"
            raise ChorusError("TIMEOUT", f"{self.provider} took too long. Resume to retry.") from error
        except httpx.HTTPError as error:
            outcome = "MODEL_UNAVAILABLE"
            raise ChorusError(
                "MODEL_UNAVAILABLE", f"The {self.provider} connection failed. Resume to retry."
            ) from error
        except ChorusError as error:
            outcome = error.code
            raise
        except asyncio.CancelledError:
            outcome = "CANCELLED"
            raise
        finally:
            logger.info(
                json.dumps(
                    {
                        "event": "model_call",
                        "provider": self.route,
                        "runId": run_id,
                        "promptVersion": PROMPT_VERSION,
                        "model": model,
                        "phase": phase,
                        "attempt": attempt,
                        "durationMs": round((time.monotonic() - started) * 1000),
                        "estimatedInput": input_estimate(messages, schema),
                        "outputAllowance": output,
                        "completionAllowance": completion_allowance,
                        "reasoningAllowance": reasoning_allowance,
                        "input": result.get("prompt_eval_count"),
                        "output": result.get("eval_count"),
                        "outcome": outcome,
                    }
                )
            )
