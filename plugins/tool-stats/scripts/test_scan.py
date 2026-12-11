import json
import os
import subprocess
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

    def test_tokens_exact_for_agents_estimated_for_mcp_none_for_skills(self):
        mcp_result = result("t2")
        mcp_result["message"]["content"][0]["content"] = [{"type": "text", "text": "x" * 401}]
        write(self.path, [
            use("t1", "Agent", {"subagent_type": "Explore"}), result("t1", toolUseResult={"totalTokens": 12345}),
            use("t2", "mcp__gh__pr_list", {}), mcp_result,
            use("t3", "Skill", {"skill": "a"}), result("t3"),
        ])
        self.assertEqual([c.get("tokens") for c in scan.scan(self.path)], [12345, 101, None])

    def test_bad_lines_and_missing_timestamps_are_skipped(self):
        with open(self.path, "w", encoding="utf-8") as f:
            f.write('{"tool_use" broken\n' + json.dumps(use("t1", "Skill", {"skill": "a"}, ts=None)))
        self.assertEqual(scan.scan(self.path), [])

    def test_annotations_are_lazy_so_python_3_9_can_import(self):
        # `str | None` evaluated at def time is a TypeError before 3.10 (macOS /usr/bin/python3 is 3.9)
        self.assertIsInstance(scan.find.__annotations__["return"], str)

    def test_valid_json_of_the_wrong_shape_skips_that_line_only(self):
        with open(self.path, "w", encoding="utf-8") as f:
            f.write("\n".join([
                '["tool_use"]',
                json.dumps(use("t1", "Skill", {"skill": "a"}, ts=123)),
                json.dumps({"type": "assistant", "timestamp": T0, "message": "tool_use"}),
                json.dumps(use("t2", "Skill", {"skill": "b"})),
            ]))
        self.assertEqual([c["name"] for c in scan.scan(self.path)], ["b"])

    def test_a_tool_name_that_is_not_a_string_skips_that_call_only(self):
        write(self.path, [use("t1", 123, {}), use("t2", ["Skill"], {"skill": "a"}), use("t3", "Skill", {"skill": "b"})])
        self.assertEqual([c["name"] for c in scan.scan(self.path)], ["b"])

    def test_an_input_that_is_not_an_object_skips_that_call_only(self):
        write(self.path, [use("t1", "Skill", ["skill"]), use("t2", "Agent", "x"), use("t3", "Skill", {"skill": "b"})])
        self.assertEqual([c["name"] for c in scan.scan(self.path)], ["b"])

    def test_an_id_that_is_not_a_string_skips_that_block_only(self):
        write(self.path, [use(["t1"], "Skill", {"skill": "a"}), use("t2", "Skill", {"skill": "b"}), result(["t2"]), result("t2", is_error=True)])
        self.assertEqual([(c["name"], c["outcome"]) for c in scan.scan(self.path)], [("b", "error")])

    def test_stdout_is_ascii_json_even_with_a_lone_surrogate(self):
        write(self.path, [use("t1", "Skill", {"skill": "a", "args": "\ud83d 提交"})])
        run = subprocess.run([sys.executable, scan.__file__, "user_test_001", self.path], capture_output=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(json.loads(run.stdout.decode("ascii"))[0]["args"], "\ud83d 提交")

    def test_the_mods_own_commands_and_pane_tool_are_not_counted(self):
        def cmd(uid, name):
            return {"type": "user", "uuid": uid, "timestamp": T0, "message": {"content": f"<command-name>{name}</command-name>"}}
        write(self.path, [
            cmd("u1", "/tool-stats"), cmd("u2", "tool-stats-open"), cmd("u3", "/tool-stats-export"), cmd("u4", "/model"),
            use("t1", "mcp__tool-stats__pane", {"action": "open"}), use("t2", "mcp__gh__pr_list", {}),
        ])
        self.assertEqual([c["name"] for c in scan.scan(self.path)], ["model", "gh/pr_list"])

    def test_only_the_newest_2000_calls_are_kept_oldest_first(self):
        write(self.path, [use(f"t{i}", "Skill", {"skill": f"s{i}"}, ts=f"2026-01-01T00:{i // 60:02d}:{i % 60:02d}.000Z") for i in range(2005)])
        out = scan.scan(self.path)
        self.assertEqual(len(out), 2000)
        self.assertEqual((out[0]["name"], out[-1]["name"]), ("s5", "s2004"))


if __name__ == "__main__":
    unittest.main()
