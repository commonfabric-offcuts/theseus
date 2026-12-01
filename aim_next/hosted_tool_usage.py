"""Counts derived from completed Codex tool items, with no command or output retained."""

from collections import Counter
from functools import lru_cache
from pathlib import PurePath
import shlex

TOOL_KINDS = ("shell", "edit", "read", "web", "mcp", "theseus")
TOOL_TYPES = {"fileChange": "edit", "imageView": "read", "webSearch": "web", "mcpToolCall": "mcp"}
READ_ACTIONS = ("read", "listFiles", "search")
CLI_OPTIONS = ("--profile", "--broker", "--outbox")


@lru_cache(maxsize=1)
def cli_verbs():
    from .cli import verb_names
    return verb_names()


def _words(command):
    words = shlex.shlex(command, posix=True)
    words.whitespace_split = True
    words.commenters = ""
    return words


def _verb(command, cli):
    if not isinstance(command, str) or ("aim-next" not in command and cli not in command):
        return None
    # Only read through the verb. The rest can include a literal stdin body
    # whose apostrophes and quoting are not shell syntax.
    try:
        words = _words(command)
        executable = next(words, "")
        if PurePath(executable).name in ("bash", "sh", "zsh"):
            if next(words, "") not in ("-c", "-lc", "-cl"):
                return None
            words = _words(next(words, ""))
            executable = next(words, "")
        if PurePath(executable).name in ("python", "python3"):
            executable = next(words, "")
            while executable in ("-I", "-B", "-E", "-s"):
                executable = next(words, "")
        if executable not in (cli, "aim-next"):
            return None
        for word in words:
            option, equals, _ = word.partition("=")
            if option in CLI_OPTIONS:
                if not equals:
                    next(words, None)
            elif word != "--json":
                return word if word in cli_verbs() else None
    except ValueError:
        return None
    return None


class ToolUsage:
    def __init__(self):
        self.kinds = Counter()
        self.verbs = Counter()
        self.seen = set()

    def add(self, item, cli):
        item_id, item_type = item.get("id"), item.get("type")
        if not isinstance(item_id, str) or not item_id or item_id in self.seen or not isinstance(item_type, str):
            return
        kind = TOOL_TYPES.get(item_type)
        if item_type == "commandExecution":
            actions = item.get("commandActions")
            actions = [action for action in actions if type(action) is dict] if type(actions) is list else []
            verbs = []
            if item.get("status") != "declined":
                verbs = [verb for action in actions if (verb := _verb(action.get("command"), cli))]
                if not verbs and (verb := _verb(item.get("command"), cli)):
                    verbs.append(verb)
            if verbs:
                kind = "theseus"
                self.verbs.update(verbs)
            else:
                kind = "read" if actions and all(action.get("type") in READ_ACTIONS for action in actions) else "shell"
        if kind is not None:
            self.seen.add(item_id)
            self.kinds[kind] += 1

    def counts(self):
        return {"kinds": dict(self.kinds), "theseus_verbs": dict(self.verbs)}
