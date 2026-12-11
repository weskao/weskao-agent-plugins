#!/usr/bin/env python3
"""Print a session's earlier skill / slash command / MCP / Agent calls as JSON, oldest first.

Reads the session transcript and its subagents' (`<session>/subagents/agent-*.jsonl`), so register.tsx can count what
ran before the mod loaded (a resume, an install mid-session). Each call:
  {"id", "kind", "name", "at", "ms", "outcome", "agent"?, "args"?}   (at = epoch ms; outcome ok | error)

  scan.py SESSION_ID [TRANSCRIPT]   # TRANSCRIPT defaults to <config dir>/projects/*/SESSION_ID.jsonl
"""
import glob
import json
import os
import re
import sys
from datetime import datetime

COMMAND = re.compile(r"<command-name>/?([^<\s]+)</command-name>")
ARGS = re.compile(r"<command-args>(.*?)</command-args>", re.S)
MCP = re.compile(r"^mcp__(.+?)__(.+)$")


def find(session_id: str) -> str | None:
    base = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    hits = glob.glob(os.path.join(base, "projects", "*", f"{session_id}.jsonl"))
    return max(hits, key=os.path.getmtime) if hits else None


def ms(iso: str | None) -> int | None:
    try:
        return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000) if iso else None
    except ValueError:
        return None


def trim(text: str) -> str | None:
    one = " ".join(text.split())
    return None if not one else one if len(one) <= 60 else one[:59] + "…"


def classify(name: str, data: dict) -> tuple[str, str, str | None] | None:
    if name == "Skill" and isinstance(data.get("skill"), str):
        return "skill", data["skill"], trim(data["args"]) if isinstance(data.get("args"), str) else None
    if name in ("Agent", "Task"):
        kind = data.get("subagent_type")
        return "agent", kind if isinstance(kind, str) and kind else "general-purpose", None
    m = MCP.match(name)
    return ("mcp", f"{m[1]}/{m[2]}", None) if m else None


def calls(path: str):
    """Yield the calls of one transcript file; a tool call's outcome and duration come from its tool_result row."""
    pending: dict[str, dict] = {}
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            # cheap prefilter: only tool calls, their results and command echoes matter
            if '"tool_use"' not in line and '"tool_result"' not in line and "<command-name>" not in line:
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            at = ms(r.get("timestamp"))
            content = (r.get("message") or {}).get("content")
            if at is None:
                continue
            agent = r.get("agentId") if r.get("isSidechain") else None
            if r.get("type") == "user" and isinstance(content, str):
                m = COMMAND.search(content)
                if m and r.get("uuid"):
                    a = ARGS.search(content)
                    yield {"id": r["uuid"], "kind": "command", "name": m[1], "at": at, "ms": 0, "outcome": "ok", **({"args": trim(a[1])} if a and trim(a[1]) else {})}
                continue
            if not isinstance(content, list):
                continue
            for b in content:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "tool_use" and r.get("type") == "assistant":
                    hit = classify(b.get("name", ""), b.get("input") or {})
                    if hit and b.get("id"):
                        kind, name, args = hit
                        call = {"id": b["id"], "kind": kind, "name": name, "at": at, "ms": 0, "outcome": "ok", **({"agent": agent} if agent else {}), **({"args": args} if args else {})}
                        pending[b["id"]] = call
                        yield call
                elif b.get("type") == "tool_result" and b.get("tool_use_id") in pending:
                    # the call was already yielded: the caller collects into a list before printing, so this lands
                    call = pending.pop(b["tool_use_id"])
                    call["ms"] = max(0, at - call["at"])
                    if b.get("is_error"):
                        call["outcome"] = "error"


def scan(path: str) -> list[dict]:
    found = list(calls(path))
    for sub in sorted(glob.glob(os.path.join(path[: -len(".jsonl")], "subagents", "agent-*.jsonl"))):
        found.extend(calls(sub))
    return sorted(found, key=lambda c: c["at"])


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: scan.py SESSION_ID [TRANSCRIPT]", file=sys.stderr)
        return 2
    # args may hold zh-TW: never let the locale pick the codec
    sys.stdout.reconfigure(encoding="utf-8")
    path = sys.argv[2] if len(sys.argv) > 2 else find(sys.argv[1])
    if not path or not os.path.isfile(path):
        print("[]")
        return 0
    json.dump(scan(path), sys.stdout, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
