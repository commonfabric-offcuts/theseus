from __future__ import annotations

"""Storage, history and the transactional search projection for Knowledge."""

import uuid

from .contract import READABLE, Refusal, _identifier, _json, _revision
from .delivery import _now_ms
from .search_index import INSERT as SEARCH_INSERT
from .stacks import StackRoots
from .whispers import VISIBLE
from .workspace_links import canonical_url, unsafe_text

PROJECT_FACT = SEARCH_INSERT + """
    SELECT 'knowledge',NEW.id,'knowledge','topic',NEW.topic_id,'knowledge','',NEW.subject || char(10) || NEW.words
    WHERE NEW.state='current';
"""

KNOWLEDGE_UP = [
    """CREATE TABLE knowledge_facts (
           id TEXT PRIMARY KEY NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           topic_id TEXT NOT NULL REFERENCES topics(id),
           dossier_id TEXT REFERENCES messages(id),
           kind TEXT NOT NULL DEFAULT 'fact',
           subject TEXT NOT NULL,
           words TEXT NOT NULL,
           state TEXT NOT NULL DEFAULT 'current',
           superseded_by TEXT REFERENCES knowledge_facts(id),
           pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
           author_id TEXT NOT NULL REFERENCES actors(id),
           created_ms INTEGER NOT NULL,
           revision INTEGER NOT NULL DEFAULT 1,
           unchecked TEXT NOT NULL DEFAULT '',
           confirmed_by TEXT,
           confirmed_ms INTEGER,
           wrong_by TEXT REFERENCES actors(id),
           wrong_ms INTEGER
       )""",
    "CREATE INDEX knowledge_topic_recent ON knowledge_facts(topic_id,state,pinned DESC,created_ms DESC,id)",
    "CREATE INDEX knowledge_workspace_recent ON knowledge_facts(workspace_id,state,created_ms DESC,id)",
    """CREATE INDEX knowledge_dossier_current ON knowledge_facts(dossier_id,kind,created_ms DESC,id)
       WHERE dossier_id IS NOT NULL AND state='current'""",
    """CREATE TABLE knowledge_sources (
           fact_id TEXT NOT NULL REFERENCES knowledge_facts(id),
           kind TEXT NOT NULL,
           ref TEXT NOT NULL,
           label TEXT NOT NULL DEFAULT '',
           PRIMARY KEY(fact_id,kind,ref)
       )""",
    """CREATE TABLE knowledge_links (
           fact_id TEXT NOT NULL REFERENCES knowledge_facts(id),
           rel TEXT NOT NULL,
           target_kind TEXT NOT NULL,
           target_id TEXT NOT NULL,
           PRIMARY KEY(fact_id,rel,target_kind,target_id)
       )""",
    "CREATE INDEX knowledge_link_target ON knowledge_links(target_kind,target_id,rel,fact_id)",
    """CREATE TABLE knowledge_uses (
           fact_id TEXT NOT NULL REFERENCES knowledge_facts(id),
           user_id TEXT NOT NULL REFERENCES actors(id),
           message_id TEXT REFERENCES messages(id),
           dossier_id TEXT REFERENCES messages(id),
           at_ms INTEGER NOT NULL
       )""",
    "CREATE INDEX knowledge_use_recent ON knowledge_uses(fact_id,at_ms DESC)",
    """CREATE INDEX knowledge_use_dossiers ON knowledge_uses(fact_id,dossier_id)
       WHERE dossier_id IS NOT NULL""",
    # REPLACE need not fire the old row's DELETE trigger. Clean the old
    # projection at the insert as well, using the existing source index.
    f"""CREATE TRIGGER search_knowledge_add AFTER INSERT ON knowledge_facts BEGIN
           DELETE FROM search_documents WHERE source='knowledge' AND source_id=NEW.id;
           {PROJECT_FACT}
       END""",
    f"""CREATE TRIGGER search_knowledge_edit AFTER UPDATE OF id,topic_id,subject,words,state ON knowledge_facts
       WHEN NEW.id IS NOT OLD.id OR NEW.topic_id IS NOT OLD.topic_id OR NEW.subject IS NOT OLD.subject
         OR NEW.words IS NOT OLD.words OR NEW.state IS NOT OLD.state
       BEGIN
           DELETE FROM search_documents WHERE source='knowledge' AND source_id IN (OLD.id,NEW.id);
           {PROJECT_FACT}
       END""",
    """CREATE TRIGGER search_knowledge_delete AFTER DELETE ON knowledge_facts BEGIN
           DELETE FROM search_documents WHERE source='knowledge' AND source_id=OLD.id;
       END""",
]

KNOWLEDGE_DOWN = [
    "DROP TRIGGER search_knowledge_delete",
    "DROP TRIGGER search_knowledge_edit",
    "DROP TRIGGER search_knowledge_add",
    "DELETE FROM search_documents WHERE source='knowledge'",
    "DROP TABLE knowledge_uses",
    "DROP TABLE knowledge_links",
    "DROP TABLE knowledge_sources",
    "DROP TABLE knowledge_facts",
]

KNOWLEDGE_OCCUPIED = """SELECT EXISTS (SELECT 1 FROM knowledge_facts)
    OR EXISTS (SELECT 1 FROM knowledge_sources)
    OR EXISTS (SELECT 1 FROM knowledge_links)
    OR EXISTS (SELECT 1 FROM knowledge_uses)"""

KNOWLEDGE_HISTORY_UP = [
    """CREATE TABLE knowledge_history (
           id TEXT PRIMARY KEY NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           target_kind TEXT NOT NULL,
           target_id TEXT NOT NULL,
           actor_id TEXT NOT NULL REFERENCES actors(id),
           operation_id TEXT NOT NULL,
           act TEXT NOT NULL,
           target_revision INTEGER NOT NULL,
           at_ms INTEGER NOT NULL,
           detail TEXT NOT NULL DEFAULT '{}',
           UNIQUE(actor_id,operation_id,target_kind,target_id)
       ) WITHOUT ROWID""",
    "CREATE INDEX knowledge_history_target ON knowledge_history(target_kind,target_id,at_ms)",
    "CREATE INDEX knowledge_history_actor ON knowledge_history(workspace_id,actor_id,at_ms DESC)",
    "CREATE INDEX knowledge_history_recent ON knowledge_history(workspace_id,at_ms DESC)",
    """CREATE TRIGGER immutable_knowledge_history_update BEFORE UPDATE ON knowledge_history
       BEGIN SELECT RAISE(ABORT,'immutable Knowledge history'); END""",
    """CREATE TRIGGER immutable_knowledge_history_delete BEFORE DELETE ON knowledge_history
       BEGIN SELECT RAISE(ABORT,'immutable Knowledge history'); END""",
    # An INSERT OR REPLACE may skip the delete trigger. Refuse either
    # conflicting key before SQLite can replace an existing history row.
    """CREATE TRIGGER immutable_knowledge_history_replace BEFORE INSERT ON knowledge_history
       WHEN EXISTS (SELECT 1 FROM knowledge_history WHERE id=NEW.id)
         OR EXISTS (SELECT 1 FROM knowledge_history WHERE actor_id=NEW.actor_id AND operation_id=NEW.operation_id
                    AND target_kind=NEW.target_kind AND target_id=NEW.target_id)
       BEGIN SELECT RAISE(ABORT,'immutable Knowledge history'); END""",
]

KNOWLEDGE_HISTORY_DOWN = [
    "DROP TRIGGER immutable_knowledge_history_replace",
    "DROP TRIGGER immutable_knowledge_history_delete",
    "DROP TRIGGER immutable_knowledge_history_update",
    "DROP INDEX knowledge_history_recent",
    "DROP INDEX knowledge_history_actor",
    "DROP INDEX knowledge_history_target",
    "DROP TABLE knowledge_history",
]

KNOWLEDGE_HISTORY_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM knowledge_history)"

FACT_HISTORY_ACTS = ("added", "superseded", "retired", "pinned", "unpinned", "linked", "unlinked",
                     "confirmed", "marked_wrong")


def record_knowledge_change(db, *, workspace_id, target_kind, target_id, actor_id, operation_id,
                            act, target_revision, at_ms, detail=None):
    """Append the history of a checked mutation using the caller's active transaction."""
    if not db.in_transaction:
        raise Refusal("INVALID_ARGUMENT", "Record Knowledge history inside its caller's transaction")
    if target_kind != "fact" or act not in FACT_HISTORY_ACTS:
        raise Refusal("INVALID_ARGUMENT", "Choose a known Knowledge history target and act")
    if (type(target_revision) is not int or not 1 <= target_revision < 2**63
            or type(at_ms) is not int or not 0 <= at_ms < 2**63):
        raise Refusal("INVALID_ARGUMENT", "Give the target revision and time of the Knowledge change")
    if detail is None:
        detail = {}
    if not isinstance(detail, dict):
        raise Refusal("INVALID_ARGUMENT", "Knowledge history detail is a JSON object")
    try:
        detail_json = _json(detail)
    except (ValueError, TypeError):
        raise Refusal("INVALID_ARGUMENT", "Knowledge history detail is a JSON object") from None
    history_id = "kh-" + uuid.uuid4().hex
    db.execute(
        "INSERT INTO knowledge_history(id,workspace_id,target_kind,target_id,actor_id,operation_id,act,"
        "target_revision,at_ms,detail) VALUES (?,?,?,?,?,?,?,?,?,?)",
        (history_id, _identifier(workspace_id, "workspace_id"), target_kind, _identifier(target_id, "target_id"),
         _identifier(actor_id, "actor_id"), _identifier(operation_id, "operation_id"), act,
         target_revision, at_ms, detail_json))
    return history_id


FACT_KINDS = ("fact", "decision", "unknown", "artifact")
FACT_FIELDS = {"subject", "words", "sources"}
FACT_OPTIONS = {"kind", "dossier_id", "unchecked"}
SOURCE_KINDS = ("message", "page", "file", "path", "url")
TEXT_LIMIT = 500
SOURCE_LIMIT = 32
SOURCE_REF_BYTES = 4096


def _knowledge_text(value, field, *, required=False):
    if not isinstance(value, str) or len(value) > TEXT_LIMIT or (required and not value.strip()):
        raise Refusal("INVALID_ARGUMENT", f"{field} must be text within {TEXT_LIMIT} characters"
                      + (" and cannot be blank" if required else ""))
    return value


def _knowledge_sources(value):
    if not isinstance(value, list) or len(value) > SOURCE_LIMIT:
        raise Refusal("INVALID_ARGUMENT", f"Give a list of up to {SOURCE_LIMIT} Knowledge sources")
    sources = {}
    for source in value:
        if (not isinstance(source, dict) or not {"kind", "ref"} <= set(source)
                or set(source) - {"kind", "ref", "label"} or source["kind"] not in SOURCE_KINDS):
            raise Refusal("INVALID_ARGUMENT", "Each Knowledge source needs a known kind and a reference")
        kind, ref = source["kind"], source["ref"]
        if kind == "url":
            ref = canonical_url(ref)
        elif kind == "path":
            if not isinstance(ref, str) or len(ref.encode("utf-8")) > SOURCE_REF_BYTES or unsafe_text(ref):
                raise Refusal("INVALID_ARGUMENT", "Give a bounded source path with a line number")
            path, _, line = ref.rpartition(":")
            if not path.strip() or not line.isascii() or not line.isdigit() or not line.lstrip("0"):
                raise Refusal("INVALID_ARGUMENT", "A path source has a positive line number")
        else:
            _identifier(ref, "source reference")
        if (kind, ref) in sources:
            raise Refusal("INVALID_ARGUMENT", "A Knowledge source is given once")
        sources[kind, ref] = _knowledge_text(source.get("label", ""), "Source label")
    return sources


def _knowledge_result(fact_id, revision, changed=True):
    return {"fact_id": fact_id, "fact_revision": revision, "changed": changed}


def _validation(fact):
    status = "unchecked"
    if fact["state"] == "wrong" or fact["wrong_by"] is not None:
        status = "disputed"
    elif fact["confirmed_by"] is not None:
        status = "validated"
    return dict(validation_status=status, confirmed_by=fact["confirmed_by"], confirmed_ms=fact["confirmed_ms"],
                wrong_by=fact["wrong_by"], wrong_ms=fact["wrong_ms"])


DISPUTED_DOSSIERS = ("""
    WITH citations AS (
        SELECT DISTINCT dossier_id FROM knowledge_uses
        WHERE fact_id=:fact AND dossier_id IS NOT NULL
    ),
    readers AS (
        SELECT owner_id AS actor_id FROM workspaces WHERE id=:workspace
        UNION
        SELECT actor_id FROM workspace_members WHERE workspace_id=:workspace
    )
    INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version)
    SELECT 'actor',reader.actor_id,'knowledge_dispute',json_array(:fact,m.id),:version
    FROM citations JOIN messages m ON m.id=citations.dossier_id
    JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
    CROSS JOIN readers reader
    WHERE """ + READABLE.replace(":actor", "reader.actor_id") + " AND "
              + VISIBLE.replace(":actor", "reader.actor_id"))


# Actor change keys are consumed later. Keep both ends internally and return
# only the dossier ID after checking current permissions and message visibility.
DISPUTE_KEY = ("CASE WHEN c.resource_kind='knowledge_dispute' "
               "THEN json_extract(c.resource_id,'$[1]') ELSE c.resource_id END")
DISPUTE_KEY_ACCESS = ("""
    CASE WHEN c.resource_kind='knowledge_dispute' THEN
        CASE WHEN json_valid(c.resource_id) THEN EXISTS (
            SELECT 1 FROM knowledge_facts fact
            JOIN workspaces source ON source.id=fact.workspace_id
            JOIN messages m ON m.id=json_extract(c.resource_id,'$[1]')
            JOIN topics t ON t.id=m.topic_id JOIN workspaces w ON w.id=t.workspace_id
            WHERE fact.id=json_extract(c.resource_id,'$[0]')
                AND (source.owner_id=:actor OR EXISTS (
                    SELECT 1 FROM workspace_members member
                    WHERE member.workspace_id=source.id AND member.actor_id=:actor
                ))
                AND EXISTS (SELECT 1 FROM knowledge_uses use WHERE use.fact_id=fact.id AND use.dossier_id=m.id)
                AND """ + READABLE + " AND " + VISIBLE + """
        ) ELSE 0 END
    ELSE 1 END
""")


class Knowledge:
    def _knowledge_fact(self, db, actor, fact_id):
        row = db.execute(
            "SELECT id,workspace_id,topic_id,kind,state,pinned,revision,confirmed_by,confirmed_ms,wrong_by,wrong_ms "
            "FROM knowledge_facts WHERE id=?",
            (_identifier(fact_id, "fact_id"),)).fetchone()
        if row is None:
            # Match the membership refusal, including its words, for an unknown ID.
            raise Refusal("FORBIDDEN", "No permission for this workspace")
        self._workspace(db, actor, row["workspace_id"])
        return row

    def _knowledge_write_target(self, db, actor, envelope, states):
        target = envelope["target"]
        if set(target) != {"fact_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one Knowledge fact")
        fact = self._knowledge_fact(db, actor, target["fact_id"])
        _revision(envelope["expected"], "fact_revision", fact["revision"])
        if fact["state"] not in states:
            raise Refusal("FACT_STATE", "This Knowledge action is unavailable in the fact's current state")
        return fact

    def _knowledge_fields(self, db, actor, topic_id, args, *, default_kind="fact"):
        if FACT_FIELDS - set(args) or set(args) - FACT_FIELDS - FACT_OPTIONS:
            raise Refusal("INVALID_ARGUMENT", "Give the fact's subject, words and sources")
        kind = args.get("kind", default_kind)
        if kind not in FACT_KINDS:
            raise Refusal("INVALID_ARGUMENT", "Choose a known Knowledge fact kind")
        subject = _knowledge_text(args["subject"], "Subject", required=True)
        words = _knowledge_text(args["words"], "Fact words", required=True)
        unchecked = _knowledge_text(args.get("unchecked", ""), "Unchecked note")
        sources = _knowledge_sources(args["sources"])
        dossier_id = args.get("dossier_id")
        if dossier_id is not None:
            message, _ = self._acted_message(db, actor, {"message_id": dossier_id}, topic={"id": topic_id})
            if message["private_to"] is not None or StackRoots(db, actor).root(dossier_id) != dossier_id:
                raise Refusal("INVALID_ARGUMENT", "Choose a public dossier root in the fact's topic")
        return (dossier_id, kind, subject, words, unchecked), sources

    def _record_fact_change(self, db, actor, operation, workspace, fact_id, revision, act, now, detail):
        record_knowledge_change(db, workspace_id=workspace, target_kind="fact", target_id=fact_id,
                                actor_id=actor, operation_id=operation, act=act, target_revision=revision,
                                at_ms=now, detail=detail)
        # Topic-only participants may read topic change keys without belonging to the outcome.
        self._change(db, "workspace", workspace, "knowledge", fact_id, revision)
        return {"kind": "knowledge", "id": fact_id, "version": revision}

    def _insert_knowledge_fact(self, db, actor, operation, workspace, topic_id, fields, sources, pinned, now):
        fact_id = "k-" + uuid.uuid4().hex
        db.execute("INSERT INTO knowledge_facts(id,workspace_id,topic_id,dossier_id,kind,subject,words,unchecked,"
                   "pinned,author_id,created_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                   (fact_id, workspace, topic_id, *fields, pinned, actor, now))
        db.executemany("INSERT INTO knowledge_sources(fact_id,kind,ref,label) VALUES (?,?,?,?)",
                       [(fact_id, kind, ref, label) for (kind, ref), label in sources.items()])
        detail = {"sources": [{"kind": kind, "ref": ref, "label": label}
                              for (kind, ref), label in sources.items()]}
        change = self._record_fact_change(db, actor, operation, workspace, fact_id, 1, "added", now, detail)
        return fact_id, change

    def _command_knowledge_add(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"topic_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name the new fact's topic")
        topic = self._topic(db, actor, target["topic_id"])
        workspace = self._workspace(db, actor, topic["workspace_id"])["id"]
        fields, sources = self._knowledge_fields(db, actor, topic["id"], args)
        fact_id, change = self._insert_knowledge_fact(db, actor, envelope["operation_id"], workspace,
                                                      topic["id"], fields, sources, 0, _now_ms())
        return _knowledge_result(fact_id, 1), [change]

    def _command_knowledge_supersede(self, db, actor, envelope):
        fact = self._knowledge_write_target(db, actor, envelope, ("current", "wrong"))
        workspace, topic_id = fact["workspace_id"], fact["topic_id"]
        fields, sources = self._knowledge_fields(db, actor, topic_id, envelope["args"], default_kind=fact["kind"])
        now, operation = _now_ms(), envelope["operation_id"]
        new_id, added = self._insert_knowledge_fact(db, actor, operation, workspace, topic_id,
                                                    fields, sources, fact["pinned"], now)
        revision = fact["revision"] + 1
        db.execute("UPDATE knowledge_facts SET state='superseded',superseded_by=?,revision=? WHERE id=?",
                   (new_id, revision, fact["id"]))
        before = {"state": fact["state"], "superseded_by": None}
        after = {"state": "superseded", "superseded_by": new_id}
        replaced = self._record_fact_change(db, actor, operation, workspace, fact["id"], revision,
                                            "superseded", now, {"before": before, "after": after})
        return dict(_knowledge_result(new_id, 1), superseded_fact_id=fact["id"],
                    superseded_fact_revision=revision), [replaced, added]

    def _change_knowledge_fact(self, db, actor, envelope, fact, act, detail, *, now=None):
        revision = fact["revision"] + 1
        change = self._record_fact_change(db, actor, envelope["operation_id"], fact["workspace_id"],
                                          fact["id"], revision, act, _now_ms() if now is None else now, detail)
        return _knowledge_result(fact["id"], revision), [change]

    def _command_knowledge_retire(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Retiring a fact takes no arguments")
        fact = self._knowledge_write_target(db, actor, envelope, ("current", "wrong", "retired"))
        if fact["state"] == "retired":
            return _knowledge_result(fact["id"], fact["revision"], False), []
        db.execute("UPDATE knowledge_facts SET state='retired',revision=revision+1 WHERE id=?", (fact["id"],))
        return self._change_knowledge_fact(db, actor, envelope, fact, "retired",
                                           {"before": {"state": fact["state"]}, "after": {"state": "retired"}})

    def _command_knowledge_pin(self, db, actor, envelope):
        args = envelope["args"]
        if set(args) != {"pinned"} or type(args["pinned"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Pinned is true or false")
        fact = self._knowledge_write_target(db, actor, envelope, ("current",))
        before, after = bool(fact["pinned"]), args["pinned"]
        if before == after:
            return _knowledge_result(fact["id"], fact["revision"], False), []
        db.execute("UPDATE knowledge_facts SET pinned=?,revision=revision+1 WHERE id=?", (after, fact["id"]))
        return self._change_knowledge_fact(db, actor, envelope, fact, "pinned" if after else "unpinned",
                                           {"before": {"pinned": before}, "after": {"pinned": after}})

    def _command_knowledge_link(self, db, actor, envelope):
        args = envelope["args"]
        required = {"rel", "target_kind", "target_id"}
        if required - set(args) or set(args) - required - {"linked"} or type(args.get("linked", True)) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Give a Knowledge link and whether it should exist")
        fact = self._knowledge_write_target(db, actor, envelope, ("current",))
        rel, target_kind = args["rel"], args["target_kind"]
        target_id = _identifier(args["target_id"], "target_id")
        linked = args.get("linked", True)
        if (rel, target_kind) == ("related", "fact") and target_id != fact["id"]:
            target = self._knowledge_fact(db, actor, target_id)
            if linked and target["state"] != "current":
                raise Refusal("FACT_STATE", "Only current facts can be related")
        elif (rel, target_kind) == ("linked_into", "workspace") and target_id != fact["workspace_id"]:
            self._workspace(db, actor, target_id)
            if linked:
                self._refuse_if_closed(db, actor, target_id)
        else:
            raise Refusal("INVALID_ARGUMENT", "Choose a different fact or an outcome to link into")
        params = (fact["id"], rel, target_kind, target_id)
        if linked:
            cursor = db.execute("INSERT INTO knowledge_links(fact_id,rel,target_kind,target_id) VALUES (?,?,?,?) "
                                "ON CONFLICT(fact_id,rel,target_kind,target_id) DO NOTHING", params)
        else:
            cursor = db.execute("DELETE FROM knowledge_links WHERE fact_id=? AND rel=? AND target_kind=? AND target_id=?",
                                params)
        if not cursor.rowcount:
            return _knowledge_result(fact["id"], fact["revision"], False), []
        db.execute("UPDATE knowledge_facts SET revision=revision+1 WHERE id=?", (fact["id"],))
        detail = {"rel": rel, "target_kind": target_kind, "target_id": target_id}
        return self._change_knowledge_fact(db, actor, envelope, fact, "linked" if linked else "unlinked", detail)

    def _command_knowledge_confirm(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Confirming a fact takes no arguments")
        fact = self._knowledge_write_target(db, actor, envelope, ("current",))
        already_confirmed = fact["confirmed_by"] == actor or db.execute(
            "SELECT 1 FROM knowledge_history WHERE target_kind='fact' AND target_id=? "
            "AND actor_id=? AND act='confirmed' LIMIT 1", (fact["id"], actor)).fetchone()
        if already_confirmed:
            return dict(_knowledge_result(fact["id"], fact["revision"], False), **_validation(fact)), []
        now = _now_ms()
        before = {"confirmed_by": fact["confirmed_by"], "confirmed_ms": fact["confirmed_ms"]}
        after = {"confirmed_by": actor, "confirmed_ms": now}
        db.execute("UPDATE knowledge_facts SET confirmed_by=?,confirmed_ms=?,revision=revision+1 WHERE id=?",
                   (actor, now, fact["id"]))
        result, changes = self._change_knowledge_fact(db, actor, envelope, fact, "confirmed",
                                                     {"before": before, "after": after}, now=now)
        return dict(result, **_validation(dict(fact, **after))), changes

    def _command_knowledge_mark_wrong(self, db, actor, envelope):
        if envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Marking a fact wrong takes no arguments")
        fact = self._knowledge_write_target(db, actor, envelope, ("current", "wrong"))
        if fact["state"] == "wrong":
            return dict(_knowledge_result(fact["id"], fact["revision"], False), **_validation(fact)), []
        now = _now_ms()
        before = {"state": fact["state"], "wrong_by": fact["wrong_by"], "wrong_ms": fact["wrong_ms"]}
        after = {"state": "wrong", "wrong_by": actor, "wrong_ms": now}
        db.execute("UPDATE knowledge_facts SET state='wrong',wrong_by=?,wrong_ms=?,revision=revision+1 WHERE id=?",
                   (actor, now, fact["id"]))
        result, changes = self._change_knowledge_fact(db, actor, envelope, fact, "marked_wrong",
                                                     {"before": before, "after": after}, now=now)
        # Only the reader's own scope receives citation keys. The members of
        # either outcome alone must not learn about the other end of a use.
        db.execute(DISPUTED_DOSSIERS, {"fact": fact["id"], "workspace": fact["workspace_id"],
                                       "version": self._commit_seq(db) + 1})
        return dict(result, **_validation(dict(fact, **after))), changes

    def _view_knowledge_citation(self, db, actor, args):
        if set(args) != {"fact_id", "dossier_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name one fact and one citing dossier")
        fact = self._knowledge_fact(db, actor, args["fact_id"])
        message, _ = self._acted_message(db, actor, {"message_id": args["dossier_id"]})
        if not db.execute("SELECT 1 FROM knowledge_uses WHERE fact_id=? AND dossier_id=? LIMIT 1",
                          (fact["id"], message["id"])).fetchone():
            raise Refusal("KNOWLEDGE_USE_NOT_FOUND", "This dossier has no recorded use of the fact")
        return dict(instance_id=self.instance_id, fact_id=fact["id"], fact_revision=fact["revision"],
                    dossier_id=message["id"], state=fact["state"], **_validation(fact))
