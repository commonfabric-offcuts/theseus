from __future__ import annotations

"""Compose the existing Wiki edits under the command's single savepoint."""

import json
import uuid
from functools import partial

from .contract import Refusal
from .invite import name_key
from .knowledge import RECALL_READABLE
from .knowledge_pages import PAGE_DESCRIPTION, _label, wiki_record_key
from .wiki_build_input import build_args
from .wiki_frame import MEMBERSHIP
from .wiki_recording import require_page_recording, require_wiki_recording


# Start with readable membership, including the origin check on linked pages.
# Page Descriptions are counted separately from section facts.
COUNTS = """
WITH pages AS (SELECT p.id,p.workspace_id,p.topic_id,p.name """ + MEMBERSHIP + """{writer_access})
SELECT (SELECT count(*) FROM pages),
       count(*) FILTER (WHERE f.kind<>'task' AND NOT (""" + PAGE_DESCRIPTION + """)),
       count(*) FILTER (WHERE f.kind='task')
FROM pages p CROSS JOIN knowledge_facts f INDEXED BY knowledge_page_facts
  ON f.about=p.id AND f.workspace_id=p.workspace_id AND f.state='current'
"""
# Match the visibility of Proposed. The target index confines the query to
# this Wiki while holding the writer.
PROPOSED = """
SELECT count(*) FROM knowledge_links link INDEXED BY knowledge_link_target
CROSS JOIN knowledge_facts f ON f.id=link.fact_id
WHERE link.target_kind='wiki' AND link.target_id=:wiki AND link.rel='proposed_for'
  AND f.workspace_id=:workspace AND f.state='proposed' AND (f.about IS NULL OR EXISTS (
    SELECT 1 FROM knowledge_pages p JOIN workspaces w ON w.id=p.workspace_id
    WHERE p.id=f.about AND """ + RECALL_READABLE + """{writer_access}))
"""


def _totals(db, actor, wiki, *, writer=None):
    # A delegated completion may count only origins readable by both
    # participants. Unplaced proposals belong to the already checked Wiki.
    access = "" if writer is None else " AND " + RECALL_READABLE.replace(":actor", ":writer")
    params = {"wiki": wiki["id"], "actor": actor, "workspace": wiki["workspace_id"], "writer": writer}
    pages, facts, tasks = db.execute(COUNTS.format(writer_access=access), params).fetchone()
    proposed = db.execute(PROPOSED.format(writer_access=access), params).fetchone()[0]
    return dict(pages=pages, facts=facts, tasks=tasks, proposed=proposed)


class WikiBuild:
    def _view_wiki_totals(self, db, actor, args):
        wiki = self._wiki(db, actor, args.get("wiki_id"))
        return dict(instance_id=self.instance_id, **_totals(db, actor, wiki))

    def _command_wiki_build(self, db, actor, envelope):
        target = envelope["target"]
        for key in target:
            if key != "wiki_id":
                raise Refusal("INVALID_ARGUMENT", f"Unknown Wiki build key at target.{key}")
        wiki = self._wiki(db, actor, target.get("wiki_id"))
        require_wiki_recording(db, actor, wiki)
        self._refuse_if_closed(db, actor, wiki["workspace_id"])
        spec = build_args(envelope["args"])
        build = _Build(self, db, actor, envelope["operation_id"], wiki, spec["source"])
        pages = [build.page(page) for page in spec["pages"]]
        for step in (build.views, build.description, build.facts, build.tasks, build.notes):
            for page in pages:
                step(*page)
        return {"pages": [row for _, _, row in pages], "totals": _totals(db, actor, wiki)}, build.affected


class _Build:
    def __init__(self, store, db, actor, operation, wiki, source):
        self.store, self.db, self.actor = store, db, actor
        self.operation, self.wiki, self.source = operation, wiki, source
        self.affected = []
        self.placed = set()

    def apply(self, handler, target, args, *, separate=False, **expected):
        # Two acts on the same target need distinct history IDs. Give the
        # empty Notes initialization its own ID so the visible edit points
        # at the recorded operation and its timestamp.
        operation = "wiki-step-" + uuid.uuid4().hex if separate else self.operation
        result, affected = handler(self.db, self.actor, dict(operation_id=operation, target=target,
                                                             args=args, expected=expected))
        self.affected.extend(affected)
        return result

    def page(self, spec):
        name = spec["name"]
        matches = self.db.execute(
            "SELECT p.id,p.workspace_id " + MEMBERSHIP + " AND p.name_key=:name LIMIT 2",
            {"wiki": self.wiki["id"], "actor": self.actor, "name": name_key(name)},
        ).fetchall()
        if len(matches) > 1:
            raise Refusal("DUPLICATE_PAGE", f"More than one page in this Wiki is named {name}")
        if matches:
            if matches[0]["workspace_id"] != self.wiki["workspace_id"]:
                raise Refusal("FORBIDDEN", "Build a linked page in its own outcome")
            page_id = matches[0]["id"]
            require_page_recording(self.db, self.actor, page_id)
        else:
            args = dict(name=name, kind=spec.get("kind", "Guide"), allow_duplicate=True,
                        instructions="", attachments=[], photo_ref=None)
            # Page creation opens empty Notes. Only a later edit needs
            # that initialization to have a separate history ID.
            page_id = self.apply(self.store._command_knowledge_wiki_page_create,
                                 {"wiki_id": self.wiki["id"]}, args, separate=bool(spec.get("notes")))["page_id"]
        page = self.store._wiki_page(self.db, self.actor, page_id)
        row = dict(page_id=page_id, name=page["name"], created=not matches, views_set=0, facts_added=0,
                   facts_kept=0, tasks_added=0, tasks_kept=0, notes_changed=False)
        return spec, page, row

    def views(self, spec, page, row):
        for section in spec["sections"]:
            if "view" in section:
                name = section["name"]
                current = self.store._page_view_setting(self.db, page["id"], name)
                saved = self.apply(self.store._command_knowledge_page_view_set, {"page_id": page["id"]},
                                   dict(section["view"], section=name),
                                   view_revision=current["view_revision"] if current else 0)
                row["views_set"] += int(saved["changed"])

    def description(self, spec, page, row):
        if "description" not in spec:
            return
        old = self.store._page_description(self.db, page)
        save = partial(self.store._command_knowledge_page_description_set,
                       sources=[{"kind": "message", "ref": self.source}])
        result = self.apply(save, {"wiki_id": self.wiki["id"], "page_id": page["id"]},
                            dict(words=spec["description"], fact_id=old and old["fact_id"]),
                            fact_revision=old["fact_revision"] if old else 0)
        if result["description"]:
            self.placed.add(result["description"]["fact_id"])

    def facts(self, spec, page, row):
        for section in spec["sections"]:
            for fact in section.get("facts", []):
                added = self.fact(page, section["name"], fact)
                row["facts_added" if added else "facts_kept"] += 1

    def tasks(self, spec, page, row):
        for section in spec["sections"]:
            for task in section.get("tasks", []):
                added = self.task(page, section["name"], task)
                row["tasks_added" if added else "tasks_kept"] += 1

    def words(self, entry):
        return dict(subject=entry["subject"], words=entry["words"],
                    sources=[{"kind": "message", "ref": entry.get("source", self.source)}])

    def fact(self, page, section, fact):
        field = _label(fact.get("field", "Note"), "Field")
        found = self.db.execute(
            "SELECT id,revision FROM knowledge_facts INDEXED BY knowledge_page_facts "
            "WHERE about=? AND state='current' AND section=? AND workspace_id=? AND field=? "
            "AND subject=? AND words=? AND kind<>'task' LIMIT 1",
            (page["id"], section, page["workspace_id"], name_key(field), fact["subject"], fact["words"]),
        ).fetchone()
        if found:
            # A keeper can link a previously filed answer on a later run.
            if "answers" in fact:
                _, changes = self.store._link_direct_answer(
                    self.db, self.actor, found["id"], found["revision"], fact["answers"])
                self.affected.extend(changes)
            self.remember_fact(section, field, found["id"])
            return False
        args = self.words(fact)
        args.update({k: fact[k] for k in ("kind", "unchecked", "answers") if k in fact})
        new = self.apply(self.store._command_knowledge_add, {"topic_id": self.wiki["topic_id"]}, args)
        placement = dict(page_id=page["id"], field=field, section=section)
        placement.update({k: fact[k] for k in ("value", "date_ms", "cardinality") if k in fact})
        start = len(self.affected)
        self.apply(self.store._command_knowledge_place, {"fact_id": new["fact_id"]}, placement,
                   separate=True, fact_revision=new["fact_revision"])
        # A single-value field may replace an old value. Never lose another
        # row of this file or silently overwrite another subject's value.
        for change in self.affected[start:]:
            if change["kind"] == "knowledge" and change["id"] != new["fact_id"]:
                old = self.db.execute("SELECT subject FROM knowledge_facts WHERE id=?", (change["id"],)).fetchone()
                if change["id"] in self.placed or wiki_record_key(old["subject"]) != wiki_record_key(fact["subject"]):
                    raise Refusal("FIELD_OCCUPIED", f"{field} already holds a value. Use a records table or separate fields.")
        self.remember_fact(section, field, new["fact_id"])
        return True

    def remember_fact(self, section, field, fact_id):
        if section == "About" and name_key(field) == "description" and self.db.execute(
            "SELECT 1 FROM knowledge_facts f JOIN knowledge_pages p ON p.id=f.about "
            "WHERE f.id=? AND " + PAGE_DESCRIPTION, (fact_id,),
        ).fetchone():
            raise Refusal("INVALID_ARGUMENT", "Give the page subtitle in description, or use a distinct "
                          "subject in an About records table for a Description fact")
        self.placed.add(fact_id)

    def task(self, page, section, task):
        if self.db.execute(
            "SELECT 1 FROM knowledge_facts INDEXED BY knowledge_page_facts "
            "WHERE about=? AND state='current' AND section=? AND workspace_id=? AND kind='task' AND subject=? LIMIT 1",
            (page["id"], section, page["workspace_id"], task["subject"]),
        ).fetchone():
            return False
        args = dict(self.words(task), section=section)
        for key, name in (("date_ms", "date_ms"), ("owner", "owner_id"), ("from", "from_name")):
            if key in task:
                args[name] = task[key]
        self.apply(self.store._command_knowledge_task_add, {"page_id": page["id"]}, args)
        return True

    def notes(self, spec, page, row):
        if "notes" not in spec:
            return
        body = spec["notes"]
        if page["notes_page_id"] is None:
            if not body:
                return
            self.apply(self.store._command_knowledge_page_notes_open, {"page_id": page["id"]}, {}, separate=True)
            page = self.store._wiki_page(self.db, self.actor, page["id"])
        note = self.store._readable_wiki_note(self.db, page, self.store._actor_kind(self.db, self.actor))
        if note is None:
            raise Refusal("FORBIDDEN", "No access to the current Wiki page Notes")
        if body == note["body"]:
            return
        old = self.db.execute("SELECT title,attachments,refs FROM memory_revisions WHERE item_id=? AND revision=?",
                              (note["id"], note["revision"])).fetchone()
        args = dict(title=old["title"], body=body, attachments=json.loads(old["attachments"]),
                    references=json.loads(old["refs"]))
        self.apply(self.store._command_memory_revise, {"item_id": note["id"]}, args,
                   item_revision=note["revision"])
        row["notes_changed"] = True
