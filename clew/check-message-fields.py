"""Check the projection itself, including optional fields absent in fixtures.

Scan keys leaving Core, including SQL aliases, conditional writes, helper
enrichments and Ask metadata. Cross-check against Today and require a Clew
decision even for new keys whose first consumer hasn't landed yet.
"""
import ast
from functools import lru_cache
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


@lru_cache(None)
def tree(module):
    return ast.parse((ROOT / 'aim_next' / (module + '.py')).read_text())


def function(module, name):
    return next(f for f in ast.walk(tree(module)) if isinstance(f, ast.FunctionDef) and f.name == name)


def keys(value):
    if isinstance(value, ast.Dict):
        return {key.value for key in value.keys if isinstance(key, ast.Constant)}
    if isinstance(value, ast.Call):
        return {kw.arg for kw in value.keywords if kw.arg}
    return set()


def writes(fn, names, returns=False):
    out = set()
    for node in ast.walk(fn):
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in names for t in node.targets):
            if isinstance(node.value, ast.Dict) or (isinstance(node.value, ast.Call) and ast.unparse(node.value.func) == 'dict'):
                out.update(keys(node.value))
        if isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store) and isinstance(node.slice, ast.Constant):
            if ast.unparse(node.value) in names:
                out.add(node.slice.value)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and ast.unparse(node.func.value) in names:
            if node.func.attr == 'update':
                out.update(keys(node))
                for arg in node.args:
                    out.update(keys(arg))
            if node.func.attr == 'setdefault' and isinstance(node.args[0], ast.Constant):
                out.add(node.args[0].value)
        if returns and isinstance(node, ast.Return):
            out.update(keys(node.value))
    return out


def projection():
    feed = function('conversation', '_view_topic_messages')
    columns = next(n.value for n in ast.walk(feed) if isinstance(n, ast.Assign)
                   and any(isinstance(t, ast.Name) and t.id == 'columns' for t in n.targets))
    # Ignore SQL expressions nested inside projected columns.
    def sql(n):
        if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Add):
            return sql(n.left) + sql(n.right)
        return n.value if isinstance(n, ast.Constant) else '?'
    fields = set(re.findall(r'(?:\bAS\s+|(?:^|,)\s*m\.)(\w+)(?=\s*(?:,|$))', sql(columns), re.I))
    fields.remove('reply_to_private')  # input to the visibility check, popped before transmission
    for loop in ast.walk(feed):
        if isinstance(loop, ast.For) and 'history_field' in ast.unparse(loop.target):
            fields.update(history for _, history in ast.literal_eval(loop.iter))

    # These are projection boundaries, not a list of UI features. Guard new
    # batch enrichers so moving code into a new helper cannot hide a field.
    enrichers = {
        'conversation': '_view_topic_messages _answered_in_fields _mark_message_files',
        'data_subjects': 'feed_fields', 'standing_conversation': '_item_fields',
        'reactions': '_reaction_fields', 'blocking': '_block_fields',
        'withdrawal': '_withdrawal_fields', 'removal': '_removal_fields',
        'wiki_done': 'enrich', 'questions': '_question_fields', 'message_edit': 'edit_ask_fields',
        'mail_delivery': 'add_to_read', 'imessage_intake': 'mark_wake', 'release_cards': 'enrich',
        'topic_reading': 'reading_fields writing_fields', 'stacks': 'act_fields awaiting_fields',
        'dossier_exchanges': 'add_labels add_fields add_layout_fields add_feed_fields',
        'edit_placement': 'edit_placement_fields', 'media_removal': 'project',
    }
    for module, functions in enrichers.items():
        for name in functions.split():
            fields.update(writes(function(module, name), {'item', 'messages[mid]', "visible[row['message_id']]", 'message'}))
    for call in (n for n in ast.walk(feed) if isinstance(n, ast.Call)):
        if any(isinstance(a, ast.Name) and a.id == 'items' for a in call.args):
            name = ast.unparse(call.func).split('.')[-1]
            if name not in ' '.join(enrichers.values()).split() + ['len', 'reversed', 'sorted']:
                raise AssertionError('Inspect new message enricher ' + name)
    fields.update(writes(function('whispers', 'whisper_fields'), set(), True))
    fields.update(writes(function('dossier_attachment_titles', 'title_fields'), set(), True))
    cover = writes(function('cover_values', 'shown'), {'cover'})
    cover.update(writes(tree('stacks'), {"acts['cover']"}))
    for node in ast.walk(tree('stacks')):
        if isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store) and isinstance(node.slice, ast.Constant):
            if ast.unparse(node.value).endswith("['cover']"):
                cover.add(node.slice.value)
    ask = writes(function('questions', '_question_value'), {'value'}, True)
    ask.update(writes(function('questions', '_read_question'), {'question'}))
    for name in ('close_fields', 'closed_fields'):
        ask.update(writes(function('no_response', name), {'fields'}, True))
    return {'message': fields, 'cover': cover, 'question': ask}


# Check concrete consumers, not just field names anywhere in the bundle.
# check-message-actions.mjs also exercises the new controls in both engines.
DRAWN = {
    'message': [
        ('cards', 'item', 'id author_id writer_id outside outside_owner sent_ms whisper removal withheld'),
        ('words', 'item', 'body preview author_kind reply_basis withdrawal'),
        ('message-details', 'item', 'attachments unavailable_file_ids edited_ms struck'),
        ('feed-ask', 'item', 'acts question go_ahead revision'),
        ('reaction-chips', 'item', 'reactions'),
        ('history', 'item', 'seq stack_position unread'),
        ('message-details', 'item', 'topic_id'),
    ],
    'cover': [
        ('cover-content', 'cover', 'stands sections birth'),
        ('cover', 'cover', 'by at_ms revision root_id refresh refresh_revision'),
        ('feed-ask', 'cover', 'waiting'),
        ('pin-content', 'cover', 'chart_asks writer'),
    ],
    'question': [('feed-ask', 'q', 'state archived waiting_on choice_rows can_answer_by_reply snoozed')],
}

OMITTED = {
    'message': {
        'answered_in': 'Answer links and their access checks follow in 2268.',
        'subjects': 'File and fact discussion links follow in 2269.',
        'wiki_done': 'The action that opens a finished wiki follows in 2269.',
        'design design_revision': 'Clew uses its own type for the original words by design (#75746).',
        'removal_action': 'Removal controls belong to 2270. Keep the removal notice.',
        'author_history reply_to_author_history release_card': 'History and release cards are tracked in 2271.',
        'reply_to reply_to_author reply_to_author_kind reply_to_excerpt reply_to_sent_ms reply_to_withdrawn '
        'reply_to_removal reply_to_withheld reply_cover_section reply_words_preview':
            'Clew uses the selected passage in reply_basis without the second parent preview.',
        'about item ask_choice': 'Conversation routing and decision receipts remain in Today.',
        'added_edit_asks awaiting_edit_ask edit_echo previous_edit_echoes edit_placement':
            'These describe edit requests and delivery history, distinct from the reader’s comparison.',
        'attachment_name title_from dossier_title': 'Dossier title fallbacks belong to the thread list.',
        'exchange_id exchange dossier_exchange dossier_layout_extra':
            'The chronological feed does not group exchanges.',
        'imessage_mixed imessage_sender imessage_wake mail_delivery':
            'Transport-specific delivery details remain in Today.',
        'awaiting_ask_reply awaiting_reply blocks no_agent_notified no_answer replied':
            'Outgoing status indicators remain in Today. Clew surfaces incoming waits.',
        'addressees intent private_to': 'Clew shows the actionable question or whisper label without a recipient list.',
        'mark_revision yours': 'Private reading and writing state stays out of public card text.',
    },
    'cover': {
        'hero': 'The cover image belongs to 2249.',
        'payload owner owner_name accepted_by_name': 'Shipment and acceptance details are part of 2260.',
        'closed_asks no_responses': 'Closed and no-response controls belong to 2270.',
        'actions': 'Scheduled actions stay in Today until Clew supports running them.',
        'quote_wait_indices': 'Internal mapping to quote offsets, never visible text.',
    },
    'question': {
        'no_response no_responses no_response_retracted_through can_close_no_response can_reopen':
            'Closing and reopening without a response belong to 2270.',
        'by at_ms superseded_by may_resolve': 'Clew shows active Asks without coordinator resolution history.',
        'check_closed check_guidance checks': 'Agent follow-up checks belong to the detailed Ask view in Today.',
        'snooze': 'Clew draws the current reader’s entry in snoozed instead of the wake history.',
    },
}


def check(fields, web, source):
    for group, actual in fields.items():
        decided = set()
        for module, receiver, names in DRAWN[group]:
            for field in names.split():
                match = rf'\b{receiver}\??\.{field}\b'
                assert re.search(match, source(module)), f'Missing Clew consumer for {group}.{field} in {module}'
                decided.add(field)
        for names, reason in OMITTED[group].items():
            assert reason.strip() and not decided.intersection(names.split()), names
            decided.update(names.split())
        assert actual == decided, (group, 'undecided', sorted(actual - decided), 'obsolete', sorted(decided - actual))
        print(group, len(actual), 'projected,', len(actual & web), 'referenced by Today')


if __name__ == '__main__':
    # Count potential consumers conservatively, including optional chaining,
    # bracket keys and destructuring. All projected fields must be decided.
    web = set()
    for path in (ROOT / 'web').glob('*.mjs'):
        web.update(re.findall(r'\b[a-z][a-z_0-9]*\b', path.read_text()))
    check(projection(), web, lambda module: (ROOT / 'clew/src' / (module + '.mjs')).read_text())
