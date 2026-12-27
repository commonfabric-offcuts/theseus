"""Lane runs and landings share flocks on one Mac (1195), driven through the real command."""
from __future__ import annotations

from contextlib import ExitStack, nullcontext
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from tools import lane_lock

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / 'tools' / 'lane_lock.py'
WAIT = 10.0


def held_command(marker, release, code=0, *, signal_marker=None, log_stderr=False):
    """A child that marks that it started, then holds until the release file exists."""
    return [sys.executable, '-c',
            'import os,sys,time\n'
            'if sys.argv[4]:\n'
            '    import signal\n'
            '    def mark_signal(*_):\n'
            '        open(sys.argv[4], "w").close()\n'
            '    signal.signal(signal.SIGTERM, mark_signal)\n'
            'if sys.argv[5] == "1":\n'
            '    os.write(2, b"child diagnostic\\n")\n'
            'open(sys.argv[1],"w").write(str(os.getpid()))\n'
            'while not os.path.exists(sys.argv[2]): time.sleep(0.02)\n'
            'sys.exit(int(sys.argv[3]))', str(marker), str(release), str(code),
            str(signal_marker or ''), str(int(log_stderr))]


class LaneLockTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.env = dict(os.environ, THESEUS_LOCK_DIR=str(self.dir / 'locks'))
        self.procs = []

    def tearDown(self):
        for proc in self.procs:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            if proc.stderr:
                proc.stderr.close()
        # A held child outlives a wrapper killed with SIGKILL; end it by the pid it wrote.
        for marker in self.dir.glob('*.started'):
            try:
                os.kill(int(marker.read_text() or 0), signal.SIGKILL)
            except (ValueError, ProcessLookupError):
                pass
        self.tmp.cleanup()

    def start(self, action, label, name, code=0, cwd=None, *, background=False, stderr=subprocess.PIPE,
              signal_marker=None):
        marker, release = self.dir / (name + '.started'), self.dir / (name + '.release')
        mode = ['--background'] if background else []
        command = held_command(marker, release, code, signal_marker=signal_marker)
        proc = subprocess.Popen(
            [sys.executable, str(TOOL), action, *mode, '--label', label, '--', *command],
            env=self.env, cwd=cwd, stderr=stderr, text=True,
        )
        self.procs.append(proc)
        return proc, marker, release

    def until(self, condition, what):
        deadline = time.monotonic() + WAIT
        while time.monotonic() < deadline:
            if condition():
                return
            time.sleep(0.02)
        self.fail('timed out waiting until ' + what)

    def stays(self, condition, what, seconds=0.6):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            self.assertTrue(condition(), what)
            time.sleep(0.02)

    def stderr_so_far(self, proc):
        """What a wrapper has said so far, read from its still-open stderr without blocking."""
        fd = proc.stderr.fileno()
        os.set_blocking(fd, False)
        try:
            chunk = os.read(fd, 65536).decode(errors='replace')
        except BlockingIOError:
            chunk = ''
        proc.said = getattr(proc, 'said', '') + chunk
        return proc.said

    def status(self):
        return subprocess.run([sys.executable, str(TOOL), 'status'], env=self.env, capture_output=True, text=True, check=True).stdout

    def test_a_run_returns_its_command_exit_code_and_shows_in_status_while_it_runs(self):
        proc, marker, release = self.start('run', '1174 green', 'one', code=3)
        self.until(marker.exists, 'the run starts')
        self.assertIn('1174 green', self.status())
        release.touch()
        self.assertEqual(proc.wait(WAIT), 3)
        self.assertNotIn('1174 green', self.status())
        log = Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-holds.jsonl'
        hold = json.loads(log.read_text())
        self.assertEqual((hold['label'], hold['slot'], hold['pid']), ('1174 green', 'run-slot-0', proc.pid))
        self.assertGreater(hold['duration_ms'], 0)
        self.assertFalse(hold['landing_pending'])

    def test_slot_duration_uses_monotonic_time_after_admission_and_warns_strictly_over_five_minutes(self):
        directory = Path(self.env['THESEUS_LOCK_DIR'])
        directory.mkdir()
        warnings = []
        real_write = os.write

        def observe(fd, data):
            if fd == 2:
                self.assertIsNone(lane_lock.holder(directory / 'run-slot-0'))
                lane_lock.Held(directory / 'landing-running', fcntl.LOCK_EX, blocking=False).release()
                warnings.append(data)
                raise BrokenPipeError()
            return real_write(fd, data)

        with patch.dict(os.environ, self.env, clear=True), patch.object(lane_lock, 'run_child', return_value=9), \
                patch.object(lane_lock, 'test_environment', return_value=nullcontext(({}, ()))), \
                patch.object(lane_lock.select, 'select', return_value=([], [2], [])), \
                patch.object(lane_lock.os, 'write', side_effect=observe):
            for elapsed in (299_999_999_999, 300_000_000_000, 300_000_000_001):
                with patch.object(lane_lock.time, 'monotonic_ns', side_effect=[12345, 12345 + elapsed]):
                    self.assertEqual(lane_lock.run('boundary', ['fixture']), 9)
        rows = [json.loads(line) for line in (directory / 'run-slot-holds.jsonl').read_text().splitlines()]
        self.assertEqual([r['duration_ms'] for r in rows], [299999, 300000, 300000])
        self.assertEqual([r['long_hold'] for r in rows], [False, False, True])
        self.assertEqual(len(warnings), 1)
        self.assertIn(b'boundary', warnings[0])

    def test_unwritable_hold_log_does_not_change_child_status(self):
        (Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-holds.jsonl').mkdir(parents=True)
        proc, marker, release = self.start('run', 'no log', 'no-log', code=7)
        self.until(marker.exists, 'the child starts')
        release.touch()
        self.assertEqual(proc.wait(WAIT), 7)
        self.assertIn('run-slot-0: free', self.status())

    def test_background_priority_is_inherited_and_recorded(self):
        current = os.getpriority(os.PRIO_PROCESS, 0)
        priority_log = Path(self.env['THESEUS_LOCK_DIR']) / 'run-priorities.jsonl'
        probe = [
            sys.executable, '-I', '-c',
            'import json, os, pathlib, subprocess, sys; '
            'slot = pathlib.Path(os.environ["THESEUS_LOCK_DIR"]) / "run-slot-0"; '
            'priority = os.getpriority(os.PRIO_PROCESS, 0); '
            'child = subprocess.check_output([sys.executable, "-I", "-c", '
            '"import os; print(os.getpriority(os.PRIO_PROCESS, 0))"], text=True); '
            'print(json.dumps([priority, int(child), json.loads(slot.read_text())["nice"]]))',
        ]
        cases = [
            (current, False),
            (current, True),
            (current, True),
            (max(current, 15), True),
            (max(current, 17), True),
            (max(current, 15), False),
        ]
        expected_receipts = []
        for inherited, background in cases:
            with self.subTest(inherited=inherited, background=background):
                prefix = ['/usr/bin/nice', '-n', str(inherited - current)] if inherited != current else []
                mode = ['--background'] if background else []
                result = subprocess.run(
                    [*prefix, sys.executable, str(TOOL), 'run', *mode, '--label', 'priority fixture', '--', *probe],
                    env=self.env, capture_output=True, text=True, check=True, timeout=WAIT,
                )
                expected = max(inherited, 15) if background else inherited
                self.assertEqual(json.loads(result.stdout), [expected] * 3)
                expected_receipts.append(('priority fixture', expected, background))
        receipts = [json.loads(line) for line in priority_log.read_text().splitlines()]
        self.assertEqual([(row['label'], row['nice'], row['background']) for row in receipts], expected_receipts)
        self.assertEqual(os.getpriority(os.PRIO_PROCESS, 0), current)

    def test_background_is_only_a_run_option(self):
        result = subprocess.run(
            [sys.executable, str(TOOL), 'landing', '--background', '--label', 'refused', '--', 'true'],
            env=self.env, capture_output=True, text=True, timeout=WAIT,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn('unrecognized arguments: --background', result.stderr)

    def test_closed_priority_log_keeps_supervising_the_child(self):
        for background in (False, True):
            with self.subTest(background=background):
                label = 'closed priority log {}'.format(background)
                signal_marker = self.dir / '{}.forwarded'.format(background)
                reader, writer = os.pipe()
                os.close(reader)
                try:
                    proc, marker, release = self.start('run', label, str(background), code=3,
                                                       background=background, stderr=writer,
                                                       signal_marker=signal_marker)
                finally:
                    os.close(writer)
                self.until(marker.exists, 'the silent command starts')
                self.assertIsNone(proc.poll(), 'the wrapper stays with the command after logging fails')
                self.assertIn(label, self.status())
                proc.send_signal(signal.SIGTERM)
                self.until(signal_marker.exists, 'the wrapper forwards SIGTERM to its child')
                release.touch()
                self.assertEqual(proc.wait(WAIT), 3)
                self.assertNotIn(label, self.status())

    def test_missing_stderr_does_not_reuse_a_lane_lock(self):
        inherited = os.getpriority(os.PRIO_PROCESS, 0)
        slot = Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-0'
        for background in (False, True):
            for log_stderr in (False, True):
                with self.subTest(background=background, log_stderr=log_stderr):
                    label = f'missing stderr {int(background)}-{int(log_stderr)}'
                    marker = self.dir / (label + '.started')
                    release = self.dir / (label + '.release')
                    mode = ['--background'] if background else []
                    command = held_command(marker, release, code=3, log_stderr=log_stderr)
                    wrapper = [sys.executable, str(TOOL), 'run', *mode, '--label', label, '--', *command]
                    proc = subprocess.Popen(['/bin/sh', '-c', 'exec "$@" 2>&-', 'sh', *wrapper], env=self.env)
                    self.procs.append(proc)
                    self.until(marker.exists, 'the command starts with stderr closed at wrapper startup')
                    self.assertIn(label, self.status())
                    record = json.loads(slot.read_text())
                    self.assertEqual(record['label'], label)
                    self.assertEqual(record['nice'], max(inherited, 15) if background else inherited)
                    release.touch()
                    self.assertEqual(proc.wait(WAIT), 3)
                    self.assertNotIn(label, self.status())

    def test_full_stderr_does_not_hold_the_slot_after_the_child_exits(self):
        for background in (False, True):
            with self.subTest(background=background):
                reader, writer = os.pipe()
                try:
                    os.set_blocking(writer, False)
                    for chunk in (b'x' * 4096, b'x'):
                        try:
                            while True:
                                os.write(writer, chunk)
                        except BlockingIOError:
                            pass
                    os.set_blocking(writer, True)
                    label = f'full stderr {background}'
                    proc, marker, release = self.start('run', label, str(background), code=3,
                                                       background=background, stderr=writer)
                    self.until(marker.exists, 'the silent child starts with a full stderr pipe')
                    release.touch()
                    self.assertEqual(proc.wait(2), 3)
                    self.assertIn('run-slot-0: free', self.status())
                    subprocess.run([sys.executable, str(TOOL), 'landing', '--label', 'after full stderr',
                                    '--', 'true'], env=self.env, capture_output=True, check=True, timeout=2)
                finally:
                    os.close(writer)
                    os.close(reader)

    def test_queued_run_records_the_priority_it_inherits_after_admission(self):
        inherited = os.getpriority(os.PRIO_PROCESS, 0)
        if inherited >= 19:
            self.skipTest('the wrapper priority must be able to decrease')
        queued_nice = max(inherited + 1, 17)
        directory = Path(self.env['THESEUS_LOCK_DIR'])
        directory.mkdir()
        for background in (False, True):
            with self.subTest(background=background), ExitStack() as held:
                slots = [held.enter_context((directory / f'run-slot-{index}').open('a+')) for index in range(3)]
                for slot in slots:
                    fcntl.flock(slot, fcntl.LOCK_EX)
                label = f'reniced while queued {background}'
                proc, marker, release = self.start('run', label, f'queued-{background}', background=background)
                self.until(lambda: 'all 3 run slots are in use' in self.stderr_so_far(proc), 'the run waits')
                os.setpriority(os.PRIO_PROCESS, proc.pid, queued_nice)
                slots[0].close()
                self.until(marker.exists, 'the re-prioritized run starts')
                self.assertIn(label, self.status())
                observed = os.getpriority(os.PRIO_PROCESS, int(marker.read_text()))
                receipt = json.loads((directory / 'run-slot-0').read_text())
                release.touch()
                self.assertEqual(proc.wait(WAIT), 0)
                self.assertEqual(observed, queued_nice)
                self.assertEqual(receipt['nice'], observed)
                receipts = (directory / 'run-priorities.jsonl').read_text().splitlines()
                self.assertEqual(json.loads(receipts[-1])['nice'], observed)

    def test_commands_can_detect_an_inherited_run_or_landing_admission(self):
        command = [sys.executable, '-I', '-c',
                   'import sys; sys.path.insert(0, sys.argv[1]); '
                   'from tools.lane_lock import inside_admission; print(inside_admission())', str(ROOT)]
        self.assertEqual(subprocess.check_output(command, env=self.env, text=True).strip(), 'False')
        for mode in ('run', 'landing'):
            with self.subTest(mode=mode):
                wrapped = [sys.executable, str(TOOL), mode, '--label', 'inherited fixture', '--', *command]
                self.assertEqual(subprocess.check_output(wrapped, env=self.env, text=True).strip(), 'True')

    def test_a_fourth_run_waits_for_one_of_three_slots(self):
        # Use the hosted layout without opening a profile or sharing live locks.
        seat = self.dir / 'hosted-runner' / 'seats' / 'seat-fixture'
        checkout = seat / 'work' / 'checkout'
        checkout.mkdir(parents=True)
        (seat / 'coder-2-2.profile.json').touch()
        self.env.pop('THESEUS_LANE_SEAT', None)
        log = Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-waits.jsonl'
        runs = [self.start('run', 'lane {}'.format(i), 'run{}'.format(i)) for i in range(3)]
        for _, marker, _ in runs:
            self.until(marker.exists, 'three runs start')
        self.assertFalse(log.exists())
        started_after_ms = time.time_ns() // 1000000
        before_probe_ns = time.monotonic_ns()
        fourth, marker4, release4 = self.start('run', 'lane 3', 'run3', cwd=checkout)
        self.until(lambda: 'all 3 run slots are in use' in self.stderr_so_far(fourth), 'the fourth run waits for a slot')
        started_before_ms = time.time_ns() // 1000000
        self.stays(lambda: not marker4.exists(), 'a fourth run does not start while three hold the slots')
        self.assertFalse(log.exists())
        runs[1][2].touch()
        self.until(marker4.exists, 'the fourth run starts once a slot frees')
        wait, = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertEqual(wait['seat'], 'coder-2-2')
        self.assertFalse(wait['abandoned'])
        self.assertGreaterEqual(wait['started_ms'], started_after_ms)
        self.assertLessEqual(wait['started_ms'], started_before_ms)
        self.assertGreaterEqual(wait['duration_ms'], 600)
        self.assertLessEqual(wait['duration_ms'], (time.monotonic_ns() - before_probe_ns) // 1000000)
        for _, _, release in runs:
            release.touch()
        release4.touch()
        self.assertEqual(fourth.wait(WAIT), 0)

    def test_a_terminated_run_records_the_slot_wait_without_starting_its_child(self):
        runs = [self.start('run', 'lane {}'.format(i), 'cancel{}'.format(i)) for i in range(3)]
        for _, marker, _ in runs:
            self.until(marker.exists, 'three runs start')
        self.env['THESEUS_LANE_SEAT'] = 'coder-2-2'
        started_after_ms = time.time_ns() // 1000000
        fourth, marker, _ = self.start('run', 'cancel while waiting', 'cancel3')
        self.until(lambda: 'all 3 run slots are in use' in self.stderr_so_far(fourth), 'the fourth run waits')
        started_before_ms = time.time_ns() // 1000000
        self.stays(lambda: not marker.exists(), 'the canceled command has no slot', seconds=0.2)
        fourth.terminate()
        self.assertEqual(fourth.wait(WAIT), -signal.SIGTERM)
        self.assertFalse(marker.exists())
        log = Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-waits.jsonl'
        wait, = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertEqual(wait['seat'], 'coder-2-2')
        self.assertTrue(wait['abandoned'])
        self.assertGreaterEqual(wait['started_ms'], started_after_ms)
        self.assertLessEqual(wait['started_ms'], started_before_ms)
        self.assertGreaterEqual(wait['duration_ms'], 200)
        for _, _, release in runs:
            release.touch()

    def test_a_landing_waits_for_open_runs_and_holds_new_runs_until_it_ends(self):
        run, run_marker, run_release = self.start('run', '1190 consumers', 'open')
        self.until(run_marker.exists, 'the open run starts')
        land, land_marker, land_release = self.start('landing', '398 1160', 'land')
        self.until(lambda: '398 1160' in self.status(), 'the landing is pending')
        late, late_marker, late_release = self.start('run', '1194 repair', 'late')
        self.stays(lambda: not land_marker.exists(), 'the landing does not start while a run is open')
        self.stays(lambda: not late_marker.exists(), 'a run started after the landing does not start before it')
        run_release.touch()
        self.until(land_marker.exists, 'the landing starts once the open run ends')
        self.stays(lambda: not late_marker.exists(), 'the late run still waits while the landing runs')
        land_release.touch()
        self.assertEqual(land.wait(WAIT), 0)
        self.until(late_marker.exists, 'the late run starts once the landing ends')
        late_release.touch()
        self.assertEqual(late.wait(WAIT), 0)
        self.assertEqual(run.wait(WAIT), 0)
        self.assertIn('with a landing pending', run.stderr.read())
        log = Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-holds.jsonl'
        holds = {r['label']: r for r in map(json.loads, log.read_text().splitlines())}
        self.assertTrue(holds['1190 consumers']['landing_pending'])
        self.assertFalse(holds['1194 repair']['landing_pending'])
        self.assertNotIn('398 1160', holds)
        self.assertFalse((Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-waits.jsonl').exists())

    def test_a_run_waiting_for_a_slot_does_not_start_while_a_landing_is_pending(self):
        runs = [self.start('run', 'lane {}'.format(i), 'w{}'.format(i)) for i in range(3)]
        for _, marker, _ in runs:
            self.until(marker.exists, 'three runs start')
        before_two_waits_ns = time.monotonic_ns()
        fourth, marker4, release4 = self.start('run', 'lane 3', 'w3')
        self.until(lambda: 'all 3 run slots are in use' in self.stderr_so_far(fourth), 'the fourth run waits for a slot')
        land, land_marker, land_release = self.start('landing', '403 1197', 'wland')
        self.until(lambda: '403 1197' in self.status(), 'the landing is pending')
        runs[0][2].touch()
        # A run retries the slots once a second, so the window outlasts a retry.
        self.stays(lambda: not marker4.exists(), 'a run that was waiting for capacity does not take a freed slot while a landing is pending', seconds=2.5)
        runs[1][2].touch()
        runs[2][2].touch()
        self.until(land_marker.exists, 'the landing starts once the open runs end')
        self.stays(lambda: not marker4.exists(), 'the waiting run still waits while the landing runs')
        directory = Path(self.env['THESEUS_LOCK_DIR'])
        log = directory / 'run-slot-waits.jsonl'
        self.assertFalse(log.exists(), 'the first interval stays with the waiting run')
        # Occupy all slots directly to force another slot wait when the gate opens.
        with ExitStack() as stack:
            slots = [stack.enter_context((directory / 'run-slot-{}'.format(i)).open('r+')) for i in range(3)]
            for slot in slots:
                fcntl.flock(slot, fcntl.LOCK_EX)
            land_release.touch()
            self.assertEqual(land.wait(WAIT), 0)
            self.until(lambda: self.stderr_so_far(fourth).count('all 3 run slots are in use') == 2,
                       'the same run waits for a slot again')
            self.assertFalse(marker4.exists())
            slots[0].close()
            self.until(marker4.exists, 'the waiting run starts once a slot is free')
        elapsed_ms = (time.monotonic_ns() - before_two_waits_ns) // 1000000
        wait, = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertFalse(wait['abandoned'])
        self.assertGreaterEqual(wait['duration_ms'], 1900)
        self.assertLess(wait['duration_ms'], elapsed_ms - 500, 'exclude the time spent behind the landing')
        release4.touch()
        self.assertEqual(fourth.wait(WAIT), 0)

    def test_a_killed_wrapper_keeps_its_slot_until_its_command_dies(self):
        runs = [self.start('run', 'lane {}'.format(i), 'k{}'.format(i), background=i == 0) for i in range(3)]
        for _, marker, _ in runs:
            self.until(marker.exists, 'three runs start')
        os.kill(runs[0][0].pid, signal.SIGKILL)
        runs[0][0].wait(WAIT)
        fourth, marker4, release4 = self.start('run', 'after kill', 'k3')
        self.stays(lambda: not marker4.exists(), 'a run whose wrapper was killed still holds its slot while its command runs')
        os.kill(int(runs[0][1].read_text()), signal.SIGKILL)
        self.until(marker4.exists, 'the slot is free once the orphaned command dies too')
        for _, _, release in runs:
            release.touch()
        release4.touch()
        self.assertEqual(fourth.wait(WAIT), 0)

    def test_a_killed_landing_wrapper_keeps_runs_out_until_its_command_ends(self):
        land, land_marker, land_release = self.start('landing', '399 1190', 'kland')
        self.until(land_marker.exists, 'the landing starts')
        os.kill(land.pid, signal.SIGKILL)
        land.wait(WAIT)
        run, run_marker, run_release = self.start('run', '1174 green', 'krun')
        self.stays(lambda: not run_marker.exists(), 'no run starts while the orphaned landing command runs')
        land_release.touch()
        self.until(run_marker.exists, 'the run starts once the landing command ends')
        run_release.touch()
        self.assertEqual(run.wait(WAIT), 0)

    def test_a_landing_with_no_open_runs_starts_at_once(self):
        land, marker, release = self.start('landing', '399 1174', 'alone')
        self.until(marker.exists, 'the landing starts')
        self.assertIn('landing-running: 399 1174', self.status())
        release.touch()
        self.assertEqual(land.wait(WAIT), 0)
        self.assertIn('landing-running: free', self.status())


if __name__ == '__main__':
    unittest.main()
