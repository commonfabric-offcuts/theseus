#!/usr/bin/python3 -I
"""Start a stopped runner with its canonical argv and optional extra arguments."""
from __future__ import annotations

import hashlib
import json
import pathlib
import sys
import time

KIT = pathlib.Path(__file__).resolve().parent
REPLACED_OPTIONS = {'--resume-version', '--resume-reason', '--seat-template'}


def validate_argv(argv):
    if not isinstance(argv, list) or not argv or any(
            not isinstance(arg, str) or not arg or '\0' in arg for arg in argv):
        raise ValueError('restart argv must contain only non-empty strings')


def restart_argv(recorded, extra):
    validate_argv(recorded)
    base = []
    args = iter(recorded)
    for arg in args:
        option, separator, value = arg.partition('=')
        if option not in REPLACED_OPTIONS:
            base.append(arg)
            continue
        if not separator:
            value = next(args, '')
        if not value or value.startswith('--'):
            raise ValueError(f'recorded restart argv is missing the value for {option}')
    validate_argv(base)
    argv = base + extra
    validate_argv(argv)
    return argv


def restart_context(last):
    source_path = last / 'source.json'
    source = json.loads(source_path.read_text()) if source_path.exists() else None
    if source is not None and not isinstance(source, dict):
        raise ValueError('the recorded runner source must be an object')
    next_number = int(last.name.rpartition('-')[2]) + 1
    return source, last.with_name(f'run-runner-{next_number:02d}')


def main(extra):
    sys.path.insert(0, str(KIT))
    import config as landing

    coordinator = pathlib.Path(landing.get('coordinator'))
    guard = json.loads((coordinator / landing.get('guard')).read_text())
    assert hashlib.sha256(pathlib.Path(guard['tool']).read_bytes()).hexdigest() == guard['tool_sha256']
    for relative, digest in guard['verified_file_sha256'].items():
        assert hashlib.sha256((pathlib.Path(guard['checkout']) / relative).read_bytes()).hexdigest() == digest
    sys.path.insert(0, guard['checkout'])
    from tools import deploy as deployment

    config = deployment.load_config(str(coordinator / 'deploy-trains.json'))
    last = deployment.run_dirs(config, 'runner')[-1]
    launch = json.loads((last / 'launch.json').read_text())
    final = (last / 'stdout.log').read_text().splitlines()[-1]
    assert json.loads(final).get('status') in ('stopped', 'fatal_unsaved', 'exited', 'ownership_lost'), final
    prev_pid = json.loads((last / 'pid.json').read_text())['pid']
    assert deployment.identity(prev_pid) is None, 'the previous runner is still alive'
    argv = restart_argv(launch['argv'], extra)
    source, run_dir = restart_context(last)
    print('previous', last.name, 'pid', prev_pid, '| new', run_dir.name, '| argv tail', argv[-8:])
    proc = deployment.start(config, launch['revision'], argv, run_dir,
                            {'pid': prev_pid, 'restarted_from': last.name, 'extra': extra}, source=source)
    first = deployment.wait_line(run_dir / 'stdout.log', proc)
    print('first line:', first)
    time.sleep(5)
    print('alive:', proc.poll() is None)
    print((run_dir / 'stdout.log').read_text()[-600:])


if __name__ == '__main__':
    main(sys.argv[1:])
