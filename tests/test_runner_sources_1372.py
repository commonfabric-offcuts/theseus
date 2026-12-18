from __future__ import annotations

import errno
import hashlib
import json
import os
from pathlib import Path
import shutil
from types import SimpleNamespace
import unittest
from unittest import mock

from aim_next import runner_sources
from tools import runner_runtime
import test_runner_runtime_938 as runtime


class SourceRetention(unittest.TestCase):
    """A real staged Git tree, copied to simulate multiple independent releases."""

    def setUp(self):
        case = runtime.Runtime938Case()
        self.addCleanup(case.doCleanups)
        case.setUp()
        self.instance = case.instance
        self.runner = Path(runner_runtime.prepare(case.config, case.base)['root'])
        self.parent = self.runner.parent
        self.copies = [self.copy(n) for n in range(1, 17)]
        self.live = self.copies[0]
        os.utime(self.runner, (1, 1))

    def copy(self, n):
        target = self.parent / ('%040x' % (100 - n))
        shutil.copytree(self.runner, target)
        marker = target / 'source.json'
        record = json.loads(marker.read_bytes())
        record.update(root=str(target), revision=target.name)
        marker.write_text(json.dumps(record))
        os.utime(target, (n + 1, n + 1))
        return target

    def prune(self):
        runner_sources.prune(self.runner, self.live.name, set())

    def test_keeps_newest_ten_by_mtime_live_running_latest_and_active_launches(self):
        for n, folder in [(9, self.copies[3]), (10, self.copies[4])]:
            launch = self.instance / ('run-runner-%d' % n)
            launch.mkdir()
            shutil.copyfile(folder / 'source.json', launch / 'source.json')
        extra = [self.copy(n) for n in range(17, 20)]
        operator_alias = self.instance / 'operator=cli'
        operator_alias.symlink_to(self.copies[7] / 'bin/aim-next-runner')
        managed_alias = self.instance / 'managed-cli'
        managed_alias.symlink_to(self.copies[8] / 'bin/aim-next-runner')
        managed = self.instance / 'hosted-runner'
        identity = 'seat-' + 'f' * 32
        seat = managed / 'seats' / identity
        seat.mkdir(parents=True, mode=0o700)
        (seat / 'route.json').write_text(json.dumps({'mcp_servers': {
            'fixture': {'command': str(managed_alias), 'args': [str(self.copies[5] / 'bin/aim-next-runner')]}}}))
        servers = {'example': {'command': str(self.copies[6] / 'bin/aim-next-runner'),
                               'args': ['--cli', str(operator_alias)]}}
        config = SimpleNamespace(mcp_servers=servers,
                                 cli=str(self.copies[1] / 'bin/aim-next'), codex_executable='/bin/agent',
                                 profile_path='/profile', config_path='/config', cwd='/work',
                                 writable_roots=(), destination={'codex_home': '/home'})
        loop = SimpleNamespace(seats=SimpleNamespace(directory=managed), host=SimpleNamespace(threads={'t': SimpleNamespace(config=config)}),
                               live_revision=self.live.name, executable='/broker', routes={})
        with mock.patch.object(runner_sources, '__file__', str(self.runner / 'aim_next/runner_sources.py')), \
                mock.patch.object(runner_sources.threading, 'Thread') as worker:
            self.assertTrue(runner_sources.pinned(self.instance))
            with mock.patch.object(Path, 'resolve', side_effect=AssertionError('resolved on owner thread')):
                runner_sources.start(loop, {'revisions': [self.copies[2].name], 'seats': [identity]})
            worker.return_value.start.assert_called_once_with()
            self.assertTrue(worker.call_args.kwargs['daemon'])
            args = worker.call_args.kwargs['args']
            for _ in range(2):
                worker.call_args.kwargs['target'](*args)
                self.assertEqual(set(self.parent.iterdir()),
                                 {self.runner, self.live, *self.copies[1:3], *self.copies[4:], *extra})
                self.assertTrue(operator_alias.is_file() and managed_alias.is_file())

    def test_uncertain_operator_or_managed_connector_alias_skips_the_entire_pass(self):
        before = set(self.parent.iterdir())
        alias = self.instance / 'missing-cli'
        alias.symlink_to(self.instance / 'absent')
        runner_sources.prune(self.runner, self.live.name, set(), connectors=['--cli=' + str(alias)])
        self.assertEqual(set(self.parent.iterdir()), before)
        managed = self.instance / 'hosted-runner'
        identity = 'seat-' + 'f' * 32
        seat = managed / 'seats' / identity
        seat.mkdir(parents=True, mode=0o700)
        (seat / 'route.json').write_text(json.dumps({'mcp_servers': {
            'fixture': {'command': 'run', 'args': ['--cli', str(alias)]}}}))
        runner_sources.prune(self.runner, self.live.name, set(), (managed, [identity]))
        self.assertEqual(set(self.parent.iterdir()), before)

    def test_connector_assignment_aliases_and_relative_paths(self):
        alias = self.instance / 'cli'
        alias.symlink_to(self.copies[1] / 'bin/aim-next-runner')
        before = set(self.parent.iterdir())
        with self.assertRaises(ValueError):
            runner_sources._connector_paths({'local': {'command': 'run', 'args': ['--cli', 'cli']}})
        for value in ['--cli=./cli', '--cli=cli', 'CLI=cli', 'dir/cli']:
            runner_sources.prune(self.runner, self.live.name, set(), connectors=[value])
            self.assertEqual(set(self.parent.iterdir()), before)
        runner_sources.prune(self.runner, self.live.name, set(), connectors=['CLI=' + str(alias)])
        self.assertEqual(set(self.parent.iterdir()), {self.runner, self.live, self.copies[1], *self.copies[-10:]})
        self.assertTrue(alias.is_file())

    def test_foreign_content_and_symlinks_are_never_removed_or_counted(self):
        outside = self.instance / 'outside'
        outside.write_text('keep')
        symlink = self.parent / ('a' * 40)
        symlink.symlink_to(self.instance, target_is_directory=True)
        foreign = self.copy(30)
        (foreign / 'surprise').write_text('keep')
        linked = self.copy(31)
        (linked / 'bin/aim-next-runner').unlink()
        (linked / 'bin/aim-next-runner').symlink_to(outside)
        nested = self.copy(32)
        (nested / 'bin/alias').symlink_to(self.instance, target_is_directory=True)
        malformed = self.copy(33)
        (malformed / 'source.json').write_text('{')
        changed = self.copy(34)
        (changed / 'aim_next/store.py').write_text('local edit')
        missing = self.copy(35)
        (missing / 'source.json').unlink()
        preparing = self.parent / (self.runner.name + '.preparing-abc')
        preparing.mkdir()
        self.prune()
        self.assertEqual(set(self.parent.iterdir()), {self.runner, self.live, *self.copies[-10:],
                         symlink, foreign, linked, nested, malformed, changed, missing, preparing})
        self.assertEqual(outside.read_text(), 'keep')
        self.assertTrue((nested / 'bin/alias').is_symlink())
        self.assertTrue((linked / 'bin/aim-next-runner').is_symlink())

    def test_busy_missing_and_denied_are_local_to_one_export(self):
        rename = os.rename
        def busy(name, *args, **kwargs):
            if name == self.copies[1].name:
                raise OSError(errno.EBUSY, 'busy')
            if name == self.copies[2].name:
                raise PermissionError()
            if name == self.copies[3].name:
                raise FileNotFoundError()
            return rename(name, *args, **kwargs)
        with mock.patch.object(os, 'rename', busy):
            self.prune()
        self.assertEqual(set(self.parent.iterdir()), {self.runner, *self.copies[:4], *self.copies[-10:]})
        self.prune()
        self.assertEqual(set(self.parent.iterdir()), {self.runner, self.live, *self.copies[-10:]})

    def test_interrupted_retirement_resumes_only_from_a_matching_export_marker(self):
        fake = self.parent / (self.copies[1].name + '.retiring-' + 'a' * 64)
        shutil.copytree(self.copies[1], fake)
        unlink = os.unlink
        def interrupt(name, **kwargs):
            if name == 'store.py':
                raise OSError(errno.EBUSY, 'busy')
            return unlink(name, **kwargs)
        with mock.patch.object(os, 'unlink', interrupt):
            self.prune()
        self.assertGreater(len(list(self.parent.glob('*.retiring-*'))), 1)
        self.prune()
        self.assertEqual(set(self.parent.iterdir()), {self.runner, self.live, fake, *self.copies[-10:]})

    def test_never_replaces_an_unrecognized_retirement_directory(self):
        old = self.copies[1]
        digest = hashlib.sha256((old / 'source.json').read_bytes()).hexdigest()
        collision = self.parent / (old.name + '.retiring-' + digest)
        collision.mkdir()
        self.prune()
        self.assertEqual(list(collision.iterdir()), [])
        self.assertTrue((old / 'source.json').exists())

    def test_missing_pins_and_redirected_tree_veto_cleanup(self):
        before = set(self.parent.iterdir())
        runner_sources.prune(self.runner, '', set())
        self.assertEqual(set(self.parent.iterdir()), before)
        moved = self.instance / 'other'
        self.parent.rename(moved)
        self.prune()
        self.parent.symlink_to(moved, target_is_directory=True)
        self.prune()
        self.assertEqual(set(self.parent.iterdir()), before)
        self.assertFalse(runner_sources.pinned(self.instance))
        with mock.patch.object(runner_sources.threading, 'Thread') as worker:
            runner_sources.start(mock.Mock(), None)
            worker.assert_not_called()
