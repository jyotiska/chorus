"""OpenAI Responses adapter using Chorus's server-side credential."""
from __future__ import annotations

import asyncio
import json
import os
import time
from functools import lru_cache
from typing import Any

import httpx
import tiktoken

from chorus import PROMPT_VERSION
from chorus.error_codes import ErrorCode
from chorus.llm.structured import strict_schema, unwrap_result
from chorus.llm.usage import details as usage_details
from chorus.llm.caching import openai_options
from chorus.llm.transport import CALL_TIMEOUT, assert_budget, input_estimate, logger, tool_input_format
from chorus.services.errors import ChorusError

GPT6_INPUT_LIMIT = 250_000
GPT6_CONTEXT_WINDOW = 1_050_000
GPT6_VERIFY_THRESHOLD = 225_000
GPT6_REASONING_EFFORT = {"gpt-6-luna": "none", "gpt-6.1-terra": "low", "gpt-6.2-sol": "low"}
OPENAI_EFFORT_MAP = {"max": "xhigh"}
OPENAI_REASONING_ALLOWANCE = {"none": 0, "low": 2048, "medium": 8192, "high": 16384, "xhigh": 32768}
if os.getenv("CHORUS_LOW_REASONING_STUDY") == "1":
    GPT6_REASONING_EFFORT["gpt-6-luna"] = "low"


def effective_openai_effort(model: str, reasoning_effort: str | None = None) -> str:
    if reasoning_effort is not None:
        return OPENAI_EFFORT_MAP.get(reasoning_effort, reasoning_effort)
    return GPT6_REASONING_EFFORT.get(model, "none")


def openai_reasoning_allowance(model: str, reasoning_effort: str | None = None) -> int:
    if reasoning_effort is None:
        return 0
    return OPENAI_REASONING_ALLOWANCE.get(effective_openai_effort(model, reasoning_effort), 0)


class OpenAIHTTPError(ChorusError):
    """A failed OpenAI HTTP request with only safe diagnostic metadata."""

    def __init__(self, response: httpx.Response, *, token_count: bool = False) -> None:
        self.http_status = response.status_code
        code, self.category, message = _http_failure(response)
        super().__init__("MODEL_REQUEST_FAILED" if token_count else code, message)


def _http_failure(response: httpx.Response) -> tuple[ErrorCode, str, str]:
    # Never copy a response message, parameter or unknown provider code.
    status = response.status_code
    provider_code = None
    if status in {401, 429} and len(response.content) <= 64 * 1024:
        try:
            body = response.json()
        except (ValueError, RecursionError):
            body = None
        error = body.get("error") if isinstance(body, dict) else None
        provider_code = error.get("code") if isinstance(error, dict) else None

    if status == 401 and provider_code == "expired_secret_key":
        return "MODEL_REQUEST_FAILED", "expired_secret_key", "The OpenAI credential expired. Update CHORUS_API_KEY in the Chorus backend and restart Chorus before retrying."
    if status == 429 and provider_code in ("credit_balance_exhausted", "insufficient_quota"):
        return "MODEL_REQUEST_FAILED", "credit_balance_exhausted", "The OpenAI project has exhausted its credits or quota. Check the project balance and limits before retrying."
    if status == 429 and provider_code == "rate_limit_exceeded":
        return "MODEL_REQUEST_FAILED", "rate_limit_exceeded", "OpenAI rate limited this request. Wait for the limit to reset before retrying."

    failures: dict[int, tuple[ErrorCode, str, str]] = {
        400: ("MODEL_REQUEST_FAILED", "invalid_request", "OpenAI rejected the request. Check the selected model and request settings before retrying."),
        401: ("MODEL_REQUEST_FAILED", "authentication_failed", "OpenAI rejected CHORUS_API_KEY. Check the backend credential and restart Chorus before retrying."),
        403: ("MODEL_REQUEST_FAILED", "model_access_denied", "The OpenAI project does not have access to the selected model. Check model access before retrying."),
        404: ("MODEL_NOT_FOUND", "model_not_found", "The selected OpenAI model is unavailable to this project. Check model access before retrying."),
        429: ("MODEL_REQUEST_FAILED", "rate_or_quota_limit", "OpenAI reached a rate or quota limit. Check the project's limits and balance before retrying."),
    }
    if status >= 500:
        return "MODEL_UNAVAILABLE", "upstream_unavailable", "OpenAI could not complete the request. Retry when the service recovers."
    return failures.get(status, ("MODEL_REQUEST_FAILED", "request_failed", "OpenAI could not complete the request. Check the provider configuration before retrying."))


@lru_cache(maxsize=1)
def gpt6_encoding():
    return tiktoken.get_encoding("o200k_base")


def gpt6_input_estimate(messages, schema=None):
    """Estimate text and tool tokens locally, including framing headroom."""
    encode = gpt6_encoding().encode_ordinary

    def size(value):
        return len(encode(json.dumps(value, ensure_ascii=False, separators=(",", ":"))))

    return sum(size(message) + 16 for message in messages) + (size(schema) + 16 if schema else 0)


def gpt6_input_limit(output):
    return min(GPT6_INPUT_LIMIT, GPT6_CONTEXT_WINDOW - output)


def assert_gpt6_budget(input_tokens, output):
    if input_tokens > gpt6_input_limit(output):
        raise ChorusError("CONTEXT_LIMIT", "This request exceeds Chorus's input budget for the selected GPT-6 model.")


def normalize_response(raw: Any, structured: bool, allow_tools: bool = False) -> dict[str, Any]:
    if not isinstance(raw, dict) or raw.get("status") not in {"completed", "incomplete"} or not isinstance(raw.get("output"), list):
        raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned an invalid response.")
    incomplete = raw["status"] == "incomplete"
    details = raw.get("incomplete_details")
    if incomplete and (not isinstance(details, dict) or details.get("reason") != "max_output_tokens"):
        raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI could not complete this response.")
    parts, calls = [], []
    for item in raw["output"]:
        if not isinstance(item, dict):
            raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned invalid output.")
        if item.get("type") == "function_call" and allow_tools:
            if not all(isinstance(item.get(k), str) and item[k] for k in ("call_id", "name", "arguments")):
                raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned an invalid function call.")
            calls.append({"id": item["call_id"], "type": "function", "function": {"name": item["name"], "arguments": item["arguments"]}})
            continue
        if item.get("type") != "message":
            continue
        if item.get("role") != "assistant" or not isinstance(item.get("content"), list):
            raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned an invalid message.")
        for part in item["content"]:
            if not isinstance(part, dict):
                raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned invalid content.")
            if part.get("type") == "refusal":
                raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI declined this request. Saved work is preserved.")
            if part.get("type") != "output_text" or not isinstance(part.get("text"), str):
                raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned invalid text.")
            parts.append(part["text"])
    text = "".join(parts)
    if not text.strip() and not incomplete and not calls:
        raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned an empty response.")
    if structured and not incomplete:
        text = unwrap_result(text)
    result: dict[str, Any] = {"message": {"content": text}, "done_reason": "length" if incomplete else "stop"}
    if calls:
        result["message"]["tool_calls"] = calls
    usage = raw.get("usage")
    if usage is not None:
        if not isinstance(usage, dict):
            raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned invalid usage metadata.")
        for source, target in (("input_tokens", "prompt_eval_count"), ("output_tokens", "eval_count")):
            value = usage.get(source)
            if type(value) is not int or value < 0:
                raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned invalid usage metadata.")
            result[target] = value
    telemetry = usage_details(raw, "openai", result.get("prompt_eval_count"), result.get("eval_count"))
    if telemetry:
        result["usage_details"] = telemetry
    return result


class OpenAITransport:
    key_variable = "CHORUS_API_KEY"

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None):
        self.http_transport = transport

    @property
    def api_key(self) -> str:
        return os.getenv(self.key_variable, "").strip()

    def require_key(self) -> str:
        if not self.api_key:
            raise ChorusError("MODEL_UNAVAILABLE", "Set CHORUS_API_KEY in the Chorus backend environment and restart Chorus to use OpenAI.")
        return self.api_key

    async def __call__(self, model: str, messages: list[dict[str, str]], *, output: int = 300, format: dict[str, Any] | None = None, phase: str = "", attempt: int = 1, run_id: str = "", tools: list[dict] | None = None, reasoning_effort: str | None = None, parallel_tool_calls: bool = False, max_retries: int = 0, **_: Any) -> dict[str, Any]:
        key = self.require_key()
        effort = effective_openai_effort(model, reasoning_effort)
        completion_limit = output + openai_reasoning_allowance(model, reasoning_effort)
        budget_schema = tool_input_format(tools, format) if tools else strict_schema(format) if format is not None else None
        estimated = gpt6_input_estimate(messages, budget_schema) if model in GPT6_REASONING_EFFORT else None
        if estimated is None:
            assert_budget(messages, completion_limit, format=budget_schema)
        started = time.monotonic()
        outcome = "success"
        result: dict[str, Any] = {}
        converted = []
        for message in messages:
            if message.get("role") == "tool":
                converted.append({"type": "function_call_output", "call_id": message["tool_call_id"], "output": message["content"]})
            elif message.get("tool_calls"):
                if message.get("content"):
                    converted.append({"role": "assistant", "content": message["content"]})
                for call in message["tool_calls"]:
                    converted.append({"type": "function_call", "call_id": call["id"], "name": call["function"]["name"], "arguments": call["function"]["arguments"]})
            else:
                converted.append(message)
        inputs, cache_options = openai_options(model, converted, phase)
        payload: dict[str, Any] = {"model": model, "input": inputs, "max_output_tokens": completion_limit,
                                   "reasoning": {"effort": effort},
                                   "store": False, "stream": False, **cache_options}
        if tools:
            payload["tools"] = [{"type": "function", "name": t["function"]["name"], "description": t["function"]["description"], "parameters": t["function"]["parameters"], "strict": True} for t in tools]
            payload["parallel_tool_calls"] = parallel_tool_calls
        if format is not None:
            payload["text"] = {"format": {"type": "json_schema", "name": "chorus_result", "strict": True, "schema": strict_schema(format)}}
        try:
            for retry in range(max_retries + 1):
                try:
                    async with asyncio.timeout(CALL_TIMEOUT), httpx.AsyncClient(timeout=CALL_TIMEOUT, transport=self.http_transport) as client:
                        headers = {"Authorization": f"Bearer {key}"}
                        if estimated is not None and estimated >= min(GPT6_VERIFY_THRESHOLD, gpt6_input_limit(completion_limit)):
                            # Avoid a separate network call on ordinary turns. Use the
                            # provider's count for long requests close to the ceiling.
                            count_payload = {field: payload[field] for field in ("model", "input", "tools", "text", "reasoning") if field in payload}
                            counted = await client.post("https://api.openai.com/v1/responses/input_tokens", headers=headers, json=count_payload)
                            if not counted.is_success:
                                raise OpenAIHTTPError(counted, token_count=True)
                            try:
                                input_tokens = counted.json()["input_tokens"]
                            except (ValueError, TypeError, KeyError) as error:
                                raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned an invalid input token count.") from error
                            if type(input_tokens) is not int or input_tokens < 0:
                                raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned an invalid input token count.")
                            assert_gpt6_budget(input_tokens, completion_limit)
                        response = await client.post("https://api.openai.com/v1/responses", headers=headers, json=payload)
                    if not response.is_success:
                        raise OpenAIHTTPError(response)
                    try:
                        raw = response.json()
                    except ValueError as error:
                        raise ChorusError("INVALID_MODEL_RESPONSE", "OpenAI returned unreadable JSON.") from error
                    result = normalize_response(raw, format is not None, bool(tools))
                    return result
                except OpenAIHTTPError as error:
                    transient = error.http_status >= 500 or (
                        error.http_status == 429 and error.category in {"rate_limit_exceeded", "rate_or_quota_limit"}
                    )
                    if retry < max_retries and transient:
                        await asyncio.sleep(min(4.0, 1.0 * (2 ** retry)))
                        continue
                    raise
                except (TimeoutError, httpx.TimeoutException, httpx.HTTPError):
                    if retry < max_retries:
                        await asyncio.sleep(min(4.0, 1.0 * (2 ** retry)))
                        continue
                    raise
        except (TimeoutError, httpx.TimeoutException) as error:
            outcome = "TIMEOUT"
            raise ChorusError("TIMEOUT", "OpenAI took too long. Resume to retry.") from error
        except httpx.HTTPError as error:
            outcome = "MODEL_UNAVAILABLE"
            raise ChorusError("MODEL_UNAVAILABLE", "The OpenAI connection failed. Resume to retry.") from error
        except ChorusError as error:
            outcome = error.code
            raise
        except asyncio.CancelledError:
            outcome = "CANCELLED"
            raise
        finally:
            logger.info(json.dumps({"event": "model_call", "provider": "openai", "runId": run_id, "promptVersion": PROMPT_VERSION, "model": model, "phase": phase, "attempt": attempt, "durationMs": round((time.monotonic() - started) * 1000), "estimatedInput": estimated if estimated is not None else input_estimate(messages, budget_schema), "outputAllowance": output, "input": result.get("prompt_eval_count"), "output": result.get("eval_count"), "outcome": outcome}))
