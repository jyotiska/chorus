"""Jarvis Labs Token Factory Chat Completions adapter."""

import os
from typing import Any

from chorus.llm.chat_completions import ChatCompletionsTransport
from chorus.llm.model_ids import DEEPSEEK_FLASH, GLM_FLASH, JARVISLABS_MODEL_ALIASES

GLM_REASONING_EFFORT = "low"
GLM_REASONING_ALLOWANCE = 2048
REASONING_EFFORT = {GLM_FLASH: GLM_REASONING_EFFORT}
if os.getenv("CHORUS_LOW_REASONING_STUDY") == "1":
    REASONING_EFFORT[DEEPSEEK_FLASH] = "low"


class JarvisLabsTransport(ChatCompletionsTransport):
    provider = "Jarvis Labs"
    route = "jarvislabs"
    key_variable = "JARVISLABS_API_KEY"
    endpoint = "https://models.jarvislabs.net/v1/chat/completions"

    @staticmethod
    def reasoning_effort(model: str) -> str | None:
        return REASONING_EFFORT.get(JARVISLABS_MODEL_ALIASES.get(model, model))

    @classmethod
    def reasoning_allowance(cls, model: str) -> int:
        return GLM_REASONING_ALLOWANCE if cls.reasoning_effort(model) else 0

    def request_options(self, model: str, phase: str, requires_parameters: bool) -> dict[str, Any]:
        if effort := self.reasoning_effort(model):
            template = {"reasoning_effort": effort}
            if JARVISLABS_MODEL_ALIASES.get(model, model) == DEEPSEEK_FLASH:
                return {"chat_template_kwargs": {**template, "thinking": True}}
            return {"chat_template_kwargs": template}
        return {"chat_template_kwargs": {"thinking": False}}
