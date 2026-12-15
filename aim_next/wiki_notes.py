from __future__ import annotations

import hashlib
import json
import re

from . import message_edit, removal, whispers
from .contract import LIMITS, READABLE, Refusal, _bounded_page, _json, _page_size, _revision
from .mention_reach import MENTION, resolve


NOTES_PREFIX = 'n-wiki-'
MENTION_PREFIX = 'wiki-notes-mention:'
PAGE_LINK = re.compile(r'(?<!\\)\[[^\[\]\n]{1,200}\]\(\?wiki_page=(kp-[a-f0-9]{32})\)')
PARAGRAPH_BREAK = re.compile(r'\r?\n[\t ]*\r?\n')
NOTE_SOURCES = (
    " FROM knowledge_sources note INDEXED BY knowledge_source_ref"
    " CROSS JOIN knowledge_facts f ON f.id=note.fact_id"
)
NOTE_SCOPE = "note.kind='page' AND note.ref=:note AND f.workspace_id=:workspace"
NOTE_PASSAGE_FIELDS = "note.revision AS note_revision,note.line_start,note.line_end"
AVAILABLE_RECIPIENTS = """
    JOIN actors a ON a.id={recipient} AND a.kind IN ({kinds}) AND a.enabled=1
    LEFT JOIN hosted_seats h ON h.agent_id=a.id AND a.kind='agent'
    JOIN workspaces w ON w.id=:workspace
    WHERE (h.id IS NULL OR (h.state='ready' AND h.end_state IS NULL))
      AND (w.owner_id=a.id OR EXISTS (SELECT 1 FROM workspace_members m
           WHERE m.workspace_id=w.id AND m.actor_id=a.id))
"""

NOT_HELD = (
    "(:held_after IS NULL OR NOT EXISTS (SELECT 1 FROM message_edit_sessions h "
    "WHERE h.message_id=m.id AND h.state='open' AND h.released_ms IS NULL AND h.renewed_ms>:held_after))"
)


def _notes_pause_key(note_id, revision):
    return f'wiki-notes-pause:{note_id}:{revision}'


def write_page_links(db, actor, item_id, revision, body):
    if '?wiki_page=' not in body:
        return
    targets = sorted(set(PAGE_LINK.findall(body)))
    if targets:
        db.execute(
            "INSERT INTO page_links(item_id,revision,page_id) "
            "SELECT :item,:revision,p.id FROM json_each(:targets) j "
            "CROSS JOIN knowledge_pages p ON p.id=j.value "
            "JOIN workspaces w ON w.id=p.workspace_id "
            "WHERE w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members m "
            "WHERE m.workspace_id=w.id AND m.actor_id=:actor)",
            dict(item=item_id, revision=revision, targets=_json(targets), actor=actor),
        )


def visible_notes_quote(db, actor, item_id):
    return db.execute(
        "SELECT 1 FROM memory_items i "
        "JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision "
        "JOIN workspaces w ON w.id=i.scope_id JOIN actors a ON a.id=:actor "
        "WHERE i.id=:item AND i.scope_kind='workspace' AND r.deleted=0 "
        "AND (r.draft=0 OR a.kind='human') AND (w.owner_id=a.id OR EXISTS ("
        "SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=a.id))",
        dict(actor=actor, item=item_id),
    ).fetchone() is not None


class WikiNoteExcerpts:
    def __init__(self, db, note, rows):
        self.db = db
        self.note_id = note['id']
        self.current = note
        self.current_lines = note['body'].splitlines()
        self.ranges = {}
        self.excerpts = {}
        for row in rows:
            start, end = row['line_start'], row['line_end']
            if type(start) is int and type(end) is int and 1 <= start <= end:
                self.ranges.setdefault(row['note_revision'], set()).add((start, end))

    def _load(self, revision, ranges):
        if revision == self.current['revision']:
            saved = None if self.current['draft'] else self.current
        else:
            saved = self.db.execute(
                'SELECT body FROM memory_revisions WHERE item_id=? AND revision=? AND draft=0 AND deleted=0',
                (self.note_id, revision),
            ).fetchone()
        if saved is None:
            return
        # Keep only the requested excerpts, so a page of facts cannot retain
        # a full Notebook body for each of its source revisions.
        body = saved['body']
        lines = body.splitlines(keepends=True)
        words = body.splitlines()
        now = self.current_lines
        common = min(len(words), len(now))
        prefix = next((i for i, (old, new) in enumerate(zip(words, now)) if old != new), common)
        suffix = next((i for i, (old, new) in enumerate(zip(reversed(words), reversed(now))) if old != new), common)
        for start, end in ranges:
            if end <= len(lines):
                # The last line's separator is outside the source selection.
                excerpt = ''.join(lines[start - 1:end - 1]) + lines[end - 1].splitlines()[0]
                self.excerpts[revision, start, end] = (
                    excerpt[:1024], excerpt not in self.current['body'],
                    start if self._line_unmoved(words, end, prefix, suffix) else None)

    def _line_unmoved(self, words, end, prefix, suffix):
        # Keep a citation only when everything from the top through its last line
        # is unchanged, so it cannot move to the same words under another heading.
        # After a deletion, overlapping unchanged ends mean an equal copy may be gone.
        now = len(self.current_lines)
        return end <= prefix and (now >= len(words) or end <= now - suffix)

    def read(self, row):
        revision = row['note_revision']
        if revision in self.ranges:
            self._load(revision, self.ranges.pop(revision))
        return self.excerpts.get((revision, row['line_start'], row['line_end']), (None, False, None))


class WikiNotes:
    def _command_knowledge_page_notes_open(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, set())
        item_id = page['notes_page_id']
        if item_id is not None:
            return {'page_id': page['id'], 'item_id': item_id}, []
        item_id = NOTES_PREFIX + page['id']
        result, affected = self._write_memory(db, actor, {
            'target': {'item_id': item_id, 'owner_scope': {'kind': 'workspace', 'id': page['workspace_id']}},
            'args': {'title': page['name'], 'body': '', 'attachments': [], 'references': []},
            'operation_id': envelope['operation_id'],
            'expected': {'item_revision': 0},
        }, creating=True)
        db.execute('UPDATE knowledge_pages SET notes_page_id=? WHERE id=?', (item_id, page['id']))
        _, page_affected = self._wiki_page_change(db, page['workspace_id'], page['id'])
        return dict(result, page_id=page['id']), affected + page_affected

    def _wiki_notes_revision(self, db, page):
        return db.execute(
            'SELECT i.id,r.revision,r.author_id,r.operation_id,r.body,r.draft,r.deleted,'
            'json_array_length(r.attachments) AS attachment_count FROM memory_items i '
            'JOIN memory_revisions r ON r.item_id=i.id AND r.revision=i.current_revision '
            "WHERE i.id=? AND i.scope_kind='workspace' AND i.scope_id=?",
            (page['notes_page_id'], page['workspace_id']),
        ).fetchone()

    def _readable_wiki_note(self, db, page, actor_kind):
        note = self._wiki_notes_revision(db, page) if page['notes_page_id'] is not None else None
        if note is None or note['deleted'] or (note['draft'] and actor_kind == 'agent'):
            return None
        return note

    def _view_knowledge_page_note_facts(self, db, actor, args):
        page = self._wiki_page(db, actor, args.get('page_id'))
        limit = _page_size(args)
        include_source = args.get('include_source', False)
        if type(include_source) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Choose whether to include the recorded source location')
        answer = {'instance_id': self.instance_id, 'page_id': page['id']}
        if page['state'] != 'current':
            return dict(answer, items=[], next_cursor=None)
        note = self._readable_wiki_note(db, page, self._actor_kind(db, actor))
        if note is None:
            return dict(answer, items=[], next_cursor=None)
        if include_source:
            saved = db.execute('SELECT recorded_ms FROM operations WHERE actor_id=? AND id=?',
                               (note['author_id'], note['operation_id'])).fetchone()
            answer.update(note_revision=note['revision'], note_edited_ms=saved[0] if saved else None)
        rows = db.execute(
            "SELECT f.id AS fact_id,f.subject," + NOTE_PASSAGE_FIELDS + NOTE_SOURCES +
            " WHERE " + NOTE_SCOPE + " AND f.state='current' AND note.revision IS NOT NULL"
            " AND note.line_start IS NOT NULL AND note.line_end IS NOT NULL"
            " AND note.fact_id>:cursor ORDER BY note.fact_id LIMIT :limit",
            dict(note=note['id'], workspace=page['workspace_id'], cursor=args.get('cursor', ''), limit=limit + 1),
        ).fetchall()
        excerpts = WikiNoteExcerpts(db, note, rows[:limit])

        def project(row):
            excerpt, earlier, line = excerpts.read(row)
            item = dict(fact_id=row['fact_id'], subject=row['subject'], excerpt=excerpt or '', earlier=earlier)
            if include_source and excerpt is not None:
                item['source'] = dict(kind='page', ref=note['id'], revision=row['note_revision'],
                                      line_start=row['line_start'], line_end=row['line_end'],
                                      now=dict(revision=note['revision'], line_start=line) if line else None)
            return item

        return _bounded_page(answer, rows, limit, project, 'fact_id')

    def _command_knowledge_page_notes_pause(self, db, actor, envelope):
        page = self._wiki_edit_page(db, actor, envelope, set())
        note = self._wiki_notes_revision(db, page)
        if note is None:
            raise Refusal('PAGE_STATE', 'Open the Wiki page’s Notebook first')
        _revision(envelope['expected'], 'item_revision', note['revision'])
        result = {'item_id': note['id'], 'revision': note['revision'], 'message_ids': []}
        if (note['draft'] or note['deleted'] or note['author_id'] != actor
                or self._actor_kind(db, actor) != 'human' or not note['body'].strip()):
            return result, []
        topic = self._topic(db, actor, page['topic_id'])
        if topic['archived']:
            return result, []
        recipients = [row['id'] for row in db.execute(
            'SELECT a.id FROM knowledge_reading_modes r '
            'JOIN topic_participants p ON p.topic_id=r.topic_id AND p.actor_id=r.keeper_id AND p.active=1 '
            + AVAILABLE_RECIPIENTS.format(recipient='r.keeper_id', kinds="'agent'")
            + " AND r.topic_id=:topic AND r.mode='live' ORDER BY a.id LIMIT :limit",
            dict(workspace=page['workspace_id'], topic=topic['id'], limit=LIMITS['topic_participants']),
        )]
        affected = []
        if recipients:
            key = _notes_pause_key(note['id'], note['revision'])
            messages, affected = self._wiki_notes_notice(
                db, actor, topic, page['id'], key, 'Writing paused on a Wiki Notes page.', recipients, [],
            )
            result['message_ids'].extend(messages)
        if '@' not in note['body']:
            return result, affected

        # An optional mention batch must not roll back the keeper's Tell.
        db.execute('SAVEPOINT wiki_notes_mentions')
        try:
            messages, changes = self._publish_wiki_notes_mentions(db, actor, topic, page, note)
        except Refusal as error:
            if error.code != 'TOO_MANY_RECIPIENTS':
                raise
            db.execute('ROLLBACK TO wiki_notes_mentions')
            result['mentions_limited'] = True
        else:
            result['message_ids'].extend(messages)
            affected.extend(changes)
        finally:
            db.execute('RELEASE wiki_notes_mentions')
        return result, affected

    def _tell_keeper_of_description(self, db, actor, wiki, topic, page_id, notes_id, revision):
        if topic['archived'] or self._actor_kind(db, actor) != 'human':
            return [], []
        keeper = self._wiki_message_keeper(db, wiki)
        if keeper is None or keeper['id'] == actor:
            return [], []
        db.execute('SAVEPOINT wiki_page_description')
        try:
            return self._wiki_notes_notice(
                db, actor, topic, page_id, _notes_pause_key(notes_id, revision),
                'Made this page from a description. Please offer facts from its Notes.',
                [keeper['id']], [], wiki_id=wiki['id'],
            )
        except Refusal as error:
            if error.code not in ('REPLY_PATH_UNAVAILABLE', 'INVALID_RECIPIENT'):
                raise
            db.execute('ROLLBACK TO wiki_page_description')
            return [], []
        finally:
            db.execute('RELEASE wiki_page_description')

    def _wiki_notes_notice(self, db, actor, topic, page_id, key, body, recipients, quotes, *, wiki_id=None):
        identity = 'm-' + hashlib.sha256(key.encode('utf-8')).hexdigest()[:32]
        if db.execute('SELECT 1 FROM messages WHERE id=?', (identity,)).fetchone():
            return [], []
        snapshot = self._writing(dict(body=body, addressees=recipients, intent='tell', quotes=quotes))
        message, affected = self._publish(db, actor, key, topic['id'], snapshot, record_only=True, message_id=identity)
        subjects = [{'kind': 'page', 'ref': page_id}]
        if wiki_id is not None:
            subjects.append({'kind': 'wiki', 'ref': wiki_id})
        self._record_subjects(db, actor, topic, message['message_id'], subjects)
        return [message['message_id']], affected

    def _publish_wiki_notes_mentions(self, db, actor, topic, page, note):
        source = {'kind': 'memory', 'id': note['id'], 'revision': note['revision']}
        messages, affected = [], []
        for recipient, paragraph in self._wiki_notes_mentions(db, actor, page, note['body']):
            digest = hashlib.sha256(_json([note['id'], recipient, paragraph]).encode('utf-8')).hexdigest()
            quotes = [{'source': source, 'excerpt': paragraph}]
            sent, changed = self._wiki_notes_notice(
                db, actor, topic, page['id'], MENTION_PREFIX + digest, 'A Notebook paragraph mentions you.',
                [recipient], quotes,
            )
            messages.extend(sent)
            affected.extend(changed)
        return messages, affected

    def _wiki_notes_mentions(self, db, actor, page, body):
        candidates = {}
        for paragraph in PARAGRAPH_BREAK.split(body):
            for token in {match[1].rstrip('.') for match in MENTION.finditer(paragraph)}:
                candidates.setdefault(token, []).append(paragraph)
        # Keep the optional name lookups within one addressed message’s capacity.
        if len(candidates) > LIMITS['recipients']:
            raise Refusal('TOO_MANY_RECIPIENTS', 'Use fewer distinct mentions in one Notebook pause')
        mentions = {}
        for token, paragraphs in sorted(candidates.items()):
            recipient = resolve(db, token)
            if recipient is None or recipient['id'] == actor:
                continue
            if db.execute(
                'SELECT a.id FROM (SELECT :recipient AS id) candidate '
                + AVAILABLE_RECIPIENTS.format(recipient='candidate.id', kinds="'agent','human'"),
                dict(recipient=recipient['id'], workspace=page['workspace_id']),
            ).fetchone() is None:
                continue
            for paragraph in paragraphs:
                mentions[recipient['id'], paragraph] = None
                if len(mentions) > LIMITS['recipients']:
                    raise Refusal('TOO_MANY_RECIPIENTS', 'Use fewer addressed paragraphs in one Notebook pause')
        return mentions

    def _view_knowledge_page_mentions_in(self, db, actor, args):
        page = self._wiki_page(db, actor, args.get('page_id'))
        limit = _page_size(args)
        cursor = args.get('cursor')
        continuation = ' AND l.item_id<:cursor' if cursor is not None else ''
        params = dict(page=page['id'], actor=actor, cursor=cursor, limit=limit + 1,
                      agent=self._actor_kind(db, actor) == 'agent')
        rows = db.execute(
            'SELECT l.item_id,l.revision,substr(r.title,1,256) AS title,i.scope_kind,i.scope_id '
            'FROM page_links l INDEXED BY page_links_page CROSS JOIN memory_items i ON i.id=l.item_id '
            'CROSS JOIN memory_revisions r ON r.item_id=i.id AND r.revision=l.revision '
            "LEFT JOIN topics t ON i.scope_kind='topic' AND t.id=i.scope_id "
            "JOIN workspaces w ON w.id=CASE WHEN i.scope_kind='topic' THEN t.workspace_id ELSE i.scope_id END "
            'WHERE l.page_id=:page AND l.revision=i.current_revision AND r.deleted=0 AND (NOT :agent OR r.draft=0) '
            "AND ((i.scope_kind='topic' AND " + READABLE + ") OR (i.scope_kind='workspace' "
            'AND (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members m '
            'WHERE m.workspace_id=w.id AND m.actor_id=:actor))))'
            + continuation + ' ORDER BY l.item_id DESC LIMIT :limit', params,
        ).fetchall()
        return _bounded_page({'instance_id': self.instance_id, 'page_id': page['id']}, rows, limit,
                             lambda row: {'item_id': row['item_id'], 'title': row['title'],
                                          'owner_scope': {'kind': row['scope_kind'], 'id': row['scope_id']},
                                          'source': {'kind': 'memory', 'id': row['item_id'],
                                                     'revision': row['revision']}},
                             'item_id')

    def _view_knowledge_page_note_mentions(self, db, actor, args):
        page = self._wiki_page(db, actor, args.get('page_id'))
        note = self._wiki_notes_revision(db, page)
        answer = {'instance_id': self.instance_id, 'page_id': page['id']}
        limit = _page_size(args)
        if note is None or note['deleted'] or (note['draft'] and self._actor_kind(db, actor) == 'agent'):
            return dict(answer, items=[], next_cursor=None)
        answer['note_revision'] = note['revision']
        cursor = args.get('cursor')
        reading = message_edit.reading.get()
        params = dict(page=page['id'], workspace=page['workspace_id'], topic=page['topic_id'],
                      actor=actor, prefix=MENTION_PREFIX + '%', cursor=cursor, latest=note['body'], item=note['id'],
                      limit=limit + 1, held_after=reading.now - LIMITS['edit_hold_ms']
                      if reading is not None and reading.agent else None)
        continuation = ' AND s.message_id<:cursor' if cursor is not None else ''
        rows = db.execute(
            "SELECT m.id AS message_id,m.sent_ms,a.id AS recipient,a.kind AS recipient_kind, "
            "json_extract(m.quotes,'$[0].source') AS source,substr(json_extract(m.quotes,'$[0].excerpt'),1,1024) AS excerpt, "
            "instr(:latest,json_extract(m.quotes,'$[0].excerpt')) AS paragraph_position, "
            "length(json_extract(m.quotes,'$[0].excerpt')) AS paragraph_length "
            "FROM message_data_subjects s INDEXED BY message_data_subject_ref "
            "CROSS JOIN messages m ON m.id=s.message_id AND m.topic_id=:topic "
            "JOIN actors a ON a.id=json_extract(m.addressees,'$[0]') "
            "WHERE s.workspace_id=:workspace AND s.kind='page' AND s.ref=:page "
            "AND m.operation_id LIKE :prefix AND json_extract(m.quotes,'$[0].source.id')=:item "
            "AND " + whispers.VISIBLE + " AND " + removal.ACTIVE + " AND " + NOT_HELD
            + continuation + " ORDER BY s.message_id DESC LIMIT :limit",
            params,
        ).fetchall()

        def project(row):
            reply = db.execute(
                'SELECT m.id AS message_id,m.author_id,m.sent_ms,' + message_edit.revision() + ' AS revision,'
                + message_edit.words(chars=1024) + ' AS body '
                'FROM messages m INDEXED BY message_reply_links '
                "JOIN actors a ON a.id=m.author_id AND a.kind='agent' "
                'WHERE m.reply_to=:message AND m.topic_id=:topic AND m.author_id=:recipient '
                'AND ' + whispers.VISIBLE + ' AND ' + removal.ACTIVE + ' AND ' + NOT_HELD
                + ' ORDER BY m.seq DESC LIMIT 1',
                dict(message=row['message_id'], recipient=row['recipient'], topic=page['topic_id'],
                     actor=actor, held_after=params['held_after']),
            ).fetchone()
            item = dict(row)
            start = item.pop('paragraph_position') - 1
            length = item.pop('paragraph_length')
            return dict(item, source=json.loads(row['source']), earlier=start < 0,
                        paragraph={'start': start, 'end': start + length} if start >= 0 else None,
                        answer=dict(reply) if reply else None)

        return _bounded_page(answer, rows, limit, project, 'message_id')
