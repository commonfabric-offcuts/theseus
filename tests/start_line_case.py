from __future__ import annotations

"""The start line (docs/tools.md, "Start line"): tools/start_line.py run as a coordinator runs it, through the real
`bin/aim-next` of this checkout against a temporary instance, with a stand-in brief-writer.

Every outcome, item and word here is invented: outcome w1 ("Isolated test") is owner's, agent-a its coordinator and
agent-b a member; its items are about a kite club's pages."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta
import io
import json
import os
from pathlib import Path
import subprocess
import sys

from aim_next.profile import write_profile
from test_agent_verbs import AgentVerbCase
from tools import start_line

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools" / "start_line.py"
CLI = ROOT / "bin" / "aim-next"

# The stand-in brief-writer: each run leaves a folder of its own under RUNS, and it checks what it was given (the
# live checkout as its working directory, each expected word in its prompt; a word written "@N:words" is expected of
# its Nth run only, counting from 0), failing loudly (exit 4) when it was not; then it prints its line, or fails with
# the code it was told to.
WRITER = '''import os, sys
runs, surface, line, code = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
prompt = sys.stdin.read()
run = len(os.listdir(runs))
os.mkdir(os.path.join(runs, "run-%04d" % run))
if os.path.realpath(os.getcwd()) != os.path.realpath(surface):
    sys.stderr.write("ran in " + os.getcwd())
    sys.exit(4)
expected = [word.split(":", 1)[1] if word.startswith("@") else word for word in sys.argv[5:]
            if not word.startswith("@") or word.split(":", 1)[0] == "@%d" % run]
missing = [word for word in expected if word not in prompt]
if missing:
    sys.stderr.write("the prompt lacks " + repr(missing))
    sys.exit(4)
sys.stdout.write(line)
sys.exit(code)
'''
LINE = "The string page shows each kite's string length beside its name; the reel page stays as it is."
# The time is passed in, never read from the clock: a line opened at T0 stands open for the default 15 minutes, to
# 16:35:30, which the post states rounded up to the minute: 4:36 Pacific.
T0 = "2026-11-16T16:20:30-08:00"
ENDS = "2026-11-16T16:36-08:00"
BEFORE = "2026-11-16T16:35:59-08:00"
LATE = "2026-11-17T09:00:00-08:00"


def sentence(clock):
    return "a \U0001f44d, or nothing by %s, builds it as written; anything you write, I rewrite the line and post it again" % clock


def posted(line, number, title, clock, ends, kept=False, ask=False):
    """A start line's post as the owner reads it: the line, the sentence under it, what it is and when it ends. A line
    posted again for a 👎 asks "say what to change" between the line and the sentence."""
    return '%s\n\n%s%s\n\nStart line for %d, "%s": what its build will make.%s Its window ends %s.' % (
        line, "say what to change\n\n" if ask else "", sentence(clock), number, title,
        " Kept with the item's work; the owner is not told." if kept else "", ends)


def rewritten(line, number, title, clock, ends, ask=False):
    """Core shows the agent's explanation before the entire revised start line."""
    return "> This start line responds to the entire correction.\n\n" + posted(line, number, title, clock, ends, ask=ask)


# A writer that, while it writes, runs a second open of the same item, whose line is recorded first: two opens racing
# on one revision.
RACING_WRITER = '''import subprocess, sys
argv = sys.argv[1:]
sys.stdin.read()
inner = subprocess.run(argv, capture_output=True, text=True)
if inner.returncode != 0:
    sys.stderr.write("the racing open failed: " + inner.stderr)
    sys.exit(5)
sys.stdout.write("The slower line, never posted.")
'''


class StartLineCase(AgentVerbCase):
    def setUp(self):
        super().setUp()
        place = Path(self.temp.name).resolve()
        path = place / "owner.json"
        write_profile(path, str(self.path.resolve()), "test-instance", "owner", binding=self.binding)
        self.profiles["owner"] = path
        self.surface = place / "live"
        (self.surface / "web").mkdir(parents=True)
        (self.surface / "web" / "strings.mjs").write_text("export const strings = [];\n")
        git = ["git", "-C", str(self.surface), "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid"]
        for step in (["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "a kite club"]):
            subprocess.run(git + step, check=True, capture_output=True)
        self.writer = place / "writer.py"
        self.writer.write_text(WRITER)
        self.writer_runs = place / "writer-runs"
        self.writer_runs.mkdir()
        self.ok("pipeline-on", "w1")

    def ok(self, *argv, actor="agent-a", stdin=b"", expected_warning=""):
        code, out, err = self.run_cli(*argv, actor=actor, stdin=stdin)
        self.assertEqual((code, err), (0, expected_warning), out)
        return out

    def numbered_kite(self, n):
        # These intentionally similar titles trigger the duplicate advisory.
        matches = {1: [(1, "Kite page 0", 58)], 2: [(2, "Kite page 1", 55), (1, "Kite page 0", 55)]}
        return self.add("Kite page %d" % n, "Show kite page %d." % n, actor="owner", duplicates=matches.get(n, ()))

    def add(self, title, words, actor="agent-a", *, duplicates=()):
        warning = "".join("Possible duplicate • %d  %s [now · %d/100]\n" % match for match in duplicates)
        out = self.ok("add", "w1", "--title", title, "--section", "now", "--note", "from the kite club's list", "-",
                      actor=actor, stdin=words.encode("utf-8"), expected_warning=warning)
        return int(out.split()[1])

    def tool(self, *argv, actor="agent-a"):
        answer = subprocess.run([sys.executable, "-I", "-B", str(TOOL)] + list(argv[:2]) + [
            "--cli", str(CLI), "--profile", str(self.profiles[actor]), "--python", sys.executable] + list(argv[2:]),
            capture_output=True, text=True)
        return answer.returncode, json.loads(answer.stdout) if answer.stdout.strip() else None, answer.stderr

    def open_line(self, number, *flags, line=LINE, code=0, topic="t1", expect=(), now=T0):
        return self.tool("open", "w1", str(number), "--topic", topic, "--surface", str(self.surface), "--now", now, *flags,
                         "--", sys.executable, "-I", str(self.writer), str(self.writer_runs), str(self.surface), line, str(code), *expect)

    def opened(self, number, *flags, line=LINE, expect=(), now=T0):
        code, result, err = self.open_line(number, *flags, line=line, expect=expect, now=now)
        self.assertEqual((code, err), (0, ""), result)
        return result

    def open_slowly(self, number, start, seconds, *flags, line=LINE, expect=()):
        """open as the coordinator runs it, with --now left out, in this process on a clock of the test's own: it reads
        start until the writer runs and moves on by seconds with each writer run, a writer that takes that long."""
        runs = self.runs()

        def clock():
            return datetime.fromisoformat(start) + timedelta(seconds=seconds * (self.runs() - runs))
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = start_line.main(["open", "w1", str(number), "--cli", str(CLI), "--profile", str(self.profiles["agent-a"]),
                                    "--python", sys.executable, "--topic", "t1", "--surface", str(self.surface)] + list(flags) + [
                                    "--", sys.executable, "-I", str(self.writer), str(self.writer_runs), str(self.surface), line, "0"]
                                   + list(expect), clock=clock)
        self.assertEqual((code, err.getvalue()), (0, ""), out.getvalue())
        return json.loads(out.getvalue())

    def cut(self, number, now=LATE):
        return self.tool("cut", "w1", str(number), "--now", now)

    def cut_ok(self, number, now=LATE):
        code, result, err = self.cut(number, now)
        self.assertEqual((code, err), (0, ""), result)
        return result

    def waiting(self, number, now, until):
        """The cut at now builds nothing and posts nothing: the newest line stands open until until."""
        before = self.count()
        code, result, err = self.cut(number, now)
        self.assertEqual((code, result, self.count()), (1, None, before), err)
        self.assertIn("refused: waiting until %s: start line " % until, err)

    def unworked(self, number, reply, now=LATE):
        """The cut at now builds nothing and posts nothing: the owner wrote reply, which no line works in yet."""
        before = self.count()
        code, result, err = self.cut(number, now)
        self.assertEqual((code, result, self.count()), (1, None, before), err)
        self.assertIn("refused: owner wrote %s under the start line of %d, a correction no line works in yet" % (reply, number), err)

    def runs(self):
        """How many times the writer ran."""
        return len(os.listdir(str(self.writer_runs)))

    def message(self, message_id):
        return self.sql("SELECT topic_id,author_id,body,addressees,intent,reply_to FROM messages WHERE id=?", (message_id,))[0]

    def told(self, message_id):
        """Who the message was delivered to by name; a topic's participants also get it as the topic's (subscription)."""
        return [row[0] for row in self.sql("SELECT DISTINCT d.recipient_id FROM deliveries d JOIN delivery_reasons r ON r.delivery_id=d.id "
                                           "WHERE d.message_id=? AND r.reason<>'subscription' ORDER BY d.recipient_id", (message_id,))]

    def count(self):
        return self.sql("SELECT count(*) FROM messages")[0][0]

    def reply(self, message_id, words, actor="owner"):
        passage = ("--exchange", "Start line", "--without-quote", "Responding to the entire start line.") if actor == "agent-b" else ()
        self.ok("post", "t1", "--reply-to", message_id, *passage, "-", actor=actor, stdin=words.encode("utf-8"))
        return self.sql("SELECT id FROM messages ORDER BY seq DESC LIMIT 1")[0][0]

    def post(self, words, actor="agent-b"):
        reason = ("--divergence-reason", "Separate item source") if actor == "agent-b" else ()
        self.ok("post", "t1", *reason, "-", actor=actor, stdin=words.encode("utf-8"))
        return self.sql("SELECT id FROM messages ORDER BY seq DESC LIMIT 1")[0][0]

    def hold(self, message_id, actor="owner"):
        """Its author opens the message in Edit, which holds it from agents until they leave the edit."""
        self.committed(self.command("message.edit_open", {"holder": "kite-laptop"}, target={"message_id": message_id}, actor=actor))
        return lambda: self.committed(self.command("message.edit_close", {"holder": "kite-laptop"}, target={"message_id": message_id}, actor=actor))

    def edit(self, number, **words):
        version = self.sql("SELECT version FROM pipeline_items WHERE number=?", (number,))[0][0]
        self.committed(self.command("pipeline.item_edit", words, target={"workspace_id": "w1", "number": number},
                                    expected={"item_revision": version}, actor="agent-a"))
