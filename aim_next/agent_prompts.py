from __future__ import annotations

"""Versioned prompt records and their deterministic hosted-seat baseline."""

from contextlib import ExitStack
import os
from pathlib import Path
import stat

from .contract import Refusal, _body, _bounded_page, _identifier, _page_size, _revision
from .delivery import _now_ms
from .hosted_seats import ROLE_BYTES
from .owner_signal import RECIPIENT as RESERVED_OWNER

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

VERSION_FIELDS = "version,editor_id,recorded_ms,source_kind"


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
    def _prompt_access(self, db, actor, agent):
        agent = _identifier(agent, 'actor_id')
        row = db.execute(
            "SELECT coalesce(s.owner_id,inviter.id,(SELECT id FROM actors WHERE id=? AND kind='human')) "
            "FROM actors a LEFT JOIN hosted_seats s ON s.agent_id=a.id "
            "LEFT JOIN agent_invitations i ON i.agent_id=a.id "
            "LEFT JOIN actors inviter ON inviter.id=i.inviter_id AND inviter.kind='human' "
            "WHERE a.id=? AND a.kind='agent'",
            (RESERVED_OWNER, agent)).fetchone()
        if row is None or row[0] != actor:
            raise Refusal('FORBIDDEN', 'No readable agent prompt')

    def _prompt_current_version(self, db, agent):
        row = db.execute('SELECT max(version) FROM agent_prompt_versions WHERE actor_id=?', (agent,)).fetchone()
        return row[0] or 0

    def _prompt_has_file_import(self, db, agent):
        return db.execute("SELECT 1 FROM agent_prompt_versions WHERE actor_id=? AND source_kind='seat_file'",
                          (agent,)).fetchone() is not None

    def _view_agent_prompt(self, db, actor, args):
        agent = args.get('actor_id')
        self._prompt_access(db, actor, agent)
        current = self._prompt_current_version(db, agent)
        version = args.get('version', current)
        if type(version) is not int or not (1 if 'version' in args else 0) <= version <= 9223372036854775807:
            raise Refusal('INVALID_ARGUMENT', 'A positive prompt version is required')
        row = db.execute('SELECT ' + VERSION_FIELDS + ',body FROM agent_prompt_versions WHERE actor_id=? AND version=?',
                         (agent, version)).fetchone()
        if version and row is None:
            raise Refusal('NOT_FOUND', 'No such prompt version')
        return {'instance_id': self.instance_id, 'actor_id': agent, 'may_edit': True, 'current_version': current,
                'applied_version': self._applied_hosted_prompt_version(db, agent),
                'prompt': dict(row) if row is not None else None, 'seat_file_imported': self._prompt_has_file_import(db, agent)}

    def _view_agent_prompt_history(self, db, actor, args):
        agent = args.get('actor_id')
        self._prompt_access(db, actor, agent)
        limit = _page_size(args)
        cursor = args.get('cursor')
        before = ' AND version<?' if cursor is not None else ''
        params = (agent, cursor, limit + 1) if cursor is not None else (agent, limit + 1)
        rows = db.execute('SELECT ' + VERSION_FIELDS + ' FROM agent_prompt_versions WHERE actor_id=?' + before +
                          ' ORDER BY version DESC LIMIT ?', params).fetchall()
        return _bounded_page({'instance_id': self.instance_id, 'actor_id': agent, 'may_edit': True},
                             rows, limit, dict, 'version')

    def _prompt_save_subject(self, db, actor, envelope):
        target = envelope['target']
        if set(target) != {'actor_id'}:
            raise Refusal('INVALID_ARGUMENT', 'Choose the agent whose prompt to save')
        agent = target['actor_id']
        self._prompt_access(db, actor, agent)
        current = self._prompt_current_version(db, agent)
        _revision(envelope['expected'], 'prompt_revision', current)
        return agent, current

    def _prompt_check_file_import(self, db, agent):
        if self._prompt_has_file_import(db, agent):
            raise Refusal('SEAT_PROMPT_ALREADY_IMPORTED', 'This agent has already brought in its seat file')

    def _prepare_seat_prompt_import(self, db, actor, envelope):
        agent, _ = self._prompt_save_subject(db, actor, envelope)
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
        agent, current = self._prompt_save_subject(db, actor, envelope)
        args = envelope['args']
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
        return {'actor_id': agent, 'version': version, 'source_kind': source}, [
            {'kind': 'agent_prompt', 'id': agent, 'version': version}]
