"""Provider-neutral interface for the language models behind planning and drafting.

The model only *proposes*: a planner proposal is validated by the policy service and a draft
interpretation is checked by the independent reviewer. Providers therefore return plain JSON
that matches a schema, and every failure (unavailable, refused, malformed) is an exception the
caller turns into a recorded fallback to the deterministic rules.
"""

from __future__ import annotations

import json
from typing import Any, Optional, Protocol


class LLMError(Exception):
    """Base class: the caller falls back to the rule planner and records the repair."""


class LLMUnavailable(LLMError):
    pass


class LLMRefusal(LLMError):
    def __init__(self, message: str, category: Optional[str] = None):
        super().__init__(message)
        self.category = category


class LLMFormatError(LLMError):
    pass


class JSONProvider(Protocol):
    name: str
    external: bool          # True when requests leave the institution's network

    def complete_json(self, *, system: str, user: str, schema: dict[str, Any], effort: str = "medium",
                      max_tokens: int = 8000) -> dict[str, Any]: ...


def parse_json_object(text: str) -> dict[str, Any]:
    """Parse a JSON object from model text (tolerates a fenced block from servers without schema mode)."""
    t = (text or "").strip()
    if t.startswith("```"):
        t = t.strip("`")
        t = t[t.find("{"):] if "{" in t else t
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end < start:
        raise LLMFormatError("no JSON object in model output")
    try:
        value = json.loads(t[start:end + 1])
    except json.JSONDecodeError as exc:
        raise LLMFormatError(f"invalid JSON: {exc}") from exc
    if not isinstance(value, dict):
        raise LLMFormatError("model output is not a JSON object")
    return value
