"""OpenRouter Chat Completions adapter with no cross-model fallback."""

from typing import Any

from chorus.llm.caching import cache_identity
from chorus.llm.chat_completions import (
    ChatCompletionsTransport,
    normalize_response as normalize_chat_response,
)

REASONING_MODELS = {"minimax/minimax-m3.1-flash", "z-ai/glm-5.3-flash"}
REASONING_ALLOWANCE = 2048


class OpenRouterTransport(ChatCompletionsTransport):
    provider = "OpenRouter"
    route = "openrouter"
    key_variable = "OPENROUTER_API_KEY"
    endpoint = "https://openrouter.ai/api/v1/chat/completions"
    extra_headers = {"X-OpenRouter-Title": "Chorus", "X-OpenRouter-Cache": "false"}
    token_limit_field = "max_tokens"

    def reasoning_allowance(self, model: str, reasoning_effort: str | None = None) -> int:
        if reasoning_effort == "none":
            return 0
        if reasoning_effort is not None:
            return {"low": REASONING_ALLOWANCE, "medium": 6144, "high": 12288, "xhigh": 16384, "max": 16384}.get(
                reasoning_effort, REASONING_ALLOWANCE
            )
        return REASONING_ALLOWANCE if model in REASONING_MODELS else 0

    def request_options(
        self, model: str, phase: str, requires_parameters: bool, reasoning_effort: str | None = None
    ) -> dict[str, Any]:
        allowance = self.reasoning_allowance(model, reasoning_effort)
        effort = "high" if reasoning_effort in {"xhigh", "max"} else (reasoning_effort or "low")
        reasoning = (
            {"effort": effort, "exclude": True}
            if allowance
            else {"enabled": False, "exclude": True}
        )
        options: dict[str, Any] = {"reasoning": reasoning}
        if requires_parameters:
            options["provider"] = {"require_parameters": True}
        identity = cache_identity(model, phase)
        if identity:
            options["session_id"] = identity
        return options


def normalize_response(raw: Any, structured: bool, allow_tools: bool = False) -> dict[str, Any]:
    return normalize_chat_response(
        raw,
        structured,
        allow_tools,
        provider=OpenRouterTransport.provider,
        route=OpenRouterTransport.route,
        key_variable=OpenRouterTransport.key_variable,
    )
