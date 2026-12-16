from __future__ import annotations

"""Read-only mention and membership advice for agent and page publications."""

import json
import re

from .addressing import BROADCAST_NAMES, resolve_mention_tokens, topic_members
from .contract import LIMITS, Refusal, _identifier, _page_size, _prefix, organises
from .delegation import submission_author
from .invite import name_key
from .retirement_undo import FINALIZED_AGENT

# The picker starts after whitespace or opening punctuation. A complete token
# must end there too: emails, possessives and embedded @words are not mentions.
MENTION = re.compile(r'(?:^|[\s([{,:;!?])@([A-Za-z0-9_.-]+)(?=$|[\s,;:!?)}\]])')


def resolve(db, token, *, source_message=None, recorded_addressees=()):
    key = token.rstrip('.')
    if not key or len(key) > 200:
        return None
    columns = 'a.id,a.kind,a.enabled,substr(CAST(a.name AS BLOB),1,1025) AS name_prefix'
    # Canonical IDs (the picker inserts them) take the actor primary key path.
    by_id = 'SELECT ' + columns + ',' + FINALIZED_AGENT + ' AS retired FROM actors a WHERE a.id=?'
    row = db.execute(by_id, (key,)).fetchone()
    if row is None:
        rows = db.execute(by_id + ' COLLATE NOCASE LIMIT 2', (key,)).fetchall()
        if len(rows) > 1:
            return None
        row = rows[0] if rows else None
    if row is not None:
        if row['enabled'] or not row['retired']:
            return row if row['enabled'] else None
        reached = row['id'] in recorded_addressees or source_message is not None and db.execute(
            "SELECT 1 FROM deliveries INDEXED BY ordinary_message_delivery WHERE message_id=? AND recipient_id=? "
            "AND answer_id IS NULL AND state NOT IN ('cancelled','retirement_held') LIMIT 1",
            (source_message, row['id'])).fetchone()
        if reached:
            return None
        # A retired ID names the spelling it used, which can differ from its
        # slug or follow an older ID rule. Only a fresh text lookup does this.
        key = db.execute('SELECT name FROM actors WHERE id=?', (row['id'],)).fetchone()[0]
    rows = db.execute('SELECT ' + columns + ' FROM actors a WHERE a.enabled=1 AND actor_name_key(a.name)=? LIMIT 2',
                      (name_key(key),)).fetchall()
    return rows[0] if len(rows) == 1 else None


class MentionReach:
    def _view_topic_mention_recipients(self, db, actor, args):
        topic = self._topic(db, actor, args.get("topic_id"))
        tokens, excluded = args.get("tokens"), args.get("excluded")
        for names in (tokens, excluded):
            if not isinstance(names, list) or len(names) > LIMITS["body_utf8_bytes"] // 2 or sum(
                    len(_identifier(name, "mention name").encode("utf-8")) + 1
                    for name in names) > LIMITS["body_utf8_bytes"]:
                raise Refusal("INVALID_ARGUMENT", "Mention names exceed the writing limit")
        excluded = set(excluded) | {actor}
        tokens = [token for token in tokens if token.lower() not in BROADCAST_NAMES]
        members = {identity: (name, kind) for identity, name, kind in topic_members(db, topic["id"], actor, with_kind=True)}
        for identity in {topic["owner_id"], topic["creator_id"]} - members.keys() - {actor}:
            entry = db.execute("SELECT name,kind FROM actors WHERE id=? AND enabled=1", (identity,)).fetchone()
            if entry is not None:
                members[identity] = (entry["name"], entry["kind"])
        local = resolve_mention_tokens(tokens, ((identity, name) for identity, (name, _) in members.items()))
        outside_tokens = list(dict.fromkeys(token for token in tokens if token not in local and token not in excluded))
        # An exact registered ID can be diagnosed even if it has no reply path.
        # Walk the supplied names once and seek their primary keys. Name aliases
        # are intentionally matched inside the scoped roster.
        limit = LIMITS["page_max"]
        outside = dict(db.execute(
            "SELECT a.id,a.kind FROM json_each(?) names CROSS JOIN actors a ON a.id=names.value "
            "WHERE a.enabled=1 LIMIT ?", (json.dumps(outside_tokens), limit + 1)))
        result = {}
        for token in tokens:
            identity = local.get(token, token)
            if identity in excluded or identity in result:
                continue
            if identity in members:
                result[identity] = dict(id=identity, kind=members[identity][1], reachable=True)
            elif token in outside:
                result[identity] = dict(id=identity, kind=outside[token], reachable=False)
            if len(result) > limit:
                break
        return {"instance_id": self.instance_id, "actors": list(result.values())[:limit], "more": len(result) > limit}

    def _view_submission_mention_reach(self, db, actor, args):
        row, snapshot = self._submission(db, actor, args.get('submission_id'))
        receipt = db.execute('SELECT outcome FROM operations WHERE actor_id=? AND id=?',
                             (submission_author(row), row['send_operation_id'])).fetchone()
        receipt = json.loads(receipt[0]) if receipt else None
        if not receipt or receipt.get('status') != 'committed':
            raise Refusal('FORBIDDEN', 'No confirmed publication for this submission')
        message_id = _identifier(receipt.get('result', {}).get('message_id'), 'message_id')
        identity = self._message_access(db, actor, message_id)
        topic = self._topic(db, actor, identity['topic_id'])
        outcome = topic['kind'] == 'conversation'
        workspace = db.execute('SELECT * FROM workspaces WHERE id=?', (topic['workspace_id'],)).fetchone()
        scope = dict(kind='outcome' if outcome else 'topic', id=workspace['id'] if outcome else topic['id'],
                     title=workspace['title'] if outcome else topic['title'],
                     revision=workspace['version'] if outcome else topic['version'],
                     may_add=organises(workspace, actor) if outcome else True,
                     add_kind='workspace.member_set' if outcome else 'participation.set',
                     target={'workspace_id': workspace['id']} if outcome else {'topic_id': topic['id']},
                     revision_field='workspace_revision' if outcome else 'topic_revision')
        body = snapshot.get('body') or ''
        at, limit = args.get('cursor', 0), _page_size(args)
        if type(at) is not int or not 0 <= at <= len(body):
            raise Refusal('INVALID_ARGUMENT', 'Invalid mention cursor')
        items, next_cursor = [], None
        if identity['private_to'] is None:
            addressed = set(json.loads(db.execute('SELECT addressees FROM messages WHERE id=?', (message_id,)).fetchone()[0]))
            members = {p[0] for p in db.execute('SELECT actor_id FROM topic_participants WHERE topic_id=? AND active=1', (topic['id'],))}
            members.add(actor)
            members.update(a[0] for a in db.execute(
                "SELECT a.id FROM workspace_members m JOIN actors a ON a.id=m.actor_id "
                "WHERE m.workspace_id=? AND a.kind='agent'", (workspace['id'],)))
            seen, examined = set(), 0
            for match in MENTION.finditer(body, at):
                if examined == limit:
                    # Keep the preceding separator for the next page's regex.
                    next_cursor = match.start()
                    break
                examined += 1
                if match.group(1).rstrip('.').lower() in BROADCAST_NAMES:
                    continue
                person = resolve(db, match.group(1), source_message=message_id, recorded_addressees=addressed)
                if person is None or person['id'] in members or person['id'] in seen:
                    continue
                seen.add(person['id'])
                # Explicit addressing can reach someone who is no longer a
                # participant. Pending delivery counts; cancelled delivery does not.
                if db.execute("SELECT 1 FROM deliveries WHERE message_id=? AND recipient_id=? AND state<>'cancelled'",
                              (message_id, person['id'])).fetchone():
                    continue
                name, truncated = _prefix(person['name_prefix'])
                already_team = outcome and db.execute('SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?',
                                                       (workspace['id'], person['id'])).fetchone()
                items.append(dict(actor_id=person['id'], kind=person['kind'], name=name, name_truncated=truncated,
                                  may_add=scope['may_add'] and not bool(already_team)))
        return dict(instance_id=self.instance_id, message_id=message_id, scope=scope, items=items, next_cursor=next_cursor)
