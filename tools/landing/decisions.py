"""The landing's decisions that read only values, so each is tested without a board, a clone or a deploy (1196)."""
import datetime
import inspect


def clock(ms):
    return datetime.datetime.fromtimestamp(ms / 1000).strftime('%-I:%M %p')


def admission_options(kind, admit, judgment, pr=None, lookahead=None):
    """Ordinary preflight uses the original API. Judged admission needs explicit support."""
    if kind == 'ordinary':
        if judgment is not None or lookahead is not None:
            raise ValueError('Ordinary preflight cannot carry a judgment')
        return {}
    if kind != 'judged-first':
        raise ValueError('Unrecognized landing kind: %s' % kind)
    parameters = inspect.signature(admit).parameters
    parameter = parameters.get('producer')
    if parameter is None or parameter.kind not in (parameter.POSITIONAL_OR_KEYWORD, parameter.KEYWORD_ONLY):
        raise ValueError('The installed deploy tool does not support judged preflight (admit producer)')
    if not isinstance(judgment, dict) or set(judgment) != {'producer_runs', 'verdict_checks', 'audit'}:
        raise ValueError('Judged preflight needs producer_runs, verdict_checks and audit')
    if type(pr) is not int or pr < 1:
        raise ValueError('Judged preflight needs a GitHub pull request number')
    selectors = {'pr': pr}
    for field, key in (('producer_runs', 'run'), ('verdict_checks', 'check')):
        ids = judgment[field]
        if not isinstance(ids, list) or not ids or any(type(i) is not int or i < 1 for i in ids):
            raise ValueError(f'Judged preflight needs positive GitHub IDs in {field}')
        selectors[key] = max(ids)
    if lookahead is not None:
        if len(judgment['producer_runs']) != 1 or len(judgment['verdict_checks']) != 1:
            raise ValueError('Dev lookahead needs exactly one judged producer and its protected Verdict')
        selectors['lookahead'] = lookahead
    options = {'producer': selectors}
    if 'judgment' in parameters:
        options['judgment'] = judgment
    return options


def carry_refusal(spec, source_parents):
    """Why the head this landing merges is not the head its review was written of, or None.

    The review describes one head (SPEC review_head), which must be the approved head. The landing merges SOURCE: that
    head itself, when live is already in it, or the carry carry_ordinary.sh makes, the merge of live (BASE) into it."""
    approved, reviewed, source, base = spec.get('approved_head'), spec.get('review_head'), spec.get('source'), spec.get('base')
    if not reviewed:
        return 'SPEC.json names no review_head, the head its review was written of'
    if reviewed != approved:
        return 'the review was written of %s, but the approved head is %s' % (reviewed[:8], (approved or '')[:8])
    if source == approved:
        return None
    if list(source_parents) != [approved, base]:
        return 'the carry %s is not live %s merged into the reviewed head %s; its parents are %s' % (
            (source or '')[:8], (base or '')[:8], approved[:8], ' '.join(p[:8] for p in source_parents) or 'none')
    return None


def valid_ordinary_items(items, *, group=False):
    return (isinstance(items, list) and (2 if group else 1) <= len(items) <= 8
            and all(type(number) is int and number > 0 for number in items)
            and len(set(items)) == len(items))


def ordinary_offer_refusal(observed, source, base, expected_items=None):
    piece = observed.get('piece') or {}
    offer = piece.get('landing_offer') or {}
    if offer.get('status') == 'held':
        return 'This ordinary landing waits on ' + offer['reason']
    if (offer.get('status'), offer.get('head'), offer.get('base')) != ('ready', source, base) or not offer.get('message_id'):
        return 'The ordinary landing offer is not current for this carry and live base'
    items = piece.get('items')
    if expected_items is not None and (not valid_ordinary_items(expected_items) or items != expected_items):
        return 'The ordinary landing piece does not match the ordered items in SPEC.json'
    if items is not None and not valid_ordinary_items(items):
        return 'The ordinary landing piece has invalid item numbers'
    if (len(items or []) > 1 or 'items' in offer) and (
            not valid_ordinary_items(offer.get('items')) or offer['items'] != items):
        return 'The ordinary landing offer does not name the bound items in order'
    return None


def ordinary_pair_transfer_refusal(observed, spec, merge, offer_message):
    """Check the single-piece merge receipt, including pieces larger than the original pair."""
    refusal = ordinary_offer_refusal(observed, spec["source"], spec["base"], spec["items"])
    if refusal:
        return refusal
    piece = observed.get("piece") or {}
    offer = piece["landing_offer"]
    if ((piece.get("kind"), str(piece.get("release_number")), piece.get("commit")) != ("release", str(spec["release"]), merge)
            or len(spec["items"]) < 2 or (piece.get("topic") or {}).get("id") != spec["topic"]
            or (offer.get("source_piece_id"), offer.get("message_id"), offer.get("merge_commit"))
            != (spec["piece"], offer_message, merge)):
        return "The release does not retain the exact piece offer and verified merge"
    return None


def ordinary_receipt_refusal(observed, spec, receipt, merge):
    if (receipt.get('parents') != [spec['base'], spec['source']] or receipt.get('merge_commit') != merge
            or merge in (spec['base'], spec['source'])):
        return 'The ordinary merge receipt does not name the exact merge, live base and carry'
    return ordinary_pair_transfer_refusal(observed, spec, merge, receipt.get('offer_message_id'))


def ordinary_group_transfer_refusal(observed, spec, merge, offered):
    refusal = ordinary_offer_refusal(observed, spec["source"], spec["base"])
    if refusal:
        return refusal
    piece = observed["piece"]
    offer = piece["landing_offer"]
    if ((piece.get("kind"), str(piece.get("release_number")), piece.get("commit")) != ("release", str(spec["release"]), merge)
            or piece.get("items") != spec["items"] or (piece.get("topic") or {}).get("id") != spec["topic"]
            or (offer.get("source_piece_ids"), offer.get("message_id"), offer.get("plan_revision"), offer.get("merge_commit"))
            != (spec["source_piece_ids"], offered["message_id"], offered["plan_revision"], merge)):
        return "The release does not retain the exact group offer and verified merge"
    return None


def proof(spec, piece, carry_read=None):
    """The landing's proof clause for the dossier, or raises ValueError with why there is none.

    A piece is frozen at the lane's approved head (approved in Review after the freeze) or, carried onto live, at the
    carry head, which the landing seat read in the lane's worktree before the carry and fable froze before the landing.
    A piece that may not be frozen (one changing tests/test_migrations.py) is proved instead by fable's read of the
    exact carry head: carry_read is that message as the board returns it, or None when SPEC names none."""
    freeze, approved = piece.get('freeze') or {}, piece.get('approval') or {}
    landed = spec.get('carry') or spec['approved_head']
    if not freeze.get('head_commit') and 'carry_read' in spec:
        if not carry_read:
            raise ValueError('fable\'s read named in SPEC.json carry_read is not on the board')
        if carry_read.get('author_id') != 'fable' or landed not in (carry_read.get('body') or ''):
            raise ValueError('message %s is not fable\'s read of the carry %s' % (carry_read.get('id'), landed))
        return "the builder's own proof, read in its worktree before the carry; the carry read by fable at %s, with no freeze (%s)" % (
            clock(carry_read['sent_ms']), spec['carry_read'].get('why') or 'a piece that may not be frozen')
    if freeze.get('head_commit') not in (spec['approved_head'], landed):
        raise ValueError('piece %s is frozen at %s, not the landing head %s' % (spec['piece'], freeze.get('head_commit'), landed))
    if not isinstance(freeze.get('at_ms'), int):
        raise ValueError('piece %s has no freeze time' % spec['piece'])
    if freeze['head_commit'] == spec['approved_head']:
        if not (isinstance(approved.get('at_ms'), int) and approved['at_ms'] >= freeze['at_ms']):
            raise ValueError('piece %s has no approval given after its freeze' % spec['piece'])
        return "the builder's own proof, read and approved in Review at %s" % clock(approved['at_ms'])
    return "the builder's own proof, read in its worktree before the carry; the carry frozen by %s at %s" % (
        freeze.get('by') or 'fable', clock(freeze['at_ms']))


def merge_authority(spec, current, reuse_combine, carry_read=None):
    """Validate the bound piece and return the candidate authorization to compare on retry."""
    piece = current.get('piece') or {}
    kind = 'release' if reuse_combine else 'piece'
    if (piece.get('id') != spec['piece'] or piece.get('kind') != kind
            or (piece.get('topic') or {}).get('id') != spec['topic']
            or sorted(piece.get('items') or []) != sorted(spec['items'])):
        raise RuntimeError('The landing item is no longer in its bound piece and topic')
    stage = (current.get('stage') or {}).get('stage_id')
    if reuse_combine:
        if stage not in ('combine', 'checks'):
            raise RuntimeError(f'The release piece left Combine and Checks (current stage: {stage})')
        commit = piece.get('commit')
        candidate = piece.get('train_candidate')
        freeze = piece.get('freeze')
        freeze_head = (freeze or {}).get('head_commit')
        bound_candidate = (commit == spec['source'] or candidate == spec['source']
                           or (len(spec['items']) == 1 and freeze_head in (spec['approved_head'], spec['source'])))
        if (str(piece.get('release_number')) != str(spec['release'])
                or commit not in (None, spec['source'])
                or candidate not in (None, spec['source'])
                or not bound_candidate):
            raise RuntimeError('The release piece no longer names the approved landing candidate')
        # A release's freeze includes the current source piece version, which
        # can advance without changing the freeze or the approval it records.
        frozen_source = {key: value for key, value in (freeze or {}).items()
                         if key != 'source_piece_version'}
        return frozen_source, commit, candidate, piece.get('train_sources')
    if stage != 'wait':
        raise RuntimeError(f'The piece left Wait (current stage: {stage})')
    proof(spec, piece, carry_read)
    return piece.get('freeze'), piece.get('approval'), carry_read


def message_from_read(rows, message_id):
    """One message as a --json read returned it, whole, or None when the read does not hold it.

    rows are the read's JSON objects. A short message's items row is whole. A long one's items row holds only a preview
    (preview true), and its whole text arrives as a separate object naming it in source_ref, which spells the author
    'author'. A withheld message is returned withheld, with no body, so no proof can be read from it."""
    row = next((m for r in rows for m in r.get('items') or [] if m.get('id') == message_id), None)
    if row is None:
        return None
    if row.get('preview'):
        whole = next((r for r in rows if (r.get('source_ref') or {}).get('id') == message_id), None)
        if whole is None:
            return None
        row = dict(whole, id=message_id, author_id=whole.get('author'), seq=row.get('seq'))
    withheld = bool(row.get('withheld'))
    return {'id': message_id, 'topic_id': row.get('topic_id'), 'seq': row.get('seq'), 'author_id': row.get('author_id'),
            'sent_ms': row.get('sent_ms'), 'withheld': withheld, 'body': '' if withheld else (row.get('body') or '')}
