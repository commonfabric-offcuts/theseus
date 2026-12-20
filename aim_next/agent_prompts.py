from __future__ import annotations

"""Versioned prompt records and their deterministic hosted-seat baseline."""

from contextlib import ExitStack
import os
from pathlib import Path
import re
import stat

from . import addressing
from .agent_roles import recorded_agent_owner
from .contract import Refusal, _body, _bounded_page, _identifier, _json, _page_size, _prefix, _revision
from .delivery import _now_ms
from .hosted_seats import ROLE_BYTES
from .message_edit import asked_in_edit, current_words, held_refusal, is_held, words_at
from .removal import value as removal_value
from .stacks import StackRoots
from .whispers import private_source_refused

PROMPT_SCHEMA = [
    "CREATE TABLE agent_prompt_versions ("
    "actor_id TEXT NOT NULL REFERENCES actors(id), version INTEGER NOT NULL CHECK(version>=1), "
    "body TEXT NOT NULL, editor_id TEXT NOT NULL REFERENCES actors(id), recorded_ms INTEGER NOT NULL, "
    "source_kind TEXT NOT NULL CHECK(source_kind IN ('seat_role','seat_file','notebook','edit')), "
    "source_item_id TEXT, source_revision INTEGER, "
    "CHECK(source_kind<>'seat_role' OR version=1), "
    "CHECK((source_kind='notebook' AND source_item_id IS NOT NULL AND source_revision IS NOT NULL) "
    "OR (source_kind<>'notebook' AND source_item_id IS NULL AND source_revision IS NULL)), "
    "PRIMARY KEY(actor_id,version), "
    "FOREIGN KEY(source_item_id,source_revision) REFERENCES memory_revisions(item_id,revision))",
    "CREATE UNIQUE INDEX agent_prompt_import_once ON agent_prompt_versions(actor_id) WHERE source_kind='seat_file'",
    # REPLACE can delete a conflicting row without invoking delete triggers.
    "CREATE TRIGGER agent_prompt_append_only BEFORE INSERT ON agent_prompt_versions WHEN EXISTS ("
    "SELECT 1 FROM agent_prompt_versions WHERE actor_id=NEW.actor_id AND version=NEW.version) OR "
    "(NEW.source_kind='seat_file' AND EXISTS (SELECT 1 FROM agent_prompt_versions "
    "WHERE actor_id=NEW.actor_id AND source_kind='seat_file')) "
    "BEGIN SELECT RAISE(ABORT,'prompt version or seat import already exists'); END",
    "CREATE TRIGGER agent_prompt_immutable_update BEFORE UPDATE ON agent_prompt_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable prompt version'); END",
    "CREATE TRIGGER agent_prompt_immutable_delete BEFORE DELETE ON agent_prompt_versions "
    "BEGIN SELECT RAISE(ABORT,'immutable prompt version'); END",
    "CREATE TRIGGER hosted_seat_prompt_baseline AFTER INSERT ON hosted_seats WHEN NEW.role<>'' "
    "BEGIN INSERT INTO agent_prompt_versions(actor_id,version,body,editor_id,recorded_ms,source_kind) "
    "VALUES(NEW.agent_id,1,NEW.role,NEW.inviter_id,NEW.created_ms,'seat_role'); END",
    "INSERT INTO agent_prompt_versions(actor_id,version,body,editor_id,recorded_ms,source_kind) "
    "SELECT agent_id,1,role,inviter_id,created_ms,'seat_role' FROM hosted_seats WHERE role<>''",
]

PROMPT_DOWN = ["DROP TRIGGER hosted_seat_prompt_baseline", "DROP TABLE agent_prompt_versions"]
PROMPT_OCCUPIED = (
    "SELECT EXISTS (SELECT 1 FROM agent_prompt_versions p WHERE NOT EXISTS ("
    "SELECT 1 FROM hosted_seats s WHERE s.agent_id=p.actor_id AND p.source_kind='seat_role' "
    "AND p.version=1 AND p.body=s.role AND p.editor_id=s.inviter_id AND p.recorded_ms=s.created_ms))"
)

VERSION_FIELDS = ("p.version,p.editor_id,p.recorded_ms,p.source_kind,"
                  "substr(CAST(a.name AS BLOB),1,81) AS editor_name")
VERSION_FROM = " FROM agent_prompt_versions p JOIN actors a ON a.id=p.editor_id WHERE p.actor_id=?"


def _citation_key(agent, version):
    return f"agent_prompt_because.v1:{agent}:{version}"


def _prompt_names(db, workspace, requester):
    # Match complete names left-to-right, longest first at each position. A request
    # for “Copy editor” cannot grant access to “Copy” or “Editor” as a side effect.
    ids, names = {}, {}
    for member, name in db.execute("SELECT a.id,a.name FROM workspace_members w JOIN actors a ON a.id=w.actor_id "
                                   "WHERE w.workspace_id=? UNION SELECT id,name FROM actors WHERE id=?",
                                   (workspace, requester)):
        ids.setdefault(member.casefold(), set()).add(member)
        if name.strip():
            names.setdefault(name.casefold(), set()).add(member)
    names.update(ids)  # IDs win over names, as in addressing._resolve.
    alternatives = sorted(names, key=len, reverse=True)
    pattern = re.compile(r"(?<![\w-])(?:%s)(?![\w-])" % "|".join(map(re.escape, alternatives)))

    def identifies(text):
        found = set()
        for match in pattern.finditer(text.casefold()):
            members = names[match.group()]
            if len(members) == 1:
                found.update(members)
        return found

    return identifies


def _seat_prompt_body(actor_id):
    unavailable = "No readable seat prompt file in this Core checkout"
    if actor_id in ('.', '..') or '/' in actor_id or '\\' in actor_id:
        raise Refusal('SEAT_PROMPT_UNAVAILABLE', unavailable)
    filename = actor_id + '.md'
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        with ExitStack() as handles:
            checkout = Path(__file__).resolve().parents[1]
            docs = os.open(checkout / 'docs', directory_flags)
            handles.callback(os.close, docs)
            seats = os.open('seats', directory_flags, dir_fd=docs)
            handles.callback(os.close, seats)
            # OS filename lookup may fold case or Unicode. The seat file must
            # be named for this exact actor before trusting any bytes.
            if filename not in os.listdir(seats):
                raise Refusal('SEAT_PROMPT_UNAVAILABLE', unavailable)
            fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=seats)
            with os.fdopen(fd, 'rb') as source:
                before = os.fstat(source.fileno())
                if not stat.S_ISREG(before.st_mode):
                    raise Refusal('SEAT_PROMPT_UNAVAILABLE', unavailable)
                data = source.read(ROLE_BYTES + 1)
                after = os.fstat(source.fileno())
                if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                    raise Refusal('SEAT_PROMPT_UNAVAILABLE', unavailable)
    except (OSError, UnicodeError, RuntimeError) as error:
        raise Refusal('SEAT_PROMPT_UNAVAILABLE', unavailable) from error
    if len(data) > ROLE_BYTES:
        raise Refusal('PROMPT_TOO_LARGE', 'Prompt text may contain at most 16 KiB of UTF-8')
    try:
        return data.decode('utf-8')
    except UnicodeDecodeError as error:
        raise Refusal('SEAT_PROMPT_UNAVAILABLE', unavailable) from error


def _prompt_body(value):
    body = _body(value)
    if not body.strip():
        raise Refusal('INVALID_ARGUMENT', 'Write or choose a nonempty prompt')
    if len(body.encode('utf-8')) > ROLE_BYTES:
        raise Refusal('PROMPT_TOO_LARGE', 'Prompt text may contain at most 16 KiB of UTF-8')
    return body


class AgentPrompts:
    def _prompt_access(self, db, actor, agent, args):
        agent = _identifier(agent, 'actor_id')
        owner = recorded_agent_owner(db, agent)
        if actor == owner:
            if 'because_message_id' in args:
                raise Refusal('INVALID_ARGUMENT', 'The owner saves directly without a cited message')
            return owner
        if 'because_message_id' not in args:
            raise Refusal('FORBIDDEN', 'No readable agent prompt')
        if not owner:
            raise Refusal('FORBIDDEN', 'Choose an existing agent with a recorded owner')
        if actor == agent or self._actor(db, actor)['kind'] != 'agent':
            raise Refusal('FORBIDDEN', 'Only an addressed agent can cite a request about another agent')
        mid = _identifier(args['because_message_id'], 'because_message_id')
        try:
            message = self._message_access(db, actor, mid)
        except Refusal:
            raise Refusal('FORBIDDEN', 'The cited message is not readable')
        private_source_refused(db, actor, mid, "An agent's whisper cannot authorize a prompt change")
        if removal_value(db, mid) is not None:
            raise Refusal('FORBIDDEN', 'The cited message was retracted')
        row = db.execute("SELECT m.seq,m.writer_id,m.sent_ms,m.reply_to,t.workspace_id FROM messages m "
                         "JOIN topics t ON t.id=m.topic_id WHERE m.id=?", (mid,)).fetchone()
        if message['author_id'] != owner or row['writer_id'] is not None:
            raise Refusal('FORBIDDEN', 'The recorded owner must write the cited message personally')
        for source in (mid, row['reply_to']):
            if source and is_held(db, source, _now_ms()):
                raise held_refusal(source)
        recipients = {r[0] for r in db.execute(
            "SELECT actor_id FROM message_addressees WHERE topic_id=? AND seq=? AND actor_id IN (?,?)",
            (message['topic_id'], row['seq'], actor, agent))}
        if actor not in recipients and message['private_to'] != actor:
            raise Refusal('FORBIDDEN', 'The owner must address the request to you')
        if not db.execute("SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?",
                          (row['workspace_id'], agent)).fetchone():
            raise Refusal('FORBIDDEN', 'The target agent does not work in this outcome')
        latest = db.execute("SELECT recorded_ms FROM agent_prompt_versions WHERE actor_id=? "
                            "ORDER BY version DESC LIMIT 1", (agent,)).fetchone()
        if row['sent_ms'] is None or (latest and row['sent_ms'] <= latest[0]):
            raise Refusal('FORBIDDEN', 'The cited message must be newer than the current prompt version')
        names = _prompt_names(db, row['workspace_id'], actor)
        words, revision, _ = current_words(db, mid, plain=True)
        named = names(words)
        if revision > 1:
            # Delivery addressees accumulate across edits. A removed mention must not
            # survive as a grant, including an Ask first added by an intermediate edit.
            first = words_at(db, mid, 1, plain=True)[0]
            original = names(first)
            # Web may address the @Copy token in “@Copy editor” while the full
            # name identifies someone else. Use those tokens only for revocation.
            members = addressing.topic_members(db, message['topic_id'], owner)
            before = addressing.prose_names(first, members, ignore_broadcast=True)
            now = addressing.prose_names(words, members, ignore_broadcast=True)

            def removed(person):
                if person in named:
                    return False
                return person in original or (person not in now and
                                               (person in before or asked_in_edit(db, mid, person)))

            if message['private_to'] is None and removed(actor):
                raise Refusal('FORBIDDEN', 'The edited request no longer addresses you')
            if removed(agent):
                raise Refusal('FORBIDDEN', 'The edited request no longer names the target agent')
        if (agent not in recipients and agent not in named
                and not self._prompt_dossier_names(db, actor, agent, message, row, names)):
            raise Refusal('FORBIDDEN', 'The message and its dossier do not name the target agent')
        return owner

    def _prompt_dossier_names(self, db, actor, agent, message, row, names):
        mid = message['id']
        stack = StackRoots(db, actor)
        root = stack.root(mid)
        # Only the active ancestry of this message was resolved in this stack.
        if db.execute("SELECT 1 FROM json_each(?) path CROSS JOIN message_acts a ON a.message_id=path.value "
                      "WHERE a.kind='join' AND a.owner='' AND a.at_ms>? LIMIT 1",
                      (_json(list(stack.roots)), row['sent_ms'])).fetchone():
            root = None
        for source in {root, row['reply_to']} - {None}:
            try:
                context = self._message_access(db, actor, source)
            except Refusal:
                continue
            if (context['topic_id'] != message['topic_id'] or context['private_to'] is not None
                    or removal_value(db, source) is not None or is_held(db, source, _now_ms())):
                continue
            # A subsequent edit, join or rename cannot turn old words into a new authorization.
            words, _, edited = current_words(db, source, plain=True)
            if source != mid and (edited or 0) <= row['sent_ms'] and agent in names(words):
                return True
            if source == root:
                label = db.execute("SELECT json_extract(value,'$.name'),at_ms FROM message_acts "
                                   "WHERE message_id=? AND kind='name' AND owner='' ORDER BY revision DESC LIMIT 1",
                                   (root,)).fetchone()
                if label and label[1] <= row['sent_ms'] and agent in names(label[0] or ''):
                    return True
        return False

    def _prompt_details(self, db, actor, agent, row):
        item = dict(row)
        item['editor_name'] = _prefix(item['editor_name'], 80)[0]
        link = db.execute("SELECT value FROM metadata WHERE key=?",
                          (_citation_key(agent, item['version']),)).fetchone()
        if link:
            because = self._because_view(db, actor, link[0])
            item.update(because_message_id=because.get('message_id'), because_topic_id=because.get('topic_id'))
            if because['readable']:
                # Credit the original request even if the recorded owner has changed.
                name = db.execute("SELECT substr(CAST(name AS BLOB),1,81) FROM actors WHERE id=?",
                                  (because['author'],)).fetchone()[0]
                item['because_author_name'] = _prefix(name, 80)[0]
        return item

    def _prompt_current_version(self, db, agent):
        row = db.execute('SELECT max(version) FROM agent_prompt_versions WHERE actor_id=?', (agent,)).fetchone()
        return row[0] or 0

    def _prompt_has_file_import(self, db, agent):
        return db.execute("SELECT 1 FROM agent_prompt_versions WHERE actor_id=? AND source_kind='seat_file'",
                          (agent,)).fetchone() is not None

    def _view_agent_prompt(self, db, actor, args):
        agent = args.get('actor_id')
        owner = self._prompt_access(db, actor, agent, args)
        current = self._prompt_current_version(db, agent)
        version = args.get('version', current)
        if type(version) is not int or not (1 if 'version' in args else 0) <= version <= 9223372036854775807:
            raise Refusal('INVALID_ARGUMENT', 'A positive prompt version is required')
        if actor != owner and version != current:
            raise Refusal('FORBIDDEN', 'Only the recorded owner may read earlier prompt versions')
        row = db.execute('SELECT ' + VERSION_FIELDS + ',p.body' + VERSION_FROM + ' AND p.version=?',
                         (agent, version)).fetchone()
        if version and row is None:
            raise Refusal('NOT_FOUND', 'No such prompt version')
        return {'instance_id': self.instance_id, 'actor_id': agent, 'may_edit': True, 'current_version': current,
                'applied_version': self._applied_hosted_prompt_version(db, agent),
                'prompt': self._prompt_details(db, actor, agent, row) if row is not None else None,
                'seat_file_imported': self._prompt_has_file_import(db, agent)}

    def _view_agent_prompt_history(self, db, actor, args):
        agent = args.get('actor_id')
        self._prompt_access(db, actor, agent, {})
        limit = _page_size(args)
        cursor = args.get('cursor')
        before = ' AND p.version<?' if cursor is not None else ''
        params = (agent, cursor, limit + 1) if cursor is not None else (agent, limit + 1)
        rows = db.execute("SELECT " + VERSION_FIELDS + VERSION_FROM + before +
                          " ORDER BY p.version DESC LIMIT ?", params).fetchall()

        return _bounded_page({'instance_id': self.instance_id, 'actor_id': agent, 'may_edit': True},
                             rows, limit, lambda row: self._prompt_details(db, actor, agent, row), 'version')

    def _prompt_save_subject(self, db, actor, envelope):
        target = envelope['target']
        if set(target) != {'actor_id'}:
            raise Refusal('INVALID_ARGUMENT', 'Choose the agent whose prompt to save')
        agent = target['actor_id']
        owner = self._prompt_access(db, actor, agent, envelope['args'])
        if actor != owner and 'seat_file' in envelope['args']:
            raise Refusal('FORBIDDEN', 'Only the recorded owner may import a seat file')
        current = self._prompt_current_version(db, agent)
        _revision(envelope['expected'], 'prompt_revision', current)
        return agent, current, owner

    def _prompt_check_file_import(self, db, agent):
        if self._prompt_has_file_import(db, agent):
            raise Refusal('SEAT_PROMPT_ALREADY_IMPORTED', 'This agent has already brought in its seat file')

    def _prepare_seat_prompt_import(self, db, actor, envelope):
        agent, _, _ = self._prompt_save_subject(db, actor, envelope)
        self._prompt_check_file_import(db, agent)
        return agent

    def _import_seat_prompt(self, actor, envelope):
        agent = self._execute_command(actor, envelope, preflight=self._prepare_seat_prompt_import)
        if isinstance(agent, dict):
            # The common envelope path already returned a replay or refusal.
            return agent
        body = error = None
        try:
            body = _seat_prompt_body(agent)
        except Refusal as failed:
            error = failed

        def commit(db, actor, envelope):
            if error is not None:
                # Run the operation lookup even if the outside read failed:
                # a concurrent delivery of this request may have committed.
                raise Refusal(error.code, error.message, recorded=False)
            return self._command_agent_prompt_save(db, actor, envelope, seat_body=body)

        return self._execute_command(actor, envelope, effect=commit)

    def _command_agent_prompt_save(self, db, actor, envelope, *, seat_body=None):
        agent, current, owner = self._prompt_save_subject(db, actor, envelope)
        args = dict(envelope['args'])
        because = args.pop('because_message_id', None)
        source = item_id = source_revision = None
        if set(args) == {'body'}:
            body, source = args['body'], 'edit'
        elif set(args) == {'seat_file'} and args['seat_file'] is True and seat_body is not None:
            self._prompt_check_file_import(db, agent)
            body, source = seat_body, 'seat_file'
        elif set(args) == {'notebook'} and isinstance(args['notebook'], dict) and set(args['notebook']) == {'item_id', 'revision'}:
            item_id, source_revision = args['notebook']['item_id'], args['notebook']['revision']
            note = self._memory_source(db, actor, {'kind': 'memory', 'id': item_id, 'revision': source_revision})
            if note['withheld']:
                raise Refusal('FORBIDDEN', 'No readable Notebook revision')
            body, source = note['body'], 'notebook'
        else:
            raise Refusal('INVALID_ARGUMENT', 'Use prompt text, the seat file, or one exact Notebook revision')
        version = current + 1
        db.execute('INSERT INTO agent_prompt_versions(actor_id,version,body,editor_id,recorded_ms,source_kind,source_item_id,source_revision) '
                   'VALUES(?,?,?,?,?,?,?,?)', (agent, version, _prompt_body(body), actor, _now_ms(), source, item_id, source_revision))
        if because:
            db.execute("INSERT INTO metadata(key,value) VALUES (?,?)", (_citation_key(agent, version), because))
            self._change(db, 'actor', owner, 'agent_prompt', agent, version)
        return {'actor_id': agent, 'version': version, 'source_kind': source}, [
            {'kind': 'agent_prompt', 'id': agent, 'version': version}]
