"""Lane runs and landings share flocks on one Mac (1195), driven through the real command."""
from __future__ import annotations

from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / 'tools' / 'lane_lock.py'
WAIT = 10.0
sys.path.insert(0, str(ROOT))
from tools import lane_lock  # noqa: E402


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
        self.locks = Path(self.env['THESEUS_LOCK_DIR'])
        self.locks.mkdir()
        self.configure(spacing_ms=0)  # Existing capacity and signal tests do not exercise spacing.

    def configure(self, **settings):
        temporary = self.locks / 'new.json'
        temporary.write_text(json.dumps(settings))
        temporary.replace(self.locks / 'run-admission.json')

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
                os.kill(int(marker.read_text()), signal.SIGKILL)
            except (ValueError, ProcessLookupError):
                pass
        self.tmp.cleanup()

    def start(self, action, label, name, code=0, cwd=None, *, background=False, stderr=subprocess.PIPE,
              signal_marker=None, kit=None):
        marker, release = self.dir / (name + '.started'), self.dir / (name + '.release')
        mode = ['--background'] if background else []
        command = held_command(marker, release, code, signal_marker=signal_marker)
        wrapper = [sys.executable, str(TOOL), action, *mode, '--label', label, '--', *command]
        if kit:
            self.assertEqual((action, background), ('run', False))
            # Launch the installed copy through the real group's command builder.
            (kit / 'hold.py').write_text(command[2])
            wrapper = [sys.executable, '-I', '-c',
                       'import os, sys; sys.path.insert(0, sys.argv[1]); import release_group; '
                       'cmd = release_group.lane_command(sys.argv[2], "hold.py", *sys.argv[3:]); '
                       'os.execv(cmd[0], cmd)', str(kit), label, *command[3:]]
        proc = subprocess.Popen(wrapper, env=self.env, cwd=cwd, stderr=stderr, text=True)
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

    def install_kit(self):
        root = self.dir / 'disposable'
        kit = root / 'tools' / 'landing'
        shutil.copytree(TOOL.parent / 'landing', kit, ignore=shutil.ignore_patterns('__pycache__'))
        shutil.copy(TOOL, kit.parent)
        (root / 'aim_next').mkdir()
        shutil.copy(ROOT / 'aim_next' / 'host_work.py', root / 'aim_next')
        return kit

    def assert_free(self, *names):
        with ExitStack() as stack:
            for name in names:
                handle = stack.enter_context((self.locks / name).open('a+'))
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_seats_and_group_comparison_space_concurrent_starts_across_kit_copies(self):
        kit = self.install_kit()
        self.configure(spacing_ms=600)
        runs = [self.start('run', 'seat one', 'first', background=True),
                self.start('run', 'release source', 'kit', kit=kit),
                self.start('run', 'seat two', 'second', background=True)]
        for proc, marker, _ in runs:
            self.until(lambda: marker.exists() or proc.poll() is not None, 'each caller starts')
            self.assertIsNone(proc.poll(), self.stderr_so_far(proc))
        rows = [json.loads(line) for line in (self.locks / 'run-priorities.jsonl').read_text().splitlines()]
        self.assertCountEqual([row['label'] for row in rows], ['seat one', 'seat two', 'release source'])
        for row in rows:
            background = row['label'] != 'release source'
            self.assertEqual(row['background'], background)
            inherited = os.getpriority(os.PRIO_PROCESS, 0)
            self.assertEqual(row['nice'], max(inherited, 15) if background else inherited)
        # The log follows the reservation and includes setup jitter.
        for first, second in zip(rows, rows[1:]):
            self.assertGreaterEqual(second['admitted_ms'] - first['admitted_ms'], 500, rows)
        self.assertFalse((self.locks / 'run-slot-waits.jsonl').exists())
        for proc, _, release in runs:
            release.touch()
            self.assertEqual(proc.wait(WAIT), 0)

    def test_landing_drains_during_default_spacing_and_waiter_rechecks_pending(self):
        kit = self.install_kit()
        (self.locks / 'run-admission.json').unlink()
        run, started, finish = self.start('run', 'seat', 'seat')
        self.until(started.exists, 'the first seat starts immediately')
        stamp = self.locks / 'run-last-admission'
        first = stamp.read_bytes()
        waiting, next_start, next_finish = self.start('run', 'group', 'group', kit=kit)
        self.until(lambda: 'waiting for run spacing' in self.stderr_so_far(waiting), 'the kit waits')
        self.assert_free('run-slot-1', 'run-slot-2', 'landing-pending', 'run-last-admission')
        land, landing, publish = self.start('landing', 'publish', 'landing')
        self.until(lambda: 'publish' in self.status(), 'the landing is pending')
        finish.touch()
        self.assertEqual(run.wait(WAIT), 0)
        self.until(landing.exists, 'the landing drains before cooldown ends')
        self.assert_free('run-slot-0', 'run-slot-1', 'run-slot-2')
        self.configure(spacing_ms=0)
        self.until(lambda: 'landing is pending' in self.stderr_so_far(waiting), 'the kit rechecks the landing')
        self.assertFalse(next_start.exists())
        self.assertEqual(stamp.read_bytes(), first)
        publish.touch()
        self.assertEqual(land.wait(WAIT), 0)
        self.until(next_start.exists, 'the kit proceeds after publication')
        self.assertNotEqual(stamp.read_bytes(), first)
        next_finish.touch()
        self.assertEqual(waiting.wait(WAIT), 0)

    def test_service_startup_keeps_landing_priority_without_waiting_for_test_spacing(self):
        tools = self.install_kit().parent
        # The login jobs use the same gate. Exercise their argv without starting any service.
        (tools / 'setup_instance.py').write_text(
            'from pathlib import Path\nimport sys\nPath(sys.argv[2]).touch()\n')
        self.configure(spacing_ms=25_000)
        seat, started, finish = self.start('run', 'seat', 'seat')
        self.until(started.exists, 'the seat starts')
        finish.touch()
        self.assertEqual(seat.wait(WAIT), 0)
        stamp = self.locks / 'run-last-admission'
        first = stamp.read_bytes()
        land, landing, publish = self.start('landing', 'publishing', 'landing')
        self.until(landing.exists, 'the landing starts')
        for kind in ('server', 'runner'):
            marker = self.dir / kind
            args = [sys.executable, '-I', str(tools / 'lane_lock.py'), 'run', '--label', kind, '--',
                    sys.executable, '-I', str(tools / 'setup_instance.py'), '--config', str(marker),
                    'boot', kind, '--binding', 'a' * 64]
            proc = subprocess.Popen(args, env=self.env, stderr=subprocess.PIPE, text=True)
            self.procs.append(proc)
            if kind == 'server':
                self.until(lambda: 'landing is pending' in self.stderr_so_far(proc), 'boot waits on landing')
                self.assertFalse(marker.exists())
                publish.touch()
                self.assertEqual(land.wait(WAIT), 0)
            self.assertEqual(proc.wait(WAIT), 0)
            self.assertTrue(marker.exists())
            self.assertEqual(stamp.read_bytes(), first)
        # The label alone cannot bypass normal admission.
        waiting, marker, _ = self.start('run', 'server', 'ordinary')
        self.until(lambda: 'waiting for run spacing' in self.stderr_so_far(waiting), 'ordinary run waits')
        waiting.terminate()
        self.assertEqual(waiting.wait(WAIT), -signal.SIGTERM)
        self.assertFalse(marker.exists())
        self.assertEqual(stamp.read_bytes(), first)
        self.assertFalse((self.locks / 'run-slot-waits.jsonl').exists())

    def test_live_runnable_guard_rechecks_without_holding_locks(self):
        self.configure(spacing_ms=0, max_runnable=2)
        waits = []
        def verify_wait(delay):
            self.assertGreater(delay, 0)
            self.assert_free('run-last-admission', 'landing-pending', 'landing-running',
                             'run-slot-0', 'run-slot-1', 'run-slot-2')
            self.assertFalse((self.locks / 'run-last-admission').read_bytes())
        with patch.object(lane_lock.subprocess, 'check_output',
                          side_effect=[b' R+\nR\nSs\nR<\n', b'R\nS\nR+\n']) as sample, \
                patch.object(lane_lock.time, 'sleep', side_effect=verify_wait) as sleep:
            slot, running = lane_lock.admit(self.locks, 'guarded', 3, waits)
            try:
                self.assertEqual(sample.call_count, 2)
                sleep.assert_called_once()
                self.assertFalse(waits)
            finally:
                slot.release()
                running.release()

    def test_failed_runnable_sample_does_not_reserve_or_advance_the_clock(self):
        self.configure(spacing_ms=0, max_runnable=2)
        clock = self.locks / 'run-last-admission'
        stamp = b'00000000000000000001\n'
        clock.write_bytes(stamp)
        # A separate group probe calls admit directly. Fail its second sample
        # after all slots were occupied on the first eligible attempt.
        with patch.object(lane_lock.subprocess, 'check_output',
                          side_effect=[b'R\n', subprocess.TimeoutExpired('/bin/ps', 2)]), \
                patch.object(lane_lock, 'available_slot', return_value=None), \
                patch.object(lane_lock.time, 'sleep') as sleep:
            with self.assertRaises(subprocess.TimeoutExpired):
                lane_lock.admit(self.locks, 'unavailable sample', 3, [])
            sleep.assert_called_once()
        receipt = json.loads((self.locks / 'run-slot-waits.jsonl').read_text())
        self.assertTrue(receipt['abandoned'])
        self.assertEqual(clock.read_bytes(), stamp)
        self.assert_free('run-last-admission', 'landing-pending', 'landing-running',
                         'run-slot-0', 'run-slot-1', 'run-slot-2')

    def test_shared_policy_defaults_and_invalid_settings(self):
        (self.locks / 'run-admission.json').unlink()
        self.assertEqual(lane_lock.admission_policy(self.locks), (25_000, None))
        for settings in ({'spacing_ms': -1}, {'spacing_ms': True}, {'max_runnable': 0},
                         {'max_runnable': '4'}, {'max_runnable': None}, {'interval': 12}):
            with self.subTest(settings=settings):
                self.configure(**settings)
                with self.assertRaises(ValueError):
                    lane_lock.admit(self.locks, 'invalid', 3, [])
                self.assert_free('run-last-admission', 'landing-pending', 'landing-running', 'run-slot-0')

    def test_policy_error_after_a_capacity_wait_records_abandonment(self):
        with ExitStack() as stack:
            for index in range(3):
                slot = stack.enter_context((self.locks / f'run-slot-{index}').open('a+'))
                fcntl.flock(slot, fcntl.LOCK_EX)
            waiting, marker, _ = self.start('run', 'policy change', 'policy')
            self.until(lambda: 'all 3 run slots' in self.stderr_so_far(waiting), 'all slots are busy')
            self.configure(max_runnable=0)
            self.assertNotEqual(waiting.wait(WAIT), 0)
            self.assertIn('max_runnable must be a positive integer', self.stderr_so_far(waiting))
        self.assertFalse(marker.exists())
        receipt = json.loads((self.locks / 'run-slot-waits.jsonl').read_text())
        self.assertTrue(receipt['abandoned'])
        self.assertGreater(receipt['duration_ms'], 0)
        self.assertFalse((self.locks / 'run-last-admission').read_bytes())
        self.assert_free('run-last-admission', 'landing-pending', 'landing-running', 'run-slot-0')

    def test_a_run_returns_its_command_exit_code_and_shows_in_status_while_it_runs(self):
        proc, marker, release = self.start('run', '1174 green', 'one', code=3)
        self.until(marker.exists, 'the run starts')
        self.assertIn('1174 green', self.status())
        release.touch()
        self.assertEqual(proc.wait(WAIT), 3)
        self.assertNotIn('1174 green', self.status())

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
        self.configure(spacing_ms=1000)  # The second silent command also waits for spacing.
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
        self.configure(spacing_ms=1000)  # The second silent command also waits for spacing.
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
