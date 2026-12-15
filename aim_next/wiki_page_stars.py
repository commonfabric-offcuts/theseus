from __future__ import annotations

from .contract import Refusal, _bounded_page, _json, _page_size, _revision
from .knowledge import RECALL_READABLE


WIKI_PAGE_STAR_UP = [
    """CREATE TABLE wiki_page_star_acts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_id TEXT NOT NULL REFERENCES actors(id),
        topic_id TEXT NOT NULL REFERENCES topics(id),
        wiki_id TEXT NOT NULL REFERENCES knowledge_wikis(id),
        page_id TEXT NOT NULL REFERENCES knowledge_pages(id),
        starred INTEGER NOT NULL CHECK(starred IN (0,1))
    )""",
    "CREATE INDEX wiki_page_star_latest ON wiki_page_star_acts(actor_id,wiki_id,page_id,id DESC)",
    "CREATE INDEX wiki_page_star_topic ON wiki_page_star_acts(actor_id,topic_id,id DESC) WHERE starred=1",
    "CREATE TRIGGER wiki_page_star_update BEFORE UPDATE ON wiki_page_star_acts "
    "BEGIN SELECT RAISE(ABORT, 'immutable Wiki page star'); END",
    "CREATE TRIGGER wiki_page_star_delete BEFORE DELETE ON wiki_page_star_acts "
    "BEGIN SELECT RAISE(ABORT, 'immutable Wiki page star'); END",
]
WIKI_PAGE_STAR_DOWN = ("DROP TABLE wiki_page_star_acts",)
WIKI_PAGE_STAR_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM wiki_page_star_acts)"

LATEST_WIKI_PAGE_STAR = """
    SELECT id,starred FROM wiki_page_star_acts
    WHERE actor_id=? AND wiki_id=? AND page_id=? ORDER BY id DESC LIMIT 1
"""

TOPIC_WIKI_PAGE_STARS = """
    SELECT a.id AS star,wiki.id AS wiki_id,wiki.name AS wiki_name,
           page.id AS page_id,page.name AS page_name,wiki.topic_id
    FROM wiki_page_star_acts a INDEXED BY wiki_page_star_topic
    CROSS JOIN knowledge_wikis wiki ON wiki.id=a.wiki_id
    CROSS JOIN workspaces wiki_outcome ON wiki_outcome.id=wiki.workspace_id
    CROSS JOIN knowledge_wiki_pages member ON member.wiki_id=a.wiki_id AND member.page_id=a.page_id
    CROSS JOIN knowledge_pages page ON page.id=member.page_id
    CROSS JOIN workspaces w ON w.id=page.workspace_id
    WHERE a.actor_id=:actor AND a.topic_id=:topic AND a.starred=1 AND a.id<:cursor
      AND wiki.topic_id=:topic AND wiki.state='current'
      AND """ + RECALL_READABLE.replace('w.', 'wiki_outcome.') + """
      AND page.state='current' AND """ + RECALL_READABLE + """
      AND a.id=(SELECT latest.id FROM wiki_page_star_acts latest
                WHERE latest.actor_id=a.actor_id AND latest.wiki_id=a.wiki_id AND latest.page_id=a.page_id
                ORDER BY latest.id DESC LIMIT 1)
    ORDER BY a.id DESC LIMIT :limit
"""

# Changes are private, but a prior cursor can still cover a star after the
# reader loses access to one of the two outcomes of a linked page.
WIKI_STAR_CHANGE_READABLE = """
    CASE WHEN c.resource_kind='wiki_page_star' THEN EXISTS (
        SELECT 1 FROM knowledge_wikis wiki
        CROSS JOIN workspaces wiki_outcome ON wiki_outcome.id=wiki.workspace_id
        CROSS JOIN knowledge_wiki_pages member ON member.wiki_id=wiki.id
        CROSS JOIN knowledge_pages page ON page.id=member.page_id
        CROSS JOIN workspaces w ON w.id=page.workspace_id
        WHERE wiki.id=json_extract(c.resource_id,'$[0]') AND wiki.state='current'
          AND member.page_id=json_extract(c.resource_id,'$[1]') AND page.state='current'
          AND """ + RECALL_READABLE.replace('w.', 'wiki_outcome.') + """
          AND """ + RECALL_READABLE + """
    ) ELSE 1 END
"""


class WikiPageStars:
    def _wiki_page_star(self, db, actor, wiki_id, page_id):
        row = db.execute(LATEST_WIKI_PAGE_STAR, (actor, wiki_id, page_id)).fetchone()
        return {'starred': bool(row and row['starred']), 'star_revision': row['id'] if row else 0}

    def _command_knowledge_page_star(self, db, actor, envelope):
        target, args = envelope['target'], envelope['args']
        if set(target) != {'wiki_id', 'page_id'} or set(args) != {'starred'} or type(args['starred']) is not bool:
            raise Refusal('INVALID_ARGUMENT', 'Name the Wiki page and whether it is starred')
        wiki = self._wiki(db, actor, target['wiki_id'])
        page = self._wiki_member_page(db, actor, wiki, target['page_id'])
        ids = wiki['id'], page['id']
        state = self._wiki_page_star(db, actor, *ids)
        _revision(envelope['expected'], 'star_revision', state['star_revision'])
        starred = args['starred']
        revision = db.execute(
            'INSERT INTO wiki_page_star_acts(actor_id,topic_id,wiki_id,page_id,starred) VALUES (?,?,?,?,?)',
            (actor, wiki['topic_id'], *ids, int(starred)),
        ).lastrowid
        key = _json(ids)
        self._change(db, 'actor', actor, 'wiki_page_star', key, revision)
        return {'wiki_id': ids[0], 'page_id': ids[1], 'starred': starred, 'star_revision': revision}, [
            {'kind': 'wiki_page_star', 'id': key, 'version': revision}]

    def _view_wiki_page_stars(self, db, actor, args):
        topic = self._wiki_topic(db, actor, args.get('topic_id'))
        return self._wiki_star_page(db, actor, topic['id'], args)

    def _wiki_star_page(self, db, actor, topic_id, args):
        limit = _page_size(args)
        rows = db.execute(TOPIC_WIKI_PAGE_STARS, {
            'actor': actor, 'topic': topic_id,
            'cursor': args.get('cursor', 9223372036854775807), 'limit': limit + 1,
        }).fetchall()
        return _bounded_page({'instance_id': self.instance_id, 'topic_id': topic_id}, rows, limit, dict, 'star')
