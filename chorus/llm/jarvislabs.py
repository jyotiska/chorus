"""Jarvis Labs Token Factory Chat Completions adapter."""

from typing import Any

from chorus.llm.chat_completions import ChatCompletionsTransport
from chorus.llm.model_ids import GLM_FLASH, LEGACY_GLM_FLASH

GLM_REASONING_EFFORT = "low"
GLM_REASONING_ALLOWANCE = 2048


class JarvisLabsTransport(ChatCompletionsTransport):
    provider = "Jarvis Labs"
    route = "jarvislabs"
    key_variable = "JARVISLABS_API_KEY"
    endpoint = "https://models.jarvislabs.net/v1/chat/completions"

    @staticmethod
    def reasoning_allowance(model: str) -> int:
        return GLM_REASONING_ALLOWANCE if model in (GLM_FLASH, LEGACY_GLM_FLASH) else 0

    def request_options(self, model: str, phase: str, requires_parameters: bool) -> dict[str, Any]:
        if model == GLM_FLASH:
            return {"chat_template_kwargs": {"reasoning_effort": GLM_REASONING_EFFORT}}
        return {"chat_template_kwargs": {"thinking": False}}
