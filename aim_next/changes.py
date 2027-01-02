from __future__ import annotations

from .contract import LIMITS, Refusal, _identifier, _json, _page_size
from .knowledge import DISPUTE_KEY, DISPUTE_KEY_ACCESS, LINKED_CHANGE_READABLE


_CHANGE_PAGE = (
    "SELECT c.seq,c.resource_kind,{key} AS resource_id,c.version FROM changes c "
    "WHERE c.scope_kind=:scope_kind AND c.scope_id=:scope_id AND c.seq>:after AND c.seq<=:upper "
    "ORDER BY c.seq LIMIT :limit"
)
_SCOPE_CHANGE_PAGE = _CHANGE_PAGE.format(key="c.resource_id")
_ACTOR_CHANGE_PAGE = _CHANGE_PAGE.format(
    key=f"CASE WHEN ({DISPUTE_KEY_ACCESS}) AND ({LINKED_CHANGE_READABLE}) THEN "
        f"CASE WHEN c.resource_kind='linked_knowledge' THEN json_extract(c.resource_id,'$[1]') "
        f"ELSE {DISPUTE_KEY} END END")



_CURSOR_FIELDS = {"v", "kind", "instance_id", "authority_id", "authority_epoch",
                  "actor_id", "scope", "after_seq"}


def latest_workspace_resource_change(db, workspace_id, kind, resource_id):
    return db.execute(
        "SELECT seq,version FROM changes INDEXED BY source_cover_changes "
        "WHERE scope_kind='workspace' AND scope_id=? AND resource_kind=? AND resource_id=? "
        "ORDER BY seq DESC LIMIT 1", (workspace_id, kind, resource_id),
    ).fetchone()


def _scope(value):
    if (not isinstance(value, dict) or set(value) != {"kind", "id"}
            or value["kind"] not in ("actor", "topic", "workspace")):
        raise Refusal("INVALID_ARGUMENT", "One exact actor, topic or workspace scope is required")
    _identifier(value["id"], "scope id")
    return dict(value)


def _position(value):
    if type(value) is not int or not 0 <= value <= 9223372036854775807:
        raise Refusal("INVALID_ARGUMENT", "Invalid change position")
    return value


def _cursor(value):
    if not isinstance(value, dict):
        raise Refusal("INVALID_ARGUMENT", "Invalid changes cursor")
    kind = value.get("kind")
    fields = _CURSOR_FIELDS | ({"through_seq", "covered_versions"} if kind == "continuation" else set())
    if (set(value) != fields or kind not in ("checkpoint", "continuation")
            or type(value["v"]) is not int or value["v"] != 1):
        raise Refusal("INVALID_ARGUMENT", "Invalid changes cursor fields")
    for key in ("instance_id", "authority_id", "authority_epoch", "actor_id"):
        _identifier(value[key], key)
    scope = _scope(value["scope"])
    _position(value["after_seq"])
    if kind == "continuation":
        if _position(value["through_seq"]) < value["after_seq"]:
            raise Refusal("INVALID_ARGUMENT", "Invalid changes window")
        versions = value["covered_versions"]
        keys = set() if scope["kind"] == "actor" else {scope["kind"], "notebook"}
        if not isinstance(versions, dict) or set(versions) != keys:
            raise Refusal("INVALID_ARGUMENT", "Invalid changes window versions")
        for version in versions.values():
            _position(version)
    return value


class Changes:
    def _change_access(self, db, actor, scope, *, topic_knowledge=False):
        """The scope's versions, and the scopes its keys are read from: a topic's own,
        and its outcome's record keys (Store._outcome_change)."""
        if scope["kind"] == "actor":
            if scope["id"] != actor:
                raise Refusal("FORBIDDEN", "Only your own private changes are readable")
            return {}, [scope, {"kind": "directory", "id": self.instance_id}]
        if scope["kind"] == "topic":
            record = self._topic(db, actor, scope["id"])
            sources = [scope, {"kind": "outcome", "id": record["workspace_id"]}]
            if topic_knowledge and (record["owner_id"] == actor or db.execute(
                    "SELECT 1 FROM workspace_members WHERE workspace_id=? AND actor_id=?",
                    (record["workspace_id"], actor)).fetchone()):
                sources.append({"kind": "topic_knowledge", "id": scope["id"]})
            return {"topic": record["version"]}, sources
        record = self._workspace(db, actor, scope["id"])
        return {"workspace": record["version"]}, [scope]

    def _view_changes(self, db, actor, args):
        if "windows" in args:
            return self._page_change_windows(db, actor, args)
        if set(args) - {"scope", "cursor", "limit", "topic_knowledge", "pin_topic"}:
            raise Refusal("INVALID_ARGUMENT", "Use one exact scope or a bounded set of windows")
        scope, limit = _scope(args.get("scope")), _page_size(args)
        pin_topic = None
        if "pin_topic" in args:
            if scope["kind"] != "actor":
                raise Refusal("INVALID_ARGUMENT", "Pin changes belong to the reader")
            pin_topic = _identifier(args["pin_topic"], "pin topic")
        topic_knowledge = args.get("topic_knowledge", False)
        if type(topic_knowledge) is not bool or (topic_knowledge and scope["kind"] != "topic"):
            raise Refusal("INVALID_ARGUMENT", "Knowledge signals need one exact topic scope")
        cursor = _cursor(args["cursor"]) if "cursor" in args else None
        identity = dict(v=1, instance_id=self.instance_id, actor_id=actor, scope=scope,
                        authority_id=self.binding["authority_id"], authority_epoch=self.binding["authority_epoch"])
        if cursor is not None and any(cursor[key] != value for key, value in identity.items()):
            raise Refusal("RESYNC_REQUIRED", "Changes cursor belongs to another actor, scope or authority; explicitly reload this scope")
        # Every continuation rechecks current access. A cursor never grants it.
        versions, sources = self._change_access(db, actor, scope, topic_knowledge=topic_knowledge and cursor is not None)
        # The global right edge is constant work even for an empty scope.
        # AUTOINCREMENT and transaction-local _change writes prevent seq reuse
        # or publication after an already observed committed upper boundary.
        head = db.execute("SELECT coalesce(max(seq),0) FROM changes").fetchone()[0]
        if cursor is not None and max(cursor["after_seq"], cursor.get("through_seq", 0)) > head:
            raise Refusal("RESYNC_REQUIRED", "Changes cursor is ahead of this history; explicitly reload this scope")
        if scope["kind"] != "actor":
            notebook = db.execute("SELECT version FROM memory_notebooks WHERE scope_kind=? AND scope_id=?",
                                  (scope["kind"], scope["id"])).fetchone()
            versions["notebook"] = notebook[0] if notebook else 0
        upper = cursor["through_seq"] if cursor is not None and cursor["kind"] == "continuation" else head
        if cursor is not None and cursor["kind"] == "continuation":
            versions = dict(cursor["covered_versions"])

        def response(items, after=None):
            more = after is not None
            continuation = (dict(identity, kind="continuation", after_seq=after,
                                 through_seq=upper, covered_versions=versions) if more else None)
            return {"instance_id": self.instance_id, "scope": scope, "baseline": cursor is None,
                    "items": list(items), "has_more": more, "continuation": continuation,
                    "checkpoint": None if more else dict(identity, kind="checkpoint", after_seq=upper),
                    "covered_versions": None if more else versions}

        if cursor is None:
            return response([])
        # No retention/pruning exists. Global gaps and a zero/old position are
        # valid; a future pruning feature must persist an explicit history floor.
        # Each source is read in its own index range, so a page still reads at most
        # limit + 1 keys from each. Knowledge's range requires outcome membership.
        # Project denied actor keys as NULL inside the bounded raw page.
        # Advance through them without returning their identities.
        rows = sorted((row for source in sources for row in db.execute(
            _ACTOR_CHANGE_PAGE if source["kind"] == "actor" else _SCOPE_CHANGE_PAGE,
            {"scope_kind": source["kind"], "scope_id": source["id"], "after": cursor["after_seq"],
             "upper": upper, "limit": limit + 1, "actor": actor}).fetchall()), key=lambda row: row["seq"])[:limit + 1]
        items, consumed = [], cursor["after_seq"]
        if pin_topic:
            from .topic_pins import pin_change_page
            rows, hits = pin_change_page(self, db, actor, pin_topic, rows, consumed, upper, limit)
        for index, row in enumerate(rows[:limit]):
            if row["resource_id"] is not None:
                key = dict(row)
                if pin_topic and key["seq"] in hits:
                    key["pin_hit"] = hits[key["seq"]]
                if scope["kind"] == "actor" and key["resource_kind"] == "mark":
                    # The private message key alone cannot tell an open page
                    # about a mark on an older, unloaded message. Reveal its
                    # topic only while this reader can still open it.
                    mark = db.execute("SELECT topic_id FROM message_marks WHERE actor_id=? AND message_id=?",
                                      (actor, key["resource_id"])).fetchone()
                    key["topic_id"] = None
                    if mark:
                        try:
                            self._topic(db, actor, mark[0])
                        except Refusal:
                            pass
                        else:
                            key["topic_id"] = mark[0]
                items.append(key)
                candidate = response(items, row["seq"] if index + 1 < len(rows) else None)
                if len(_json(candidate).encode("utf-8")) > LIMITS["summary_utf8_bytes"]:
                    items.pop()
                    if not items:
                        raise Refusal("VIEW_TOO_LARGE", "A change key cannot fit in the bounded response")
                    return response(items, consumed)
            consumed = row["seq"]
        return response(items, consumed if len(rows) > limit else None)

    def _delivery_topics(self, db, actor, items):
        """Only describe this reader's new deliveries with current topic access."""
        from .whispers import VISIBLE
        allowed, roots = {}, set()
        for item in items:
            if item['resource_kind'] != 'delivery' or item['version'] != 1:
                continue
            row = db.execute(
                "SELECT d.topic_id, m.id, a.kind='agent' AND m.reply_to IS NULL AND m.private_to IS NULL "
                "AND NOT EXISTS (SELECT 1 FROM message_data_subjects s WHERE s.message_id=m.id) "
                "FROM deliveries d JOIN delivery_groups g ON g.id=d.group_id AND g.active=1 "
                "JOIN messages m ON m.id=d.message_id AND m.topic_id=d.topic_id "
                "JOIN actors a ON a.id=m.author_id WHERE d.recipient_id=:actor AND d.id=:delivery "
                f"AND d.state='pending' AND {VISIBLE}",
                dict(actor=actor, delivery=item['resource_id'])).fetchone()
            if not row:
                continue
            topic, message, plain = row
            if topic not in allowed:
                try:
                    self._topic(db, actor, topic)
                except Refusal:
                    allowed[topic] = False
                else:
                    allowed[topic] = True
            if allowed[topic]:
                item['topic_id'] = topic
                if plain:
                    item['plain_agent_post'] = True
                    roots.add((topic, message))
        # A new root may carry an automatic fold, name or cover. Only skip
        # discovery of new stars for this precise act, never the entire topic.
        if roots:
            for item in items:
                if item['resource_kind'] != 'acts':
                    continue
                act = db.execute(
                    "SELECT topic_id,message_id FROM message_acts WHERE id=? AND topic_id=? "
                    "AND owner IN ('',?) AND kind IN ('fold','name','cover') AND revision=1",
                    (item['version'], item['resource_id'], actor)).fetchone()
                if act and tuple(act) in roots:
                    item['new_post_act'] = True

    def _page_change_windows(self, db, actor, args):
        """One snapshot of explicitly named canonical scopes, with changed rail rows.

        Total selected keys stay within one normal page. Each continuation
        remains its scope's exact, independently reauthorized fixed window.
        No records or private keys are returned if any scope refuses.
        """
        windows = args.get('windows')
        if (set(args) - {'windows', 'limit', 'project'} or type(windows) is not list
                or not 1 <= len(windows) <= LIMITS['page_max'] or type(args.get('project', False)) is not bool):
            raise Refusal('INVALID_ARGUMENT', 'Name one bounded set of change windows')
        seen = set()
        for window in windows:
            if type(window) is not dict or set(window) - {'scope', 'cursor', 'topic_knowledge', 'delivery_topics', 'include_wakes', 'pin_topic'}:
                raise Refusal('INVALID_ARGUMENT', 'Use an exact scope and its original cursor')
            scope = _scope(window.get('scope'))
            for option, kind in (('topic_knowledge', 'topic'), ('delivery_topics', 'actor'), ('include_wakes', 'actor')):
                if option in window and (scope['kind'] != kind or type(window[option]) is not bool):
                    raise Refusal('INVALID_ARGUMENT', 'Use a boolean change option on its own scope')
            key = (scope['kind'], scope['id'])
            if key in seen:
                raise Refusal('INVALID_ARGUMENT', 'Name each change scope once')
            seen.add(key)
        limit = min(_page_size(args), max(1, LIMITS['page_max'] // len(windows)))
        pages = []
        wake_page = None
        for window in windows:
            query = dict(window, limit=limit)
            hints = query.pop('delivery_topics', False)
            include_wakes = query.pop('include_wakes', False)
            page = self._view_changes(db, actor, query)
            if include_wakes:
                wake_page = page
            if hints:
                self._delivery_topics(db, actor, page['items'])
            pages.append(page)
        answer = dict(instance_id=self.instance_id, windows=pages, topics=[], counts=[], affected_topics=[], attention_changed=False)
        # A sibling post can be the *first* work waiting for a paused
        # agent. Only the canonical, reader-filtered view can prove this.
        if wake_page is not None and not any(page['has_more'] for page in pages) and any(
                item['resource_kind'] in ('topic', 'delivery', 'waiting', 'whisper', 'agent_execution', 'hosted_seat')
                for page in pages for item in page['items']):
            wake_page['wakes'] = self._view_wakes(db, actor, {})
        if args.get('project'):
            personal = [item for page in pages if page['scope']['kind']=='actor' for item in page['items']]
            answer['attention_changed'] = any(item['resource_kind'] in ('waiting','participation','question','withdrawal') for item in personal)
            deliveries = sorted({item['resource_id'] for item in personal if item['resource_kind']=='delivery'})
            affected = set()
            if deliveries:
                for row in db.execute('SELECT d.topic_id,EXISTS(SELECT 1 FROM delivery_reasons r WHERE r.delivery_id=d.id '
                                      "AND r.reason NOT IN ('subscription','dossier')) AS direct FROM deliveries d WHERE d.recipient_id=? AND d.id IN (%s)"
                                      % ','.join('?'*len(deliveries)), (actor,)+tuple(deliveries)):
                    affected.add(row['topic_id'])
                    answer['attention_changed'] |= bool(row['direct'])
            messages = sorted({item['resource_id'] for item in personal if item['resource_kind'] in ('mark','source_cover_read')})
            if messages:
                affected.update(row[0] for row in db.execute('SELECT topic_id FROM messages WHERE id IN (%s)' % ','.join('?'*len(messages)), tuple(messages)))
            changed = {item['resource_id'] for page in pages if page['scope']['kind']=='workspace'
                       for item in page['items'] if item['resource_kind']=='topic'}
            spaces = {page['scope']['id'] for page in pages if page['scope']['kind']=='workspace'}
            if affected:
                affected = {row['id'] for row in db.execute('SELECT id,workspace_id FROM topics WHERE id IN (%s)' % ','.join('?'*len(affected)), tuple(sorted(affected))) if row['workspace_id'] in spaces}
                changed.update(affected)
                answer['affected_topics'] = sorted(affected)
            if not answer['attention_changed'] and (deliveries or messages):
                totals = self._unread(db, actor)
                answer['attention_counts'] = dict(commit_seq=int(db.execute("SELECT value FROM metadata WHERE key='commit_seq'").fetchone()[0]),
                                                 unread=sum(row[0] for row in totals.values()),
                                                 addressed=sum(row[1] for row in totals.values()))
            if changed:
                from .contract import topic_management_roles
                from .store import _TOPIC_SUMMARY
                # The IDs came only from authorized workspace scopes, but a
                # projection still checks current topic access before reading.
                for ident in changed:
                    self._topic(db, actor, ident)
                rows = db.execute('SELECT t.*,s.message_count,m.seq AS latest_seq FROM topics t ' + _TOPIC_SUMMARY +
                                  'WHERE t.id IN (%s)' % ','.join('?'*len(changed)), tuple(sorted(changed))).fetchall()
                workspaces = sorted({row['workspace_id'] for row in rows})
                builds = set().union(*(self._build_topics(db, ident) for ident in workspaces))
                roles = topic_management_roles(db, actor, workspaces)
                answer['topics'] = self._topic_items(db, actor, rows, builds, roles)
                # Incremental rows replace the list's rows. Keep folder
                # placement and the same bounded title on every refresh.
                by_workspace = {}
                for item in answer['topics']:
                    if item['kind'] != 'conversation':
                        by_workspace.setdefault(item['workspace_id'], []).append(item)
                for workspace, items in by_workspace.items():
                    self._add_topic_placements(db, workspace, items)
                self._limit_topic_titles(answer['topics'])
                answer['counts'] = self._view_workspace_counts(db, actor, {'workspace_ids':workspaces})['items'] if workspaces else []
        if len(_json(answer).encode('utf-8')) > LIMITS['summary_utf8_bytes']:
            raise Refusal('VIEW_TOO_LARGE', 'These change windows and rows exceed the bounded page; retain their cursors')
        return answer
