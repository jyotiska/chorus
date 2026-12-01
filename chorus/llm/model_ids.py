"""Resolve saved model IDs against the current catalog."""

DEEPSEEK_FLASH = "deepseek-v4.1-flash-1017"
LEGACY_DEEPSEEK_FLASH = f"deepseek/{DEEPSEEK_FLASH}"
GLM_FLASH = "glm-5.3-flash"
LEGACY_GLM_FLASH = f"z-ai/{GLM_FLASH}"
JARVISLABS_MODEL_ALIASES = {LEGACY_DEEPSEEK_FLASH: DEEPSEEK_FLASH, LEGACY_GLM_FLASH: GLM_FLASH}


def find_model(models, model: str):
    configured = next((item for item in models if item.id == model), None)
    if configured is None and model in JARVISLABS_MODEL_ALIASES:
        current_id = JARVISLABS_MODEL_ALIASES[model]
        return next(
            (item for item in models if item.id == current_id and item.provider == "jarvislabs"), None
        )
    return configured
