"""Tool registry: typed specifications, approved versions and startup self-tests.

Every tool is a function ``(ctx, inputs) -> output`` with a JSON Schema for inputs and
outputs, the purposes it is approved for, the record kinds it may read, and the data label
of what it produces. The registry pins each tool's source digest in ``registry.lock.json``;
a tool whose code no longer matches its approved version is disabled until the lockfile is
regenerated deliberately::

    python -m plasticraft.tools.registry --lock

Self-tests run at startup on synthetic inputs with known answers. A tool that fails its
self-test is disabled with the reason recorded, and its pathway degrades visibly instead
of producing unverified numbers.
"""

from __future__ import annotations

import inspect
import json
import os
import sys
import time
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Optional

from ..schema import iter_errors
from ..util import sha256_hex

LOCKFILE = os.path.join(os.path.dirname(__file__), "registry.lock.json")


@lru_cache(maxsize=None)
def _implementation_digest(module: str) -> str:
    """Pin local helper code and the numeric engines used by the registered functions."""
    folder = Path(__file__).resolve().parent
    extra = {"research": ["meshes"], "motion_tools": ["motion", "fixtures"],
             "imaging": ["faces"], "preview": ["faces"], "wounds": ["clinical", "fixtures"]}
    files = [folder / (module + ".py"), folder / "context.py", folder.parent / "geometry.py"]
    if module == "knowledge":
        files.extend(sorted((folder.parent / "retrieval").glob("*.py")))
    if module == "wounds":
        files.append(folder.parent / "risk.py")
    files.extend(folder.parent / "synthetic" / (m + ".py") for m in extra.get(module, ()))
    return sha256_hex("\n".join(p.read_text(encoding="utf-8") for p in files))


class ToolInputError(Exception):
    """Inputs are well-formed JSON but cannot be processed (missing artifact, wrong view...)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class ToolSpec:
    name: str
    version: str
    routes: list[str]
    description: str
    func: Callable[[Any, dict], dict]
    input_schema: dict
    output_schema: dict
    permitted_uses: list[str]
    artifact_kinds: list[str] = field(default_factory=list)
    output_label: str = "measured"
    self_test: Optional[Callable[[], None]] = None
    gpu_seconds: float = 0.0
    stop_conditions: list[str] = field(default_factory=list)
    external: bool = False  # executed by an external worker that posts results back

    def source_digest(self) -> str:
        parts = []
        owner = getattr(self.func, "__module__", "") or ""
        if owner.startswith("plasticraft.tools."):
            parts.append(_implementation_digest(owner.rsplit(".", 1)[-1]))
        for fn in (self.func, self.self_test):
            if fn is None:
                continue
            try:
                parts.append(inspect.getsource(fn))
            except (OSError, TypeError):
                parts.append(getattr(fn, "__qualname__", repr(fn)))
        parts.append(json.dumps([self.version, self.input_schema, self.output_schema, self.permitted_uses,
                                 self.output_label], sort_keys=True))
        return "sha256:" + sha256_hex("\n".join(parts))

    def describe(self) -> dict[str, Any]:
        return {"name": self.name, "version": self.version, "routes": self.routes,
                "description": self.description, "permitted_uses": self.permitted_uses,
                "artifact_kinds": self.artifact_kinds, "output_label": self.output_label,
                "input_schema": self.input_schema, "output_schema": self.output_schema,
                "gpu_seconds": self.gpu_seconds, "stop_conditions": self.stop_conditions,
                "external": self.external}


class ToolRegistry:
    def __init__(self, *, enforce_lock: Optional[bool] = None):
        self._specs: dict[str, ToolSpec] = {}
        self._status: dict[str, str] = {}
        self._reasons: dict[str, str] = {}
        self._self_test_ms: dict[str, float] = {}
        if enforce_lock is None:
            enforce_lock = os.environ.get("PLASTICRAFT_DEV_UNLOCKED", "") not in ("1", "true", "yes")
        self.enforce_lock = enforce_lock

    # registration --------------------------------------------------------------------------
    def register(self, spec: ToolSpec) -> None:
        if spec.name in self._specs:
            raise ValueError(f"duplicate tool {spec.name}")
        self._specs[spec.name] = spec
        self._status[spec.name] = "approved"

    def get(self, name: str) -> Optional[ToolSpec]:
        return self._specs.get(name)

    def names(self) -> list[str]:
        return sorted(self._specs)

    def status(self, name: str) -> str:
        return self._status.get(name, "unknown")

    def reason(self, name: str) -> str:
        return self._reasons.get(name, "")

    def is_enabled(self, name: str) -> bool:
        return self._status.get(name) == "approved"

    def set_status(self, name: str, status: str, reason: str = "") -> None:
        if name not in self._specs:
            raise KeyError(name)
        self._status[name] = status
        self._reasons[name] = reason

    # validation ----------------------------------------------------------------------------
    @staticmethod
    def validate(schema: dict, value: Any) -> list[str]:
        return [str(e) for e in iter_errors(value, schema)]

    # approval ------------------------------------------------------------------------------
    def lock_snapshot(self) -> dict[str, dict[str, str]]:
        return {n: {"version": s.version, "source_digest": s.source_digest()} for n, s in sorted(self._specs.items())}

    def write_lock(self, path: str = LOCKFILE) -> dict:
        data = {"_comment": "Approved tool versions. Regenerate deliberately with "
                            "`python -m plasticraft.tools.registry --lock` after review.",
                "tools": self.lock_snapshot()}
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, sort_keys=True)
            fh.write("\n")
        return data

    def verify_lock(self, path: str = LOCKFILE) -> dict[str, str]:
        """Compare live tools with the lockfile; disable mismatches when enforcing."""
        problems: dict[str, str] = {}
        try:
            with open(path, encoding="utf-8") as fh:
                locked = json.load(fh).get("tools", {})
        except FileNotFoundError:
            locked = {}
            problems["*"] = "lockfile missing"
        for name, live in self.lock_snapshot().items():
            want = locked.get(name)
            if want is None:
                problems[name] = "not in lockfile"
            elif want.get("version") != live["version"]:
                problems[name] = f"version {live['version']} not approved (lock has {want.get('version')})"
            elif want.get("source_digest") != live["source_digest"]:
                problems[name] = "source changed since approval"
        if self.enforce_lock:
            for name, why in problems.items():
                if name in self._specs:
                    self.set_status(name, "unapproved_version", why)
        return problems

    def run_self_tests(self) -> dict[str, dict[str, Any]]:
        results: dict[str, dict[str, Any]] = {}
        for name, spec in sorted(self._specs.items()):
            if spec.self_test is None:
                # Every tool ships a self-test; one without cannot be approved for use.
                results[name] = {"ok": False, "detail": "no self-test declared", "ms": 0.0}
                self.set_status(name, "self_test_failed", "no self-test declared")
                continue
            t0 = time.perf_counter()
            try:
                spec.self_test()
                ok, detail = True, "passed"
            except Exception as exc:  # noqa: BLE001 - any failure disables the tool
                ok, detail = False, f"{type(exc).__name__}: {exc}"
            ms = (time.perf_counter() - t0) * 1000
            self._self_test_ms[name] = ms
            results[name] = {"ok": ok, "detail": detail, "ms": round(ms, 1)}
            if not ok:
                self.set_status(name, "self_test_failed", detail)
        return results

    def table(self) -> list[dict[str, Any]]:
        out = []
        for name, spec in sorted(self._specs.items()):
            d = spec.describe()
            d.update({"status": self.status(name), "status_reason": self.reason(name),
                      "source_digest": spec.source_digest(),
                      "self_test_ms": round(self._self_test_ms.get(name, 0.0), 1)})
            out.append(d)
        return out


def build_registry(*, run_self_tests: bool = True, enforce_lock: Optional[bool] = None,
                   knowledge: Any = None) -> ToolRegistry:
    """Register every built-in tool, verify the lockfile and run self-tests."""
    from . import imaging, knowledge as knowledge_tools, motion_tools, preview, research, wounds

    reg = ToolRegistry(enforce_lock=enforce_lock)
    for module in (imaging, wounds, research, motion_tools, preview):
        for spec in module.specs():
            reg.register(spec)
    for spec in knowledge_tools.specs(knowledge):
        reg.register(spec)
    reg.lock_problems = reg.verify_lock()  # type: ignore[attr-defined]
    reg.self_test_results = reg.run_self_tests() if run_self_tests else {}  # type: ignore[attr-defined]
    return reg


def _main(argv: list[str]) -> int:
    if "--lock" in argv:
        reg = build_registry(run_self_tests=True, enforce_lock=False)
        failed = {k: v for k, v in reg.self_test_results.items() if not v["ok"]}  # type: ignore[attr-defined]
        if failed:
            print("Refusing to lock: self-tests failed:", json.dumps(failed, indent=2))
            return 1
        reg.write_lock()
        print(f"Wrote {LOCKFILE} with {len(reg.names())} approved tools.")
        return 0
    reg = build_registry(run_self_tests=True)
    for row in reg.table():
        print(f"{row['name']:<22} {row['version']:<7} {row['status']:<18} {row['status_reason']}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(_main(sys.argv[1:]))
