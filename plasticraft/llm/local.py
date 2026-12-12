"""On-premises model endpoint (the design's first candidate for planning and reports).

Most local inference servers expose a chat-completions HTTP interface. This adapter sends the
system prompt and the de-identified facts, asks for JSON that matches the schema, and parses it.
Nothing leaves the institution: configure ``PLASTICRAFT_LOCAL_LLM_URL`` (for example
``http://llm.internal:8000/v1``) and ``PLASTICRAFT_LOCAL_LLM_MODEL``. Only the standard library
is used; TLS verification follows the system trust store and is never disabled.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Any, Optional

from .base import LLMUnavailable, parse_json_object


class LocalChatProvider:
    external = False

    def __init__(self, *, base_url: Optional[str] = None, model: Optional[str] = None, timeout_s: float = 60.0,
                 api_key: Optional[str] = None):
        self.base_url = (base_url or os.environ.get("PLASTICRAFT_LOCAL_LLM_URL") or "").rstrip("/")
        if not self.base_url:
            raise LLMUnavailable("PLASTICRAFT_LOCAL_LLM_URL is not set")
        self.model = model or os.environ.get("PLASTICRAFT_LOCAL_LLM_MODEL", "local-instruct")
        self.name = f"local:{self.model}"
        self.timeout_s = timeout_s
        self._key = api_key or os.environ.get("PLASTICRAFT_LOCAL_LLM_KEY")

    def complete_json(self, *, system: str, user: str, schema: dict[str, Any], effort: str = "medium",
                      max_tokens: int = 4000) -> dict[str, Any]:
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "max_tokens": max_tokens,
            "response_format": {"type": "json_schema",
                                "json_schema": {"name": "plasticraft_output", "schema": schema, "strict": True}},
        }
        req = urllib.request.Request(f"{self.base_url}/chat/completions", data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json",
                                              **({"Authorization": f"Bearer {self._key}"} if self._key else {})},
                                     method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:  # noqa: S310 - configured URL
                data = json.loads(resp.read().decode())
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            raise LLMUnavailable(f"local model endpoint failed: {exc}") from exc
        try:
            text = data["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise LLMUnavailable("unexpected response from the local model endpoint") from exc
        return parse_json_object(text)
