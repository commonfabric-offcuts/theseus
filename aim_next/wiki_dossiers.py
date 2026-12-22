from __future__ import annotations

import json
import sqlite3
import time
import uuid

from .contract import LIMITS, READABLE, Refusal, StoreError, _bounded_page, _json, _page_size
from .delegation import storage_id, writer_for
from .delivery import _now_ms
from .knowledge import RECALL_SECONDS
from .removal import VISIBLE as NOT_UNSENT
from .stacks import MEMBERS, StackRoots, _LATEST_STACK_JOIN
from .whispers import VISIBLE
from .wiki_proposals import (
    DOSSIER_PROPOSALS, NO_NAMED_PAGES, PROPOSAL_COUNTS, PROPOSAL_FROM,
    PROPOSAL_PAGE_ACCESS, PROPOSED_PAGE_JOIN,
)


FILING_OFFER_MS = 30 * 60 * 1000
DONE_NOTICES = "wiki_done_notice:"
NEXT_DONE_NOTICE = (
    "SELECT key,value FROM metadata WHERE key>=? AND key<? ORDER BY key LIMIT 1"
)
DONE_NOTICE_RANGE = (DONE_NOTICES, "wiki_done_notice;")
DONE_NOTICE_DUE = "wiki_done_notice_due_ms"
OFFER_PROPOSALS = MEMBERS + " " + PROPOSAL_COUNTS + PROPOSAL_FROM + DOSSIER_PROPOSALS
OFFER_COUNTS = MEMBERS + """
    SELECT link.target_id,count(*)
    FROM knowledge_facts f INDEXED BY knowledge_workspace_recent
    CROSS JOIN knowledge_links link ON link.fact_id=f.id
    CROSS JOIN knowledge_wikis w ON w.id=link.target_id
""" + PROPOSED_PAGE_JOIN + """
    WHERE f.workspace_id=:workspace AND f.state='proposed'
      AND link.rel='proposed_for' AND link.target_kind='wiki'
      AND w.workspace_id=:workspace AND w.state='current'
      AND w.keeper_id IN (SELECT value FROM json_each(:keepers))
""" + PROPOSAL_PAGE_ACCESS + DOSSIER_PROPOSALS

# Seek the page's facts, then each fact's sources. A cited message can be
# in a different dossier from the recorded origin.
PARENT = (
    " LEFT JOIN messages parent ON parent.id=coalesce(nullif(" + _LATEST_STACK_JOIN + ",''),m.reply_to)"
    " AND parent.topic_id=m.topic_id AND " + VISIBLE.replace("m.", "parent.")
)
ORIGIN_DOSSIERS = """
    WITH RECURSIVE page_facts(id,dossier_id) AS (
        SELECT id,dossier_id FROM knowledge_facts INDEXED BY knowledge_page_facts
        WHERE about=:page AND state='current' AND workspace_id=:workspace
    ), sources(id) AS (
        SELECT dossier_id FROM page_facts WHERE dossier_id IS NOT NULL
        UNION
        SELECT s.ref FROM page_facts f CROSS JOIN knowledge_sources s ON s.fact_id=f.id AND s.kind='message'
    ), ancestry(id,parent_id) AS (
        SELECT m.id,parent.id FROM sources source
        CROSS JOIN messages m ON m.id=source.id
        JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
""" + PARENT + """
        WHERE m.private_to IS NULL AND """ + READABLE + " AND " + NOT_UNSENT + """
        UNION
        SELECT m.id,parent.id FROM ancestry child
        CROSS JOIN messages m ON m.id=child.parent_id
""" + PARENT + """
    ), roots(id) AS (
        SELECT m.id FROM ancestry a CROSS JOIN messages m ON m.id=a.id
        WHERE a.parent_id IS NULL AND m.private_to IS NULL
    )
"""


class WikiDossiers:
    def _public_wiki_dossier(self, db, actor, wiki, message_id):
        message, topic = self._acted_message(db, actor, {"message_id": message_id})
        if (message["private_to"] is not None or (wiki is not None and topic["workspace_id"] != wiki["workspace_id"])
                or StackRoots(db, actor).root(message["id"]) != message["id"]):
            raise Refusal("FORBIDDEN", "Choose a public dossier in this Wiki’s outcome")
        return message, topic

    def _command_wiki_file_dossier(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"wiki_id", "message_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name a Wiki and the dossier to file")
        wiki = self._wiki(db, actor, target["wiki_id"])
        dossier, _ = self._public_wiki_dossier(db, actor, wiki, target["message_id"])
        keeper = wiki["keeper_id"]
        if keeper is None or keeper == actor:
            raise Refusal("INVALID_RECIPIENT", "Choose a Wiki with an available keeper to ask")
        recipient = self._wiki_keeper(db, keeper, wiki["workspace_id"])
        result, affected = self._publish(db, actor, envelope["operation_id"], wiki["topic_id"], {
            "body": "Please review this dossier and offer any facts worth filing in this Wiki.",
            "attachments": [], "quotes": [], "intent": "ask", "addressees": [keeper],
            "about_id": dossier["id"],
            "divergence_reason": "This filing request belongs in the Wiki’s topic and links to its source dossier.",
        })
        self._record_subjects(db, actor, {"id": wiki["topic_id"], "workspace_id": wiki["workspace_id"]},
                              result["message_id"], [{"kind": "wiki", "ref": wiki["id"]}])
        return dict(result, wiki_id=wiki["id"], dossier_id=dossier["id"], keeper_name=recipient["name"]), affected

    def _wiki_done_keepers(self, db, actor, topic):
        keepers = []
        for row in db.execute(
            "SELECT r.keeper_id FROM knowledge_reading_modes r JOIN topic_participants p "
            "ON p.topic_id=r.topic_id AND p.actor_id=r.keeper_id AND p.active=1 "
            "WHERE r.topic_id=? AND r.mode IN ('nightly','live') AND r.keeper_id<>? ORDER BY r.keeper_id LIMIT ?",
            (topic["id"], actor, LIMITS["recipients"]),
        ):
            keeper = row["keeper_id"]
            try:
                self._wiki_keeper(db, keeper, topic["workspace_id"])
            except Refusal:
                continue
            keepers.append(keeper)
        return keepers

    def _wiki_dossier_marked_done(self, db, actor, topic, message, done):
        if message["private_to"] is not None:
            return {}
        keepers = self._wiki_done_keepers(db, actor, topic)
        if not keepers or self._closed(db, topic["workspace_id"]) is not None:
            return {}
        now = _now_ms()
        offer = {"notice_id": "m-" + uuid.uuid4().hex, "keepers": keepers,
                 "expires_ms": now + FILING_OFFER_MS}
        pending = dict(offer, topic_id=topic["id"], dossier_id=message["id"], actor=actor, done=done)
        # Commit the publication intent with the archive and its operation receipt.
        # The existing Core deadline publishes it in a separate short transaction.
        db.execute("INSERT INTO metadata VALUES (?,?)", (self._wiki_done_notice_key(offer), _json(pending)))
        db.execute("INSERT OR IGNORE INTO metadata VALUES (?,?)", (DONE_NOTICE_DUE, str(now + 1)))
        return {"wiki_offer": offer}

    @staticmethod
    def _wiki_done_notice_key(offer):
        return f"{DONE_NOTICES}{offer['expires_ms'] - FILING_OFFER_MS:020d}:{offer['notice_id']}"

    def _settle_wiki_done_notice(self, db, now, offer=None):
        if offer is None:
            row = db.execute(NEXT_DONE_NOTICE, DONE_NOTICE_RANGE).fetchone()
        else:
            row = db.execute("SELECT key,value FROM metadata WHERE key=?",
                             (self._wiki_done_notice_key(offer),)).fetchone()
        if row is None:
            return False, False
        pending = json.loads(row["value"])
        db.execute("DELETE FROM metadata WHERE key=?", (row["key"],))
        if db.execute(NEXT_DONE_NOTICE, DONE_NOTICE_RANGE).fetchone() is None:
            db.execute("DELETE FROM metadata WHERE key=?", (DONE_NOTICE_DUE,))
        else:
            db.execute("UPDATE metadata SET value=? WHERE key=?", (str(now + 1), DONE_NOTICE_DUE))
        if pending["expires_ms"] <= now:
            return True, False

        # Permanent refusals settle the intent. Storage failures roll back both
        # its removal and publication, so the same reserved notice can retry.
        db.execute("SAVEPOINT wiki_done_notice")
        try:
            actor = pending["actor"]
            message, topic = self._acted_message(db, actor, {"message_id": pending["dossier_id"]})
            aside = self._act_value(db, message["id"], "aside", actor) or {}
            if (message["private_to"] is not None or topic["id"] != pending["topic_id"]
                    or aside.get("done") != pending["done"]
                    or StackRoots(db, actor).root(message["id"]) != message["id"]
                    or (self._act_value(db, message["id"], "trash", actor) or {}).get("trashed")
                    or self._closed(db, topic["workspace_id"]) is not None):
                return True, False
            keepers = [keeper for keeper in self._wiki_done_keepers(db, actor, topic)
                       if keeper in pending["keepers"]]
            if not keepers or not self._health_author(db):
                return True, False
            self._publish(db, "theseus", "wiki-done:" + pending["notice_id"], topic["id"], {
                "body": ("A dossier was marked done. Review it and offer File to wiki with the number of "
                         "proposed facts. The offer is open for 30 minutes."),
                "attachments": [], "quotes": [], "intent": "tell", "addressees": keepers,
                "about_id": message["id"],
            }, topic=topic, record_only=True, message_id=pending["notice_id"])
        except Refusal:
            db.execute("ROLLBACK TO wiki_done_notice")
            return True, False
        finally:
            db.execute("RELEASE wiki_done_notice")
        return True, True

    def _publish_wiki_done_offer(self, offer):
        # Headless Core has no deadline watcher. Try the same durable entry
        # after the archive commits, and on a replay of that archive receipt.
        try:
            self.settle_health_due(_now_ms(), wiki_offer=offer)
        except (Refusal, StoreError):
            # Preserve the committed archive receipt and the pending intent.
            pass

    def _view_wiki_dossier_offer(self, db, actor, args):
        wiki = self._wiki(db, actor, args.get("wiki_id"))
        dossier, topic = self._public_wiki_dossier(db, actor, wiki, args.get("message_id"))
        answer = {"instance_id": self.instance_id, "wiki_id": wiki["id"], "dossier_id": dossier["id"],
                  "proposal_count": 0, "new_page_count": 0, "expires_ms": None, "partial": False}
        keeper = wiki["keeper_id"]
        offer = self._current_wiki_done_offer(db, actor, topic, dossier["id"])
        if offer is None or keeper not in offer["keepers"]:
            return answer
        deadline = time.monotonic() + RECALL_SECONDS
        db.set_progress_handler(lambda: time.monotonic() >= deadline, 250)
        try:
            count, new_page_count = db.execute(OFFER_PROPOSALS, {
                "actor": actor, "wiki": wiki["id"], "workspace": wiki["workspace_id"],
                "state": "proposed", "root": dossier["id"],
            }).fetchone()
        except sqlite3.OperationalError as error:
            if str(error) != "interrupted":
                raise
            return dict(answer, partial=True, proposal_count=None, new_page_count=None, expires_ms=offer["expires_ms"])
        finally:
            db.set_progress_handler(None, 0)
        return dict(answer, proposal_count=count, new_page_count=new_page_count, expires_ms=offer["expires_ms"])

    def _current_wiki_done_offer(self, db, actor, topic, root):
        aside = self._act_value(db, root, "aside", actor) or {}
        done = aside.get("done") or {}
        if not done:
            return None
        if done.get("manual"):
            operation = storage_id(writer_for(actor), done["operation_id"])
            kinds = ("stack.aside", "stack.batch")
        else:
            reply = db.execute("SELECT operation_id FROM messages WHERE id=? AND author_id=?",
                               (done.get("reply_id"), actor)).fetchone()
            if reply is None:
                return None
            operation, kinds = reply["operation_id"], ("message.choose",)
        row = db.execute("SELECT kind,outcome FROM operations WHERE actor_id=? AND id=?",
                         (actor, operation)).fetchone()
        if row is None or row["kind"] not in kinds:
            return None
        result = json.loads(row["outcome"]).get("result") or {}
        offer = result.get("wiki_offers", {}).get(root) if row["kind"] == "stack.batch" else result.get("wiki_offer")
        if not offer or offer["expires_ms"] <= _now_ms():
            return None
        posted = db.execute("SELECT seq FROM messages WHERE id=? AND topic_id=?",
                            (offer["notice_id"], topic["id"])).fetchone()
        if posted is None:
            return None
        keepers = []
        for keeper in offer["keepers"]:
            if db.execute("SELECT 1 FROM message_addressees WHERE topic_id=? AND actor_id=? AND seq=?",
                          (topic["id"], keeper, posted["seq"])).fetchone():
                mode = self._view_knowledge_reading_mode(db, actor, {"topic_id": topic["id"], "keeper_id": keeper})
                if mode["mode"] != "off":
                    keepers.append(keeper)
        return dict(offer, keepers=keepers) if keepers else None

    def _view_wiki_dossier_wikis(self, db, actor, args):
        dossier, topic = self._public_wiki_dossier(db, actor, None, args.get("message_id"))
        workspace = topic["workspace_id"]
        self._workspace(db, actor, workspace)
        done_only = args.get("done_only", False)
        include_named = args.get("include_named_pages", True)
        if type(done_only) is not bool or type(include_named) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Choose the filing scope and whether to show only current Mark done offers")
        limit = _page_size({"limit": 25, **args})
        answer = {"instance_id": self.instance_id, "dossier_id": dossier["id"], "partial": False, "expires_ms": None}
        offer = self._current_wiki_done_offer(db, actor, topic, dossier["id"]) if done_only else None
        if (done_only and offer is None) or self._closed(db, workspace) is not None:
            return dict(answer, items=[], next_cursor=None)
        after_topic, after_wiki = args.get("cursor", ("", ""))
        params = {"workspace": workspace, "root": dossier["id"], "actor": actor, "limit": limit + 1,
                  "after_topic": after_topic, "after_wiki": after_wiki}
        keeper_filter = ""
        if offer is not None:
            answer["expires_ms"] = offer["expires_ms"]
            params["keepers"] = _json(offer["keepers"])
            keeper_filter = " AND w.keeper_id IN (SELECT value FROM json_each(:keepers))"
        deadline = time.monotonic() + RECALL_SECONDS
        db.set_progress_handler(lambda: time.monotonic() >= deadline, 250)
        try:
            rows = db.execute("""
                SELECT w.id,w.name,w.keeper_id,t.id AS topic_id
                FROM topics t INDEXED BY workspace_topics CROSS JOIN knowledge_wikis w INDEXED BY knowledge_wiki_topic
                  ON w.topic_id=t.id
                WHERE t.workspace_id=:workspace AND t.id>=:after_topic
                  AND (t.id>:after_topic OR w.id>:after_wiki) AND w.state='current'
            """ + keeper_filter + " ORDER BY t.id,w.id LIMIT :limit", params).fetchall()
            counts = {}
            if offer is not None and rows:
                named_filter = "" if include_named else NO_NAMED_PAGES
                counts = dict(db.execute(OFFER_COUNTS + named_filter + " GROUP BY link.target_id", params).fetchall())
                answer["proposal_count"] = sum(counts.values())
        except sqlite3.OperationalError as error:
            if str(error) != "interrupted":
                raise
            return dict(answer, partial=True, items=[], next_cursor=None)
        finally:
            db.set_progress_handler(None, 0)

        def wiki_item(row):
            item = dict(row)
            keeper = item.pop("keeper_id")
            item["can_ask"] = False
            if keeper is not None and keeper != actor:
                available = self._available_wiki_keeper(db, keeper, workspace)
                item["can_ask"] = available is not None
                item["keeper_name"] = available["name"] if available else self._wiki_keeper_name(db, keeper)
            else:
                item["keeper_name"] = self._wiki_keeper_name(db, keeper)
            return dict(item, proposal_count=counts.get(row["id"], 0)) if offer is not None else item

        return _bounded_page(answer, rows, limit, wiki_item, lambda row: [row["topic_id"], row["id"]])

    def _view_knowledge_page_dossiers(self, db, actor, args):
        page = self._wiki_page(db, actor, args.get("page_id"))
        limit = _page_size(args)
        params = {"page": page["id"], "workspace": page["workspace_id"], "actor": actor,
                  "before": args.get("cursor"), "limit": limit + 1}
        answer = {"instance_id": self.instance_id, "page_id": page["id"], "partial": False}
        deadline = time.monotonic() + RECALL_SECONDS
        db.set_progress_handler(lambda: time.monotonic() >= deadline, 250)
        try:
            rows = db.execute(ORIGIN_DOSSIERS + """
                SELECT m.id AS message_id,m.topic_id,m.seq,t.title AS topic_title,
                       (SELECT nullif(json_extract(value,'$.name'),'') FROM message_acts
                        WHERE message_id=m.id AND kind='name' AND owner=''
                        ORDER BY revision DESC LIMIT 1) AS dossier_name,
                       CASE WHEN :before IS NULL
                           THEN (SELECT count(*) FROM roots)
                       END AS dossier_count
                FROM roots r CROSS JOIN messages m ON m.id=r.id
                JOIN topics t ON t.id=m.topic_id
                WHERE :before IS NULL OR m.seq<:before
                ORDER BY m.seq DESC LIMIT :limit
            """, params).fetchall()
        except sqlite3.OperationalError as error:
            if str(error) != "interrupted":
                raise
            return dict(answer, partial=True, dossier_count=None, items=[], next_cursor=None)
        finally:
            db.set_progress_handler(None, 0)
        if params["before"] is None:
            answer["dossier_count"] = rows[0]["dossier_count"] if rows else 0
        return _bounded_page(answer, rows, limit, lambda row: {
            key: row[key] for key in ("message_id", "topic_id", "seq", "topic_title", "dossier_name")
        }, "seq")
