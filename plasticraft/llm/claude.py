"""Claude provider (Anthropic Python SDK).

Opt-in only. The design keeps case context on site by default, so this provider refuses to start
unless ``PLASTICRAFT_ALLOW_EXTERNAL_LLM=1`` is set, and callers send it de-identified planning
facts (routes, gap types, budget) or coded claim summaries — never images, names or free text
from the record.

Requests use structured outputs (``output_config.format``), adaptive thinking (always on for this
model; depth is set with ``output_config.effort``), streaming with ``get_final_message()``, and the
server-side refusal fallback (``fallbacks: "default"`` under the ``server-side-fallback-2026-07-01``
beta). A refusal that survives the fallback raises :class:`LLMRefusal`.

Credentials: ``ant auth login`` (or set ``ANTHROPIC_API_KEY``); the zero-argument client finds them.
"""

from __future__ import annotations

import os
from typing import Any, Optional

from .base import LLMFormatError, LLMRefusal, LLMUnavailable, parse_json_object

DEFAULT_MODEL = "claude-opus-5-5"
FALLBACK_BETA = "server-side-fallback-2026-07-01"


class ClaudeProvider:
    external = True

    def __init__(self, *, model: Optional[str] = None, client: Any = None, allow_external: Optional[bool] = None,
                 timeout_s: float = 120.0):
        allowed = allow_external if allow_external is not None else os.environ.get("PLASTICRAFT_ALLOW_EXTERNAL_LLM") == "1"
        if not allowed:
            raise LLMUnavailable("external model calls are disabled (set PLASTICRAFT_ALLOW_EXTERNAL_LLM=1 after "
                                 "reviewing the data flow)")
        self.model = model or os.environ.get("PLASTICRAFT_CLAUDE_MODEL", DEFAULT_MODEL)
        self.name = f"claude:{self.model}"
        if client is None:
            try:
                import anthropic  # optional dependency: pip install "plasticraft[claude]"
            except ImportError as exc:
                raise LLMUnavailable("the 'anthropic' package is not installed") from exc
            client = anthropic.Anthropic(timeout=timeout_s, max_retries=2)
        self.client = client
        self.last_usage: dict[str, Any] = {}
        self.last_fallback: Optional[str] = None

    def complete_json(self, *, system: str, user: str, schema: dict[str, Any], effort: str = "medium",
                      max_tokens: int = 8000) -> dict[str, Any]:
        try:
            with self.client.beta.messages.stream(
                model=self.model,
                max_tokens=max_tokens,
                system=system,
                messages=[{"role": "user", "content": user}],
                output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
                betas=[FALLBACK_BETA],
                fallbacks="default",
            ) as stream:
                message = stream.get_final_message()
        except Exception as exc:  # noqa: BLE001 - any transport/API error means "use the rules"
            raise LLMUnavailable(f"{type(exc).__name__}: {exc}") from exc
        self.last_usage = _usage(message)
        self.last_fallback = next((getattr(getattr(b, "to", None), "model", None) for b in message.content
                                   if getattr(b, "type", "") == "fallback"), None)
        if message.stop_reason == "refusal":
            details = getattr(message, "stop_details", None)
            raise LLMRefusal("the model declined this request", getattr(details, "category", None))
        if message.stop_reason == "max_tokens":
            raise LLMFormatError("output truncated at max_tokens")
        text = next((b.text for b in message.content if getattr(b, "type", "") == "text"), "")
        return parse_json_object(text)


def _usage(message: Any) -> dict[str, Any]:
    u = getattr(message, "usage", None)
    if u is None:
        return {}
    return {k: getattr(u, k, None) for k in ("input_tokens", "output_tokens", "cache_read_input_tokens")}
