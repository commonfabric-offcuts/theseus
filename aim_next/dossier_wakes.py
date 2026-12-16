from __future__ import annotations

import hashlib
import json

from .contract import ACTOR_SEAT_ENDED, LIMITS, READABLE, Refusal, _identifier, _json
from .delivery import _now_ms
from .outside_agents import PREFIX as OUTSIDE_PREFIX
from .stacks import MEMBERS, StackRoots


KEY = "dossier_wake.v1:"
AUDIENCE_KEY = "dossier_wake_audience.v1:"
SUBSCRIBERS = (
    "SELECT p.actor_id,p.epoch,a.enabled,a.kind,x.value IS NOT NULL AS outside,"
    "json_extract(x.value,'$.revoked_at') AS revoked_at FROM topic_participants p "
    "JOIN actors a ON a.id=p.actor_id LEFT JOIN metadata x ON x.key=?||p.actor_id "
    "WHERE p.topic_id=? AND p.active=1"
)


def setting(db, workspace_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (KEY + workspace_id,)).fetchone()
    return json.loads(row[0]) if row else {"enabled": False, "by": None, "at_ms": None}


def enabled(db, workspace_id):
    row = db.execute("SELECT json_extract(value,'$.enabled') FROM metadata WHERE key=?",
                     (KEY + workspace_id,)).fetchone()
    return row is not None and row[0] == 1


def team_revision(db, workspace_id):
    """An opaque key for composer scopes which don't watch this outcome's team."""
    rows = db.execute(
        "SELECT a.id,a.enabled,a.name," + ACTOR_SEAT_ENDED + ",json_extract(x.value,'$.revoked_at') "
        "FROM workspace_members w "
        "JOIN actors a ON a.id=w.actor_id LEFT JOIN metadata x ON x.key=?||a.id "
        "WHERE w.workspace_id=? ORDER BY a.id",
        (OUTSIDE_PREFIX, workspace_id))
    return hashlib.sha256(_json([tuple(row) for row in rows]).encode()).hexdigest()


def _audience_prefix(workspace_id):
    return AUDIENCE_KEY + _json(workspace_id) + ":"


def _saved_audience(db, key):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return None if row is None else set(json.loads(row[0]))


def _save_audience(db, key, people):
    db.execute("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, _json(sorted(people))))


def _public_history(db, root):
    return {row[0] for row in db.execute(
        MEMBERS + " SELECT m.author_id FROM members p CROSS JOIN messages m ON m.id=p.id "
        "WHERE m.private_to IS NULL "
        "UNION SELECT named.value FROM members p CROSS JOIN messages m ON m.id=p.id "
        "CROSS JOIN json_each(m.addressees) named WHERE m.private_to IS NULL "
        "UNION SELECT d.recipient_id FROM members p CROSS JOIN messages m ON m.id=p.id "
        "CROSS JOIN deliveries d INDEXED BY ordinary_message_delivery ON d.message_id=m.id "
        "CROSS JOIN delivery_reasons r ON r.delivery_id=d.id AND r.reason='addressed' "
        "WHERE m.private_to IS NULL AND EXISTS(SELECT 1 FROM message_revisions WHERE message_id=m.id) "
        "AND d.revision=1 AND d.answer_id IS NULL",
        {"root": root, "actor": ""})}


def _root(db, message_id, *, strict):
    try:
        return StackRoots(db, "").root(message_id)
    except Refusal as error:
        if strict or error.code != "STACK_CHANGED":
            raise
        return None


class DossierAudience:
    """Public names by stable root. A topic move keeps the root and its members."""

    def __init__(self, db, workspace_id, reply_to, *, resolve=True):
        self.prefix = _audience_prefix(workspace_id)
        self.opening = reply_to is None
        self.key = None
        self.saved = None
        self.people = set()
        if reply_to is not None:
            root = _root(db, reply_to, strict=resolve)
            if root is not None:
                self.key = self.prefix + root
                self.saved = _saved_audience(db, self.key)
                if self.saved is not None:
                    self.people = self.saved
                elif resolve:
                    self.people = _public_history(db, root)
                else:
                    # A message which doesn't route by dossier has no need
                    # to initialize older history. The next lookup includes it.
                    self.key = None

    def record_post(self, db, message_id, author, addressees):
        # The first public send to an older dossier seeds its history. The
        # remaining sends only add authors and explicitly named recipients.
        people = self.people | {author} | set(addressees)
        if (self.opening or self.key is not None) and people != self.saved:
            _save_audience(db, self.key or self.prefix + message_id, people)


def record_edit(db, workspace_id, message_id, asked):
    audience = DossierAudience(db, workspace_id, message_id, resolve=False)
    people = audience.people | set(asked)
    if audience.key is not None and people != audience.saved:
        _save_audience(db, audience.key, people)


def public_root(db, message_id):
    """Derived updates never prevent repairing broken or over-deep ancestry."""
    return _root(db, message_id, strict=False)


def refresh_public_dossiers(db, workspace_id, former_root, current_root, changed):
    """Rebuild only dossiers touched by a join, split or unsend."""
    if former_root == current_root:
        return
    prefix = _audience_prefix(workspace_id)
    if current_root != changed:
        db.execute("DELETE FROM metadata WHERE key=?", (prefix + changed,))
    for root in {former_root, current_root} - {None}:
        if root != changed or root == current_root:
            _save_audience(db, prefix + root, _public_history(db, root))


def public_audience(db, actor, topic, people):
    """Eligible public dossier agents and the fallback for an unnamed send."""
    coordinator = topic["coordinator_id"]
    candidates = (people | {coordinator}) - {None, actor}
    if not candidates:
        return set(), None
    # A team agent can participate without subscribing. An inactive topic
    # participant represents an explicit removal, so only naming them reaches them.
    eligible = {row[0] for row in db.execute(
        "SELECT a.id FROM json_each(:candidates) wanted CROSS JOIN actors a ON a.id=wanted.value "
        "LEFT JOIN topic_participants p ON p.topic_id=:topic AND p.actor_id=a.id "
        "LEFT JOIN workspace_members w ON w.workspace_id=:workspace AND w.actor_id=a.id "
        "LEFT JOIN metadata x ON x.key=:prefix||a.id "
        "WHERE a.kind='agent' AND a.enabled=1 AND (p.active IS NOT 0 OR :conversation) "
        "AND (p.active=1 OR w.actor_id IS NOT NULL OR a.id=:owner OR a.id=:creator) "
        "AND (x.value IS NULL OR (p.active=1 AND json_extract(x.value,'$.revoked_at') IS NULL "
        "AND json_extract(x.value,'$.topic_id')=:topic))",
        {"candidates": _json(sorted(candidates)), "topic": topic["id"], "workspace": topic["workspace_id"],
         "owner": topic["owner_id"], "creator": topic["creator_id"], "prefix": OUTSIDE_PREFIX,
         "conversation": topic["kind"] == "conversation"})}
    agents = people & eligible
    return agents, coordinator if not agents and coordinator in eligible else None


class DossierWakes:
    def _dossier_delivery_group(self, db, agent, topic_id):
        group = db.execute("SELECT id,active,participant_epoch FROM delivery_groups "
                           "WHERE recipient_id=? AND kind='dossier' AND topic_id=? "
                           "ORDER BY participant_epoch DESC LIMIT 1", (agent, topic_id)).fetchone()
        if group is not None and group["active"]:
            return group["id"]
        epoch = 0 if group is None else group["participant_epoch"] + 1
        return db.execute("INSERT INTO delivery_groups(recipient_id,kind,topic_id,participant_epoch) VALUES (?,'dossier',?,?)",
                          (agent, topic_id, epoch)).lastrowid

    def _cancel_dossier_deliveries(self, db, agent, *, topic_id=None, workspace_id=None):
        scope = "t.id=:topic" if topic_id is not None else "w.id=:workspace AND NOT " + READABLE
        groups = db.execute(
            "SELECT g.id,g.pending_count FROM delivery_groups g JOIN topics t ON t.id=g.topic_id "
            "JOIN workspaces w ON w.id=t.workspace_id WHERE g.recipient_id=:actor AND g.kind='dossier' "
            "AND g.active=1 AND " + scope,
            {"actor": agent, "topic": topic_id, "workspace": workspace_id}).fetchall()
        for group in groups:
            db.execute("UPDATE delivery_groups SET active=0 WHERE id=?", (group["id"],))
            self._eligibility_changed(db, agent, -group["pending_count"])

    def _command_dossier_wake_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"enabled"} or type(args["enabled"]) is not bool:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and set enabled to true or false")
        workspace = self._workspace(db, actor, target["workspace_id"], organise=True)
        workspace_id = workspace["id"]
        current = setting(db, workspace_id)
        if current["enabled"] == args["enabled"]:
            return dict(current, workspace_id=workspace_id), []
        current = dict(enabled=args["enabled"], at_ms=_now_ms(), by=actor)
        db.execute("INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                   (KEY + workspace_id, _json(current)))
        if not args["enabled"]:
            prefix = _audience_prefix(workspace_id)
            db.execute("DELETE FROM metadata WHERE key>=? AND key<?", (prefix, prefix[:-1] + ";"))
        revision = workspace["version"] + 1
        db.execute("UPDATE workspaces SET version=? WHERE id=?", (revision, workspace_id))
        self._outcome_change(db, workspace_id, revision)
        return dict(current, workspace_id=workspace_id), [{"kind": "workspace", "id": workspace_id, "version": revision}]

    def _view_dossier_wake(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"), organise=True)
        return dict(setting(db, workspace["id"]), instance_id=self.instance_id, workspace_id=workspace["id"])

    def _view_dossier_wake_audience(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        reply_to = args.get("reply_to")
        addressees = args.get("addressees", [])
        if not isinstance(addressees, list) or len(addressees) > LIMITS["recipients"]:
            raise Refusal("INVALID_ARGUMENT", "Give the draft's names within the recipient limit")
        named = {_identifier(recipient, "recipient") for recipient in addressees}
        if reply_to is not None:
            parent = self._message_access(db, actor, reply_to)
            if parent["topic_id"] != topic["id"]:
                raise Refusal("FORBIDDEN", "No readable source in this topic")
            if parent["private_to"] is not None:
                reply_to = None
        active = enabled(db, topic["workspace_id"])
        agents, coordinator = ((), None)
        if active:
            dossier = DossierAudience(db, topic["workspace_id"], reply_to)
            agents, coordinator = public_audience(db, actor, topic, dossier.people)
        recipients = (set(agents) | named | ({coordinator} if coordinator and not named else set())) - {actor}
        readers = {
            row[0] for row in db.execute(
                "SELECT id FROM (SELECT actor_id AS id FROM workspace_members WHERE workspace_id=? "
                "UNION SELECT actor_id FROM topic_participants WHERE topic_id=? AND active=1 "
                "UNION SELECT ? UNION SELECT ?) people "
                "JOIN actors a USING(id) LEFT JOIN metadata x ON x.key=?||a.id "
                "WHERE a.enabled=1 AND json_extract(x.value,'$.revoked_at') IS NULL",
                (topic["workspace_id"], topic["id"], topic["owner_id"], topic["creator_id"], OUTSIDE_PREFIX))
        } if active else set()
        subscribers = {row["actor_id"] for row in db.execute(SUBSCRIBERS, (OUTSIDE_PREFIX, topic["id"]))
                       if row["enabled"] and not row["outside"]} if active else set()
        return dict(instance_id=self.instance_id, enabled=active, agents=sorted(set(agents) - named),
                    coordinator=coordinator if not named else None, other_readers=len(readers - recipients - {actor}),
                    everyone=len(subscribers) if active else None,
                    broadcast_readers=len(readers - subscribers - named - {actor}))
