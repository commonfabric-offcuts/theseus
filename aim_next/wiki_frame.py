from __future__ import annotations

from .contract import LIMITS, READABLE, Refusal, _bounded_page, _identifier, _json, _page_size
from .data_subjects import contents_unread, sections_unread, wiki_unread
from .knowledge_pages import PAGE_COLUMNS
from .knowledge import RECALL_READABLE, _knowledge_text
from .wiki_page_stars import WikiPageStars
from .wiki_proposals import PLACED_PROPOSALS


MEMBERSHIP = """
FROM knowledge_wiki_pages c
CROSS JOIN knowledge_pages p ON p.id=c.page_id AND p.state='current'
CROSS JOIN workspaces w ON w.id=p.workspace_id
WHERE c.wiki_id=:wiki AND (w.owner_id=:actor OR EXISTS (
    SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=:actor))
"""
WIKI_FACT_COUNTS = """
SELECT wanted.value,count(f.id)
FROM json_each(:wikis) wanted
CROSS JOIN knowledge_wiki_pages member ON member.wiki_id=wanted.value
CROSS JOIN knowledge_pages p ON p.id=member.page_id AND p.state='current'
CROSS JOIN workspaces w ON w.id=p.workspace_id
CROSS JOIN knowledge_facts f INDEXED BY knowledge_page_facts
  ON f.about=p.id AND f.state='current' AND f.workspace_id=p.workspace_id
WHERE """ + RECALL_READABLE + " GROUP BY wanted.value"
OUTCOME_WIKIS = f"""
FROM topics t INDEXED BY workspace_topics
CROSS JOIN knowledge_wikis wiki INDEXED BY knowledge_wiki_topic
  ON wiki.topic_id=t.id AND wiki.workspace_id=t.workspace_id AND wiki.state='current'
CROSS JOIN workspaces w ON w.id=t.workspace_id
WHERE t.workspace_id=:workspace AND {READABLE}
"""
PAGE_COLUMNS_WITH_POSITION = ','.join('p.' + name for name in PAGE_COLUMNS.split(',')) + ',c.position'
# The reader needs access to both the containing Wiki and the page's origin.
PAGE_LINK_WIKIS = """
SELECT wiki.id, wiki.topic_id, page.name AS page_name, page.state AS page_state
FROM knowledge_wiki_pages member
CROSS JOIN knowledge_wikis wiki ON wiki.id=member.wiki_id
CROSS JOIN topics t ON t.id=wiki.topic_id AND t.workspace_id=wiki.workspace_id
CROSS JOIN workspaces w ON w.id=t.workspace_id
CROSS JOIN knowledge_pages page ON page.id=member.page_id
CROSS JOIN workspaces origin ON origin.id=page.workspace_id
WHERE member.page_id=:page AND wiki.state='current' AND
""" + RECALL_READABLE + " AND " + RECALL_READABLE.replace("w.", "origin.")
PROPOSAL_ROWS = """
FROM knowledge_facts f INDEXED BY knowledge_workspace_recent
CROSS JOIN knowledge_links link ON link.fact_id=f.id
WHERE f.workspace_id=:workspace
  AND link.target_kind='wiki' AND link.target_id=:wiki AND link.rel='proposed_for'
  AND (f.about IS NULL OR EXISTS (
    SELECT 1 FROM knowledge_pages p JOIN workspaces w ON w.id=p.workspace_id
    WHERE p.id=f.about AND """ + RECALL_READABLE + """ ))
"""
PROPOSED = "SELECT count(*) " + PROPOSAL_ROWS + "AND f.state='proposed'"
SET_ASIDE = "SELECT EXISTS (SELECT 1 " + PROPOSAL_ROWS + "AND f.state='set_aside')"
GATHERED_VIEWS = 4
# The indexed placement history preserves earlier use after a fact moves to another page.
# The page line keeps its section addressable even when there is no other fact to read.
_SECTION_QUERY = """
WITH visible AS (
    SELECT coalesce(f.section,'About') AS name,min(coalesce((
        SELECT min(h.at_ms) FROM knowledge_history h
        WHERE h.target_kind='fact' AND h.target_id=f.id AND h.act='placed'
          AND json_extract(h.detail,'$.after.page_id')=f.about
          AND json_extract(h.detail,'$.after.section')=f.section
    ),f.created_ms)) AS first_ms,
        max(f.id IS :description_id) AS has_line,
        max(f.state='current' AND f.id IS NOT :description_id) OR ({disputed}) AS has_facts
    FROM knowledge_facts f
    WHERE f.about=:page AND f.workspace_id=:workspace AND f.state IN ('current','superseded','retired','wrong')
    GROUP BY coalesce(f.section,'About')
    HAVING has_line OR has_facts
),
earlier AS (
    SELECT json_extract(h.detail,'$.after.section') AS name,min(h.at_ms) AS first_ms
    FROM knowledge_history h INDEXED BY knowledge_history_placement_page
    WHERE h.workspace_id=:workspace AND json_extract(h.detail,'$.after.page_id')=:page
      AND h.at_ms<(SELECT max(first_ms) FROM visible)
      AND h.target_kind='fact' AND h.act='placed'
    GROUP BY json_extract(h.detail,'$.after.section')
)
SELECT v.name,min(v.first_ms,coalesce(e.first_ms,v.first_ms)) AS first_ms,
    v.has_line AND NOT v.has_facts AS line_only
FROM visible v LEFT JOIN earlier e ON e.name=v.name
"""
SECTIONS = _SECTION_QUERY.format(disputed="""
    max(f.state='wrong' AND f.date_ms IS NOT NULL AND f.kind<>'question') AND EXISTS (
        SELECT 1 FROM knowledge_page_views timeline
        WHERE timeline.page_id=:page AND timeline.section=coalesce(f.section,'About') AND timeline.kind='timeline'
    )
""")
DISPUTED_SECTIONS = _SECTION_QUERY.format(disputed="max(f.state='wrong')")
PROJECT_STATUS = """
SELECT f.id AS fact_id,coalesce(nullif(f.value,''),f.words) AS words
FROM knowledge_facts f INDEXED BY knowledge_page_facts
WHERE f.about=:page AND f.workspace_id=:workspace AND f.state='current'
  AND f.field='status' AND f.kind<>'question'
ORDER BY f.created_ms DESC,f.id LIMIT 1
"""

WIKI_PAGE_CHANGES = """
WITH outcomes(id) AS (
    SELECT DISTINCT wiki.workspace_id FROM knowledge_wiki_pages member
    JOIN knowledge_wikis wiki ON wiki.id=member.wiki_id AND wiki.state='current'
    WHERE member.page_id=:page
),
readers(id) AS (
    SELECT owner_id FROM workspaces WHERE id=:source
    UNION SELECT actor_id FROM workspace_members WHERE workspace_id=:source
)
INSERT INTO changes(scope_kind,scope_id,resource_kind,resource_id,version)
SELECT 'actor',reader.id,'linked_knowledge',json_array(:source,w.id),1
FROM outcomes JOIN workspaces w ON w.id=outcomes.id
CROSS JOIN readers reader
WHERE
""" + RECALL_READABLE.replace(":actor", "reader.id")


def frame_cursor(name, cursor):
    if name == 'knowledge_wikis':
        _identifier(cursor, 'wiki cursor')
        return
    if (not isinstance(cursor, list) or len(cursor) != 2 or type(cursor[0]) is not int
            or not -(2**63) <= cursor[0] < 2**63):
        raise Refusal('INVALID_ARGUMENT', 'Use the cursor from the preceding Wiki frame response')
    if name == 'knowledge_wiki_sections':
        _knowledge_text(cursor[1], 'Wiki section cursor', required=True)
    else:
        _identifier(cursor[1], 'page cursor')


def _discussion_marks(db, counts):
    commit = db.execute("SELECT value FROM metadata WHERE key='commit_seq'").fetchone()[0]
    return {'unread_counts': counts, 'unread_commit_seq': int(commit)}


def _unread_refs(args, *, sections=False):
    if {'cursor', 'limit', 'disputed', 'proposed', 'overview'} & args.keys():
        raise Refusal('INVALID_ARGUMENT', 'Choose either Wiki discussion references or page options')
    value = args['unread_refs']
    limit = LIMITS['knowledge_subject_refs']
    if not isinstance(value, list) or len(value) > limit:
        raise Refusal('INVALID_ARGUMENT', f'Choose up to {limit} Wiki discussion references')
    if sections:
        return [_knowledge_text(ref, 'Wiki section', required=True) for ref in value]
    return [_identifier(ref, 'Wiki discussion reference') for ref in value]


def _marks_for_refs(counts, refs):
    return {ref: counts[ref] for ref in refs if ref in counts}


def _pack_discussion_marks(page, field, *additional_refs):
    refs = [*(item[field] for item in page['items']), *additional_refs]
    page['unread_counts'] = _marks_for_refs(page['unread_counts'], refs)
    return page


class WikiFrameViews(WikiPageStars):
    def _signal_wiki_page(self, db, page_id, workspace_id):
        # This reuses the linked Knowledge actor key. The changes reader
        # rechecks both outcomes before sending it, just as for linked facts.
        db.execute(WIKI_PAGE_CHANGES, {'page': page_id, 'source': workspace_id})

    def _view_knowledge_wikis(self, db, actor, args):
        topic = self._wiki_topic(db, actor, args.get('topic_id'))
        limit = _page_size(args)
        topic_id = topic['id']
        if 'unread_refs' in args:
            refs = _unread_refs(args)
            unread = wiki_unread(db, actor, topic_id, refs)
            return {'instance_id': self.instance_id, 'topic_id': topic_id,
                    **_discussion_marks(db, _marks_for_refs(unread, refs))}
        cursor = args.get('cursor', '')
        rows = db.execute(
            "SELECT id,name,mode,keeper_id,workspace_id FROM knowledge_wikis "
            "WHERE topic_id=? AND id>? AND state='current' ORDER BY id LIMIT ?",
            (topic_id, cursor, limit + 1),
        ).fetchall()
        ids = [row['id'] for row in rows[:limit]]
        unread = wiki_unread(db, actor, topic_id, ids)
        project = self._wiki_cards(db, actor, ids)
        workspace = topic['workspace_id']
        researcher = self._research_agent(db, workspace) if rows or cursor else None
        keeper_groups = db.execute(
            "SELECT coalesce(keeper_id,CASE WHEN mode='learns' THEN :researcher END) AS keeper, count(*) "
            "FROM knowledge_wikis WHERE topic_id=:topic AND state='current' GROUP BY keeper",
            {'topic': topic_id, 'researcher': researcher},
        ).fetchall()
        keeper_id = keeper_groups[0]['keeper'] if len(keeper_groups) == 1 else None
        shared_keeper = self._available_wiki_keeper(db, keeper_id, workspace)

        return _bounded_page({
            'instance_id': self.instance_id, 'topic_id': topic_id,
            'can_create': self._wiki_may_create(db, topic, actor),
            'wiki_count': sum(row[1] for row in keeper_groups),
            'shared_keeper': dict(shared_keeper) if shared_keeper else None,
            **_discussion_marks(db, unread),
        }, rows, limit, lambda row: dict(project(row), home_page_id=self._research_home(db, row)),
            'id', pack=lambda page: _pack_discussion_marks(page, 'id'))

    def _wiki_cards(self, db, actor, ids):
        counts = dict(db.execute(WIKI_FACT_COUNTS, {'wikis': _json(ids), 'actor': actor})) if ids else {}

        def project(row):
            keeper = self._wiki_message_keeper(db, row)
            return {'id': row['id'], 'name': row['name'], 'purpose': row['mode'],
                    'keeper': dict(keeper) if keeper else None, 'fact_count': counts.get(row['id'], 0)}

        return project

    def _view_outcome_knowledge_wikis(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get('workspace_id'))
        limit = _page_size(args)
        topic_id, wiki_id = args.get('cursor', ('', ''))
        scope = {'workspace': workspace['id'], 'actor': actor}
        rows = db.execute(
            "SELECT wiki.id,wiki.name,wiki.mode,wiki.keeper_id,wiki.workspace_id,t.id AS topic_id "
            + OUTCOME_WIKIS + " AND t.id>=:topic AND (t.id,wiki.id)>(:topic,:wiki) "
            "ORDER BY t.id,wiki.id LIMIT :limit",
            dict(scope, topic=topic_id, wiki=wiki_id, limit=limit + 1),
        ).fetchall()
        answer = {'instance_id': self.instance_id, 'workspace_id': workspace['id']}
        if 'cursor' not in args:
            conversation = db.execute(
                "SELECT t.creator_id,w.id AS workspace_id,w.owner_id,w.coordinator_id FROM topics t "
                "JOIN workspaces w ON w.id=t.workspace_id WHERE t.workspace_id=? AND t.kind='conversation'",
                (workspace['id'],),
            ).fetchone()
            answer.update(
                wiki_count=db.execute("SELECT count(*) " + OUTCOME_WIKIS, scope).fetchone()[0],
                can_create=bool(conversation and self._wiki_may_create(db, conversation, actor)),
            )
        project = self._wiki_cards(db, actor, [row['id'] for row in rows[:limit]])
        return _bounded_page(answer, rows, limit, lambda row: dict(project(row), topic_id=row['topic_id']),
                             lambda item: [item['topic_id'], item['id']])

    def _wiki_frame_page(self, db, actor, wiki_id, page_id):
        wiki = self._wiki(db, actor, wiki_id)
        return self._wiki_member_page(db, actor, wiki, page_id)

    def _wiki_member_page(self, db, actor, wiki, page_id):
        page = self._wiki_page(db, actor, page_id, checked_workspace=wiki['workspace_id'])
        if page['state'] != 'current' or db.execute(
            "SELECT 1 FROM knowledge_wiki_pages WHERE wiki_id=? AND page_id=?",
            (wiki['id'], page['id']),
        ).fetchone() is None:
            raise Refusal('FORBIDDEN', 'No access to this page in the Wiki')
        return page

    def _wiki_page_link_destination(self, db, actor, page_id, location, *, report_retired):
        params = {"page": page_id, "actor": actor}
        if location:
            wiki_id, topic_id = location
            params.update(wiki=wiki_id, topic=topic_id)
            query = PAGE_LINK_WIKIS + " AND member.wiki_id=:wiki AND t.id=:topic"
        else:
            query = PAGE_LINK_WIKIS + " ORDER BY t.id<>page.topic_id, w.id<>page.workspace_id, wiki.id LIMIT 1"
        wiki = db.execute(query, params).fetchone()
        if wiki and wiki["page_state"] == "current":
            return wiki
        if wiki and report_retired and wiki["page_state"] == "retired":
            raise Refusal("PAGE_RETIRED", "This Wiki page was deleted")
        raise Refusal("FORBIDDEN", "No access to this page in a current Wiki")

    def _view_knowledge_page_destination(self, db, actor, args):
        wiki_id = args.get('wiki_id')
        origin = self._wiki_frame_page(db, actor, wiki_id, args.get('from_page_id'))
        workspace = origin['workspace_id']
        page = self._wiki_page(db, actor, args.get('page_id'), checked_workspace=workspace)
        if page['workspace_id'] != workspace or page['state'] != 'current':
            raise Refusal('FORBIDDEN', 'This linked page is unavailable')
        membership = db.execute("""
            SELECT coalesce(max(CASE WHEN m.wiki_id=:wiki THEN m.wiki_id END), min(m.wiki_id))
            FROM knowledge_wiki_pages m
            JOIN knowledge_wikis w ON w.id=m.wiki_id
            WHERE m.page_id=:page AND (w.id=:wiki OR w.workspace_id=:workspace) AND w.state='current'
        """, {'wiki': wiki_id, 'page': page['id'], 'workspace': workspace}).fetchone()[0]
        note = None if membership else self._readable_wiki_note(db, page, self._actor_kind(db, actor))
        if not membership and note is None:
            raise Refusal('FORBIDDEN', 'This linked page is unavailable')
        return {'instance_id': self.instance_id,
                'page': {'id': page['id'], 'wiki_id': membership, 'notes_page_id': note and note['id']}}

    def _view_knowledge_wiki_contents(self, db, actor, args):
        wiki = self._wiki(db, actor, args.get('wiki_id'))
        home_id = self._research_home(db, wiki) if wiki['mode'] == 'learns' else None
        if 'unread_refs' in args:
            refs = _unread_refs(args)
            unread = contents_unread(db, actor, wiki['id'], refs)
            return {'instance_id': self.instance_id, 'wiki': {'id': wiki['id'], 'home_page_id': home_id},
                    **_discussion_marks(db, _marks_for_refs(unread, refs))}
        limit = _page_size(args)
        params = {'wiki': wiki['id'], 'actor': actor, 'limit': limit + 1}
        page_count = db.execute("SELECT count(*) " + MEMBERSHIP, params).fetchone()[0]
        proposal_params = dict(params, workspace=wiki['workspace_id'])
        proposed_count = db.execute(PROPOSED, proposal_params).fetchone()[0]
        has_set_aside = not proposed_count and bool(db.execute(SET_ASIDE, proposal_params).fetchone()[0])
        query = 'SELECT ' + PAGE_COLUMNS_WITH_POSITION + MEMBERSHIP
        if 'cursor' in args:
            position, page = args['cursor']
            params.update(position=position, page=page)
            query += ' AND (c.position,c.page_id) > (:position,:page)'
        rows = db.execute(query + ' ORDER BY c.position,c.page_id LIMIT :limit', params).fetchall()
        reads = [row['id'] for row in rows[:limit]]
        if home_id:
            reads.append(home_id)
        unread = contents_unread(db, actor, wiki['id'], reads)
        info = {key: wiki[key] for key in ('id', 'name', 'topic_id', 'keeper_id', 'workspace_id', 'last_run_ms')}
        topic = self._topic(db, actor, wiki['topic_id'])
        keeper = self._wiki_message_keeper(db, wiki)
        info.update(purpose=wiki['mode'], keeps=wiki['purpose'],
                    keeper=dict(keeper) if keeper else None,
                    keeper_tell=self._wiki_keeper_tell_projection(db, wiki),
                    keeper_name=self._wiki_keeper_name(db, wiki['keeper_id']),
                    home_page_id=home_id)
        return _bounded_page({'instance_id': self.instance_id, 'wiki': info,
                              'topic_revision': topic['version'], 'can_manage': self._wiki_may_create(db, topic, actor),
                              'page_count': page_count, 'proposed_count': proposed_count,
                              'has_set_aside': has_set_aside,
                              'has_suggestions': self._has_open_wiki_suggestions(db, wiki),
                              **_discussion_marks(db, unread)},
                             rows, limit, dict, lambda row: [row['position'], row['id']],
                             pack=lambda page: _pack_discussion_marks(page, 'id', home_id))

    def _view_knowledge_wiki_sections(self, db, actor, args):
        page = self._wiki_frame_page(db, actor, args.get('wiki_id'), args.get('page_id'))
        delete_preview = args.get('delete_preview', False)
        if type(delete_preview) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Delete preview must be true or false')
        if delete_preview:
            count = db.execute(
                "SELECT count(*) FROM knowledge_facts INDEXED BY knowledge_page_facts "
                "WHERE about=? AND workspace_id=? AND state='current' AND kind='fact'",
                (page['id'], page['workspace_id']),
            ).fetchone()[0]
            return {'instance_id': self.instance_id, 'page': {'id': page['id']}, 'fact_count': count}
        if 'unread_refs' in args:
            refs = _unread_refs(args, sections=True)
            unread = sections_unread(db, actor, page, refs)
            return {'instance_id': self.instance_id, 'page': {'id': page['id']},
                    **_discussion_marks(db, _marks_for_refs(unread, refs))}
        limit = _page_size(args)
        disputed = args.get('disputed', False)
        if type(disputed) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Disputed must be true or false')
        params = {'page': page['id'], 'workspace': page['workspace_id'], 'limit': limit + 1}
        overview = args.get('overview', False)
        if type(overview) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Overview must be true or false')
        proposed = args.get('proposed', False)
        if type(proposed) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Proposed must be true or false')
        description = self._page_description(db, page)
        params['description_id'] = description['fact_id'] if description else None
        first_overview = overview and 'cursor' not in args
        sections = DISPUTED_SECTIONS if disputed else SECTIONS
        if proposed:
            params.update(wiki=args['wiki_id'], actor=actor, state='proposed')
            sections = f"""
                WITH recorded AS ({sections}), offers AS (
                    SELECT f.section AS name, min(f.created_ms) AS first_ms {PLACED_PROPOSALS}
                    GROUP BY f.section
                )
                SELECT recorded.name,recorded.first_ms,
                    recorded.line_only AND NOT EXISTS (
                        SELECT 1 FROM offers WHERE offers.name=recorded.name
                    ) AS line_only
                FROM recorded
                UNION ALL
                SELECT name,first_ms,0 AS line_only FROM offers WHERE name NOT IN (SELECT name FROM recorded)
            """
        if overview:
            wiki = self._research_wiki(db, actor, args['wiki_id'])
            if page['id'] != self._research_home(db, wiki):
                raise Refusal('INVALID_ARGUMENT', 'Choose this research wiki’s Home')
            total = ',count(*) OVER () AS total' if first_overview else ''
            sections = f"""
                SELECT sections.name,sections.first_ms,sections.line_only,coalesce(settings.kind,'sentences') AS kind{total}
                FROM ({sections}) sections
                LEFT JOIN knowledge_page_views settings
                    ON settings.page_id=:page AND settings.section=sections.name
                WHERE sections.name NOT IN ('Open questions','Notes')
            """
        else:
            sections = f"""
                SELECT sections.*,coalesce(settings.kind,'sentences') AS kind FROM ({sections}) sections
                LEFT JOIN knowledge_page_views settings ON settings.page_id=:page AND settings.section=sections.name
            """
        first_page = 'cursor' not in args
        # A link can open About before More sections has reached it.
        summary = ',max(line_only) OVER () AS about_line_only' if first_page and not overview and description else ''
        sql = 'SELECT *' + summary + ' FROM (' + sections + ')'
        if 'cursor' in args:
            first, name = args['cursor']
            sql += ' WHERE (first_ms,name) > (:first,:name)'
            params.update(first=first, name=name)
        rows = db.execute(sql + ' ORDER BY first_ms,name LIMIT :limit', params).fetchall()
        about_line_only = bool(rows and summary and rows[0]['about_line_only'])
        fixed_tabs = () if overview else ('Notes', 'About') if about_line_only else ('Notes',)
        unread = sections_unread(
            db, actor, page, [*(row['name'] for row in rows[:limit]), *fixed_tabs],
        ) if rows or 'cursor' in args else {}
        topic_title = db.execute("SELECT title FROM topics WHERE id=?", (page['topic_id'],)).fetchone()
        star = self._wiki_page_star(db, actor, args['wiki_id'], page['id'])
        answer = {'instance_id': self.instance_id, 'page': dict(page, topic_title=topic_title['title'], **star),
                  **_discussion_marks(db, unread)}
        if not overview and first_page:
            note = None
            if page['notes_page_id']:
                note = db.execute(
                    "SELECT r.draft FROM memory_items i JOIN memory_revisions r "
                    "ON r.item_id=i.id AND r.revision=i.current_revision "
                    "WHERE i.id=? AND i.scope_kind='workspace' AND i.scope_id=? AND NOT r.deleted",
                    (page['notes_page_id'], page['workspace_id']),
                ).fetchone()
            can_attach = (not page['notes_page_id'] or note is not None) and self._reader_may_write(
                db, actor, 'workspace', page['workspace_id'], bool(note and note['draft']))
            answer['page'].update(page_revision=self._wiki_page_revision(db, page),
                                  can_attach=can_attach,
                                  can_edit=not self._closed(db, page['workspace_id']),
                                  description=description)
            answer.update(self._page_picture(db, actor, page, args['wiki_id']))
            if about_line_only:
                answer['about_line_only'] = True
            if page['kind'].strip().casefold() == 'project':
                status = db.execute(PROJECT_STATUS, params).fetchone()
                if status:
                    answer['project_status'] = dict(status)

        # The first tab gathers up to four views, and needs their size before it reads them.
        preview_kinds = args.get('preview_kinds', [])
        if (type(preview_kinds) is not list or len(preview_kinds) > GATHERED_VIEWS
                or any(kind not in ('timeline', 'table', 'checklist', 'chart') for kind in preview_kinds)):
            raise Refusal('INVALID_ARGUMENT', 'Choose Wiki view kinds for the first-tab previews')
        gathered = {}
        if preview_kinds and not overview and 'cursor' not in args:
            tabs = [row for row in rows[:limit] if row['name'] != 'Notes'
                    and not (row['name'] == 'About' and answer.get('about_line_only'))]
            if tabs and tabs[0]['kind'] == 'sentences':
                gatherable = [row for row in tabs if row['kind'] in preview_kinds]
                gathered = {
                    row['name']: self._preview_counts(db, actor, page, args['wiki_id'], row['name'])
                    for row in gatherable[:GATHERED_VIEWS]
                }

        def project(row):
            item = dict(row, **gathered.get(row['name'], {}))
            if item.pop('line_only'):
                item['line_only'] = True
            item.pop('about_line_only', None)
            if first_overview:
                del item['total']
            return item

        if first_overview:
            answer.update(total_sections=rows[0]['total'] if rows else 0,
                          has_notes=self._research_home_has_notes(db, actor, page, params))
        return _bounded_page(answer, rows, limit, project, lambda row: [row['first_ms'], row['name']],
                             pack=lambda result: _pack_discussion_marks(result, 'name', *fixed_tabs))

    def _research_home_has_notes(self, db, actor, page, params):
        saved = self._readable_wiki_note(db, page, self._actor_kind(db, actor)) if page['notes_page_id'] else None
        if saved and (saved['body'].strip() or saved['attachment_count']):
            return True
        return db.execute(
            "SELECT 1 FROM knowledge_facts WHERE about=:page AND workspace_id=:workspace "
            "AND section='Notes' AND state='current' LIMIT 1", params,
        ).fetchone() is not None
