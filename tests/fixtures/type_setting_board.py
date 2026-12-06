from __future__ import annotations

import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from aim_next.release_chart import update_stands
from fixtures.scale_1250 import Seed
from tools.scale_1250 import served


class TypeBoard(Seed):
    def populate(self):
        self.command("workspace.create", {"id": "w", "title": "Field work", "team": ["reader", "worker"]})
        self.first = self.topic("target")
        chart = {"version": 1, "kind": "dev_releases", "gap_cap_minutes": 60, "lead_cap_minutes": 120,
                 "releases": [{"release": n, "deployed_ms": 1_800_000_000_000 + n * 600_000,
                               "gap_minutes": 10, "median_10_minutes": 10, "lead_minutes": 20,
                               "items": [{"number": n, "title": "File the field notes", "first_build_ms": None}]}
                              for n in range(120, 132)]}
        self.command("stack.cover", {"nature": "Tracking", "stands": update_stands("The field notes are ready.", chart)},
                     {"message_id": self.first}, {"cover_revision": 0})
        for n in range(self.count - 1):
            self.post("target", f"Filed note {n + 1}.", self.first)
        self.topic("choices")
        topic_ref = {"topic_id": "choices"}
        version = self.view("topic", topic_ref)["topic"]["version"]
        self.command("participation.set", {"actor_id": "worker", "present": True}, topic_ref,
                     {"topic_revision": version})
        ask_words = "Choose a time for the field review."
        ask = self.command("message.post", {
            "body": ask_words, "intent": "ask", "addressees": ["reader"],
            "divergence_reason": "Keep the field review choice together.",
            "ask_wait": {"root_id": None, "cover_revision": 0, "questions": [
                {"actor_id": "reader", "text": ask_words, "options": ["Morning", "Afternoon"],
                 "default": "Morning", "reason": None}
            ]}
        }, topic_ref, actor="worker")
        self.ask = self.remember("choices", ask_words, ask, addressees=["reader"])
        root_ref = {"message_id": self.ask}
        wording = ("Which time should the field team use when it reviews the notes with the workshop group? "
                   "Please read the schedule before answering.\n\n"
                   "The team needs time to read the *field notes* and compare the replies. "
                   "Please leave the original `survey.txt` in the Notebook alongside the corrected copy. " * 4)
        current = self.view("dossier_cover", root_ref)["cover_revision"]
        self.command("stack.cover", {"nature": "Decision", "stands": wording}, root_ref,
                     {"cover_revision": current}, actor="worker")
        self.title = ("Field notes and the workshop schedule " * 10)[:200].strip()
        self.command("stack.name", {"name": self.title}, root_ref, {"name_revision": 0}, actor="owner")
        record = self.command("message.post", {"body": "The schedule is in the Notebook.", "reply_to": self.ask,
                              "reply_without_quote": "Fixture record entry."}, topic_ref, actor="worker")
        self.remember("choices", "The schedule is in the Notebook.", record, self.ask)
        self.command("stack.level", {"level": "folded"}, root_ref, {"level_revision": 0}, actor="reader")
        self.command("memory.create", {"title": "Field notebook", "body": "The archive is open.\n\n"
                     "## Notes from the field\n\nRead the *corrected* text beside `survey.txt`.",
                     "attachments": [], "references": []},
                     {"item_id": "type-notebook", "owner_scope": {"kind": "workspace", "id": "w"}},
                     {"item_revision": 0})


fixture = TypeBoard(sys.argv[1])
with served(fixture.root) as facts:
    print(json.dumps({"origin": facts["origin"], "ask": fixture.ask, "title": fixture.title}), flush=True)
    sys.stdin.read()
