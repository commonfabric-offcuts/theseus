"""Plan and join both halves of a native browser mode without losing its identity."""

BOUNDARIES = {
    'native-rail': 'rail item 944 laptop light:',
    'native-webkit-rail': 'rail item 944 laptop light:',
    'native-notebook': 'notebook item 644 390 light normal page:',
    'native-webkit-notebook': 'notebook item 644 390 light normal page:',
    'native-reading': 'reading dossier look overlaps visible cards by 12px',
    'native-webkit-reading': 'reading dossier look overlaps visible cards by 12px',
}
MODES = frozenset(BOUNDARIES)


def assignment(parts, steps):
    """Validate the mode-to-half mapping for one job."""
    if not isinstance(parts, dict) or any(
            name not in MODES or name not in steps or type(index) is not int or index not in (1, 2)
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
            parts.setdefault(name, []).append(index)
    if set(parts) & whole or any(sorted(indices) != [1, 2] for indices in parts.values()):
        raise ValueError('browser mode needs exactly its two planned halves')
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


def reviewed_cases(name, step, index, native, report, inventory):
    """Bind one original producer half to a separately reviewed case list."""
    argv = step.get('argv')
    if (not isinstance(argv, list) or len(argv) != 6 + len(native.flags)
            or argv[1] != native.harness or argv[4:] != [*native.flags, '', str(index)]):
        raise ValueError(name + ': wrong browser partition arguments')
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
    """Build the logical result from two complete, disjoint case inventories."""
    first, second = sorted(parts, key=lambda step: step['browser_part']['index'])
    details = [part['browser_part'] for part in (first, second)]
    cases = [case_names(name, part, index) for index, part in enumerate(details, 1)]
    if details[0]['inventory'] != details[1]['inventory'] or details[0]['split'] != details[1]['split']:
        raise ValueError(name + ': browser inventories disagree')
    for part, expected in zip((first, second), cases):
        counts = part['counts']
        if (counts['tests'] != len(expected) or counts['pass'] + counts['fail'] != len(expected)
                or len(counts['failed']) != counts['fail'] or not set(counts['failed']) <= set(expected)):
            raise ValueError(name + ': browser counts disagree with the assigned half')
    counts = {key: sum(part['counts'][key] for part in (first, second)) for key in ('tests', 'pass', 'fail')}
    counts['failed'] = first['counts']['failed'] + second['counts']['failed']
    counts['browser_closed'] = all(part['counts']['browser_closed'] is True for part in (first, second))
    case_lines = [line for part in (first, second) for line in part['counts'].get('case_lines', [])]
    if case_lines:
        counts['case_lines'] = case_lines
    result = {'name': name, 'tool': first['tool'], 'counts': counts,
              'exit': max(part['exit'] for part in (first, second)),
              'passed': all(part['passed'] is True for part in (first, second)),
              'started_at': min(part['started_at'] for part in (first, second)),
              'finished_at': max(part['finished_at'] for part in (first, second)),
              'browser_parts': [first, second]}
    if any('quarantine' in part for part in (first, second)):
        records = [part.get('quarantine', {}) for part in (first, second)]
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
                         for part, record in zip((first, second), records)),
        }
    return result
