from __future__ import annotations

"""The checked assignments of the hosted Compose jobs and their raw receipts."""

from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re

from tools import compose_receipts

MODE = 'native-compose'
MANIFEST = Path(__file__).with_name('compose-parts.json')
TIMEOUT_MINUTES = 75
# The source registration probe proves these phase populations independently
# of any job deal. Pencil's 52 normal controls belong to the mutation job.
PHASE_TOTALS = {'run': 893, 'runAnswering': 2, 'runPencil': 1184, 'runPencilMutants': 120, 'runSending': 2}
PENCIL_CONTROLS = 52
DIGEST = re.compile(r'[a-f0-9]{64}')
PENCIL_CASE = re.compile(r'(chromium|webkit) item 673 (mutant|restored) ([a-z0-9-]+): (.+)')
PENCIL_RULE = re.compile(rb"^\s*\{name:'([a-z0-9-]+)',file:'(web/[a-z0-9.-]+)',from:", re.MULTILINE)



def validate_plan(parts):
    if not isinstance(parts, list) or not parts or len({part['id'] for part in parts}) != len(parts):
        raise ValueError('duplicate or empty Compose part assignments')
    phases = {label: {} for label in compose_receipts.PHASES}
    for part in parts:
        engine = part['engine']
        groups = part['groups']
        labels = [group['phase'] + ':' + engine for group in groups]
        if (not groups or len(set(labels)) != len(labels) or any(label not in phases for label in labels)
                or labels != sorted(labels, key=compose_receipts.PHASES.index)):
            raise ValueError('unexpected Compose phase assignment or order')
        for group, label in zip(groups, labels):
            phase, selector, count = group['phase'], group['select'], group['count']
            if type(count) is not int or count <= 0:
                raise ValueError('empty or invalid Compose case group')
            if selector == 'mutation-controls' and [one['phase'] for one in groups] != ['runPencil', 'runPencilMutants']:
                raise ValueError('Pencil mutations require their own normal controls')
            phases[label].setdefault(selector, []).append(group)
    for label, selectors in phases.items():
        phase = label.split(':', 1)[0]
        if phase in ('run', 'runPencil'):
            expected = {'range', 'mutation-controls'} if phase == 'runPencil' else {'range'}
            if set(selectors) != expected:
                raise ValueError('missing Compose range or mutation controls for ' + label)
            offset = 0
            for group in sorted(selectors['range'], key=lambda group: group['start']):
                if type(group['start']) is not int or group['start'] != offset:
                    raise ValueError('overlapping or missing Compose ranges for ' + label)
                offset += group['count']
            if phase == 'runPencil':
                controls = selectors['mutation-controls']
                if len(controls) != 1 or controls[0]['count'] != PENCIL_CONTROLS:
                    raise ValueError('Pencil normal control inventory differs for ' + label)
                offset += controls[0]['count']
            if offset != PHASE_TOTALS[phase]:
                raise ValueError('Compose case population differs for ' + label)
        elif (set(selectors) != {'all'} or len(selectors['all']) != 1
              or selectors['all'][0]['count'] != PHASE_TOTALS[phase]):
            raise ValueError('missing or shortened Compose phase ' + label)
    return parts


@lru_cache(maxsize=1)
def plan():
    return validate_plan(json.loads(MANIFEST.read_bytes()))


def indices():
    return list(range(1, len(plan()) + 1))


def jobs():
    return [
        {'name': 'browser Compose ' + part['id'], 'steps': MODE, 'browser_parts': {MODE: index},
         'timeout_minutes': TIMEOUT_MINUTES, 'compose_part': True}
        for index, part in enumerate(plan(), 1)
    ]


def spec(index, part):
    if type(index) is not int or not 1 <= index <= len(plan()):
        raise ValueError('invalid Compose part index')
    wanted = plan()[index - 1]
    if (not isinstance(part, dict) or set(part) not in ({'index', 'assignment'}, {'index', 'assignment', 'report_sha256'})
            or part.get('index') != index or part.get('assignment') != wanted['id']):
        raise ValueError('wrong Compose part assignment')
    return wanted


def size(index, part):
    return sum(group['count'] for group in spec(index, part)['groups'])


def verify_mutation_cleanup(report, expected, caught_errors):
    cleanup = report.get('pencilCleanupEvidence')
    if not isinstance(cleanup, list):
        raise ValueError('missing Pencil mutation cleanup')
    observed = []
    for row in cleanup:
        if not isinstance(row, dict) or row.get('cleanup') != []:
            raise ValueError('Pencil mutation cleanup reported an error')
        engine, label = row.get('engine'), row.get('label')
        primary = row.get('primary')
        outer_mutation = isinstance(label, str) and label.startswith('mutation ')
        # A nested case records the failing assertion before the mutant catches it.
        # The outer mutation still has to restore the files and finish cleanly.
        if primary is not None and (outer_mutation or not isinstance(primary, str) or not primary
                                    or not any(primary in error for error in caught_errors.get(engine, ()))):
            raise ValueError('Pencil mutation cleanup reported an unexpected primary error')
        routes = row.get('routes', [])
        if not isinstance(routes, list) or any(
                not isinstance(route, dict) or route.get('settled') is not True or 'error' in route or 'cleanupError' in route
                for route in routes):
            raise ValueError('Pencil mutation cleanup reported an error')
        if outer_mutation:
            observed.append((engine, label))
    if set(observed) != expected or len(observed) != len(expected):
        raise ValueError('missing or duplicated Pencil mutation cleanup')


def verify_mutations(rows, report, read_source=None):
    """Check that each planned mutant actually ran against modified served bytes."""
    recorded = report.get('pencilMutations')
    if not isinstance(recorded, list):
        raise ValueError('missing Pencil mutation proofs')
    proofs = {proof['case']: proof for proof in recorded}
    if len(proofs) != len(recorded):
        raise ValueError('duplicate Pencil mutation proof')
    source_files, originals = {}, {}
    if read_source is not None:
        rules = PENCIL_RULE.findall(read_source('tests/reader_compose_native.mjs'))
        source_files = {name.decode(): path.decode() for name, path in rules}
        if not rules or len(source_files) != len(rules):
            raise ValueError('the checked Pencil rule files are missing or ambiguous')
        originals = {path: sha256(read_source(path)).hexdigest() for path in set(source_files.values())}
    mutants, controls, caught_errors = set(), set(), {}
    for row in rows:
        match = PENCIL_CASE.fullmatch(row['name'])
        if match is None:
            raise ValueError('unnamed Pencil mutation or restored control')
        engine, variant, rule, name = match.groups()
        if variant == 'restored':
            if row.get('expectedFailure', False) is not False:
                raise ValueError('a restored Pencil case is marked as a mutant')
            controls.add((engine, rule, name))
            continue
        mutants.add((engine, rule, name))
        entry = proofs.pop(row['name'], {})
        caught = row.get('mutationCaught')
        if (row.get('expectedFailure') is not True or type(caught) is not bool or row['passed'] is not caught
                or type(row.get('observedPassed')) is not bool or caught and row['observedPassed']
                or entry.get('caught') is not caught or entry.get('applied') is not True
                or entry.get('engine') != engine or entry.get('name') != rule):
            raise ValueError('Pencil mutant result differs from its observed proof')
        if caught and isinstance(row.get('error'), str):
            caught_errors.setdefault(engine, []).append(row['error'])
        proof = entry.get('proof') or {}
        file = entry.get('file')
        original, mutant = proof.get('originalSha256'), proof.get('mutantSha256')
        if (not isinstance(file, str) or proof.get('file') != file or proof.get('engine') != engine
                or proof.get('name') != rule or not isinstance(original, str) or DIGEST.fullmatch(original) is None
                or not isinstance(mutant, str) or DIGEST.fullmatch(mutant) is None or original == mutant
                or report.get('pencilInputHashes', {}).get(file) != original
                or proof.get('servedMutantSha256') != mutant
                or proof.get('restoredSha256') != original or proof.get('servedRestoredSha256') != original):
            raise ValueError('Pencil proof does not show distinct applied and exact restored source')
        if read_source is not None and (source_files.get(rule) != file or originals.get(file) != original):
            raise ValueError('Pencil proof names a different checked rule file or original digest')
    if proofs or mutants != controls:
        raise ValueError('Pencil mutant and restored case inventories differ')
    verify_mutation_cleanup(report, {(engine, 'mutation ' + rule) for engine, rule, _ in mutants}, caught_errors)


def read_part(report, part, index, *, report_bytes=None, read_source=None):
    """Return verified case rows for exactly the assigned engine and phase groups."""
    assignment = spec(index, part)
    if not isinstance(report, dict):
        raise ValueError('Compose part has no report object')
    if report_bytes is not None and sha256(report_bytes).hexdigest() != part.get('report_sha256'):
        raise ValueError('Compose raw receipt differs from the producer summary digest')
    claim = report.get('composePart')
    if (not isinstance(claim, dict) or type(claim.get('index')) is not int
            or claim != {'index': index, 'assignment': assignment['id']}
            or report.get('filter') != '' or 'partition' not in report
            or report['partition'] is not None):
        raise ValueError('Compose part receipt does not name its assignment')
    phases = [group['phase'] + ':' + assignment['engine'] for group in assignment['groups']]
    problem = compose_receipts.completion_problem(report, phases) or compose_receipts.cleanup_problem(report, phases)
    if problem:
        raise ValueError(problem)
    if report.get('pencilMutationSkips') != []:
        raise ValueError('an assigned Pencil mutation was skipped')
    rows = report.get('results')
    if not isinstance(rows, list) or len(rows) != size(index, part):
        raise ValueError('Compose part did not report all assigned cases')
    offset = 0
    for group in assignment['groups']:
        selected = rows[offset:offset + group['count']]
        offset += group['count']
        if any(not isinstance(row, dict) or not isinstance(row.get('name'), str)
               or row.get('receiptPhase') != group['phase'] or type(row.get('passed')) is not bool
               or row.get('actionRan') is not True or row.get('cleanupComplete') is not True for row in selected):
            raise ValueError('Compose case was unrun, out of phase or did not clean up')
        names = [row['name'] for row in selected]
        digest = sha256(json.dumps(names, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
        if digest != group['sha256']:
            raise ValueError('Compose ordered case identities differ from the assignment')
        if group['select'] == 'mutation-controls' and any(not row['passed'] for row in selected):
            raise ValueError('a Pencil mutation ran after a failed normal control')
        if group['phase'] == 'runPencilMutants':
            verify_mutations(selected, report, read_source=read_source)
    return rows
