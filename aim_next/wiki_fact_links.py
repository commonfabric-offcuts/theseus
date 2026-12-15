from __future__ import annotations

import json

from .contract import Refusal, _bounded_page, _identifier, _json, _page_size, _revision
from .delivery import _now_ms
from .invite import name_key
from .wiki_recording import require_page_recording


LINK_WINDOW_MIN = 64
NAME_CANDIDATE_LIMIT = 32

# Used by both creation Undo paths. A recorded fact link keeps its page.
PAGE_HAS_FACT_LINK = """
    SELECT 1 FROM knowledge_links link INDEXED BY knowledge_link_target
    WHERE link.target_kind='page' AND link.target_id={page} AND link.rel='page_link'
"""
LINKED_FROM = """
    SELECT f.id AS fact_id,f.revision AS fact_revision,f.topic_id,f.subject,f.words,f.state,
           origin.id AS original_id,origin.name AS original_name,origin.topic_id AS original_topic_id
    FROM knowledge_links link INDEXED BY knowledge_link_target
    LEFT JOIN knowledge_facts f ON f.id=link.fact_id AND f.workspace_id=:workspace
    LEFT JOIN knowledge_pages origin ON origin.id=f.about AND origin.workspace_id=:workspace
    WHERE link.target_kind='page' AND link.target_id=:page AND link.rel='page_link'
      AND link.fact_id>:after
    ORDER BY link.fact_id LIMIT :limit
"""
LINK_SELECTION = """
    SELECT f.id,f.topic_id,f.workspace_id,f.revision,f.state,f.about,
           EXISTS (SELECT 1 FROM knowledge_links WHERE fact_id=f.id AND rel='page_link'
                   AND target_kind='page' AND target_id=:page) AS linked
    FROM json_each(:ids) requested
    CROSS JOIN knowledge_facts f ON f.id=requested.value
"""
NAME_TARGETS = """
    SELECT names.value AS key, (
        SELECT CASE WHEN count(*)<=:budget AND count(current_page)=1 THEN min(current_page) END
        FROM (
            SELECT CASE WHEN state='current' THEN id END AS current_page
            FROM knowledge_pages INDEXED BY knowledge_page_name
            WHERE workspace_id=:workspace AND name_key=names.value
            ORDER BY id LIMIT :lookahead
        )
    ) AS page_id
    FROM json_each(:keys) names
"""


def _named_page_key(name):
    return name_key(" ".join(name.split()))


def resolve_fact_names(db, workspace, rows):
    marked = {row["fact_id"]: json.loads(row["marked_names"]) for row in rows if row["marked_names"] is not None}
    if not marked:
        return {}
    keys = sorted({_named_page_key(name) for names in marked.values() for name in names})
    pages = dict(db.execute(NAME_TARGETS, {
        "workspace": workspace, "keys": _json(keys), "budget": NAME_CANDIDATE_LIMIT,
        "lookahead": NAME_CANDIDATE_LIMIT + 1,
    }).fetchall())
    return {
        fact_id: [{"name": name, "page_id": pages[_named_page_key(name)]} for name in names]
        for fact_id, names in marked.items()
    }


def _linked_fact(row):
    item = {key: row[key] for key in ("fact_id", "fact_revision", "topic_id", "subject", "words")}
    item["original_page"] = {
        "page_id": row["original_id"], "name": row["original_name"], "topic_id": row["original_topic_id"],
    } if row["original_id"] is not None else None
    return item


class WikiFactLinks:
    def _page_link_facts(self, db, page, selection):
        requested = {}
        for target in selection:
            if not isinstance(target, dict) or target.keys() != {"fact_id", "fact_revision"}:
                raise Refusal("INVALID_ARGUMENT", "Give each fact ID and revision")
            fact_id = _identifier(target["fact_id"], "fact_id")
            if fact_id in requested:
                raise Refusal("INVALID_ARGUMENT", "Select each fact only once")
            requested[fact_id] = target
        facts = {fact["id"]: fact for fact in db.execute(
            LINK_SELECTION, {"ids": _json(list(requested)), "page": page["id"]})}
        # Verify access for the whole selection before revealing its revisions.
        if any(fact_id not in facts or facts[fact_id]["workspace_id"] != page["workspace_id"]
               for fact_id in requested):
            raise Refusal("FORBIDDEN", "No permission for this fact on the Wiki page")
        for fact_id, target in requested.items():
            fact = facts[fact_id]
            _revision(target, "fact_revision", fact["revision"])
            if fact["state"] != "current":
                raise Refusal("FACT_STATE", "Choose current facts")
        return [facts[fact_id] for fact_id in requested]

    def _write_page_links(self, db, actor, envelope, page, facts, linked, *, undo_of=None):
        require_page_recording(db, actor, page["id"], removing=True)
        operation, now = envelope["operation_id"], _now_ms()
        result = {"page_id": page["id"], "linked": linked, "changed": False, "facts": []}
        if undo_of is not None:
            result["undo_of"] = undo_of
        affected, topics, originals = [], set(), set()
        for fact in facts:
            if bool(fact["linked"]) == linked:
                continue
            fact_id = fact["id"]
            if linked:
                db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'page_link','page',?)",
                           (fact_id, page["id"]))
            else:
                db.execute("DELETE FROM knowledge_links WHERE fact_id=? AND rel='page_link' AND target_kind='page' AND target_id=?",
                           (fact_id, page["id"]))
            revision = fact["revision"] + 1
            db.execute("UPDATE knowledge_facts SET revision=? WHERE id=?", (revision, fact_id))
            detail = {"rel": "page_link", "target_kind": "page", "target_id": page["id"]}
            if undo_of is not None:
                detail["undo_of"] = undo_of
            affected.append(self._record_fact_change(
                db, actor, operation, page["workspace_id"], fact_id, revision,
                "linked" if linked else "unlinked", now, detail))
            self._signal_linked_knowledge(db, fact_id, page["workspace_id"])
            topics.add(fact["topic_id"])
            if fact["about"] is not None:
                originals.add(fact["about"])
            result["facts"].append({"fact_id": fact_id, "fact_revision": revision})
        if affected:
            result["changed"] = True
            for topic_id in sorted(topics):
                self._signal_knowledge_topic(db, topic_id)
            for page_id in sorted(originals - {page["id"]}):
                self._signal_wiki_page(db, page_id, page["workspace_id"])
            _, page_affected = self._wiki_page_change(db, page["workspace_id"], page["id"])
            affected.extend(page_affected)
        return result, affected

    def _command_knowledge_page_link(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, {"facts", "linked"})
        self._refuse_if_closed(db, actor, page["workspace_id"])
        args = envelope["args"]
        if not isinstance(args["facts"], list) or not 1 <= len(args["facts"]) <= 25 or type(args["linked"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Give 1 to 25 facts and set linked to true or false")
        facts = self._page_link_facts(db, page, args["facts"])
        return self._write_page_links(db, actor, envelope, page, facts, args["linked"])

    def _command_knowledge_page_link_undo(self, db, actor, envelope):
        target = envelope["target"]
        if target.keys() != {"page_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one Wiki page and the link batch to undo")
        page = self._wiki_page(db, actor, target["page_id"])
        self._refuse_if_closed(db, actor, page["workspace_id"])
        if page["state"] != "current":
            raise Refusal("PAGE_STATE", "This action needs a current Wiki page")
        operation_id = _identifier(target["operation_id"], "operation_id")
        row = db.execute(
            "SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind='knowledge.page_link'",
            (actor, operation_id),
        ).fetchone()
        receipt = json.loads(row["outcome"]) if row else {}
        forward = receipt.get("result") or {}
        if receipt.get("status") != "committed" or forward.get("page_id") != page["id"]:
            raise Refusal("FORBIDDEN", "No committed link batch of yours on this Wiki page")
        facts = self._page_link_facts(db, page, forward["facts"])
        return self._write_page_links(db, actor, envelope, page, facts, not forward["linked"], undo_of=operation_id)

    def _view_knowledge_page_linked_from(self, db, actor, args):
        page = self._wiki_page(db, actor, args.get("page_id"))
        limit = _page_size(args)
        # Read one index window before filtering out retired or replaced facts.
        # Old links can fill an entire window without increasing work per request.
        window = max(LINK_WINDOW_MIN, limit)
        rows = db.execute(LINKED_FROM, {
            "page": page["id"], "workspace": page["workspace_id"], "after": args.get("cursor") or "",
            "limit": window + 1,
        }).fetchall()
        scanned = rows[:window]
        visible = [row for row in scanned if row["state"] == "current"]
        result = _bounded_page({"instance_id": self.instance_id, "page_id": page["id"]},
                               visible, limit, _linked_fact, "fact_id")
        if result["next_cursor"] is None and len(rows) > window:
            result["next_cursor"] = next((row["fact_id"] for row in reversed(scanned) if row["fact_id"]), None)
        return result
