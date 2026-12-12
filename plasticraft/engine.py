"""Scenario engine: run the end-to-end scenarios and print their checks.

    python -m plasticraft.engine --all
    python -m plasticraft.engine --scenario risk_preview -v
    python -m plasticraft.engine --list
    python -m plasticraft.engine --all --json results.json

Exit status is 0 when every check passes.
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Optional

from .scenarios import SCENARIOS, run_scenario

GREEN, RED, DIM, BOLD, RESET = "\033[32m", "\033[31m", "\033[2m", "\033[1m", "\033[0m"


def _c(text: str, code: str, color: bool) -> str:
    return f"{code}{text}{RESET}" if color else text


def print_result(r: dict, *, verbose: bool, color: bool) -> None:
    passed = sum(ch["ok"] for ch in r["checks"])
    mark = _c("PASS", GREEN, color) if r["ok"] else _c("FAIL", RED, color)
    print(f"{mark}  {r['name']:<24} {r['pathway']:<12} {passed}/{len(r['checks'])} checks  "
          f"{_c(str(r['duration_ms']) + ' ms', DIM, color)}")
    if verbose:
        print(f"      {_c(r['title'], BOLD, color)}")
        if r.get("summary"):
            print(f"      {_c(' '.join(r['summary'].split()), DIM, color)}")
    for ch in r["checks"]:
        if verbose or not ch["ok"]:
            sym = _c("✓", GREEN, color) if ch["ok"] else _c("✗", RED, color)
            line = f"      {sym} {ch['name']}"
            if not ch["ok"] or verbose:
                detail = ch["detail"].replace("\n", " ")
                line += _c(f"  — {detail[:160]}", DIM, color) if detail else ""
            print(line)
    if verbose:
        for run in r["runs"]:
            b = run["budget"]
            print(f"      {_c('run', DIM, color)} {run['run_id']} → {run['state']} (revision {run['revision']}; "
                  f"rounds {b['rounds']}, calls {b['calls']})")


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="plasticraft-engine", description=__doc__.split("\n\n")[0])
    ap.add_argument("--all", action="store_true", help="run every scenario")
    ap.add_argument("--scenario", action="append", default=[], help="run one scenario (repeatable)")
    ap.add_argument("--tag", action="append", default=[], help="run scenarios with this tag (repeatable)")
    ap.add_argument("--list", action="store_true", help="list scenarios")
    ap.add_argument("--json", metavar="PATH", help="write full results as JSON")
    ap.add_argument("-v", "--verbose", action="store_true", help="show every check and run")
    ap.add_argument("--no-color", action="store_true")
    args = ap.parse_args(argv)
    color = sys.stdout.isatty() and not args.no_color
    if args.list:
        for sc in SCENARIOS.values():
            print(f"{sc.name:<24} {sc.pathway:<12} {sc.title}  [{', '.join(sc.tags)}]")
        return 0
    names = list(args.scenario)
    if args.tag:
        names += [n for n, sc in SCENARIOS.items() if set(args.tag) & set(sc.tags) and n not in names]
    if args.all:
        names = list(SCENARIOS)
    if not names:
        ap.print_help()
        return 2
    unknown = [n for n in names if n not in SCENARIOS]
    if unknown:
        print(f"unknown scenario(s): {', '.join(unknown)}; use --list", file=sys.stderr)
        return 2
    results = []
    for n in names:
        r = run_scenario(n)
        results.append(r)
        print_result(r, verbose=args.verbose, color=color)
    n_checks = sum(len(r["checks"]) for r in results)
    failed = [ch for r in results for ch in r["checks"] if not ch["ok"]]
    ok = not failed
    summary = (f"{len(results)} scenario(s), {n_checks} checks: "
               + ("all passed" if ok else f"{len(failed)} failed"))
    print(_c(summary, GREEN if ok else RED, color))
    if args.json:
        with open(args.json, "w", encoding="utf-8") as fh:
            json.dump({"ok": ok, "scenarios": results}, fh, ensure_ascii=False, indent=2)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
