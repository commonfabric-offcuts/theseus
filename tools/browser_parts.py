from __future__ import annotations

"""Plan and reassemble native browser modes without losing case identity."""

import json

# Keep integer assignments and their reviewed boundaries for existing receipts.
BOUNDARIES = {
    'native-rail': 'rail item 944 laptop light:',
    'native-webkit-rail': 'rail item 944 laptop light:',
    'native-notebook': 'notebook item 644 390 light normal page:',
    'native-webkit-notebook': 'notebook item 644 390 light normal page:',
    'native-reading': 'reading dossier look overlaps visible cards by 12px',
    'native-webkit-reading': 'reading dossier look overlaps visible cards by 12px',
}
# Only cut between independent fixture groups. The measurements can move
# cuts between these starts, but cannot authorize a new boundary.
_READING = (
    'reading item 704 feed-rest:',
    'reading item 674 exact quote and unchanged default phone-320 light',
    'reading item 738 sheet laptop light:',
    'reading item 738 offline laptop light:',
    'reading item 784 N1 laptop light:',
    'reading item 645 folded consecutive sender names at laptop light',
    'reading item 645 review Only new visible sender at laptop light',
    'reading dossier look overlaps visible cards by 12px',
    'reading item 655 name at 320:',
    'reading stacks keep their dossier through color changes,',
    'reading stacks ⇧⌘↑ joins a stack to the one above for everyone,',
    'reading stacks a join you make shows where it went:',
    'reading stacks an open dossier of more than seven shows its newest seven',
    'reading menus every item of a message',
)
GROUP_STARTS = {name: (start,) for name, start in BOUNDARIES.items()}
GROUP_STARTS.update({'native-reading': _READING, 'native-webkit-reading': _READING})
MODES = frozenset(BOUNDARIES)


def layout(name, selection):
    """Return a one-based index and ordered, reviewed case prefixes."""
    if type(selection) is int and selection in (1, 2) and name in BOUNDARIES:
        return selection, [BOUNDARIES[name]]
    if isinstance(selection, dict) and set(selection) == {'index', 'cuts'}:
        index, cuts = selection['index'], selection['cuts']
        approved = GROUP_STARTS.get(name, ())
        if (isinstance(cuts, list) and 0 < len(cuts) <= len(approved)
                and type(index) is int and 1 <= index <= len(cuts) + 1
                and cuts == [marker for marker in approved if marker in cuts]):
            return index, cuts
    raise ValueError('invalid browser part assignment')


def argument(selection):
    return json.dumps(selection, sort_keys=True, separators=(',', ':'))


def selection_of(part):
    if not isinstance(part, dict) or 'index' not in part:
        raise ValueError('missing browser part index')
    if 'cuts' in part:
        return {'index': part['index'], 'cuts': part['cuts']}
    return part['index']


def assignment(parts, steps):
    if not isinstance(parts, dict) or not set(parts) <= set(steps):
        raise ValueError('invalid browser part assignment')
    for name, selection in parts.items():
        layout(name, selection)
    return parts


def complete(name, selections):
    """Even a missing final part must be detectable independently of the plan."""
    layouts = [layout(name, selection) for selection in selections]
    if (not layouts or any(cuts != layouts[0][1] for _, cuts in layouts)
            or sorted(index for index, _ in layouts) != list(range(1, len(layouts[0][1]) + 2))):
        raise ValueError(name + ': incomplete or inconsistent browser parts')


def planned_parts(plan):
    """Reject a missing part, a repeated mode within a job or a second whole run."""
    parts, whole = {}, set()
    for job in plan:
        steps = job['steps']
        steps = steps.split(',') if isinstance(steps, str) else steps
        selected = assignment(job.get('browser_parts', {}), steps)
        if len(steps) != len(set(steps)):
            raise ValueError('duplicate step in a browser job')
        whole.update(set(steps) - set(selected))
        for name, selection in selected.items():
            parts.setdefault(name, []).append(selection)
    if set(parts) & whole:
        raise ValueError('browser mode planned both whole and in parts')
    for name, selections in parts.items():
        complete(name, selections)
    return set(parts)


def case_names(name, part, selection):
    """Derive the exact ordered slice from the producer's full inventory."""
    index, cuts = layout(name, selection)
    fields = {'index', 'inventory', 'split' if type(selection) is int else 'cuts'}
    if (not isinstance(part, dict) or set(part) != fields
            or type(part['index']) is not int or selection_of(part) != selection):
        raise ValueError('wrong browser part in the case report')
    names = part['inventory']
    if (not isinstance(names, list) or any(not isinstance(case, str) or not case for case in names)
            or len(set(names)) != len(names)):
        raise ValueError('invalid browser case inventory')
    starts = [0]
    for prefix in cuts:
        matches = [at for at, case in enumerate(names) if case.startswith(prefix)]
        if len(matches) != 1 or matches[0] <= starts[-1]:
            raise ValueError('browser part does not use the reviewed boundary')
        starts.append(matches[0])
    if 'split' in part and (type(part['split']) is not int or part['split'] != starts[1]):
        raise ValueError('browser half does not use the reviewed boundary')
    starts.append(len(names))
    return names[starts[index - 1]:starts[index]]


def reviewed_cases(name, step, selection, native, report, inventory):
    """Bind one original producer part to a separately reviewed case list."""
    argv = step.get('argv')
    if (not isinstance(argv, list) or len(argv) != 6 + len(native.flags)
            or argv[1] != native.harness or argv[4:] != [*native.flags, '', argument(selection)]):
        raise ValueError(name + ': wrong browser partition arguments')
    part = report.get('browserPart')
    if part != step.get('browser_part'):
        raise ValueError(name + ': browser report differs from shard')
    selected = case_names(name, part, selection)
    reviewed = {row['name']: row for row in inventory}
    if (len(reviewed) != len(inventory) or set(reviewed) != set(part['inventory'])
            or report.get('bodyCompleted') is not True or report.get('bodyError') is not None
            or [row['name'] for row in report['results']] != selected):
        raise ValueError(name + ': incomplete or unreviewed browser part')
    return [reviewed[one] for one in selected]


def join(name, parts):
    """Join only complete disjoint slices in inventory order."""
    parts = sorted(parts, key=lambda step: step['browser_part']['index'])
    details = [step['browser_part'] for step in parts]
    selections = [selection_of(detail) for detail in details]
    complete(name, selections)
    first = parts[0]
    for part, detail, selection in zip(parts, details, selections):
        expected = case_names(name, detail, selection)
        if detail['inventory'] != details[0]['inventory']:
            raise ValueError(name + ': browser inventories disagree')
        counts = part['counts']
        if (counts['tests'] != len(expected) or counts['pass'] + counts['fail'] != len(expected)
                or len(counts['failed']) != counts['fail'] or not set(counts['failed']) <= set(expected)):
            raise ValueError(name + ': browser counts disagree with the assigned part')
    counts = {key: sum(part['counts'][key] for part in parts) for key in ('tests', 'pass', 'fail')}
    counts['failed'] = [case for part in parts for case in part['counts']['failed']]
    counts['browser_closed'] = all(part['counts']['browser_closed'] is True for part in parts)
    case_lines = [line for part in parts for line in part['counts'].get('case_lines', [])]
    if case_lines:
        counts['case_lines'] = case_lines
    result = {'name': name, 'tool': first['tool'], 'counts': counts,
              'exit': max(part['exit'] for part in parts),
              'passed': all(part['passed'] is True for part in parts),
              'started_at': min(part['started_at'] for part in parts),
              'finished_at': max(part['finished_at'] for part in parts),
              'browser_parts': parts}
    if any('quarantine' in part for part in parts):
        records = [part.get('quarantine', {}) for part in parts]
        recorded_cases = {}
        for record in records:
            for case in record.get('cases', []):
                if case['case'] not in recorded_cases or case['passed'] is not None:
                    recorded_cases[case['case']] = case['passed']
        result['quarantine'] = {
            'cases': [{'case': name, 'passed': passed} for name, passed in recorded_cases.items()],
            'held': [case for record in records for case in record.get('held', [])],
            'unheld': [case for record in records for case in record.get('unheld', [])],
            'green': all(part['passed'] is True or record.get('green') is True and not record.get('refused')
                         for part, record in zip(parts, records)),
        }
    return result
