"""Lane runs and landings share flocks on one Mac (1195), driven through the real command."""
from __future__ import annotations

from contextlib import ExitStack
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

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / 'tools' / 'lane_lock.py'
WAIT = 10.0


def held_command(marker, release, code=0):
    """A child that marks that it started, then holds until the release file exists."""
    return [sys.executable, '-c',
            'import os,sys,time\n'
            'open(sys.argv[1],"w").write(str(os.getpid()))\n'
            'while not os.path.exists(sys.argv[2]): time.sleep(0.02)\n'
            'sys.exit(int(sys.argv[3]))', str(marker), str(release), str(code)]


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
                if (pid := int(marker.read_text())) > 0:
                    os.kill(pid, signal.SIGKILL)
            except (ValueError, ProcessLookupError):
                pass
        self.tmp.cleanup()

    def start(self, action, label, name, code=0, cwd=None, *, priority=False, launcher=None):
        marker, release = self.dir / (name + '.started'), self.dir / (name + '.release')
        options = ['--priority'] if priority else []
        argv = [*(launcher or [sys.executable, str(TOOL)]), action, *options, '--label', label, '--', *held_command(marker, release, code)]
        proc = subprocess.Popen(argv,
                                env=self.env, cwd=cwd, stderr=subprocess.PIPE, text=True)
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

    def fill_slots(self):
        runs = [self.start('run', 'normal {}'.format(index), 'slot{}'.format(index)) for index in range(3)]
        for _, started, _ in runs:
            self.until(started.exists, 'all three slots are occupied')
        return runs

    def wait_for_slot(self, proc):
        self.until(lambda: 'all 3 run slots are in use' in self.stderr_so_far(proc), 'a run is waiting for capacity')

    def test_priority_comparison_takes_the_next_slot_ahead_of_an_earlier_normal_waiter(self):
        runs = self.fill_slots()
        normal, normal_started, normal_release = self.start('run', 'earlier normal', 'ordinary')
        self.wait_for_slot(normal)
        priority, priority_started, priority_release = self.start('run', 'release comparison', 'comparison', priority=True)
        self.wait_for_slot(priority)
        # The stopped waiter still owns the shared priority gate, but cannot take the slot.
        priority.send_signal(signal.SIGSTOP)
        try:
            runs[0][2].touch()
            self.assertEqual(runs[0][0].wait(WAIT), 0)
            self.stays(lambda: not normal_started.exists(), 'normal is held back even when a slot is free', seconds=1.1)
        finally:
            priority.send_signal(signal.SIGCONT)
        self.until(priority_started.exists, 'the priority comparison takes the freed slot')
        self.assertFalse(normal_started.exists())
        self.assertTrue(all(proc.poll() is None for proc, _, _ in runs[1:]))
        runs[1][2].touch()
        self.until(normal_started.exists, 'an admitted priority comparison no longer holds a free slot for itself')
        normal_release.touch()
        priority_release.touch()
        runs[2][2].touch()
        self.assertEqual(normal.wait(WAIT), 0)
        self.assertEqual(priority.wait(WAIT), 0)

    def test_two_priority_waiters_can_take_successive_free_slots(self):
        runs = self.fill_slots()
        comparisons = [self.start('run', 'comparison {}'.format(index), 'compare{}'.format(index), priority=True)
                       for index in range(2)]
        for proc, _, _ in comparisons:
            self.wait_for_slot(proc)
        normal, normal_started, normal_release = self.start('run', 'later normal', 'ordinary')
        self.until(lambda: 'release comparison is waiting' in self.stderr_so_far(normal), 'normal waits for comparisons')
        runs[0][2].touch()
        self.until(lambda: sum(started.exists() for _, started, _ in comparisons) == 1, 'one comparison takes the first slot')
        self.assertFalse(normal_started.exists())
        runs[1][2].touch()
        self.until(lambda: all(started.exists() for _, started, _ in comparisons), 'the second comparison takes the second slot')
        self.assertFalse(normal_started.exists())
        runs[2][2].touch()
        self.until(normal_started.exists, 'a normal run takes the remaining slot')
        for proc, _, release in comparisons + [(normal, normal_started, normal_release)]:
            release.touch()
            self.assertEqual(proc.wait(WAIT), 0)

    def test_killing_a_waiting_priority_run_releases_the_gate(self):
        runs = self.fill_slots()
        priority, priority_started, _ = self.start('run', 'release comparison', 'killed', priority=True)
        self.wait_for_slot(priority)
        normal, normal_started, normal_release = self.start('run', 'normal after comparison', 'ordinary')
        self.until(lambda: 'release comparison is waiting' in self.stderr_so_far(normal), 'normal waits behind priority')
        priority.kill()
        self.assertEqual(priority.wait(WAIT), -signal.SIGKILL)
        runs[0][2].touch()
        self.until(normal_started.exists, 'normal takes the slot after the waiting process dies')
        self.assertFalse(priority_started.exists())
        normal_release.touch()
        for _, _, release in runs[1:]:
            release.touch()
        self.assertEqual(normal.wait(WAIT), 0)

    def test_landing_precedes_both_priority_and_normal_waiters(self):
        runs = self.fill_slots()
        priority = self.start('run', 'release comparison', 'priority', priority=True)
        self.wait_for_slot(priority[0])
        normal = self.start('run', 'later normal', 'ordinary')
        self.until(lambda: 'release comparison is waiting' in self.stderr_so_far(normal[0]), 'normal is also waiting')
        landing, landing_started, landing_release = self.start('landing', 'landing first', 'landing')
        self.until(lambda: 'landing-pending: landing first' in self.status(), 'landing registers before capacity is free')
        for _, _, release in runs:
            release.touch()
        self.until(landing_started.exists, 'the landing takes precedence once the old runs drain')
        self.stays(lambda: not priority[1].exists() and not normal[1].exists(), 'both kinds of run wait during landing', seconds=1.1)
        landing_release.touch()
        self.assertEqual(landing.wait(WAIT), 0)
        for proc, started, release in (priority, normal):
            self.until(started.exists, 'a waiting run starts after landing')
            release.touch()
            self.assertEqual(proc.wait(WAIT), 0)

    def test_priority_comparison_keeps_first_slot_when_landing_ends(self):
        landing, landing_started, landing_release = self.start('landing', 'landing first', 'landing')
        self.until(landing_started.exists, 'the landing starts')
        at_retry = self.dir / 'comparison-retrying'
        retry = self.dir / 'release-comparison-retry'
        # Delay the comparison after it passes the landing gate so it holds no
        # landing file descriptor while the ordinary waiters retry.
        launcher = [sys.executable, '-c', """
import sys, time
from pathlib import Path
sys.path.insert(0, sys.argv.pop(1))
from tools import lane_lock
at_retry, retry = Path(sys.argv.pop(1)), Path(sys.argv.pop(1))
wait_for_landing = lane_lock.wait_for_landing
def delayed_retry(directory):
    wait_for_landing(directory)
    at_retry.touch()
    while not retry.exists():
        time.sleep(0.02)
lane_lock.wait_for_landing = delayed_retry
sys.exit(lane_lock.main())
""", str(ROOT), str(at_retry), str(retry)]
        priority, priority_started, priority_release = self.start(
            'run', 'release comparison', 'priority', priority=True, launcher=launcher)
        self.until(lambda: 'a landing is pending' in self.stderr_so_far(priority), 'the comparison waits behind landing')
        try:
            normal_runs = [self.start('run', 'ordinary {}'.format(index), 'normal{}'.format(index))
                           for index in range(3)]
            for proc, _, _ in normal_runs:
                self.until(lambda: 'a landing is pending' in self.stderr_so_far(proc), 'ordinary run waits for the landing')
            self.assertFalse(priority_started.exists())
            self.assertTrue(all(not started.exists() for _, started, _ in normal_runs))
            landing_released_ms = time.time_ns() // 1000000
            landing_release.touch()
            self.assertEqual(landing.wait(WAIT), 0)
            self.until(at_retry.exists, 'the comparison passed the landing gate and is about to retry')
            self.stays(lambda: all(not started.exists() for _, started, _ in normal_runs),
                       'ordinary runs wait for the comparison after landing ends', seconds=1.1)
            for proc, _, _ in normal_runs:
                self.until(lambda: 'release comparison is waiting' in self.stderr_so_far(proc),
                           'ordinary slot wait begins after landing')
        finally:
            retry.touch()
        self.until(priority_started.exists, 'the waiting comparison starts after the landing')
        self.assertIn('run-slot-0: release comparison (', self.status())
        priority_release.touch()
        self.assertEqual(priority.wait(WAIT), 0)
        for proc, started, release in normal_runs:
            self.until(started.exists, 'ordinary run starts after the comparison is admitted')
            release.touch()
            self.assertEqual(proc.wait(WAIT), 0)
        wait_log = Path(self.env['THESEUS_LOCK_DIR']) / 'run-slot-waits.jsonl'
        waits = [json.loads(line) for line in wait_log.read_text().splitlines()]
        self.assertEqual(len(waits), 3)
        self.assertTrue(all(wait['started_ms'] >= landing_released_ms for wait in waits))

    def test_a_run_returns_its_command_exit_code_and_shows_in_status_while_it_runs(self):
        proc, marker, release = self.start('run', '1174 green', 'one', code=3)
        self.until(marker.exists, 'the run starts')
        self.assertIn('1174 green', self.status())
        release.touch()
        self.assertEqual(proc.wait(WAIT), 3)
        self.assertNotIn('1174 green', self.status())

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
        runs = [self.start('run', 'lane {}'.format(i), 'k{}'.format(i)) for i in range(3)]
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
