"""Jarvis Labs Token Factory Chat Completions adapter."""

import os
from typing import Any

from chorus.llm.chat_completions import ChatCompletionsTransport
from chorus.llm.model_ids import DEEPSEEK_FLASH, GLM_FLASH, JARVISLABS_MODEL_ALIASES

GLM_REASONING_EFFORT = "low"
GLM_REASONING_ALLOWANCE = 2048
DEEPSEEK_EFFORT_MAP = {"medium": "low", "xhigh": "max"}
JARVIS_EFFORT_MAP = {"xhigh": "max"}
JARVIS_REASONING_ALLOWANCES = {
    "none": 0,
    "low": 6144,
    "medium": 12288,
    "high": 24576,
    "max": 32768,
}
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
    def effective_effort(cls, model: str, reasoning_effort: str | None = None) -> str | None:
        canonical = JARVISLABS_MODEL_ALIASES.get(model, model)
        if reasoning_effort is not None:
            mapping = DEEPSEEK_EFFORT_MAP if canonical == DEEPSEEK_FLASH else JARVIS_EFFORT_MAP
            return mapping.get(reasoning_effort, reasoning_effort)
        return cls.reasoning_effort(model)

    @classmethod
    def reasoning_allowance(cls, model: str, reasoning_effort: str | None = None) -> int:
        if reasoning_effort is not None:
            effort = cls.effective_effort(model, reasoning_effort) or "none"
            return JARVIS_REASONING_ALLOWANCES.get(effort, GLM_REASONING_ALLOWANCE)
        return GLM_REASONING_ALLOWANCE if cls.reasoning_effort(model) else 0

    def request_options(
        self, model: str, phase: str, requires_parameters: bool, reasoning_effort: str | None = None
    ) -> dict[str, Any]:
        effort = self.effective_effort(model, reasoning_effort)
        if effort and effort != "none":
            template = {"reasoning_effort": effort}
            if JARVISLABS_MODEL_ALIASES.get(model, model) == DEEPSEEK_FLASH:
                return {"chat_template_kwargs": {**template, "thinking": True}}
            return {"chat_template_kwargs": template}
        return {"chat_template_kwargs": {"thinking": False}}
