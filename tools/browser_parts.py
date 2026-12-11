from __future__ import annotations

"""Plan and join native browser parts without losing their identities."""

from tools import compose_parts

BOUNDARIES = {
    'native-rail': 'rail item 944 laptop light:',
    'native-webkit-rail': 'rail item 944 laptop light:',
    'native-notebook': 'notebook item 644 390 light normal page:',
    'native-webkit-notebook': 'notebook item 644 390 light normal page:',
}
MODES = frozenset(BOUNDARIES)


def indices(name):
    return compose_parts.indices() if name == compose_parts.MODE else [1, 2]


def assignment(parts, steps):
    """Validate the mode-to-half mapping for one job."""
    if not isinstance(parts, dict) or any(
            name not in MODES | {compose_parts.MODE} or name not in steps or type(index) is not int or index not in indices(name)
            for name, index in parts.items()):
        raise ValueError('invalid browser half assignment')
    return parts


def planned_parts(plan):
    """Return logical split modes, rejecting missing halves or a second whole run."""
    parts, whole = {}, set()
    for job in plan:
        steps = job['steps']
        steps = steps.split(',') if isinstance(steps, str) else steps
        selected = assignment(job.get('browser_parts', {}), steps)
        whole.update(set(steps) - set(selected))
        for name, index in selected.items():
            if name == compose_parts.MODE and job != compose_parts.jobs()[index - 1]:
                raise ValueError('Compose job differs from the reviewed dedicated shard')
            parts.setdefault(name, []).append(index)
    if set(parts) & whole or any(sorted(observed) != indices(name) for name, observed in parts.items()):
        raise ValueError('browser mode needs exactly its planned parts')
    return set(parts)


def case_names(name, part, index):
    """Give the exact ordered identities owed by this producer receipt."""
    if (not isinstance(part, dict) or set(part) != {'index', 'inventory', 'split'}
            or type(part['index']) is not int or part['index'] != index):
        raise ValueError('wrong browser half in the case report')
    names, split = part['inventory'], part['split']
    if (not isinstance(names, list) or any(not isinstance(name, str) or not name for name in names)
            or len(set(names)) != len(names) or type(split) is not int or not 0 < split < len(names)):
        raise ValueError('invalid browser case inventory')
    boundary = BOUNDARIES[name]
    if [at for at, case in enumerate(names) if case.startswith(boundary)] != [split]:
        raise ValueError('browser half does not use the reviewed boundary')
    return names[:split] if index == 1 else names[split:]


def check_command(name, step, index, native):
    argv = step.get('argv')
    if (not isinstance(argv, list) or len(argv) != 6 + len(native.flags)
            or argv[1] != native.harness or argv[4:] != [*native.flags, '', str(index)]):
        raise ValueError(name + ': wrong browser partition arguments')


def reviewed_cases(name, step, index, native, report, inventory, *, report_bytes=None, read_source=None):
    """Bind one original producer half to a separately reviewed case list."""
    check_command(name, step, index, native)
    if name == compose_parts.MODE:
        rows = compose_parts.read_part(report, step.get('browser_part'), index, report_bytes=report_bytes,
                                       read_source=read_source)
        reviewed = {row['name']: row for row in inventory}
        if len(reviewed) != len(inventory) or any(row['name'] not in reviewed for row in rows):
            raise ValueError(name + ': unreviewed Compose case')
        return [reviewed[row['name']] for row in rows]
    part = report.get('browserPart')
    if part != step.get('browser_part'):
        raise ValueError(name + ': browser report differs from shard')
    selected = case_names(name, part, index)
    reviewed = {row['name']: row for row in inventory}
    if (len(reviewed) != len(inventory) or set(reviewed) != set(part['inventory'])
            or report.get('bodyCompleted') is not True or report.get('bodyError') is not None
            or [row['name'] for row in report['results']] != selected):
        raise ValueError(name + ': incomplete or unreviewed browser half')
    return [reviewed[one] for one in selected]


def join(name, parts):
    """Build the logical result from all assigned case partitions."""
    ordered = sorted(parts, key=lambda step: step['browser_part']['index'])
    expected = indices(name)
    details = [part['browser_part'] for part in ordered]
    if [detail['index'] for detail in details] != expected:
        raise ValueError(name + ': incomplete or duplicated browser parts')
    if name == compose_parts.MODE:
        for part, detail in zip(ordered, details):
            count = part['counts']
            if (count['tests'] != compose_parts.size(detail['index'], detail)
                    or count['pass'] + count['fail'] != count['tests']
                    or len(count['failed']) != count['fail'] or len(set(count['failed'])) != count['fail']):
                raise ValueError(name + ': Compose counts disagree with the assigned cases')
    else:
        cases = [case_names(name, part, index) for part, index in zip(details, expected)]
        if details[0]['inventory'] != details[1]['inventory'] or details[0]['split'] != details[1]['split']:
            raise ValueError(name + ': browser inventories disagree')
        for part, names in zip(ordered, cases):
            counts = part['counts']
            if (counts['tests'] != len(names) or counts['pass'] + counts['fail'] != len(names)
                    or len(counts['failed']) != counts['fail'] or not set(counts['failed']) <= set(names)):
                raise ValueError(name + ': browser counts disagree with the assigned half')
    counts = {key: sum(part['counts'][key] for part in ordered) for key in ('tests', 'pass', 'fail')}
    counts['failed'] = [case for part in ordered for case in part['counts']['failed']]
    counts['browser_closed'] = all(part['counts']['browser_closed'] is True for part in ordered)
    case_lines = [line for part in ordered for line in part['counts'].get('case_lines', [])]
    if case_lines:
        counts['case_lines'] = case_lines
    result = {'name': name, 'tool': ordered[0]['tool'], 'counts': counts,
              'exit': max(part['exit'] for part in ordered),
              'passed': all(part['passed'] is True for part in ordered),
              'started_at': min(part['started_at'] for part in ordered),
              'finished_at': max(part['finished_at'] for part in ordered),
              'browser_parts': ordered}
    if any('quarantine' in part for part in ordered):
        records = [part.get('quarantine', {}) for part in ordered]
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
                         for part, record in zip(ordered, records)),
        }
    return result
