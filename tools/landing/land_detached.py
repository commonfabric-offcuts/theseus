"""Launch a landing in a detached session that survives any runner stop."""
import argparse
import json
import os
import shlex
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SCRIPT = Path(__file__).resolve()
sys.path.insert(0, str(SCRIPT.parent))
import config  # noqa: E402


def require_detached(folder):
    group = os.getpgrp()
    worker_command = f' {SCRIPT} --worker {folder} '
    if os.getsid(0) == group:
        try:
            leader = subprocess.run(['/bin/ps', '-ww', '-p', str(group), '-o', 'ppid=', '-o', 'command='],
                                    capture_output=True, text=True, timeout=5, check=True)
            identity = leader.stdout.strip().split(maxsplit=1)
            if len(identity) == 2 and identity[0] == '1' and worker_command in f' {identity[1]} ':
                return
        except (OSError, subprocess.SubprocessError):
            pass
    command = shlex.join(['/usr/bin/python3', '-I', str(SCRIPT), str(folder)])
    raise RuntimeError('Landings require a detached worker. Launch it with ' + command)


def worker(folder, log):
    status = 2
    try:
        deadline = time.monotonic() + 5
        while os.getppid() != 1 and time.monotonic() < deadline:
            time.sleep(0.05)
        require_detached(folder)
        spec = json.loads((folder / 'SPEC.json').read_text())
        item = str(spec['items'][0])
        if spec.get('kind', 'ordinary') == 'ordinary':
            work = config.get('work')
            group = 'source_piece_ids' in spec
            if group:
                from release_group import group_folder
                expected = group_folder(work, spec)
            else:
                expected = Path(work).resolve() / (item + '-land')
            if folder != expected:
                raise RuntimeError('The landing folder must be ' + str(expected))
            command = ['/bin/bash', str(SCRIPT.with_name('land_ordinary.sh')), item, spec['wt']]
            if group:
                command.append(str(folder))
        else:
            command = [sys.executable, '-I', str(SCRIPT.parent.parent / 'lane_lock.py'),
                       'landing', '--label', f"{spec['release']} {item}", '--',
                       sys.executable, '-I', str(SCRIPT.with_name('land.py')), str(folder)]
        status = subprocess.run(command, check=False).returncode
    finally:
        receipt = log.with_suffix('.exit')
        temp = receipt.with_suffix('.exit.tmp')
        temp.write_text(str(status) + '\n')
        temp.replace(receipt)
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--worker', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('folder', type=Path)
    parser.add_argument('log', type=Path, nargs='?', help=argparse.SUPPRESS)
    args = parser.parse_args()
    folder = args.folder.resolve()
    if args.worker:
        if args.log is None:
            parser.error('The worker needs a log path')
        return worker(folder, args.log)
    if not (folder / 'SPEC.json').is_file():
        parser.error('The folder must contain SPEC.json')
    environment = dict(os.environ)
    environment.pop('LANDING_LOCK_HELD', None)
    with tempfile.NamedTemporaryFile(prefix='landing-', suffix='.log', dir=folder, delete=False) as log:
        child = subprocess.Popen(
            [sys.executable, '-I', str(SCRIPT), '--worker', str(folder), log.name],
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
            env=environment)
    log_path = Path(log.name)
    print(f'Landing worker {child.pid}. Output goes to {log_path}. Exit receipt goes to {log_path.with_suffix(".exit")}.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
