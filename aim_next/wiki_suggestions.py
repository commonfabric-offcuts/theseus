from __future__ import annotations

import hashlib
import json

from .contract import Refusal, _bounded_page, _identifier, _json, _revision
from .delivery import _now_ms
from .invite import name_key
from .knowledge_pages import _label


OPEN_LIMIT = 25
MOVE_LIMIT = 100
PREVIEW_LIMIT = 5
NOT_NOW = "knowledge.dismiss_wiki_suggestion"
OUTSIDE_KEEPS = "outside Keeps"

# Suggested facts stay out of the regular proposal and search indexes.
# Their origin indexes the open groups; their group indexes that group's
# facts, including earlier Not now decisions.
OPEN_GROUPS = """
    FROM knowledge_links origin INDEXED BY knowledge_link_target
    CROSS JOIN knowledge_facts f ON f.id=origin.fact_id
    CROSS JOIN knowledge_links group_link ON group_link.fact_id=f.id
        AND group_link.rel='suggestion_group' AND group_link.target_kind='wiki_suggestion'
    WHERE origin.target_kind='wiki' AND origin.target_id=:wiki AND origin.rel='suggested_for'
      AND f.workspace_id=:workspace AND f.state='suggested'
"""
GROUP_FACTS = """
    FROM knowledge_links membership INDEXED BY knowledge_link_target
    CROSS JOIN knowledge_facts f ON f.id=membership.fact_id
    WHERE membership.target_kind='wiki_suggestion' AND membership.target_id=:group_id
      AND f.workspace_id=:workspace
      AND EXISTS (SELECT 1 FROM knowledge_links origin WHERE origin.fact_id=f.id
          AND origin.target_kind='wiki' AND origin.target_id=:wiki
          AND origin.rel=CASE membership.rel WHEN 'suggestion_group' THEN 'suggested_for'
                         ELSE 'parked_suggestion_for' END)
"""
FACT_COLUMNS = "f.id AS fact_id,f.revision AS fact_revision,f.state,f.topic_id"
GROUP_COUNT = """
    SELECT count(*) FROM knowledge_links INDEXED BY knowledge_link_target
    WHERE target_kind='wiki_suggestion' AND target_id=:group_id
"""


def suggestion_cursor(cursor):
    if (not isinstance(cursor, list) or len(cursor) != 2 or type(cursor[0]) is not int
            or not 0 <= cursor[0] < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Use a Wiki suggestion cursor")
    _identifier(cursor[1], "suggestion ID")


def _group_params(wiki, group_id=None):
    return {"wiki": wiki["id"], "workspace": wiki["workspace_id"], "group_id": group_id}


def _suggestion_name(raw):
    if not isinstance(raw, dict) or set(raw) != {"name"}:
        raise Refusal("INVALID_ARGUMENT", "Give the suggested Wiki's name")
    return _label(raw["name"], "Wiki name")


class WikiSuggestions:
    def _wiki_suggestion_for_proposal(self, db, wiki, raw):
        name = _suggestion_name(raw)
        identity = _json([wiki["id"], name_key(name)]).encode("utf-8")
        group_id = "ws-" + hashlib.sha256(identity).hexdigest()[:32]
        open_count = db.execute(
            GROUP_COUNT + " AND rel='suggestion_group'", {"group_id": group_id},
        ).fetchone()[0]
        if open_count >= OPEN_LIMIT:
            raise Refusal("LIMIT", "A Wiki suggestion holds up to 25 open facts")
        return group_id, name

    @staticmethod
    def _link_wiki_suggestion(db, wiki, fact_id, suggestion):
        group_id, name = suggestion
        db.executemany(
            "INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,?,?,?)",
            [(fact_id, "suggested_for", "wiki", wiki["id"]),
             (fact_id, "suggestion_group", "wiki_suggestion", group_id),
             (fact_id, "suggestion_name", "label", name)],
        )

    @staticmethod
    def _unlink_wiki_suggestion(db, fact_id):
        db.execute("DELETE FROM knowledge_links WHERE fact_id=? "
                   "AND rel IN ('suggested_for','parked_suggestion_for',"
                   "'suggestion_group','parked_suggestion_group','suggestion_name')",
                   (fact_id,))

    @staticmethod
    def _has_open_wiki_suggestions(db, wiki):
        return db.execute("SELECT 1 " + OPEN_GROUPS + " LIMIT 1", _group_params(wiki)).fetchone() is not None

    def _view_knowledge_wiki_suggestions(self, db, actor, args):
        wiki = self._proposal_wiki(db, actor, args.get("wiki_id"))
        params = _group_params(wiki)
        total = db.execute("SELECT count(DISTINCT group_link.target_id) " + OPEN_GROUPS, params).fetchone()[0]
        predicate = ""
        if "cursor" in args:
            params["before"], params["after_id"] = args["cursor"]
            predicate = " HAVING (max(f.created_ms)<:before OR (max(f.created_ms)=:before AND group_link.target_id>:after_id))"
        groups = db.execute(
            "SELECT group_link.target_id AS id,max(f.created_ms) AS last_ms " + OPEN_GROUPS
            + " GROUP BY group_link.target_id" + predicate + " ORDER BY last_ms DESC,id LIMIT :limit",
            dict(params, limit=PREVIEW_LIMIT + 1),
        ).fetchall()

        def item(group):
            scoped = _group_params(wiki, group["id"])
            rows = db.execute(
                "SELECT " + FACT_COLUMNS + ",(SELECT target_id FROM knowledge_links "
                "WHERE fact_id=f.id AND rel='suggestion_name' AND target_kind='label') AS name "
                + GROUP_FACTS + " AND membership.rel='suggestion_group' AND f.state='suggested'"
                " ORDER BY f.created_ms DESC,f.id LIMIT :limit",
                dict(scoped, limit=OPEN_LIMIT),
            ).fetchall()
            count = db.execute(GROUP_COUNT + " AND rel IN ('suggestion_group','parked_suggestion_group')",
                               scoped).fetchone()[0]
            return {"id": group["id"], "name": rows[0]["name"], "count": count,
                    "last_ms": group["last_ms"],
                    "open_facts": [{"fact_id": row["fact_id"], "fact_revision": row["fact_revision"]} for row in rows]}

        topic = self._topic(db, actor, wiki["topic_id"])
        return _bounded_page({"instance_id": self.instance_id, "wiki_id": wiki["id"], "count": total,
                              "can_create": self._wiki_may_create(db, topic, actor),
                              "can_dismiss": self._actor_kind(db, actor) == "human"
                              and self._closed(db, wiki["workspace_id"]) is None},
                             groups, PREVIEW_LIMIT, item, lambda row: [row["last_ms"], row["id"]])

    @staticmethod
    def _suggestion_selection(db, wiki, group_id, selection):
        if not isinstance(selection, list) or not 1 <= len(selection) <= OPEN_LIMIT:
            raise Refusal("INVALID_ARGUMENT", "Choose between 1 and 25 open suggestion facts")
        versions = {}
        for target in selection:
            if not isinstance(target, dict) or set(target) != {"fact_id", "fact_revision"}:
                raise Refusal("INVALID_ARGUMENT", "Give each suggestion fact's ID and revision")
            fact_id = _identifier(target["fact_id"], "fact_id")
            if fact_id in versions:
                raise Refusal("INVALID_ARGUMENT", "Select each suggestion fact once")
            versions[fact_id] = target
        rows = db.execute("SELECT " + FACT_COLUMNS + GROUP_FACTS
                          + " AND membership.rel IN ('suggestion_group','parked_suggestion_group')"
                          + " AND membership.fact_id IN (SELECT value FROM json_each(:ids)) ORDER BY f.id",
                          dict(_group_params(wiki, group_id), ids=_json(list(versions)))).fetchall()
        if len(rows) != len(versions):
            raise Refusal("FORBIDDEN", "Choose facts from this Wiki suggestion")
        for row in rows:
            _revision(versions[row["fact_id"]], "fact_revision", row["fact_revision"])
        return rows

    def _update_suggestion_facts(self, db, actor, operation, wiki, rows, before, after):
        if any(row["state"] != before for row in rows):
            raise Refusal("FACT_STATE", "The suggestion changed. Read it again before deciding.")
        relations = (("suggested_for", "parked_suggestion_for"),
                     ("suggestion_group", "parked_suggestion_group"))
        for open_link, parked_link in relations:
            before_link, after_link = (open_link, parked_link) if after == "set_aside" else (parked_link, open_link)
            db.executemany("UPDATE knowledge_links SET rel=? WHERE fact_id=? AND rel=?",
                           [(after_link, row["fact_id"], before_link) for row in rows])
        if after == "set_aside":
            db.executemany(
                "INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'proposed_for','wiki',?)",
                [(row["fact_id"], wiki["id"]) for row in rows],
            )
        else:
            db.executemany(
                "DELETE FROM knowledge_links WHERE fact_id=? AND rel='proposed_for' AND target_kind='wiki' AND target_id=?",
                [(row["fact_id"], wiki["id"]) for row in rows],
            )
        reason = OUTSIDE_KEEPS if after == "set_aside" else None
        return self._change_suggestion_states(db, actor, operation, wiki, rows, after, reason)

    def _change_suggestion_states(self, db, actor, operation, wiki, rows, after, reason=None):
        now = _now_ms()
        facts, affected = [], []
        db.executemany("UPDATE knowledge_facts SET state=?,aside_reason=?,revision=revision+1 WHERE id=?",
                       [(after, reason, row["fact_id"]) for row in rows])
        for row in rows:
            revision = row["fact_revision"] + 1
            facts.append({"fact_id": row["fact_id"], "fact_revision": revision})
            affected.append(self._record_fact_change(
                db, actor, operation, wiki["workspace_id"], row["fact_id"], revision, after, now,
                {"before": {"state": row["state"]}, "after": {"state": after, "aside_reason": reason}},
            ))
        for topic_id in sorted({wiki["topic_id"], *(row["topic_id"] for row in rows)}):
            self._signal_knowledge_topic(db, topic_id)
        return facts, affected

    def _command_knowledge_dismiss_wiki_suggestion(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"wiki_id", "suggestion_id"} or set(args) != {"open_facts"}:
            raise Refusal("INVALID_ARGUMENT", "Name the Wiki suggestion and the open facts you saw")
        wiki = self._proposal_wiki(db, actor, target["wiki_id"], writer_kind="human")
        group_id = _identifier(target["suggestion_id"], "suggestion_id")
        rows = self._suggestion_selection(db, wiki, group_id, args["open_facts"])
        facts, affected = self._update_suggestion_facts(
            db, actor, envelope["operation_id"], wiki, rows, "suggested", "set_aside",
        )
        return {"wiki_id": wiki["id"], "suggestion_id": group_id, "facts": facts}, affected

    def _command_knowledge_undo_wiki_suggestion_dismiss(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"wiki_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name the Wiki and the Not now operation to undo")
        wiki = self._proposal_wiki(db, actor, target["wiki_id"], writer_kind="human")
        operation = _identifier(target["operation_id"], "operation_id")
        saved = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind=?",
                           (actor, operation, NOT_NOW)).fetchone()
        receipt = json.loads(saved["outcome"]) if saved else {}
        forward = receipt.get("result") or {}
        if receipt.get("status") != "committed" or forward.get("wiki_id") != wiki["id"]:
            raise Refusal("FORBIDDEN", "No committed Not now decision of yours in this Wiki")
        group_id = forward["suggestion_id"]
        rows = self._suggestion_selection(db, wiki, group_id, forward["facts"])
        open_count = db.execute(
            GROUP_COUNT + " AND rel='suggestion_group'", {"group_id": group_id},
        ).fetchone()[0]
        if open_count + len(rows) > OPEN_LIMIT:
            raise Refusal("LIMIT", "Undo would leave more than 25 open suggestion facts")
        facts, affected = self._update_suggestion_facts(
            db, actor, envelope["operation_id"], wiki, rows, "set_aside", "suggested",
        )
        return {"wiki_id": wiki["id"], "suggestion_id": group_id, "undo_of": operation, "facts": facts}, affected

    def _wiki_suggestion_create_source(self, db, actor, topic, source):
        if not isinstance(source, dict) or set(source) != {"wiki_id", "suggestion_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the source Wiki and the suggestion")
        wiki = self._proposal_wiki(db, actor, source["wiki_id"])
        if wiki["workspace_id"] != topic["workspace_id"]:
            raise Refusal("FORBIDDEN", "Choose a Wiki suggestion in the same outcome")
        self._wiki_topic(db, actor, wiki["topic_id"], manage=True)
        params = _group_params(wiki, _identifier(source["suggestion_id"], "suggestion_id"))
        sql = ("SELECT " + FACT_COLUMNS + GROUP_FACTS + " AND membership.rel=:relation AND f.state=:state"
               " ORDER BY membership.fact_id LIMIT :limit")
        open_facts = db.execute(sql, dict(params, relation="suggestion_group", state="suggested",
                                          limit=OPEN_LIMIT)).fetchall()
        if not open_facts:
            raise Refusal("FACT_STATE", "The suggestion has no open facts")
        # Always move the facts that brought up the banner. Leave older
        # parked facts beyond the transfer limit in the original Set aside.
        parked = db.execute(sql, dict(params, relation="parked_suggestion_group", state="set_aside",
                                      limit=MOVE_LIMIT - len(open_facts))).fetchall()
        return wiki, open_facts + parked

    def _move_wiki_suggestion(self, db, actor, operation, wiki, rows, wiki_id):
        for row in rows:
            fact_id = row["fact_id"]
            self._unlink_wiki_suggestion(db, fact_id)
            db.execute("DELETE FROM knowledge_links WHERE fact_id=? AND rel='proposed_for' "
                       "AND target_kind='wiki' AND target_id=?", (fact_id, wiki["id"]))
        db.executemany(
            "INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,'proposed_for','wiki',?)",
            [(row["fact_id"], wiki_id) for row in rows],
        )
        return self._change_suggestion_states(db, actor, operation, wiki, rows, "proposed")
