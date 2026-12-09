"""Find the Node major used by this carry's GitHub Checks producer."""
from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
import sys

WORKFLOW = '.github/workflows/checks.yml'
VERSION = re.compile(r'v([1-9][0-9]*)\.[0-9]+\.[0-9]+')
KEY = r'[A-Za-z_][A-Za-z0-9_-]*'
MAPPING = re.compile(rf""" *(?:({KEY})|'({KEY})'|"({KEY})") *:(?= |$)(.*)""")


def blocks(lines):
    """Separate the entries of one YAML block by their shared indentation."""
    if not lines:
        return []
    indent = min(len(line) - len(line.lstrip(' ')) for line in lines)
    starts = [i for i, line in enumerate(lines) if len(line) - len(line.lstrip(' ')) == indent]
    return [lines[first:last] for first, last in zip(starts, starts[1:] + [len(lines)])]


def fields(lines):
    entries = {}
    for head, *body in blocks(lines):
        match = MAPPING.fullmatch(head)
        if not match:
            raise ValueError('expected literal YAML mapping keys')
        key = match[1] or match[2] or match[3]
        if key in entries:
            raise ValueError(f'{key} occurs more than once')
        scalar = re.split(r'\s+#', match[4], maxsplit=1)[0].strip()
        if scalar[:1] in ("'", '"') and scalar[-1:] == scalar[:1]:
            scalar = scalar[1:-1]
        entries[key] = scalar, body
    return entries


def section(entries, key):
    scalar, body = entries.get(key, ('', []))
    if scalar or not body:
        raise ValueError(f'expected a {key}: block')
    return body


def hosted_major(workflow):
    # This is the checked-in producer's block form, with a literal major.
    # Refuse an expression, range, or ambiguous setup step before using Node.
    lines = [line for line in workflow.splitlines() if line.strip() and not line.lstrip().startswith('#')]
    jobs = fields(section(fields(lines), 'jobs'))
    job = fields(section(jobs, 'check'))
    steps = section(job, 'steps')
    versions = []
    for head, *body in blocks(steps):
        start = len(head) - len(head.lstrip(' '))
        if head[start:start + 2] != '- ':
            raise ValueError('expected block steps in jobs.check')
        step = fields([' ' * (start + 2) + head[start + 2:]] + body)
        action, continuation = step.get('uses', ('', []))
        if 'uses' in step and (continuation or not re.fullmatch(r'[a-zA-Z0-9_.@:/+-]+', action)):
            raise ValueError('expected a literal action reference in jobs.check')
        if re.fullmatch(r'actions/setup-node@[^\s]+', action, flags=re.IGNORECASE):
            if 'if' in step or step.get('continue-on-error', ('false', [])) != ('false', []):
                raise ValueError('the actions/setup-node step in jobs.check must be unconditional and required')
            major, continuation = fields(section(step, 'with')).get('node-version', ('', []))
            if continuation:
                raise ValueError('the node-version for actions/setup-node must be a single-line literal')
            versions.append(major)
    if len(versions) != 1 or not re.fullmatch(r'[1-9][0-9]*', versions[0]):
        raise ValueError('expected one actions/setup-node step with a literal node-version major in jobs.check')
    return versions[0]


def available_nodes(configured):
    choices = [Path(configured)] if configured else [Path(directory) / 'node' for directory in os.get_exec_path()]
    seen = set()
    for choice in choices:
        if not choice.is_absolute() or not choice.is_file() or not os.access(choice, os.X_OK):
            continue
        node = choice.resolve()
        if node not in seen and '\n' not in str(node) and '\r' not in str(node):
            seen.add(node)
            yield node


def resolve(major, configured):
    for node in available_nodes(configured):
        try:
            version = subprocess.check_output((str(node), '--version'), text=True, stderr=subprocess.DEVNULL,
                                              timeout=5).strip()
        except (OSError, UnicodeError, subprocess.SubprocessError):
            continue
        parsed = VERSION.fullmatch(version)
        if parsed and parsed[1] == major:
            return node, version
    source = f' at comparison_node={configured}' if configured else ' on PATH'
    raise ValueError(f'Node.js {major}, required by {WORKFLOW}, is unavailable{source}. '
                     f'Install Node.js {major} from https://nodejs.org/en/download, then put its bin directory '
                     'on PATH or set comparison_node to its absolute executable in the landing config.')


def main(repo, head, configured):
    try:
        workflow = subprocess.check_output(('git', '-C', repo, 'show', f'{head}:{WORKFLOW}'),
                                           text=True, stderr=subprocess.DEVNULL)
    except (OSError, UnicodeError, subprocess.SubprocessError):
        raise SystemExit(f'REFUSED: could not read {WORKFLOW} from carry {head}')
    try:
        major = hosted_major(workflow)
    except ValueError as error:
        raise SystemExit(f'REFUSED: {WORKFLOW} in carry {head}: {error}') from error
    try:
        node, version = resolve(major, configured)
    except (ValueError, OSError, RuntimeError) as error:
        raise SystemExit(f'REFUSED: {error}') from error
    print(node)
    print(version)


if __name__ == '__main__':
    main(*sys.argv[1:])
