"""Route configured models without falling back between providers."""
from __future__ import annotations

from chorus.contracts import Catalog, ModelInfo
from chorus.harness.models import HarnessCatalog, ModelInfo as HarnessModelInfo
from chorus.llm.jarvislabs import JarvisLabsTransport
from chorus.llm.model_ids import find_model
from chorus.llm.openai import OpenAITransport
from chorus.llm.openrouter import OpenRouterTransport
from chorus.llm.transport import OllamaTransport
from chorus.services.errors import ChorusError


class ProviderRouter:
    def __init__(self, catalog: Catalog | HarnessCatalog, *, ollama: OllamaTransport | None = None,
                 openai: OpenAITransport | None = None, openrouter: OpenRouterTransport | None = None,
                 jarvislabs: JarvisLabsTransport | None = None):
        self.catalog = catalog
        self.ollama = ollama or OllamaTransport()
        self.transports = {
            "ollama": self.ollama,
            "openai": openai or OpenAITransport(),
            "openrouter": openrouter or OpenRouterTransport(),
            "jarvislabs": jarvislabs or JarvisLabsTransport(),
        }

    def _model(self, model: str):
        info = find_model(self.catalog.models, model)
        if info is None:
            raise ChorusError("MODEL_NOT_FOUND", "This model is no longer configured. Start a new session with a current model.")
        return info

    def transport(self, model: str):
        return self.transports[self._model(model).provider]

    def validate_model(self, model: str) -> None:
        transport = self.transport(model)
        if transport is not self.ollama:
            transport.require_key()

    async def __call__(self, model, messages, **options):
        info = self._model(model)
        return await self.transports[info.provider](info.id, messages, **options)

    async def structured_output_support(self, model: str, run_id: str, *, probe_call=None):
        transport = self.transport(model)
        if transport is not self.ollama:
            return True, None
        return await self.ollama.structured_output_support(model, run_id, probe_call=probe_call)

    async def model_infos(self) -> list[ModelInfo | HarnessModelInfo]:
        installed: set[str] = set()
        local_error = None
        if any(item.provider == "ollama" for item in self.catalog.models):
            try:
                installed = await self.ollama.models()
            except ChorusError:
                local_error = "Cannot reach Ollama. Start the local model service and refresh."
        result = []
        for item in self.catalog.models:
            if item.provider != "ollama":
                transport = self.transports[item.provider]
                available = bool(transport.api_key)
                variable = transport.key_variable
                result.append(item.model_copy(update={"installed": None, "available": available, "unavailableReason": None if available else f"Set {variable} in the Chorus backend environment and restart Chorus."}))
            else:
                available = item.id in installed
                result.append(item.model_copy(update={"installed": available, "available": available, "unavailableReason": None if available else local_error or "This model is not installed in Ollama."}))
        return result
