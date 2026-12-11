import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scan  # noqa: E402

T0 = "2026-01-01T00:00:00.000Z"
T1 = "2026-01-01T00:00:02.500Z"
MS0 = 1767225600000


def use(uid, name, inp, ts=T0, **kw):
    return {"type": "assistant", "timestamp": ts, "isSidechain": False, "message": {"content": [{"type": "tool_use", "id": uid, "name": name, "input": inp}]}, **kw}


def result(uid, ts=T1, is_error=False, **kw):
    return {"type": "user", "timestamp": ts, "isSidechain": False, "message": {"content": [{"type": "tool_result", "tool_use_id": uid, "is_error": is_error}]}, **kw}


def write(path, records):
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(json.dumps(r) for r in records))


class ScanTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "sid.jsonl")

    def tearDown(self):
        self.dir.cleanup()

    def test_skill_mcp_agent_and_command_with_outcome_and_duration(self):
        write(self.path, [
            use("t1", "Skill", {"skill": "commit", "args": "  提交   訊息 "}),
            result("t1"),
            use("t2", "mcp__gh__pr_list", {}),
            result("t2", is_error=True),
            use("t3", "Agent", {"subagent_type": "Explore", "prompt": "x"}),
            use("t4", "Bash", {"command": "ls"}),
            {"type": "user", "uuid": "u1", "timestamp": T0, "message": {"content": "<command-name>/model</command-name>\n<command-args>opus</command-args>"}},
        ])
        out = scan.scan(self.path)
        self.assertEqual([(c["kind"], c["name"]) for c in out], [("skill", "commit"), ("mcp", "gh/pr_list"), ("agent", "Explore"), ("command", "model")])
        self.assertEqual(out[0], {"id": "t1", "kind": "skill", "name": "commit", "at": MS0, "ms": 2500, "outcome": "ok", "args": "提交 訊息"})
        self.assertEqual(out[1]["outcome"], "error")
        self.assertEqual(out[3]["args"], "opus")

    def test_subagent_file_calls_carry_the_agent_id(self):
        write(self.path, [use("t1", "Skill", {"skill": "a"})])
        os.makedirs(os.path.join(self.dir.name, "sid", "subagents"))
        write(os.path.join(self.dir.name, "sid", "subagents", "agent-x.jsonl"), [use("t9", "Skill", {"skill": "b"}, ts=T1, isSidechain=True, agentId="abc123")])
        out = scan.scan(self.path)
        self.assertEqual([(c["name"], c.get("agent")) for c in out], [("a", None), ("b", "abc123")])

    def test_bad_lines_and_missing_timestamps_are_skipped(self):
        with open(self.path, "w", encoding="utf-8") as f:
            f.write('{"tool_use" broken\n' + json.dumps(use("t1", "Skill", {"skill": "a"}, ts=None)))
        self.assertEqual(scan.scan(self.path), [])


if __name__ == "__main__":
    unittest.main()
