"""Tool gateway: the only path from an agent to a tool.

Each call is checked against the task's scoped token (task, tools, artifacts, expiry), the
tool's approval status, and its typed input schema; outputs are validated against the
output schema before anything downstream can read them. Every result carries provenance:
tool version and source digest, input digest, artifact digests, the evidence version
(snapshot digest) and the run revision it was computed for.
"""

from __future__ import annotations

import time
from typing import Any, Optional

from ..identity import ScopedTokenSigner
from ..util import Clock, digest
from .context import ToolContext
from .registry import ToolInputError, ToolRegistry

_REF_KEYS = {"artifact_ref", "artifact_refs", "ref", "refs", "pre_ref", "post_ref", "observed_ref"}


def referenced_artifacts(value: Any) -> list[str]:
    """Collect artifact references anywhere in a tool input."""
    found: list[str] = []

    def walk(v: Any, key: Optional[str] = None) -> None:
        if isinstance(v, dict):
            for k, x in v.items():
                walk(x, k)
        elif isinstance(v, list):
            for x in v:
                walk(x, key)
        elif isinstance(v, str) and key in _REF_KEYS:
            found.append(v)
    walk(value)
    return sorted(set(found))


class ToolCallError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class ToolGateway:
    def __init__(self, registry: ToolRegistry, signer: ScopedTokenSigner, *, store: Any = None,
                 clock: Optional[Clock] = None):
        self.registry = registry
        self.signer = signer
        self.store = store
        self.clock = clock or signer.clock

    def execute(self, *, token: dict, task: dict, tool: str, inputs: dict, ctx: ToolContext,
                actor: str = "agent") -> dict[str, Any]:
        t0 = time.perf_counter()
        spec = self.registry.get(tool)
        base = {"task_id": task["task_id"], "run_id": task["run_id"], "tool": tool,
                "revision": task["revision"], "executed_at": self.clock.now_str()}
        try:
            if spec is None:
                raise ToolCallError("unknown_tool", f"no tool named {tool}")
            refs = referenced_artifacts(inputs)
            ok, why = self.signer.verify(token, task_id=task["task_id"], tool=tool, artifacts=refs)
            if not ok:
                raise ToolCallError("scope_denied", why)
            if tool not in task.get("allowed_tools", []):
                raise ToolCallError("tool_not_granted", f"{tool} is not in this task's allowed tools")
            if not self.registry.is_enabled(tool):
                raise ToolCallError("tool_disabled", f"{tool}: {self.registry.status(tool)} "
                                                     f"{self.registry.reason(tool)}".strip())
            errs = self.registry.validate(spec.input_schema, inputs)
            if errs:
                raise ToolCallError("invalid_input", "; ".join(errs[:5]))
            ctx.tool_version = f"{spec.name}@{spec.version}"
            try:
                output = spec.func(ctx, inputs)
            except ToolInputError as exc:
                raise ToolCallError(exc.code, exc.message) from exc
            except ToolCallError:
                raise
            except Exception as exc:  # noqa: BLE001 - surfaced as a tool failure, never swallowed
                raise ToolCallError("tool_failure", f"{type(exc).__name__}: {exc}") from exc
            errs = self.registry.validate(spec.output_schema, output)
            if errs:
                raise ToolCallError("invalid_output", "; ".join(errs[:5]))
            result = {
                **base, "ok": True, "version": spec.version, "label": spec.output_label, "output": output,
                "provenance": {
                    "tool": spec.name, "version": spec.version, "source_digest": spec.source_digest(),
                    "inputs_digest": digest(inputs), "evidence_version": ctx.snapshot_digest,
                    "artifacts": {r: ctx.record_digest(r) for r in refs if r in ctx.refs},
                    "revision": task["revision"], "as_of": ctx.as_of,
                },
            }
        except ToolCallError as exc:
            result = {**base, "ok": False, "version": getattr(spec, "version", None),
                      "error": {"code": exc.code, "message": exc.message}}
        result["duration_ms"] = round((time.perf_counter() - t0) * 1000, 2)
        result["result_digest"] = digest({k: v for k, v in result.items() if k not in ("duration_ms", "executed_at")})
        if self.store is not None:
            self.store.audit(action="tool.call" if result["ok"] else "tool.error", actor=actor,
                             tenant_id=task.get("tenant_id"), run_id=task["run_id"],
                             detail={"tool": tool, "task_id": task["task_id"], "ok": result["ok"],
                                     "error": result.get("error"), "duration_ms": result["duration_ms"],
                                     "inputs_digest": digest(inputs)})
            self.store.metric(task["run_id"], task.get("route", ""), f"tool_ms:{tool}", result["duration_ms"])
        return result
