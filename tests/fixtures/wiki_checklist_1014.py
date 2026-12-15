from __future__ import annotations

import sqlite3


def setup(command, path, keeper):
    def commit(kind, step, args, target, expected=None, **options):
        receipt = command(kind, 'checklist-' + step, args, target, expected, **options)
        assert receipt['status'] == 'committed', receipt
        return receipt['result']

    topic = {'topic_id': 't1'}
    wiki = commit('wiki.create', 'wiki', {'name': 'Project log', 'purpose': 'keeps', 'keeper_id': keeper}, topic)['wiki_id']
    page = commit('knowledge.page_create', 'page', {'name': 'Harbor project', 'kind': 'Project'}, topic)['page_id']
    with sqlite3.connect(str(path)) as db:
        db.execute('INSERT INTO knowledge_wiki_pages(wiki_id,page_id,position) VALUES (?,?,0)', (wiki, page))
    target = {'page_id': page}
    source = commit('message.post', 'message', {'body': 'Please confirm the work permit.'}, topic)['message_id']
    task = commit('knowledge.task_add', 'task', {
        'section': 'Tasks', 'subject': 'Confirm the permit', 'words': 'Confirm the permit',
        'sources': [{'kind': 'message', 'ref': source}], 'owner_id': keeper, 'date_ms': 1797724800000,
    }, target)['fact_id']
    commit('knowledge.task_add', 'spare', {
        'section': 'Tasks', 'subject': 'Find backup keys', 'words': 'Find backup keys', 'sources': [],
    }, target)
    commit('knowledge.page_view_set', 'view', {'section': 'Tasks', 'kind': 'checklist', 'order': 'due'},
           target, {'view_revision': 0})
    note = commit('knowledge.page_notes_open', 'note', {}, target)['item_id']
    commit('memory.revise', 'note-text', {
        'title': 'Harbor project', 'body': 'Check the west pier.\nThe lantern is amber.',
        'attachments': [], 'references': [],
    }, {'item_id': note}, {'item_revision': 1})
    placement = {'page_id': page, 'section': 'Tasks', 'field': 'Task'}
    proposed = {'wiki_id': wiki, 'topic_id': 't1'}
    offer = commit('knowledge.propose', 'offer-task', {
        'subject': 'West pier', 'words': 'Check the west pier.', 'why': 'From the saved Notes',
        'source': {'kind': 'page', 'ref': note, 'revision': 2, 'line_start': 1, 'line_end': 1},
        'placement': placement, 'task': {'owner_id': keeper},
    }, proposed, sender=keeper)['fact_id']
    other = commit('knowledge.propose', 'offer-fact', {
        'subject': 'Lantern', 'words': 'The lantern is amber.', 'why': 'From the saved Notes',
        'source': {'kind': 'page', 'ref': note, 'revision': 2, 'line_start': 2, 'line_end': 2},
        'placement': {'page_id': page, 'section': 'About', 'field': 'Lantern'},
    }, proposed, sender=keeper)['fact_id']
    return {'wiki': wiki, 'page': page, 'keeper': keeper, 'task': task, 'source': source,
            'offer': offer, 'other': other, 'note': note}
