from __future__ import annotations

from contextvars import ContextVar

from .contract import Refusal


command_actor = ContextVar("wiki_recording_command_actor", default=None)

MEMBERSHIP = """
    SELECT 1 FROM knowledge_wiki_pages member INDEXED BY knowledge_wiki_pages_page
    CROSS JOIN knowledge_wikis wiki ON wiki.id=member.wiki_id
    WHERE member.page_id IN ({pages}) AND wiki.state='current' AND wiki.approve_first=1
    LIMIT 1
"""
ANSWER_PAGES = """
    SELECT q.about FROM knowledge_links link
    CROSS JOIN knowledge_facts q ON q.id=link.target_id
    WHERE link.fact_id=? AND link.rel='answers' AND link.target_kind='fact'
      AND q.kind='question' AND q.state IN ('current','superseded')
"""


def _actor_kind(db, actor):
    identity = command_actor.get()
    if identity is not None and identity[0] is db and identity[1] == actor:
        return identity[2]
    row = db.execute("SELECT kind FROM actors WHERE id=?", (actor,)).fetchone()
    return row["kind"] if row is not None else None


def _refuse(removing):
    if removing:
        next_step = "Ask the person to make this change."
    else:
        next_step = "Offer it with `know propose WIKI TOPIC …`."
    raise Refusal("FORBIDDEN", "This wiki asks before recording. " + next_step)


def require_wiki_recording(db, actor, wiki):
    if wiki["approve_first"] and _actor_kind(db, actor) == "agent":
        _refuse(False)


def require_page_recording(db, actor, *pages, answer=None, removing=False):
    if _actor_kind(db, actor) != "agent":
        return
    pages = tuple(dict.fromkeys(page for page in pages if page is not None))
    if not pages and answer is None:
        return
    if answer is None:
        selection = ",".join("?" for _ in pages)
    else:
        explicit = " UNION ALL ".join("SELECT ?" for _ in pages)
        selection = explicit + " UNION ALL " + ANSWER_PAGES if explicit else ANSWER_PAGES
        pages += (answer,)
    if db.execute(MEMBERSHIP.format(pages=selection), pages).fetchone():
        _refuse(removing)


def require_person_to_disable(db, actor):
    if _actor_kind(db, actor) != "human":
        raise Refusal("FORBIDDEN", "Only a person can turn off Ask before recording.")
