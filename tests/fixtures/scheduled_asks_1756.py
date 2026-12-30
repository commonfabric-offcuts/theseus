from __future__ import annotations

"""Mix a real Research completion, manual Ask, scheduled actions and results."""
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
import coming_up_1641 as actions
import wiki_completion_1604 as completion
from test_schedule_timing import utc_ms


def seed(case):
    def command(kind, operation, args, target, expected=None, *, sender="owner"):
        if operation == "finish-15":
            with patch("aim_next.knowledge_pages._now_ms", return_value=utc_ms("2026-12-15T14:30:00Z")):
                case.committed(case.command("knowledge.wiki_page_create", dict(name="Pier 3", kind="Place",
                    instructions="", attachments=[], photo_ref=None, allow_duplicate=False), target))
        return case.command(kind, args, target, expected, actor=sender, op=operation)

    review = completion.setup(case.store, command, "agent-a", "owner", True, False)
    # Keep both result replies outside the feed's initial viewport. Reading a
    # visible result in the feed would legitimately clear its notice.
    for index in range(12):
        case.post(f"Earlier harbor report {index + 1}", actor="agent-a")
    ids = actions.seed(case)
    for index in range(12):
        case.post(f"Later harbor report {index + 1}", actor="agent-a")
    question = "Run Check the lamp timers now?"
    ids["manual"] = case.post(question, actor="agent-a", intent="ask", addressees=["owner"],
        ask_wait=dict(root_id=None, cover_revision=0, questions=[
            dict(actor_id="owner", text=question, options=["Run", "Skip"], default="Skip", reason=None)]))
    return dict(ids, review=review)


if __name__ == "__main__":
    actions.main(seed)
