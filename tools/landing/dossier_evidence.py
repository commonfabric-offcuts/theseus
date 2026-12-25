#!/usr/bin/python3 -I
"""dossier_evidence.py ITEM DOSSIER ATTEMPT_DIR [--verified-group|--recover-record]

The Evidence paragraph of an ordinary (page-only) landing, written from that landing's own receipts in ATTEMPT_DIR,
never kept from a draft: node-suite.out (node-suite-check.sh: each side's counts and its no-new-failure verdict, which
compares failing names), land.out (the deploy's 06-migrate record, read by migrate_record.py: a recognized no-step
shape only) and the approval of exactly the piece and head this landing's SPEC.json names (the folder holding
attempts/ATTEMPT_DIR), whose proof is the lane's, read in Review, and is named as that, not restated. Another piece's
approval, or one given before that head was frozen, is not this landing's.
The paragraph runs from the line starting "Evidence:" to the next blank line. Anything it cannot read refuses with
exit 2 and leaves the dossier unchanged; the draft's "Evidence: EVIDENCE_TO_FILL" then makes post-dossier.sh refuse."""
from __future__ import annotations

import hashlib, json, re, subprocess, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config, decisions, migrate_record  # noqa: E402

item, dossier, attempt = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
AN = config.cli()


def refuse(why):
    print('REFUSED: %s' % why); sys.exit(2)


suite = (attempt / 'node-suite.out').read_text() if (attempt / 'node-suite.out').exists() else ''
side = {k: re.search(r'^%s: tests (\d+) pass (\d+) fail (\d+)' % k, suite, re.M) for k in ('carry', 'live')}
if not (side['carry'] and side['live'] and re.search(r'^no new node failure', suite, re.M)):
    refuse('node-suite.out lacks both sides or its no-new-failure verdict')
if (attempt / 'node-suite.exit').read_text().strip() != '0':
    refuse('node-suite.exit is not 0')
if attempt.resolve().parent.name != 'attempts':
    refuse('%s is not an attempt inside a landing folder' % attempt)
folder = attempt.resolve().parent.parent
spec = json.loads((folder / 'SPEC.json').read_text())
verified = None
recovery = sys.argv[4:] == ['--recover-record']
if sys.argv[4:] and not recovery and sys.argv[4:] != ['--verified-group']:
    refuse('unknown evidence mode')
land = (attempt / 'land.out').read_text() if (attempt / 'land.out').exists() else ''
if sys.argv[4:] == ['--verified-group']:
    from release_group import Refused, verified_release
    try:
        verified = verified_release(folder, config.load(), spec)
        if not verified or verified['attempt'] != attempt.resolve():
            refuse('this attempt is not the verified group deployment')
    except (Refused, OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        refuse(str(error))
    schema = verified['schema']
else:
    if not recovery and not re.search(r'^DEPLOY EXIT0', land, re.M):
        refuse('land.out lacks DEPLOY EXIT0')
    schema = migrate_record.read(land)
if schema is None:
    refuse('land.out has no single recognized 06-migrate record')
if schema[0] != schema[1]:
    refuse('an ordinary landing reports a database step')
items = spec.get('items')
group = 'source_piece_ids' in spec
if not (isinstance(spec.get('piece'), str) and (group or isinstance(spec.get('approved_head'), str))
        and isinstance(items, list) and ((2 <= len(items) <= 8) if group else len(items) in (1, 2))
        and all(type(number) is int and number > 0 for number in items)
        and len(set(items)) == len(items) and items[0] == int(item)):
    refuse('SPEC.json does not name this landing with its piece and approved head')
out = subprocess.run(AN + ['item', config.get('workspace'), item, '--json'], capture_output=True, text=True)
if out.returncode != 0 or not out.stdout.strip():
    refuse('item %s unreadable' % item)
answer = json.loads(out.stdout.splitlines()[0])
record = answer.get('item') or answer
if recovery:
    from recover_publication import check_recovery, RECOVERY_ERRORS
    try:
        check_recovery(config.load(), spec, attempt, int(item), answer, land)
    except RECOVERY_ERRORS as error:
        refuse(str(error))
# The approval sits on the build piece (kind 'piece') this landing carries, given after its current freeze of the head
# the landing merges; the release piece carries none.
mine = [p for p in (record.get('pieces') or []) if p.get('id') == spec['piece']]
if len(mine) == 1 and mine[0].get('kind') == 'release':
    premerge = folder / 'ITEM-STAGE-PRERETRY.json'
    if not premerge.exists():
        premerge = folder / 'ITEM-STAGE-PREMERGE.json'
    if not premerge.exists():
        refuse('the combined landing has no pre-merge source offer receipt')
    observed = json.JSONDecoder().raw_decode(premerge.read_text())[0]['item']
    offered_piece = observed.get('piece') or {}
    if (offered_piece.get('id') != spec['piece']
            or (len(items) == 2 and offered_piece.get('items') != items)
            or decisions.ordinary_offer_refusal(observed, spec['source'], spec['base'])):
        refuse('the pre-merge receipt does not name the combined landing and its exact offer')
    source = observed['piece']['landing_offer'].get('source_piece_id')
    mine = [p for p in (record.get('pieces') or []) if p.get('id') == source]
if not group and (len(mine) != 1 or mine[0].get('kind') != 'piece'):
    refuse('item %s has no build piece %s' % (item, spec['piece']))


def board_read(read):
    """The message SPEC.json carry_read names, read back from the board, or None when it is not there."""
    if not (isinstance(read, dict) and isinstance(read.get('seq'), int) and read.get('topic') and read.get('id')):
        refuse('SPEC.json carry_read must name the topic, seq and id of fable\'s read of the carry')
    got = subprocess.run(AN + ['--json', 'read', read['topic'], '--after', str(read['seq'] - 1), '--limit', '1'],
                         capture_output=True, text=True)
    if got.returncode != 0:
        return None
    return decisions.message_from_read([json.loads(x) for x in got.stdout.split('\n') if x.strip()], read['id'])


def read_group_proofs():
    premerge = json.loads((folder / 'GROUP-PREMERGE.json').read_text())
    offer, comparison = premerge['offer'], premerge['comparison']
    evidence = (json.dumps(comparison, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")
    if hashlib.sha256(evidence).hexdigest() != offer['comparison_sha256']:
        refuse('the saved comparison differs from the selected offer')
    merge = json.loads((folder / 'ORDINARY-GROUP.json').read_text())
    observed = json.JSONDecoder().raw_decode((folder / 'ITEM-STAGE-PREDEPLOY.json').read_text())[0]['item']
    commit = merge['merge_commit']
    if (merge['parents'], merge['offer_message_id'], merge['plan_revision']) != (
            [spec['base'], spec['source']], offer['message_id'], offer['plan_revision']):
        refuse('the group merge receipt differs from the selected offer')
    problem = decisions.ordinary_group_transfer_refusal(observed, spec, commit, offer)
    exact_deploy = (verified['merge'] == commit if verified else
                    re.search(r'^DEPLOY EXIT0 ' + re.escape(commit) + r'$', land, re.M) is not None)
    if problem or not exact_deploy:
        refuse(problem or 'the deploy receipt does not name the verified group merge')
    released = next((piece for piece in record.get('pieces', ()) if piece.get('id') == observed['piece']['id']), {})
    if (released.get('kind'), released.get('items'), released.get('commit')) != ('release', items, commit):
        refuse('the live release does not contain both members of the verified group')
    sources = comparison['sources']
    if (comparison.get('status'), comparison.get('candidate_commit'), comparison.get('base_commit'), comparison.get('tree'),
            [source['piece_id'] for source in sources], [source['number'] for source in sources]) != (
            'passed', spec['source'], spec['base'], spec['tree'], spec['source_piece_ids'], items):
        refuse('the comparison does not name both checked sources of this group')
    proofs = []
    for source in sources:
        number = source['number']
        got = subprocess.run(AN + ['item', config.get('workspace'), str(number), '--json'],
                             capture_output=True, text=True)
        if got.returncode:
            refuse(f'item {number} is unreadable')
        member = json.loads(got.stdout.splitlines()[0])['item']
        source_piece = next((piece for piece in member['pieces'] if piece['id'] == source['piece_id']), {})
        if source_piece.get('kind') != 'piece' or source_piece.get('approval') != source['observation']['approval']:
            refuse(f'item {number} no longer names its checked source approval')
        exact = {'piece': source['piece_id'], 'approved_head': source['frozen_head'], 'carry': source['carry']}
        proofs.append(f"{number} ({member['title']}) {decisions.proof(exact, source_piece)}")
    if len(proofs) == 2:
        return ', and '.join(proofs)
    return ', '.join(proofs[:-1]) + ', and ' + proofs[-1]


if len(items) == 2 and not group:
    transferred = folder / 'ITEM-STAGE-PREDEPLOY.json'
    merge_receipt = folder / 'ORDINARY-MERGE.json'
    if not transferred.is_file() or not merge_receipt.is_file():
        refuse('the audited pair lacks its exact offer transfer')
    observed = json.JSONDecoder().raw_decode(transferred.read_text())[0]['item']
    merge = json.loads(merge_receipt.read_text())
    problem = decisions.ordinary_pair_transfer_refusal(observed, spec, merge['merge_commit'], merge['offer_message_id'])
    if problem or re.search(r'^DEPLOY EXIT0 ' + re.escape(merge['merge_commit']) + r'$', land, re.M) is None:
        refuse(problem or 'the deploy receipt does not name the verified merge')
    # Combine moves the members off the source piece. Read their current
    # membership from the same release piece that held the offer in Checks.
    release_id = observed['piece']['id']
    released = next((piece for piece in record.get('pieces', ()) if piece.get('id') == release_id), {})
    if (released.get('kind'), released.get('items'), released.get('commit')) != ('release', items, merge['merge_commit']):
        refuse('the live release does not contain both members of the verified pair')

try:
    if group:
        proof = read_group_proofs()
    else:
        frozen = (mine[0].get('freeze') or {}).get('head_commit')
        proof = decisions.proof(spec, mine[0], board_read(spec['carry_read']) if 'carry_read' in spec and not frozen else None)
except (ValueError, OSError, KeyError) as error:
    refuse(str(error))

c, l = (tuple(int(x) for x in side[k].groups()) for k in ('carry', 'live'))
parts = [proof,
         'the whole node suite on the carry: %d passes and %d failures, against %d and %d on live, with no new failing name'
         % (c[1], c[2], l[1], l[2])]
same = re.search(r'^same cause for all (\d+) failures shared with live', suite, re.M)
if same:
    parts.append('each of the %s failures it shares with live fails for the same cause' % same.group(1))
ran = re.search(r'^every case that passed on live runs on the carry \((\d+) cases, (\d+) stopped with a named reason\)', suite, re.M)
if not ran:
    refuse('node-suite.out has no execution comparison line')
parts.append('every one of the %s cases that passed on live runs on the carry' % ran.group(1) if ran.group(2) == '0' else
             '%d of the %s cases that passed on live run on the carry, and %s stop for the reasons SPEC.json names'
             % (int(ran.group(1)) - int(ran.group(2)), ran.group(1), ran.group(2)))
parts.append('no database step (schema %s)' % schema[1])
line = 'Evidence: ' + '; '.join(parts) + '.'
if (attempt / 'viewport.exit').exists():
    from viewport_checks import require_receipt
    try:
        viewport = require_receipt(attempt, spec['source'], spec['tree'])
        phone = len(viewport['checks']['phone-pan']['surfaces'])
        desktop = len(viewport['checks']['window-fit']['surfaces'])
        line += (' Viewport checks passed on %d phone surfaces and %d desktop window cases in %.2f seconds.'
                 % (phone, desktop, viewport['seconds']))
    except (KeyError, TypeError, ValueError) as error:
        refuse(str(error))
if recovery:
    line += ' The release record was recovered after the verified deploy reported DATABASE_BUSY.'
lines = dossier.read_text().split('\n')
start = next((i for i, x in enumerate(lines) if x.startswith('Evidence:')), None)
if start is None:
    refuse('the dossier has no Evidence: line')
end = start + 1
while end < len(lines) and lines[end].strip():
    end += 1
body = '\n'.join(lines[:start] + [line] + lines[end:])
saved = dossier.parent / ('release-%s.post.txt' % spec['release']) if recovery else None
if saved is not None and (saved.exists() or saved.is_symlink()):
    expected = body.replace('Release NNN is live', 'Release %s is live' % spec['release'])
    if saved.is_symlink() or saved.read_bytes() != expected.encode('utf-8'):
        refuse('the saved request differs from the verified recovery dossier')
else:
    dossier.write_text(body)
print(line)
