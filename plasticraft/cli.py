"""Command line: ``plasticraft <command>``.

    plasticraft serve                      # REST API + clinical workspace on http://127.0.0.1:8000
    plasticraft chat --as syn-patient-11   # chat in the terminal (switch users with /as)
    plasticraft scenarios --all            # end-to-end scenarios with checks
    plasticraft tools                      # tool registry (versions, digests, self-tests)
    plasticraft tokens                     # synthetic sign-in tokens for the demo directory
"""

from __future__ import annotations

import argparse
import sys
import textwrap
from typing import Optional

DEMO_START = "2026-12-01T11:00:00+08:00"


def _system(args: argparse.Namespace):
    from .system import PlastiCraft
    return PlastiCraft.from_environment(db_path=getattr(args, "db", None) or ":memory:", sim_time=getattr(args, "time", None) or DEMO_START)


# -- chat REPL -------------------------------------------------------------------------------------------
CHAT_HELP = """Commands:
  /as <token> [case]   switch user (tokens: plasticraft tokens)    /runs        runs in this conversation
  /run <RUN-id>        run state, trace and open questions          /time +10m   advance the simulated clock
  /esc                 open escalations                              /tick        deliver overdue escalations
  /ack <ESC-id>, /resolve <ESC-id> <text>                           /help, /quit
Anything else is sent to the conversation agent."""


def _print_reply(reply: dict) -> None:
    width = 100
    for para in reply["text"].split("\n"):
        print(textwrap.fill(para, width=width, initial_indent="  ", subsequent_indent="  ") if para else "")
    for card in reply.get("cards", []):
        t = card["type"]
        if t == "guidance":
            for c in card.get("contacts", []):
                print(f"  ☎ {c.get('label')}: {c.get('value')}")
        elif t == "question":
            opts = "; ".join(card.get("options") or [])
            print(f"  ? [{card['gap_id']}] {card['text']}" + (f"  ({opts})" if opts else ""))
        elif t == "run":
            b = card.get("budget") or {}
            print(f"  ▸ {card['run_id']} {card['state']} · revision {card['revision']} · rounds {b.get('rounds')}"
                  f" · calls {b.get('calls')}")
        elif t == "escalation":
            print(f"  ⚠ {card['escalation_id']} {card['severity']} · {card['state']} · ack by {card['ack_deadline']}")
        elif t == "approval":
            print(f"  ✎ reply “{card['confirm']}” to sign {card['run_id']} (revision {card['revision']})")
        elif t == "evidence":
            for it in card.get("items", [])[:3]:
                print(f"  ◆ {it['passage_id']} · {it['title'][:70]} · {it['locator']}")
        elif t == "patient_summary" and card.get("previews"):
            print(f"  ◻ labelled previews: {', '.join(card['previews'])}")


def chat(args: argparse.Namespace) -> int:
    sys_ = _system(args)
    conv = sys_.conversations
    state = {"principal": None, "conv": None}

    def switch(token: str, case: Optional[str] = None) -> None:
        try:
            p = sys_.principal(token)
        except Exception as exc:  # noqa: BLE001 - show the identity service's refusal
            print(f"  cannot sign in as {token}: {exc}")
            return
        st, c = conv.start(p, case_ref=case)
        if st != 201:
            print(f"  {c.get('reason') or c.get('error')}")
            return
        state.update(principal=p, conv=c["conversation_id"])
        print(f"— {p.display_name} [{p.role}] · {c['conversation_id']} · case {c.get('case_ref') or '—'}")
        _print_reply(c["messages"][-1])

    switch(args.as_token, args.case)
    print(CHAT_HELP)
    while True:
        try:
            line = input(f"\n{(state['principal'].role if state['principal'] else '?')}> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return 0
        if not line:
            continue
        if line in ("/quit", "/exit"):
            return 0
        if line == "/help":
            print(CHAT_HELP)
            continue
        if line.startswith("/as "):
            parts = line.split()
            switch(parts[1], parts[2] if len(parts) > 2 else None)
            continue
        if line.startswith("/time"):
            arg = line.split(maxsplit=1)[1] if " " in line else "+1m"
            n = int(arg.strip("+m"))
            sys_.clock.advance(minutes=n)
            print(f"  clock → {sys_.clock.now_str()}")
            continue
        if line == "/tick":
            changed = sys_.escalations.tick()
            print(f"  {len(changed)} escalation(s) moved to backup")
            continue
        if line == "/esc":
            for e in sys_.store.list_escalations(open_only=True):
                print(f"  {e['escalation_id']} {e['severity']} {e['state']} → {e['primary']} (backup {e['backup']}); "
                      f"ack by {e['ack_deadline']}")
            continue
        if line.startswith("/ack ") or line.startswith("/resolve "):
            parts = line.split(maxsplit=2)
            if parts[0] == "/ack":
                st, e = sys_.escalations.acknowledge(parts[1], state["principal"])
            else:
                st, e = sys_.escalations.resolve(parts[1], state["principal"], parts[2] if len(parts) > 2 else "")
            print(f"  {st}: {e.get('state') or e.get('reason') or e.get('error')}")
            continue
        if line == "/runs":
            c = sys_.store.get_conversation(state["conv"])
            for rid in c.get("run_ids", []):
                r = sys_.store.get_run(rid)
                print(f"  {rid} {r['state']} revision {r['revision']} — {r.get('state_reason', '')[:90]}")
            continue
        if line.startswith("/run "):
            r = sys_.supervisor.public(sys_.store.get_run(line.split()[1]))
            if not r:
                print("  not found")
                continue
            print(f"  {r['run_id']} {r['state']} revision {r['revision']} budget {r['budget_summary']['used']}")
            for t in r["trace"][-12:]:
                print(f"   [{t['seq']:02d}] r{t['round']} {t['node']:<14} {t['detail'][:110]}")
            continue
        st, resp = conv.send(state["conv"], state["principal"], line)
        if st != 200:
            print(f"  {st}: {resp}")
            continue
        _print_reply(resp["reply"])


# -- other commands --------------------------------------------------------------------------------------------
def tokens(_args: argparse.Namespace) -> int:
    from .identity import IdentityService
    for row in IdentityService().directory():
        print(f"{row['dev_token']:<24} {row['user_id']:<10} {row['role']:<15} {row['tenant_id']:<11} "
              f"{row['display_name']}")
    return 0


def tools(args: argparse.Namespace) -> int:
    from .tools.registry import _main as registry_main
    return registry_main(["--lock"] if args.lock else [])


def serve(args: argparse.Namespace) -> int:
    try:
        import uvicorn
    except ImportError:
        print("The API needs the 'api' extra: pip install 'plasticraft[api]'", file=sys.stderr)
        return 2
    from .api.app import create_app
    app = create_app(db_path=args.db or None, sim_time=args.time, seed=not args.no_seed)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="plasticraft", description="PlastiCraft — supervised multimodal agents for "
                                                                 "plastic and reconstructive surgery (synthetic data)")
    sub = ap.add_subparsers(dest="cmd")
    p = sub.add_parser("chat", help="chat in the terminal")
    p.add_argument("--as", dest="as_token", default="syn-patient-11", help="sign-in token (see `plasticraft tokens`)")
    p.add_argument("--case", default=None)
    p.add_argument("--time", default=DEMO_START, help="simulated clock start")
    p.add_argument("--db", default=None, help="SQLite file (default: in memory)")
    p.set_defaults(fn=chat)
    p = sub.add_parser("serve", help="run the REST API and web workspace")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--db", default=None)
    p.add_argument("--time", default=None, help="simulated clock start (default: demo timeline)")
    p.add_argument("--no-seed", action="store_true", help="start without demo runs")
    p.set_defaults(fn=serve)
    p = sub.add_parser("scenarios", help="run end-to-end scenarios", add_help=False)
    p.set_defaults(fn=None)
    p = sub.add_parser("tools", help="list the tool registry")
    p.add_argument("--lock", action="store_true", help="re-approve tool versions (writes registry.lock.json)")
    p.set_defaults(fn=tools)
    p = sub.add_parser("tokens", help="list synthetic sign-in tokens")
    p.set_defaults(fn=tokens)
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "scenarios":
        from .engine import main as engine_main
        return engine_main(argv[1:])
    args = ap.parse_args(argv)
    if getattr(args, "fn", None) in (chat, tokens):
        from .system import demo_mode
        if not demo_mode():
            print("The synthetic chat and token commands require demo mode.", file=sys.stderr)
            return 2
    if not getattr(args, "fn", None):
        ap.print_help()
        return 2
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
