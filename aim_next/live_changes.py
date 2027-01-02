from __future__ import annotations

"""One bounded changes window for the feed. Only for_reader() may name topics on the wire."""

from collections import defaultdict

from .contract import READABLE, _json


_TOPIC = {'topic', 'memory', 'topic_pulse_cadence', 'tool_link'}
_WORKSPACE = {'workspace', 'memory', 'folder', 'checks', 'current_rule', 'knowledge', 'knowledge_page',
              'knowledge_wiki', 'workspace_link', 'pipeline', 'piece_clock', 'agent_invitation',
              'hosted_seat', 'outcome_pulse_cadence', 'tool_link', 'tool_run', 'tool_use'}
_OWN_TOPIC = {'waiting', 'participation', 'participation_added', 'topic_links', 'dossier_move', 'moved_marks',
              'whisper', 'acts', 'dossier_draft', 'outside_revoked', 'file_carriers', 'file_tags',
              'image_star', 'memory_tags', 'source_cover'}
_OWN_MESSAGE = {'edit', 'edit_session', 'reaction', 'mark', 'question', 'removal', 'withdrawal', 'yours',
                'message_design', 'source_cover_read', 'answered_in', 'action_notice'}
_WRITING = {'draft': 'drafts', 'submission': 'submissions', 'opening': 'openings'}
_READER = {'topic_pins', 'outcome_order', 'topic_order', 'steady_dossier_order', 'unfollowed_outcomes',
           'workspace', 'color', 'outcome_color', 'rail_dimming', 'dossier_settings', 'prose', 'agent_roles',
           'agent_prompt', 'agent_execution', 'retirement', 'hosted_seat', 'assessment', 'imessage_chat',
           'memory', 'memory_read', 'memory_star', 'link_tags', 'linked_knowledge', 'knowledge_dispute',
           'for_you_release', 'for_you_wiki_deadline', 'note', 'media'}
_QUIET = {'draft', 'opening', 'submission', 'memory_read', 'edit_session', 'image_star', 'memory_star'}


class LiveChanges:
    """A log position is not a commit number. Only adjacent saves can be scoped."""

    def __init__(self, db, after, previous=None, seq=None, *, content_unchanged=False):
        self.after, self.previous, self.seq = after, previous, seq
        self.through = db.execute("SELECT coalesce(max(seq),0) FROM changes").fetchone()[0]
        self.complete = after is not None and 0 <= self.through - after <= 128
        self.known = (self.complete and previous is not None and seq == previous + 1
                      and (self.through != after or content_unchanged))
        self.directory = self.recount = False
        self.touched, self.attention = set(), set()
        self.topics, self.workspaces, self.outcomes, self.knowledge = set(), set(), set(), set()
        self.private, self.whispers = defaultdict(set), defaultdict(set)
        self.readers = set()
        self.edits = set()
        self.messages = {}
        if not self.complete or after == self.through:
            return
        # Classify once in the feed transaction, even when many sessions wake.
        # Keep attention invalidation independent of whether the hint is usable.
        for scope, owner, kind, key in db.execute(
                "SELECT scope_kind,scope_id,resource_kind,resource_id FROM changes WHERE seq>? ORDER BY seq",
                (after,)):
            if scope == 'actor' and kind not in _QUIET:
                self.attention.add(owner)
            if scope == 'directory' or scope == 'workspace' and kind == 'workspace':
                self.recount = True
            if scope == 'topic' and kind == 'topic':
                self.touched.add(owner)
            if self.known:
                self._place(db, scope, owner, kind, key)

    def _place(self, db, scope, owner, kind, key):
        if scope == 'topic' and kind in _TOPIC:
            self.topics.add(owner)
        elif scope == 'workspace' and kind == 'topic':
            # _touch_topic mirrors the same change for outcome subscribers.
            self.topics.add(key)
        elif scope == 'topic_knowledge' and kind in ('topic_knowledge', 'topic_knowledge_uses'):
            self.knowledge.add(owner)
        elif scope == 'workspace' and kind in _WORKSPACE:
            self.workspaces.add(owner)
        elif scope == 'outcome' and kind == 'workspace':
            self.outcomes.add(owner)
        elif scope == 'directory' and kind == 'actors':
            self.directory = True
        elif scope == 'actor' and kind in _OWN_TOPIC:
            self.private[owner].add(key)
            if kind == 'whisper':
                self.whispers[key].add(owner)
        elif scope == 'actor' and kind in _READER:
            self.readers.add(owner)
        elif scope == 'actor' and kind in _WRITING:
            row = db.execute("SELECT topic_id FROM " + _WRITING[kind] + " WHERE actor_id=? AND id=?",
                             (owner, key)).fetchone()
            if row:
                self.private[owner].add(row[0])
            else:
                self.known = False
        elif scope == 'actor' and (kind in _OWN_MESSAGE or kind == 'delivery'):
            if kind == 'delivery':
                row = db.execute("SELECT topic_id FROM deliveries WHERE id=? AND recipient_id=?",
                                 (key, owner)).fetchone()
            else:
                # Edits and reactions can produce a row for every reader of the
                # same message. A private retraction also touches the shared topic.
                if key not in self.messages:
                    self.messages[key] = db.execute(
                        "SELECT topic_id,author_id,private_to FROM messages WHERE id=?", (key,)).fetchone()
                row = self.messages[key]
                if row and row[2] is not None:
                    if owner not in (row[1], row[2]):
                        self.known = False
                        return
                    self.whispers[row[0]].update((row[1], row[2]))
            if row and row[0]:
                self.private[owner].add(row[0])
                if kind == 'edit':
                    self.edits.add((owner, row[0] + '/' + key))
            else:
                self.known = False
        elif scope == 'actor' and kind == 'edit_placement':
            # Only the preceding edit proves this composite key. IDs can contain '/'.
            self.known = (owner, key) in self.edits
        else:
            self.known = False

    def for_reader(self, db, actor):
        """Use only in the authorized transaction at self.seq, never a later read."""
        if not self.known:
            return None
        own = self.private.get(actor, set())
        candidates = self.topics | own
        # A person's whisper can ALSO advance the shared topic version. The
        # log cannot separate a coincident public change from that touch.
        if any(actor not in pair and (topic in candidates or topic in self.knowledge)
               for topic, pair in self.whispers.items()):
            return None
        allowed = set()
        if candidates:
            allowed.update(row[0] for row in db.execute(
                "SELECT t.id FROM topics t JOIN workspaces w ON w.id=t.workspace_id "
                "WHERE t.id IN (SELECT value FROM json_each(:ids)) AND " + READABLE,
                dict(ids=_json(sorted(candidates)), actor=actor)))
        # Topic participants alone cannot see an outcome's notebook or team.
        member = ("(w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members m "
                  "WHERE m.workspace_id=w.id AND m.actor_id=:actor))")
        if self.knowledge:
            allowed.update(row[0] for row in db.execute(
                "SELECT t.id FROM topics t JOIN workspaces w ON w.id=t.workspace_id "
                "WHERE t.id IN (SELECT value FROM json_each(:ids)) AND " + member,
                dict(ids=_json(sorted(self.knowledge)), actor=actor)))
        outcome = bool(self.workspaces) and db.execute(
            "SELECT 1 FROM workspaces w WHERE w.id IN (SELECT value FROM json_each(:ids)) AND " + member + " LIMIT 1",
            dict(ids=_json(sorted(self.workspaces)), actor=actor)).fetchone() is not None
        # Like Changes._change_access, include the outcome record for guests
        # in a readable topic. Its workspace-only collections stay private.
        if not outcome and self.outcomes:
            outcome = db.execute(
                "SELECT 1 FROM topics t JOIN workspaces w ON w.id=t.workspace_id "
                "WHERE t.workspace_id IN (SELECT value FROM json_each(:ids)) AND " + READABLE + " LIMIT 1",
                dict(ids=_json(sorted(self.outcomes)), actor=actor)).fetchone() is not None
        return {'from': self.previous, 'topic_ids': sorted(allowed), 'outcome': outcome,
                'directory': self.directory, 'reader': actor in self.readers or not own <= allowed}
