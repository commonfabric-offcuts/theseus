"""The landing kit's decisions (1196): each step's refusals and passes, driven through the real scripts where they are
scripts, against a copy of the kit and a seat config in a scratch folder. Nothing here reaches a board, a clone or a
deploy."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / 'tools' / 'landing'
sys.path.insert(0, str(KIT))
import cards_add  # noqa: E402
import config  # noqa: E402
import decisions  # noqa: E402
import github_commands  # noqa: E402
import runner_visible  # noqa: E402
import viewport_checks  # noqa: E402

A, B, BASE, CARRY = 'a' * 40, 'b' * 40, 'c' * 40, 'd' * 40


class ViewportReceipts(unittest.TestCase):
    def test_receipt_requires_both_full_native_results_on_the_exact_tree(self):
        with tempfile.TemporaryDirectory() as directory:
            attempt = Path(directory)
            with self.assertRaisesRegex(ValueError, 'A passing viewport phase receipt is required'):
                viewport_checks.require_receipt(attempt, CARRY, BASE)
            (attempt / 'viewport.exit').write_text('0\n')
            evidence = attempt / 'viewport'
            evidence.mkdir()
            phone = {'dimensions': {'width': 390, 'height': 844}, 'fixtureExit': {'code': 0}, 'results': [
                {'name': name, 'passed': True, 'unguarded': {'guard': False}}
                for name in sorted(viewport_checks.PHONE_SURFACES)
            ]}
            desktop = [
                {'kind': kind, 'target': width, 'theme': 'light', 'passed': True}
                for kind in ('cover', 'message') for width in (288, 400, 900)
            ]
            receipt = {'source': CARRY, 'tree': BASE, 'passed': True, 'checks': {}}

            def record(name, result, surfaces):
                folder = evidence / name
                folder.mkdir(exist_ok=True)
                data = json.dumps(result).encode()
                (folder / 'result.json').write_bytes(data)
                receipt['checks'][name] = {'script': viewport_checks.SCRIPTS[name], 'exit': 0,
                                          'sha256': hashlib.sha256(data).hexdigest(),
                                          'surfaces': surfaces}
                (evidence / 'receipt.json').write_text(json.dumps(receipt))

            record('phone-pan', phone, [row['name'] for row in phone['results']])
            with self.assertRaisesRegex(ValueError, 'both native checks are required'):
                viewport_checks.require_receipt(attempt, CARRY, BASE)
            record('window-fit', desktop, viewport_checks.window_surfaces(desktop))
            self.assertEqual(viewport_checks.require_receipt(attempt, CARRY, BASE), receipt)
            with self.assertRaisesRegex(ValueError, 'does not name this exact carry'):
                viewport_checks.require_receipt(attempt, CARRY, A)
            phone['results'].pop()
            record('phone-pan', phone, [row['name'] for row in phone['results']])
            with self.assertRaisesRegex(ValueError, 'every required surface with the guard off'):
                viewport_checks.require_receipt(attempt, CARRY, BASE)


class Seat(unittest.TestCase):
    """A copy of the kit beside tools/lane_lock.py, and a config naming folders in the scratch folder."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.kit = self.root / 'clone' / 'tools' / 'landing'
        shutil.copytree(KIT, self.kit, ignore=shutil.ignore_patterns('__pycache__'))
        shutil.copy(ROOT / 'tools' / 'lane_lock.py', self.kit.parent / 'lane_lock.py')
        shutil.copy(ROOT / 'tools' / 'with_comparison.py', self.kit.parent / 'with_comparison.py')
        package = self.kit.parents[1] / 'aim_next'
        shutil.copytree(ROOT / 'aim_next', package, ignore=shutil.ignore_patterns('__pycache__'))
        audit_copies = (ROOT / 'aim_next' / 'audit_copies.py').read_text()
        (package / 'audit_copies.py').write_text(audit_copies + f'\nTEMP = Path({str(self.root)!r})\n')
        host_work = (ROOT / 'aim_next' / 'host_work.py').read_text()
        test_temp = self.root / 'owned-test-temp'
        (package / 'host_work.py').write_text(host_work + f'\nTEST_TEMP = Path({str(test_temp)!r})\n')
        self.settings = {key: str(self.root / key) for key in config.KEYS}
        self.settings.update({'guard': 'guard.json', 'seat': 'tester', 'workspace': 'w', 'dossier_tells': 'tony',
                              'cards_note': 'n-1', 'releases_topic': 't-1', 'remote': 'r', 'repo': 'o/r', 'release_branch': 'b'})
        for name in ('work', 'posts', 'scratch', 'live', 'coordinator'):
            Path(self.settings[name]).mkdir()
        for path in (self.settings['ship'], Path(self.settings['coordinator']) / 'deploy-trains.json',
                     Path(self.settings['coordinator']) / 'guard.json', Path(self.settings['live']) / 'bin' / 'aim-next'):
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text('{}')
        (Path(self.settings['coordinator']) / 'deploy-trains.json').write_text(
            json.dumps({'instance': self.settings['instance']}))
        profile = Path(self.settings['profile'])
        instance = Path(self.settings['instance'])
        profile.write_text(json.dumps({
            'v': 2, 'instance_id': 'landing-fixture', 'actor_id': 'tester',
            'db_path': str(instance / 'data.sqlite3'), 'authority_path': str(instance / 'authority.json'),
            'authority_id': 'fixture-authority', 'authority_epoch': 'fixture-epoch',
        }))
        profile.chmod(0o600)
        self.write_config()

    def tearDown(self):
        self.tmp.cleanup()

    def write_config(self):
        path = self.root / 'landing.json'
        path.write_text(json.dumps(self.settings))
        self.env = dict(os.environ, THESEUS_LANDING_CONFIG=str(path), THESEUS_LOCK_DIR=str(self.root / 'locks'))
        self.env.pop('THESEUS_INSTANCE', None)

    def run_kit(self, *argv, umask=-1):
        script = self.kit / argv[0]
        command = (['bash'] if script.suffix == '.sh' else [sys.executable, '-I']) + [str(script)] + [str(a) for a in argv[1:]]
        return subprocess.run(command, env=self.env, capture_output=True, text=True, umask=umask)

    def folder(self, item='1300'):
        made = self.run_kit('new_folder.sh', item)
        self.assertEqual(made.returncode, 0, made.stdout + made.stderr)
        return Path(self.settings['work']) / (item + '-land')

    def wait_for_landing_file(self, path):
        deadline = time.monotonic() + 12
        while not path.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(path.exists(), [log.read_text() for log in path.parent.glob('landing-*.log')])
        return path.read_text()


class Config(Seat):
    def test_every_key_reads_from_the_file_the_environment_names(self):
        self.assertEqual(self.run_kit('config.py', 'seat').stdout.strip(), 'tester')
        self.assertIn('all %d keys present' % len(config.KEYS), self.run_kit('config.py', '--check').stdout)

    def test_a_missing_file_refuses_and_names_the_example(self):
        self.env['THESEUS_LANDING_CONFIG'] = str(self.root / 'none.json')
        out = self.run_kit('config.py', 'seat')
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('config.example.json', out.stderr)

    def test_shipping_instance_can_come_from_the_explicit_environment(self):
        instance = self.settings.pop('instance')
        self.write_config()
        self.env['THESEUS_INSTANCE'] = instance
        out = self.run_kit('config.py', 'instance')
        self.assertEqual((out.returncode, out.stdout.strip()), (0, instance), out.stderr)

    def test_an_unset_instance_refuses_before_landing_reads(self):
        del self.settings['instance']
        self.write_config()
        out = self.run_kit('land.py', self.root / 'missing-landing-folder', '--preflight')
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('Select a shipping instance', out.stderr)
        self.assertNotIn('Traceback', out.stderr)

    def test_conflicting_instance_refuses_before_landing_reads(self):
        self.env['THESEUS_INSTANCE'] = str(self.root / 'elsewhere')
        out = self.run_kit('land.py', self.root / 'missing-landing-folder', '--preflight')
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('Conflicting shipping instances', out.stderr)
        self.assertNotIn('Traceback', out.stderr)

    def test_a_different_profile_actor_cannot_supply_the_landing_seat(self):
        self.settings['seat'] = 'another-seat'
        self.write_config()
        out = self.run_kit('config.py', 'cli')
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('the landing profile does not bind to the selected seat', out.stderr)

    def test_conflicting_deploy_config_refuses_before_landing_reads(self):
        deploy = Path(self.settings['coordinator']) / 'deploy-trains.json'
        deploy.write_text(json.dumps({'instance': str(self.root / 'elsewhere')}))
        out = self.run_kit('land.py', self.root / 'missing-landing-folder', '--preflight')
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('Conflicting shipping instances', out.stderr)
        self.assertNotIn('Traceback', out.stderr)

    def test_a_missing_key_refuses_naming_it(self):
        del self.settings['clone']
        self.write_config()
        out = self.run_kit('config.py', 'seat')
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('lacks clone', out.stderr)

    def test_an_unknown_key_refuses_and_an_optional_one_reads_empty(self):
        self.assertNotEqual(self.run_kit('config.py', 'nope').returncode, 0)
        out = self.run_kit('config.py', 'on_live')
        self.assertEqual((out.returncode, out.stdout), (0, '\n'))

    def test_the_example_holds_every_key(self):
        example = json.loads((KIT / 'config.example.json').read_text())
        self.assertEqual(sorted(example), sorted(config.KEYS))


class CarryRefusal(unittest.TestCase):
    def spec(self, **fields):
        value = {'approved_head': A, 'review_head': A, 'source': CARRY, 'base': BASE}
        value.update(fields)
        return value

    def test_the_carry_of_the_reviewed_head_onto_live_passes(self):
        self.assertIsNone(decisions.carry_refusal(self.spec(), [A, BASE]))

    def test_the_reviewed_head_itself_passes(self):
        self.assertIsNone(decisions.carry_refusal(self.spec(source=A), [BASE]))

    def test_a_review_naming_no_head_refuses(self):
        self.assertIn('no review_head', decisions.carry_refusal(self.spec(review_head=None), [A, BASE]))

    def test_a_review_written_of_another_head_refuses(self):
        self.assertIn('written of bbbbbbbb', decisions.carry_refusal(self.spec(review_head=B), [A, BASE]))

    def test_a_carry_of_another_head_refuses(self):
        self.assertIn('not live', decisions.carry_refusal(self.spec(), [B, BASE]))

    def test_a_carry_onto_another_base_refuses(self):
        self.assertIn('not live', decisions.carry_refusal(self.spec(), [A, B]))

    def test_the_final_preflight_needs_the_current_offer_for_this_base_and_head(self):
        offer = {'status': 'ready', 'head': CARRY, 'base': BASE, 'message_id': 'm-tell'}
        item = {'piece': {'landing_offer': offer}}
        self.assertIsNone(decisions.ordinary_offer_refusal(item, CARRY, BASE))
        self.assertIn('not current', decisions.ordinary_offer_refusal(item, CARRY, B))
        self.assertIn('not current', decisions.ordinary_offer_refusal(item, A, BASE))
        offer.update(status='held', reason='an Audit hold')
        self.assertIn('Audit hold', decisions.ordinary_offer_refusal(item, CARRY, BASE))


class Proof(unittest.TestCase):
    SPEC = {'piece': 'p-1', 'approved_head': A, 'carry': CARRY}

    def test_a_freeze_at_the_approved_head_needs_an_approval_after_it(self):
        piece = {'freeze': {'head_commit': A, 'at_ms': 2000}, 'approval': {'at_ms': 3000}}
        self.assertIn('approved in Review', decisions.proof(self.SPEC, piece))
        piece['approval']['at_ms'] = 1000
        with self.assertRaisesRegex(ValueError, 'no approval given after its freeze'):
            decisions.proof(self.SPEC, piece)

    def test_a_freeze_at_the_carry_names_who_froze_it(self):
        piece = {'freeze': {'head_commit': CARRY, 'at_ms': 2000, 'by': 'fable'}}
        self.assertIn('the carry frozen by fable', decisions.proof(self.SPEC, piece))

    def test_a_freeze_at_any_other_head_refuses(self):
        with self.assertRaisesRegex(ValueError, 'not the landing head'):
            decisions.proof(self.SPEC, {'freeze': {'head_commit': B, 'at_ms': 2000}})

    def test_with_no_freeze_fables_read_of_the_exact_carry_is_the_proof(self):
        spec = dict(self.SPEC, carry_read={'topic': 't', 'seq': 5, 'id': 'm-1', 'why': 'a test file over the freeze limit'})
        read = {'id': 'm-1', 'author_id': 'fable', 'body': 'read ' + CARRY, 'sent_ms': 3000}
        self.assertIn('the carry read by fable', decisions.proof(spec, {}, read))
        with self.assertRaisesRegex(ValueError, 'not fable'):
            decisions.proof(spec, {}, dict(read, author_id='flex'))
        with self.assertRaisesRegex(ValueError, 'not fable'):
            decisions.proof(spec, {}, dict(read, body='read ' + B))
        with self.assertRaisesRegex(ValueError, 'not on the board'):
            decisions.proof(spec, {}, None)


class Steps(Seat):
    def step(self, marker, command):
        receipts = self.root / 'receipts'
        receipts.mkdir(exist_ok=True)
        script = '. "%s"; step "%s" one "%s" %s; echo "rc $?"; phases "%s" one two' % (
            self.kit / 'kit.sh', receipts, marker, command, receipts)
        out = subprocess.run(['bash', '-c', script], env=self.env, capture_output=True, text=True).stdout
        return out.strip().split('\n')[-1], receipts

    def test_step_passes_only_on_a_zero_exit_with_output_and_its_marker(self):
        self.assertEqual(self.step('OK', 'echo OK')[0], 'rc 0')
        self.assertEqual(self.step('OK', 'false')[0], 'rc 1')
        self.assertEqual(self.step('', 'true')[0], 'rc 2')
        self.assertEqual(self.step('OK', 'echo other')[0], 'rc 3')

    def test_step_keeps_its_receipts_and_phases_names_what_was_not_reached(self):
        _, receipts = self.step('', 'echo hello')
        self.assertEqual((receipts / 'one.out').read_text(), 'hello\n')
        self.assertEqual((receipts / 'one.exit').read_text(), '0\n')
        self.assertIn('echo hello', (receipts / 'one.cmd').read_text())
        self.assertEqual((receipts / 'phases.txt').read_text(), 'one exit 0\ntwo not reached\n')


class Inputs(Seat):
    def test_a_new_folder_records_the_kit_and_a_changed_kit_refuses(self):
        folder = self.folder()
        spec = json.loads((folder / 'SPEC.json').read_text())
        self.assertEqual((spec['items'], spec['guard'], spec['review_head']), ([1300], 'guard.json', None))
        (folder / 'MERGE-BODY.txt').write_text('body\n\nPipeline: 1300\n')
        self.assertIn('INPUTS OK', self.run_kit('check_inputs.py', folder).stdout)
        with open(self.kit / 'decisions.py', 'a') as kit_file:
            kit_file.write('\n# changed\n')
        out = self.run_kit('check_inputs.py', folder)
        self.assertEqual(out.returncode, 2)
        self.assertIn('the kit changed since the folder was made: decisions.py', out.stdout)

    def test_omitting_the_required_viewport_phase_invalidates_the_attempt(self):
        folder = self.folder()
        (folder / 'MERGE-BODY.txt').write_text('Fixture merge body\n')
        (self.kit / 'viewport_checks.py').unlink()
        out = self.run_kit('check_inputs.py', folder)
        self.assertEqual(out.returncode, 2)
        self.assertIn('the kit changed since the folder was made: viewport_checks.py', out.stdout)

    def test_a_second_folder_for_the_same_item_refuses(self):
        self.folder()
        self.assertIn('exists', self.run_kit('new_folder.sh', '1300').stdout)

    def test_a_missing_merge_body_or_helper_refuses(self):
        folder = self.folder()
        self.assertIn('MERGE-BODY.txt is missing', self.run_kit('check_inputs.py', folder).stdout)
        (folder / 'MERGE-BODY.txt').write_text('body\n')
        os.remove(self.settings['ship'])
        self.assertIn('external helper', self.run_kit('check_inputs.py', folder).stdout)


class Landing(Seat):
    def test_the_kit_refuses_to_run_from_the_live_checkout(self):
        self.settings['live'] = str(self.root / 'clone')
        self.write_config()
        out = self.run_kit('land_ordinary.sh', '1300', self.root)
        self.assertEqual(out.returncode, 2)
        self.assertIn('not from the live checkout', out.stdout)

    def test_a_landing_without_its_dossier_and_card_drafts_refuses_before_anything_runs(self):
        folder = self.folder()
        (folder / 'MERGE-BODY.txt').write_text('body\n\nPipeline: 1300\n')
        out = self.run_kit('land_ordinary.sh', '1300', self.root)
        self.assertEqual(out.returncode, 2)
        self.assertIn('dossier-1300.txt before landing', out.stdout)
        self.assertFalse((folder / 'attempts').exists())

    def test_publication_refuses_without_a_successful_deploy(self):
        attempt = self.folder() / 'attempts' / '1'
        attempt.mkdir(parents=True)
        (attempt / 'land.exit').write_text('5\n')
        out = self.run_kit('publish.sh', '1300', attempt)
        self.assertEqual(out.returncode, 2)
        self.assertIn('holds no successful deploy', out.stdout)

    def test_macos_bash_preserves_ordinary_and_group_arguments(self):
        # Exercise both real shell entry points with an isolated landing and publisher.
        self.env['LANDING_LOCK_HELD'] = '1'
        self.env['PATH'] = '/bin:' + self.env['PATH']
        (self.kit / 'release_group.py').write_text(
            "import sys\nsys.exit(3 if sys.argv[1] == 'publish-recorded' else 0)\n")
        (self.kit / 'compare_ordinary.py').write_text("print('no new node failure')\n")
        (self.kit / 'viewport_checks.py').write_text(
            "import os, sys\n"
            "if os.environ.get('STUB_VIEWPORT_FAIL'):\n"
            "    print('FAIL Today: #viewport-canary')\n"
            "    sys.exit(2)\n"
            "print('Viewport checks passed in 1 second')\n")
        (self.kit / 'land.py').write_text(
            "import json, sys\n"
            "print(json.dumps(sys.argv[1:]))\n"
            "if '--preflight' in sys.argv:\n"
            "    print('PREFLIGHT OK')\n"
            "elif '--reconcile-group' in sys.argv:\n"
            "    print('GROUP MERGE RECONCILED')\n"
            "else:\n"
            "    print('DEPLOY EXIT0')\n")
        (self.kit / 'dossier_evidence.py').write_text(
            "import json, sys\nprint(json.dumps(sys.argv[1:]))\nprint('Evidence: fixture')\n")
        (self.kit / 'post_dossier.sh').write_text("printf 'posted fixture\\n'\n")
        (self.kit / 'cards_add.py').write_text("print('on the page: fixture')\n")
        (self.kit / 'verify_published_release.py').write_text("print('verified published release fixture')\n")
        (self.kit / 'cleanup_released_work.py').write_text("import json, sys\nprint(json.dumps(sys.argv[1:]))\n")
        posts = Path(self.settings['posts'])
        dossier = posts / 'dossier-1300.txt'
        for draft in (dossier, posts / 'card-1300.md', posts / 'card-1301.md'):
            draft.write_text('Fixture draft\n')
        worktree = self.root / 'carry with spaces'
        worktree.mkdir()

        for group in (False, True):
            with self.subTest(group=group):
                folder = self.folder('1300-1301' if group else '1300')
                specification = folder / 'SPEC.json'
                specification.write_text(json.dumps(dict(json.loads(specification.read_text()), release=9)))
                (folder / 'MERGE-BODY.txt').write_text('Fixture merge body\n')
                argv = ['/bin/bash', str(self.kit / 'land_ordinary.sh'), '1300', str(worktree)]
                if group:
                    argv.append(str(folder))
                out = subprocess.run(argv, env=self.env, capture_output=True, text=True)
                self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
                attempt, = (folder / 'attempts').iterdir()
                publication, = folder.glob('publish-*')
                land_args = json.loads((attempt / 'land.out').read_text().splitlines()[0])
                evidence_args = json.loads((publication / 'evidence.out').read_text().splitlines()[0])
                self.assertEqual(land_args, [str(folder), '--attempt', str(attempt)])
                self.assertEqual((attempt / 'viewport.exit').read_text().strip(), '0')
                expected = ['1300', str(dossier), str(attempt)]
                self.assertEqual(evidence_args, expected)
                self.assertEqual(json.loads((publication / 'cleanup.out').read_text()), ['1300', '9', str(attempt)])
                if group:
                    publication.rename(folder / 'initial-publication')
                    out = subprocess.run(
                        ['/bin/bash', str(self.kit / 'publish.sh'), '1300', str(attempt), '--verified-group'],
                        env=self.env, capture_output=True, text=True)
                    self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
                    publication, = folder.glob('publish-*')
                    evidence_args = json.loads((publication / 'evidence.out').read_text().splitlines()[0])
                    self.assertEqual(evidence_args, expected + ['--verified-group'])

        self.env['STUB_VIEWPORT_FAIL'] = '1'
        folder = Path(self.settings['work']) / '1300-land'
        before = set((folder / 'attempts').iterdir())
        out = self.run_kit('land_ordinary.sh', '1300', worktree)
        self.assertEqual(out.returncode, 3, out.stdout + out.stderr)
        refusal, = set((folder / 'attempts').iterdir()) - before
        self.assertIn('FAIL Today: #viewport-canary', (refusal / 'viewport.out').read_text())
        self.assertFalse((refusal / 'land.cmd').exists())

    def test_a_carry_whose_review_names_another_head_refuses_before_any_fetch(self):
        folder = self.folder()
        spec = json.loads((folder / 'SPEC.json').read_text())
        spec.update({'piece': 'p', 'topic': 't', 'release': 9, 'title': 'x', 'review': 'r', 'approved_head': A, 'review_head': B})
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        out = self.run_kit('carry_ordinary.sh', '1300', A, BASE, 'branch')
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('its review was written of bbbbbbbb', out.stdout + out.stderr)

    def test_judged_schema_landing_rehearses_the_merge_and_uses_seat_scratch(self):
        live = Path(self.settings['live'])
        git(live, 'init', '-q', '-b', 'b')
        git(live, 'config', 'user.name', 'Fixture')
        git(live, 'config', 'user.email', 'fixture@example.com')
        git(live, 'config', 'commit.gpgsign', 'false')
        (live / 'aim_next').mkdir()
        (live / 'aim_next' / 'judgment.py').write_text('PLANNING_PATHS = ()\n')
        cli = live / 'bin' / 'aim-next'
        cli.write_text(
            "import json, os, sys\n"
            "from pathlib import Path\n"
            "combined = Path(os.environ['FIXTURE_FOLDER']) / 'fixture-combined'\n"
            "(combined.parent / 'board-command-ran').touch()\n"
            "if 'releases' in sys.argv:\n"
            "    print(json.dumps({'items': [{'release': 1, 'commit': os.environ['FIXTURE_BASE']}]}))\n"
            "elif 'item' in sys.argv:\n"
            "    stage = 'checks' if combined.exists() else 'wait'\n"
            "    print(json.dumps({'item': {'piece': {'id': 'p', 'topic': {'id': 't'}}, "
            "'release_merge_pending': bool(os.environ.get('FIXTURE_PENDING_GROUP')), "
            "'stage': {'stage_id': stage}}}))\n"
            "elif 'combine' in sys.argv:\n"
            "    combined.touch()\n"
            "else:\n"
            "    assert 'stage-note' in sys.argv\n"
        )
        git(live, 'add', '.')
        git(live, 'commit', '-qm', 'Base')
        base = git(live, 'rev-parse', 'HEAD')
        candidate = self.root / 'candidate'
        git(live, 'worktree', 'add', '-q', '--detach', str(candidate))
        (candidate / 'schema.txt').write_text('75\n')
        git(candidate, 'add', 'schema.txt')
        git(candidate, 'commit', '-qm', 'Candidate')
        head, tree = git(candidate, 'rev-parse', 'HEAD', 'HEAD^{tree}').splitlines()
        remote = self.root / 'remote.git'
        git(self.root, 'init', '-q', '--bare', str(remote))
        git(live, 'push', '-q', str(remote), 'b')
        self.settings['remote'] = str(remote)
        ship = self.root / 'ship.py'
        ship.write_text("STOPS = ()\ndef open_turns(): return 0, 'fixture'\n")
        self.settings['ship'] = str(ship)
        self.write_config()

        bin_dir = self.root / 'bin'
        bin_dir.mkdir()
        pull = {'state': 'OPEN', 'headRefOid': head, 'baseRefName': 'b'}
        gh = bin_dir / 'gh'
        gh_script = f"#!/bin/sh\n[ \"$1\" = pr ] && [ \"$2\" = view ] || exit 90\nprintf '%s\\n' '{json.dumps(pull)}'\n"
        gh.write_text(gh_script)
        gh.chmod(0o755)
        self.env.update(PATH=str(bin_dir) + os.pathsep + self.env['PATH'],
                        FIXTURE_LIVE=str(live), FIXTURE_BASE=base, FIXTURE_HEAD=head, FIXTURE_TREE=tree)

        # Use a deploy Config without .get(), as the installed deploy tool does.
        guard_dir = self.root / 'guard'
        modules = guard_dir / 'tools'
        modules.mkdir(parents=True)
        (modules / '__init__.py').touch()
        deploy = modules / 'deploy.py'
        deploy.write_text(
            "import json, os, shutil, subprocess, sys\n"
            "from collections import namedtuple\n"
            "from pathlib import Path\n"
            "from types import SimpleNamespace\n"
            "def load_config(path):\n"
            "    return namedtuple('Config', 'instance')(json.loads(Path(path).read_text())['instance'])\n"
            "def shipped_between(config, base, source, *, group=None):\n"
            "    assert group is None and base == os.environ['FIXTURE_BASE']\n"
            "    trailers = subprocess.check_output(['git', '-C', os.environ['FIXTURE_LIVE'],\n"
            "        'log', '--reverse', '--format=%(trailers:key=Pipeline,valueonly)', base+'..'+source], text=True)\n"
            "    return [int(line) for line in trailers.splitlines() if line], []\n"
            "def backup_database(config): return Path(config.instance) / 'data.sqlite3'\n"
            "def expected_bytes(db, volume):\n"
            "    assert db.parent == volume\n"
            "    return 250_000_000\n"
            "backup_space = SimpleNamespace(MINIMUM=47_000_000_000, expected_bytes=expected_bytes)\n"
            "def fixture_free(volume):\n"
            "    return SimpleNamespace(free=int(os.environ.get('FIXTURE_FREE', 48_750_000_000)))\n"
            "if sys.argv[0].endswith('land.py'): shutil.disk_usage = fixture_free\n"
            "def chrome_path():\n"
            "    if os.environ.get('FIXTURE_CHROME_MISSING'):\n"
            "        raise ValueError('Chrome for Testing is not executable')\n"
            "    return '/fixture/chrome'\n"
            "release_check = SimpleNamespace(chrome_path=chrome_path)\n"
            "def runner_policy(config, source):\n"
            "    return {'kind': os.environ.get('FIXTURE_RUNNER_POLICY', 'keep'), 'reason': 'fixture'}\n"
            "def admit(config, source, *, producer=None, github=None):\n"
            "    assert producer == {'pr': 1, 'run': 11, 'check': 12} and github is not None\n"
            "    folder = Path(os.environ['FIXTURE_FOLDER'])\n"
            "    assert source == json.loads((folder / 'PRE-MERGE.json').read_text())['candidate']\n"
            "    parents = subprocess.check_output(['git', '-C', os.environ['FIXTURE_LIVE'],\n"
            "                                       'rev-parse', source+'^1', source+'^2', source+'^{tree}'], text=True)\n"
            "    assert parents.split() == [os.environ['FIXTURE_BASE'], os.environ['FIXTURE_HEAD'], os.environ['FIXTURE_TREE']]\n"
            "    (folder / 'fixture-admission-called').touch()\n"
            "    if os.environ.get('FIXTURE_REFUSE_GUARD'): raise RuntimeError('fixture guard refused admission')\n"
            "    return {'judged': True}\n"
            "def supervisor_argv(config): return ['python', 'fixture-supervisor']\n"
            "def processes(): return [(4242, 1, 'python fixture-supervisor --resume-version 7')]\n"
            "def find(rows, argv): return [pid for pid, _, cmd in rows if cmd.endswith(' '.join(argv))]\n"
            "def simulated_term(pid, sig):\n"
            "    assert (pid, sig) == (4242, 15)\n"
            "    (Path(os.environ['FIXTURE_FOLDER']) / 'fixture-term').touch()\n"
            "    raise RuntimeError('the normalizer would stop the resumed supervisor here')\n"
            "if sys.argv[0].endswith('normalize_runner.py'): os.kill = simulated_term\n"
            "def deploy(config, source, evidence, *args, **kwargs):\n"
            "    from land_detached import require_detached\n"
            "    folder = evidence.parent\n"
            "    previous = json.loads((folder / 'RUNNER-POLICY-PREDEPLOY.json').read_text())\n"
            "    assert previous['kind'] == 'keep'\n"
            "    os.environ['FIXTURE_RUNNER_POLICY'] = 'restart'\n"
            "    actual = runner_policy(config, source)\n"
            "    assert actual['kind'] == 'restart'\n"
            "    require_detached(folder)\n"
            "    (folder / 'fixture-deploy.json').write_text(json.dumps(actual))\n"
        )
        (modules / 'releases.py').write_text(
            'def trailer_items(line): return [int(line)]\n'
            'def log_argv(*args): return ["/usr/bin/printf", "fixture"]\n'
            'def shipped(log): return [1300], []\n'
        )
        (modules / 'train.py').write_text(
            "def guarded(paths): return paths\n"
            "class GhCli: pass\n"
            "class Unreadable(Exception): pass\n"
            "def on_commit(github, repo, judgment, head, whose):\n"
            "    import os\n"
            "    assert head == os.environ['FIXTURE_HEAD']\n"
            "    assert judgment == {'producer_runs': [11], 'verdict_checks': [12], 'audit': 'm-audit'}\n"
            "    return {'head': head, 'audit': judgment['audit'], 'verdict_checks': [{'conclusion': 'failure'}]}\n"
        )
        (Path(self.settings['coordinator']) / self.settings['guard']).write_text(json.dumps({
            'checkout': str(guard_dir), 'tool': str(deploy), 'tool_sha256': hashlib.sha256(deploy.read_bytes()).hexdigest(),
            'verified_file_sha256': {}, 'head': base,
        }))
        folder = self.folder()
        self.env['FIXTURE_FOLDER'] = str(folder)
        spec_path = folder / 'SPEC.json'
        landing_spec = {
            'kind': 'judged-first', 'wt': str(candidate), 'base': base, 'source': head, 'tree': tree, 'pr': 1,
            'items': [1300], 'piece': 'p', 'topic': 't', 'release': 2, 'review': 'Fixture review', 'title': 'Fixture',
            'files': 1, 'guard': self.settings['guard'], 'review_head': head, 'approved_head': head,
            'judgment': {'producer_runs': [11], 'verdict_checks': [12], 'audit': 'm-audit'},
        }
        spec_path.write_text(json.dumps(landing_spec))
        (folder / 'MERGE-BODY.txt').write_text('Fixture\n\nPipeline: 1300\n')
        profile = Path(self.settings['profile'])
        selected_profile = profile.read_text()
        foreign = self.root / 'elsewhere'
        profile.write_text(json.dumps(dict(
            json.loads(selected_profile), db_path=str(foreign / 'data.sqlite3'),
            authority_path=str(foreign / 'authority.json'),
        )))
        blocked = self.run_kit('land.py', folder, '--preflight')
        self.assertFalse((folder / 'board-command-ran').exists())
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn('landing profile does not bind to the selected instance', blocked.stderr)
        profile.write_text(selected_profile)
        selected_instance = Path(self.settings['instance'])
        selected_instance.mkdir()
        linked_database = selected_instance / 'data.sqlite3'
        linked_database.symlink_to(foreign / 'data.sqlite3')
        blocked = self.run_kit('land.py', folder, '--preflight')
        self.assertFalse((folder / 'board-command-ran').exists())
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn('landing profile does not bind to the selected instance', blocked.stderr)
        linked_database.unlink()
        (folder / 'BACKUP-VERIFIED.json').write_text(json.dumps({'verified': True, 'bundle_path': str(self.root / 'backup')}))
        (self.kit / 'realdata_proof.py').write_text(
            "import json, os, subprocess, sys\nfrom pathlib import Path\n"
            "_, backup, output, _, wt, *options = sys.argv\n"
            "assert options[:4] == ['--round-trip', '--base', os.environ['FIXTURE_BASE'], '--proposed-merge']\n"
            "parents = subprocess.check_output(['git', '-C', wt, 'rev-parse', options[4]+'^1', options[4]+'^{tree}'], text=True)\n"
            "assert parents.split() == [os.environ['FIXTURE_BASE'], os.environ['FIXTURE_TREE']]\n"
            "Path(output).mkdir(parents=True)\n"
            "(Path(output)/'RESULT.json').write_text(json.dumps({'versions': {'rehearse': {'up': {'answer': {"
            "'result': {'migrated': True, 'from_version': '74', 'schema_version': '75'}}}}}}))\n"
        )
        fixture = Path(self.settings['scratch']) / 'production-scale-74'
        fixture.mkdir()
        (self.kit / 'scale_rehearsal.py').write_text(
            "import json, sys\nfrom pathlib import Path\n"
            "fixture, output, _, wt, *options = sys.argv[1:]\n"
            "assert Path(fixture).is_dir() and Path(wt).is_dir()\n"
            "assert options == ['--from-version', '74', '--to-version', '75', '--require-production']\n"
            "Path(output).mkdir(parents=True)\n"
            "(Path(output)/'RESULT.json').write_text(json.dumps({'fixture': fixture}))\n"
        )
        resumed = self.run_kit('normalize_runner.py', '--check')
        self.assertEqual(resumed.returncode, 3, resumed.stdout + resumed.stderr)
        self.assertEqual(json.loads(resumed.stdout)['state'], 'RESUMED')
        self.env['FIXTURE_PENDING_GROUP'] = '1'
        blocked = self.run_kit('land.py', folder, '--preflight')
        del self.env['FIXTURE_PENDING_GROUP']
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn('Confirm the admitted group merge before another landing can merge', blocked.stdout)
        self.assertFalse((folder / 'PRE-MERGE.json').exists())
        for variable, value, reason in (
            ('FIXTURE_FREE', '48250000000', 'Landing needs 48,500,000,000 before merging'),
            ('FIXTURE_CHROME_MISSING', '1', 'Chrome for Testing is not executable'),
        ):
            with self.subTest(variable=variable):
                self.env[variable] = value
                blocked = self.run_kit('land.py', folder, '--preflight')
                del self.env[variable]
                self.assertNotEqual(blocked.returncode, 0, blocked.stdout)
                self.assertIn(reason, blocked.stdout)
                self.assertFalse((folder / 'fixture-admission-called').exists())
        extra_head = git(candidate, 'commit-tree', tree, '-p', head, '-m', 'Extra history\n\nPipeline: 1200')
        git(candidate, 'checkout', '--detach', extra_head)
        spec_path.write_text(json.dumps(dict(landing_spec, source=extra_head,
                                             review_head=extra_head, approved_head=extra_head)))
        gh.write_text(gh_script.replace(head, extra_head))
        blocked = self.run_kit('land.py', folder, '--preflight')
        git(candidate, 'checkout', '--detach', head)
        gh.write_text(gh_script)
        spec_path.write_text(json.dumps(landing_spec))
        self.assertNotEqual(blocked.returncode, 0, blocked.stdout)
        self.assertIn('Prospective merge ships Pipeline items [1200, 1300]. Landing expects [1300].',
                      blocked.stdout + blocked.stderr)
        self.assertFalse((folder / 'fixture-admission-called').exists())
        (folder / 'PRE-MERGE.json').unlink()
        for policy in ('keep', 'restart'):
            with self.subTest(policy=policy):
                self.env['FIXTURE_RUNNER_POLICY'] = policy
                for flags in ((), ('--preflight', '--check-detachment')):
                    blocked = self.run_kit('land.py', folder, *flags)
                    self.assertNotEqual(blocked.returncode, 0)
                    self.assertIn('STOP preflight Landings require a detached worker.', blocked.stdout)
                    self.assertFalse((folder / 'PRE-MERGE.json').exists())
                    self.assertFalse((folder / 'fixture-term').exists())
                preview = self.run_kit('land.py', folder, '--preflight')
                self.assertEqual(preview.returncode, 0, preview.stdout + preview.stderr)
                self.assertTrue((folder / 'board-command-ran').exists())
                self.assertIn(f'RUNNER POLICY {policy}', preview.stdout)
                (folder / 'PRE-MERGE.json').unlink()
        self.env['FIXTURE_RUNNER_POLICY'] = 'keep'
        receipt = json.loads((folder / 'JUDGED-PREFLIGHT.json').read_text())
        self.assertEqual(receipt['judgment']['head'], head)
        self.assertEqual(receipt['judgment']['verdict_checks'], [{'conclusion': 'failure'}])
        self.assertEqual(receipt['admission'], {'judged': True})
        marker = folder / 'fixture-admission-called'
        marker.unlink()
        self.env['FIXTURE_REFUSE_GUARD'] = '1'
        blocked = self.run_kit('land.py', folder, '--preflight')
        del self.env['FIXTURE_REFUSE_GUARD']
        self.assertNotEqual(blocked.returncode, 0, blocked.stdout + blocked.stderr)
        self.assertIn('fixture guard refused admission', blocked.stdout)
        self.assertNotIn('PREFLIGHT OK', blocked.stdout)
        self.assertTrue(marker.exists())
        for name in ('JUDGED-PREFLIGHT.json', 'fixture-combined', 'MERGED.json', 'fixture-deploy.json'):
            self.assertFalse((folder / name).exists(), name)
        (self.kit / 'runner_visible.py').write_text(
            'from contextlib import nullcontext\n'
            'def ensure(path): return "fixture visible"\n'
            'hold = nullcontext\n'
        )
        with (self.kit / 'github_commands.py').open('a') as module:
            module.write(
                '\nimport json, os\nfrom pathlib import Path\n'
                'def merge_pull(*args, **kwargs):\n'
                '    pre = Path(os.environ["FIXTURE_FOLDER"]) / "PRE-MERGE.json"\n'
                '    return {"mergeCommit": {"oid": json.loads(pre.read_text())["candidate"]}}\n'
            )
        (self.kit / 'landing_path_reading.py').write_text(
            "import json, os, sys\nfrom pathlib import Path\n"
            "assert sys.argv[1:] == ['refresh']\n"
            "landing = Path(os.environ['FIXTURE_FOLDER'])\n"
            "assert json.loads((landing / 'DEPLOY-END.json').read_text())['exit'] == 0\n"
            "print('fixture refresh refused', file=sys.stderr)\n"
            "sys.exit(7)\n"
        )
        launch = self.run_kit('land_detached.py', folder)
        self.assertEqual(launch.returncode, 0, launch.stdout + launch.stderr)
        log, = folder.glob('landing-*.log')
        self.assertEqual(self.wait_for_landing_file(log.with_suffix('.exit')).strip(), '0', log.read_text())
        self.assertFalse((folder / 'CARRY-WORK-COPY.json').exists())
        policy_at_deploy = json.loads((folder / 'fixture-deploy.json').read_text())
        self.assertEqual(policy_at_deploy['kind'], 'restart')
        receipt = json.loads((folder / 'SCALE-REHEARSAL.json').read_text())
        self.assertEqual(receipt['exit'], 0)
        self.assertEqual(json.loads(Path(receipt['result']).read_text())['fixture'], str(fixture))
        self.assertEqual(json.loads((folder / 'DEPLOY-END.json').read_text())['exit'], 0)
        refresh = json.loads((folder / 'LANDING-PATH-REFRESH.json').read_text())
        self.assertEqual(refresh['exit'], 7)
        self.assertEqual(refresh['stderr'].strip(), 'fixture refresh refused')
        self.assertIn('LANDING PATH refresh needs attention', log.read_text())


def git(cwd, *args):
    return subprocess.run(['git', '-C', str(cwd), '-c', 'user.name=t', '-c', 'user.email=t@t', *args],
                          capture_output=True, text=True, check=True).stdout.strip()


class Carry(Seat):
    """carry_ordinary.sh against a local bare repository standing in for the remote."""

    def setUp(self):
        super().setUp()
        self.gh_dir = self.root / 'gh-bin'
        self.gh_dir.mkdir()
        self.gh_state = self.root / 'gh-runs.json'
        self.gh_state.write_text(json.dumps({'runs': [], 'calls': [], 'fail_cancel': {}}))
        gh = self.gh_dir / 'gh'
        gh.write_text(
            f"#!{sys.executable} -I\n"
            "import json, re, sys, urllib.parse\n"
            "from pathlib import Path\n"
            f"state_path = Path({str(self.gh_state)!r})\n"
            "state = json.loads(state_path.read_text())\n"
            "args = sys.argv[1:]\n"
            "if len(args) != 4 or args[0] != 'api' or args[1] != '-X':\n"
            "    sys.exit(91)\n"
            "method, target = args[2], args[3]\n"
            "state['calls'].append([method, target])\n"
            "parsed = urllib.parse.urlsplit(target)\n"
            "if method == 'GET' and parsed.path == 'repos/o/r/actions/workflows/checks.yml/runs':\n"
            "    query = urllib.parse.parse_qs(parsed.query)\n"
            "    sha = (query.get('head_sha') or [None])[0]\n"
            "    event = (query.get('event') or [None])[0]\n"
            "    runs = [r for r in state['runs']\n"
            "            if (not sha or r.get('head_sha') == sha) and (not event or r.get('event') == event)]\n"
            "    state_path.write_text(json.dumps(state))\n"
            "    print(json.dumps({'total_count': len(runs), 'workflow_runs': runs}))\n"
            "    sys.exit(0)\n"
            "match = re.fullmatch(r'repos/o/r/actions/runs/([1-9][0-9]*)/cancel', parsed.path)\n"
            "if method == 'POST' and match:\n"
            "    run_id = match.group(1)\n"
            "    failure = (state.get('fail_cancel') or {}).get(run_id)\n"
            "    if failure:\n"
            "        state_path.write_text(json.dumps(state))\n"
            "        sys.stderr.write(failure.get('stderr', 'cancel failed\\n'))\n"
            "        sys.exit(int(failure.get('code', 1)))\n"
            "    for row in state['runs']:\n"
            "        if str(row.get('id')) == run_id:\n"
            "            row['status'] = 'completed'\n"
            "            row['conclusion'] = 'cancelled'\n"
            "    state_path.write_text(json.dumps(state))\n"
            "    print('{}')\n"
            "    sys.exit(0)\n"
            "state_path.write_text(json.dumps(state))\n"
            "sys.exit(92)\n"
        )
        gh.chmod(0o700)
        remote, work = self.root / 'remote.git', self.root / 'work'
        subprocess.run(['git', 'init', '-q', '--bare', str(remote)], check=True)
        subprocess.run(['git', 'init', '-q', str(work)], check=True)
        (work / 'base.txt').write_text('base\n')
        git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'start')
        git(work, 'checkout', '-q', '-b', 'piece')
        (work / 'piece.txt').write_text('piece\n')
        git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'piece')
        self.head = git(work, 'rev-parse', 'HEAD')
        git(work, 'checkout', '-q', '-b', 'live', 'HEAD~1')
        (work / 'live.txt').write_text('live\n')
        git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'live')
        self.live = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', str(remote), 'piece', 'live')
        subprocess.run(['git', 'clone', '-q', str(remote), str(self.root / 'gitclone')], check=True)
        self.settings.update({'remote': str(remote), 'release_branch': 'live', 'clone': str(self.root / 'gitclone')})
        self.write_config()
        self.landing = self.folder()
        spec = json.loads((self.landing / 'SPEC.json').read_text())
        spec.update({'piece': 'p', 'topic': 't', 'release': 9, 'title': 'x', 'review': 'r',
                     'approved_head': self.head, 'review_head': self.head})
        (self.landing / 'SPEC.json').write_text(json.dumps(spec))

    def write_config(self):
        super().write_config()
        if hasattr(self, 'gh_dir'):
            self.env['PATH'] = str(self.gh_dir) + os.pathsep + self.env['PATH']

    def test_a_refused_preflight_after_the_carry_is_the_carrys_exit(self):
        out = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'piece-carry')
        self.assertIn('CARRIED 1300', out.stdout)
        self.assertEqual(out.returncode, 5, out.stdout + out.stderr)
        self.assertIn('the preflight refused', out.stdout)
        self.assertTrue((self.landing / 'carry-preflight.out').read_text())

    def test_a_refused_push_is_the_carrys_exit_and_leaves_the_spec_alone(self):
        hook = self.root / 'remote.git' / 'hooks' / 'pre-receive'
        hook.write_text('#!/bin/sh\necho refused by the stand-in remote\nexit 1\n')
        hook.chmod(0o755)
        before = (self.landing / 'SPEC.json').read_text()
        out = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'piece-carry')
        self.assertEqual(out.returncode, 4, out.stdout + out.stderr)
        self.assertIn('was refused', out.stdout)
        self.assertEqual((self.landing / 'SPEC.json').read_text(), before)

    def test_an_approved_retry_reuses_the_pushed_merge_and_starts_the_comparison(self):
        (self.kit / 'land.py').write_text(
            "import os, sys\nfrom pathlib import Path\n"
            "assert sys.argv[2:] == ['--preflight', '--record-landing-path']\n"
            "with (Path(sys.argv[1]) / 'preflight-reads').open('a') as log: log.write(os.environ['FIXTURE_APPROVED'] + '\\n')\n"
            "print('PREFLIGHT OK')\n"
        )
        (self.kit / 'compare_ordinary.py').write_text(
            "import os, subprocess, sys\nfrom pathlib import Path\n"
            "assert sys.argv[3:] == ['--early']\n"
            "lane = Path(__file__).parent.parent / 'lane_lock.py'\n"
            "held = subprocess.check_output([sys.executable, str(lane), 'status'], text=True)\n"
            "assert '1300 approved Node comparison' in held, held\n"
            "if os.environ['FIXTURE_APPROVED'] == 'yes':\n"
            "    (Path(sys.argv[1]) / 'compared').touch()\n"
            "    print('no new node failure')\n"
            "else: print('Node comparison waits for exact-head approval.')\n"
        )
        self.env.update(FIXTURE_APPROVED='no', GIT_AUTHOR_DATE='2026-11-01T12:00:00Z', GIT_COMMITTER_DATE='2026-11-01T12:00:00Z')
        first = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'piece-carry')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        path = self.landing / 'SPEC.json'
        saved = json.loads(path.read_text())
        self.assertEqual(git(Path(saved['wt']), 'rev-parse', 'HEAD^1', 'HEAD^2').splitlines(), [self.head, self.live])
        self.assertFalse((self.landing / 'compared').exists())

        self.env.update(FIXTURE_APPROVED='yes', GIT_AUTHOR_DATE='2026-11-01T13:00:00Z', GIT_COMMITTER_DATE='2026-11-01T13:00:00Z')
        prepared = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'piece-carry', '--prepare-only')
        self.assertEqual(prepared.returncode, 0, prepared.stdout + prepared.stderr)
        self.assertIn('Reusing carry ' + saved['source'], prepared.stdout)
        self.assertFalse((self.landing / 'compared').exists())
        second = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'piece-carry')
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        self.assertIn('Reusing carry ' + saved['source'], second.stdout)
        self.assertEqual(json.loads(path.read_text())['source'], saved['source'])
        self.assertEqual(git(self.root / 'remote.git', 'rev-parse', 'refs/heads/piece-carry'), saved['source'])
        self.assertEqual((self.landing / 'preflight-reads').read_text().splitlines(), ['no', 'yes', 'yes'])
        self.assertTrue((self.landing / 'compared').exists())

    def archive_conflict(self, *, source_conflict=False, good_bundle=True):
        repo = self.root / 'work'
        git(repo, 'switch', '-qc', 'archive-base', git(repo, 'merge-base', self.head, self.live))
        web, tools = repo / 'web', repo / 'tools/web-bundle'
        web.mkdir()
        tools.mkdir(parents=True)
        (web / 'app.mjs').write_text('original\n')
        archive = web / 'startup-modules.json.gz'
        archive.write_bytes(gzip.compress(b'original', mtime=0))
        (tools / 'bundle.mjs').write_text(
            "import gzip, hashlib, json, sys\n"
            "from pathlib import Path\n"
            "web = Path('../../web')\n"
            "archive = web / 'startup-modules.json.gz'\n"
            "source = hashlib.sha256(b''.join(p.read_bytes() for p in sorted(web.glob('*.mjs')))).hexdigest()\n"
            "content = gzip.compress(json.dumps({'source': source}).encode(), mtime=0)\n"
            "if '--check' in sys.argv:\n"
            f"    assert {good_bundle!r} and archive.read_bytes() == content, 'fixture bundle check failed'\n"
            "else:\n"
            "    archive.write_bytes(content)\n")
        git(repo, 'add', '.')
        git(repo, 'commit', '-qm', 'archive ancestor')
        common = git(repo, 'rev-parse', 'HEAD')
        for branch, module in (('archive-piece', 'piece.mjs'), ('archive-live', 'live.mjs')):
            git(repo, 'switch', '-qc', branch, common)
            (web / ('app.mjs' if source_conflict else module)).write_text(branch + '\n')
            archive.write_bytes(gzip.compress(branch.encode(), mtime=0))
            git(repo, 'add', '.')
            git(repo, 'commit', '-qm', branch)
            git(repo, 'push', '-q', self.settings['remote'], branch)
        self.head = git(repo, 'rev-parse', 'archive-piece')
        self.live = git(repo, 'rev-parse', 'archive-live')
        self.settings['release_branch'] = 'archive-live'
        self.write_config()
        path = self.landing / 'SPEC.json'
        spec = json.loads(path.read_text())
        spec.update(kind='ordinary', approved_head=self.head, review_head=self.head, pr=4)
        path.write_text(json.dumps(spec))
        binaries = self.root / 'bundle-bin'
        binaries.mkdir()
        for name, script in (
                ('npm', '#!/bin/sh\ntest "$1" = ci && test "$2" = --ignore-scripts\n'),
                ('node', '#!/bin/sh\nexec ' + shlex.quote(sys.executable) + ' "$@"\n')):
            executable = binaries / name
            executable.write_text(script)
            executable.chmod(0o700)
        self.env['PATH'] = str(binaries) + os.pathsep + self.env['PATH']
        (self.kit / 'land.py').write_text(
            "import json, sys\nfrom pathlib import Path\n"
            "sys.path.insert(0, str(Path(__file__).resolve().parent))\n"
            "from startup_archive_carry import verify\n"
            "spec = json.loads((Path(sys.argv[1]) / 'SPEC.json').read_text())\n"
            "assert spec['review_head'] == spec['approved_head'] and spec['source'] != spec['review_head']\n"
            "if 'startup_archive' in spec:\n"
            "    verify(Path(spec['wt']), spec['approved_head'], spec['base'], spec['source'], spec['startup_archive'])\n"
            "print('PREFLIGHT OK')\n")
        (self.kit / 'compare_ordinary.py').write_text("print('no new Node failure')\n")
        return path

    def test_sole_archive_conflict_carries_the_original_review_and_reuses_the_receipt(self):
        path = self.archive_conflict()
        argv = ('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        first = self.run_kit(*argv)
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        self.assertIn('Regenerated and checked', first.stdout)
        carried = json.loads(path.read_text())
        repo = Path(carried['wt'])
        self.assertEqual((carried['approved_head'], carried['review_head']), (self.head, self.head))
        self.assertEqual(git(repo, 'rev-parse', 'HEAD^1', 'HEAD^2').splitlines(), [self.head, self.live])
        self.assertEqual(carried['startup_archive']['archive_sha256'],
                         hashlib.sha256((repo / 'web/startup-modules.json.gz').read_bytes()).hexdigest())
        self.assertEqual(carried['startup_archive']['modules_sha256'],
                         hashlib.sha256(b'original\narchive-live\narchive-piece\n').hexdigest())
        self.assertEqual(carried['startup_archive']['bundler_tree'],
                         git(repo, 'rev-parse', self.live + ':tools/web-bundle'))
        second = self.run_kit(*argv)
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        self.assertIn('Reusing carry ' + carried['source'], second.stdout)
        self.assertEqual(json.loads(path.read_text()), carried)

        from tools.landing.verify_published_release import check_approved_tree
        with patch.dict(os.environ, PATH=self.env['PATH']):
            receipt = check_approved_tree(repo, self.landing, carried, [], self.head, None, None)['startup_archive']
            self.assertEqual(receipt, carried['startup_archive'])
            wrong_receipt = dict(carried, startup_archive=dict(receipt, archive_sha256='0' * 64))
            with self.assertRaisesRegex(ValueError, 'differs from the carry receipt'):
                check_approved_tree(repo, self.landing, wrong_receipt, [], self.head, None, None)

            (repo / 'web/app.mjs').write_text('unapproved source\n')
            subprocess.run(['node', 'bundle.mjs'], cwd=repo / 'tools/web-bundle', check=True)
            git(repo, 'add', 'web/app.mjs', 'web/startup-modules.json.gz')
            git(repo, 'commit', '-q', '--amend', '--no-edit')
            source = git(repo, 'rev-parse', 'HEAD')
            archive = (repo / 'web/startup-modules.json.gz').read_bytes()
            forged = dict(receipt, carry=source, archive_sha256=hashlib.sha256(archive).hexdigest(),
                          modules_sha256=json.loads(gzip.decompress(archive))['source'])
            tampered = dict(carried, source=source, startup_archive=forged)
            with self.assertRaisesRegex(ValueError, 'changes source outside'):
                check_approved_tree(repo, self.landing, tampered, [], self.head, None, None)

    def test_archive_and_source_conflict_stays_on_the_review_path(self):
        path = self.archive_conflict(source_conflict=True)
        before = path.read_bytes()
        result = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn('CONFLICT: web/app.mjs web/startup-modules.json.gz', result.stdout)
        self.assertEqual(path.read_bytes(), before)

    def test_archive_carry_resumes_the_same_commit_after_a_lost_push_result(self):
        path = self.archive_conflict()
        original = path.read_bytes()
        real_git = shlex.quote(shutil.which('git'))
        wrapper = self.root / 'bundle-bin' / 'git'
        wrapper.write_text(
            '#!/bin/sh\n'
            'if [ "$1" = push ] && [ "${LOSE_PUSH_RESULT:-}" = yes ]; then\n'
            f'  {real_git} "$@" && exit 1\n'
            '  exit $?\n'
            'fi\n'
            f'exec {real_git} "$@"\n'
        )
        wrapper.chmod(0o700)
        self.env.update(LOSE_PUSH_RESULT='yes', GIT_COMMITTER_DATE='2026-12-01T00:00:00Z')
        argv = ('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        result = self.run_kit(*argv)
        self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
        self.assertEqual(path.read_bytes(), original)
        pending = self.landing / 'STARTUP-ARCHIVE-PENDING.json'
        receipt = json.loads(pending.read_text())['receipt']
        self.assertEqual(git(self.root / 'remote.git', 'rev-parse', 'refs/heads/archive-carry'), receipt['carry'])

        self.env.update(LOSE_PUSH_RESULT='no', GIT_COMMITTER_DATE='2026-12-02T00:00:00Z')
        retried = self.run_kit(*argv)
        self.assertEqual(retried.returncode, 0, retried.stdout + retried.stderr)
        self.assertIn('Reusing staged archive carry ' + receipt['carry'], retried.stdout)
        self.assertEqual(json.loads(path.read_text())['startup_archive'], receipt)
        self.assertFalse(pending.exists())

    def test_completed_reviewed_carry_takes_precedence_over_a_refused_pending_push(self):
        path = self.archive_conflict()
        hook = self.root / 'remote.git' / 'hooks' / 'pre-receive'
        hook.write_text('#!/bin/sh\nexit 1\n')
        hook.chmod(0o700)
        self.env['GIT_COMMITTER_DATE'] = '2026-12-01T00:00:00Z'
        argv = ('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        failed = self.run_kit(*argv)
        self.assertEqual(failed.returncode, 4, failed.stdout + failed.stderr)
        pending = json.loads((self.landing / 'STARTUP-ARCHIVE-PENDING.json').read_text())['receipt']
        hook.unlink()

        resolver = self.root / 'resolver.py'
        resolver.write_text("import subprocess\nsubprocess.run(['node', 'bundle.mjs'], cwd='tools/web-bundle', check=True)\n")
        self.env.update(RESOLVER=str(resolver), GIT_COMMITTER_DATE='2026-12-02T00:00:00Z')
        manual = self.run_kit(*argv)
        self.assertEqual(manual.returncode, 0, manual.stdout + manual.stderr)
        saved = json.loads(path.read_text())
        self.assertNotEqual(saved['source'], pending['carry'])
        self.assertNotIn('startup_archive', saved)

        del self.env['RESOLVER']
        retried = self.run_kit(*argv)
        self.assertEqual(retried.returncode, 0, retried.stdout + retried.stderr)
        self.assertIn('Reusing carry ' + saved['source'], retried.stdout)
        self.assertEqual(git(self.root / 'remote.git', 'rev-parse', 'refs/heads/archive-carry'), saved['source'])

    def test_a_failed_bundle_check_refuses_without_publishing_a_carry(self):
        path = self.archive_conflict(good_bundle=False)
        before = path.read_bytes()
        result = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn('fixture bundle check failed', result.stderr)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(git(Path(json.loads(before)['wt']), 'status', '--porcelain'), '')
        self.assertEqual(git(self.root / 'remote.git', 'for-each-ref', 'refs/heads/archive-carry'), '')

    def test_group_publication_keeps_a_member_archive_receipt(self):
        from tools.landing.release_group import source_archives
        from tools.landing.verify_published_release import Refused, check_approved_tree, _json_bytes

        path = self.archive_conflict()
        first = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        spec = json.loads(path.read_text())
        repo = Path(spec['wt'])
        git(repo, 'switch', '-qc', 'group-other', self.live)
        (repo / 'guide.md').write_text('Independent documentation\n')
        git(repo, 'add', 'guide.md')
        git(repo, 'commit', '-qm', 'Second approved source')
        other = git(repo, 'rev-parse', 'HEAD')
        git(repo, 'switch', '-q', '--detach', spec['source'])
        git(repo, 'merge', '-q', '--no-edit', other)
        group = dict(base=self.live, source=git(repo, 'rev-parse', 'HEAD'), tree=git(repo, 'rev-parse', 'HEAD^{tree}'),
                     source_piece_ids=['p-one', 'p-two'])
        rows = [{'item': 1300, 'approved_head': self.head}, {'item': 1301, 'approved_head': other}]
        sources = [{'number': 1300, 'frozen_head': self.head, 'carry': spec['source']},
                   {'number': 1301, 'frozen_head': other, 'carry': other}]
        folder = self.landing.with_name('1300-1301-land')
        folder.mkdir()
        with patch.dict(os.environ, PATH=self.env['PATH']):
            proof = source_archives(folder.parent, repo, self.live, sources)
            self.assertEqual(proof, {'1300': spec['startup_archive']})
            comparison = dict(status='passed', base_commit=self.live, candidate_commit=group['source'], tree=group['tree'],
                              sources=sources, startup_archives=proof)
            packet = dict(comparison=comparison,
                          offer={'comparison_sha256': hashlib.sha256(_json_bytes(comparison)).hexdigest()})
            evidence = folder / 'GROUP-PREMERGE.json'
            evidence.write_text(json.dumps(packet))
            self.assertEqual(check_approved_tree(repo, folder, group, rows, group['source'], None, None),
                             {'startup_archives': proof})
            failed = dict(comparison, status='failed')
            failed_packet = dict(comparison=failed,
                                 offer={'comparison_sha256': hashlib.sha256(_json_bytes(failed)).hexdigest()})
            evidence.write_text(json.dumps(failed_packet))
            with self.assertRaisesRegex(Refused, 'saved group comparison no longer matches'):
                check_approved_tree(repo, folder, group, rows, group['source'], None, None)
            proof['1300']['archive_sha256'] = '0' * 64
            evidence.write_text(json.dumps(packet))
            with self.assertRaisesRegex(Refused, 'saved group comparison no longer matches'):
                check_approved_tree(repo, folder, group, rows, group['source'], None, None)

    def stub_ordinary_preflight(self):
        (self.kit / 'land.py').write_text("print('PREFLIGHT OK')\n")
        (self.kit / 'compare_ordinary.py').write_text("print('no new node failure')\n")

    def test_ordinary_carries_mark_skip_ci_across_clean_archive_and_resolved_paths_and_preserve_reused_shas(self):
        self.stub_ordinary_preflight()
        path = self.landing / 'SPEC.json'
        self.env.update(GIT_AUTHOR_DATE='2026-12-01T12:00:00Z', GIT_COMMITTER_DATE='2026-12-01T12:00:00Z')
        clean = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'piece-carry')
        self.assertEqual(clean.returncode, 0, clean.stdout + clean.stderr)
        saved_clean = json.loads(path.read_text())
        wt = Path(saved_clean['wt'])
        self.assertIn('[skip ci]', git(wt, 'log', '-1', '--format=%B', saved_clean['source']))

        self.env.update(GIT_AUTHOR_DATE='2026-12-01T13:00:00Z', GIT_COMMITTER_DATE='2026-12-01T13:00:00Z')
        reused = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'piece-carry')
        self.assertEqual(reused.returncode, 0, reused.stdout + reused.stderr)
        self.assertIn('Reusing carry ' + saved_clean['source'], reused.stdout)
        self.assertEqual(json.loads(path.read_text())['source'], saved_clean['source'])

        # A previously reviewed carry commit without [skip ci] keeps its exact reviewed SHA on reuse.
        git(wt, 'checkout', '-q', '--detach', self.head)
        git(wt, 'merge', '-q', '--no-edit', '-m', 'Reviewed carry without skip marker', self.live)
        reviewed_carry = git(wt, 'rev-parse', 'HEAD')
        reviewed_tree = git(wt, 'rev-parse', 'HEAD^{tree}')
        self.assertNotIn('[skip ci]', git(wt, 'log', '-1', '--format=%B', reviewed_carry))
        spec = json.loads(path.read_text())
        spec.update(source=reviewed_carry, carry=reviewed_carry, tree=reviewed_tree, base=self.live)
        path.write_text(json.dumps(spec))
        kept = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'reviewed-carry')
        self.assertEqual(kept.returncode, 0, kept.stdout + kept.stderr)
        self.assertIn('Reusing carry ' + reviewed_carry, kept.stdout)
        self.assertEqual(json.loads(path.read_text())['source'], reviewed_carry)
        self.assertEqual(git(self.root / 'remote.git', 'rev-parse', 'refs/heads/reviewed-carry'), reviewed_carry)

        # An approved head already descending from live keeps its exact reviewed SHA untouched.
        work = self.root / 'work'
        git(work, 'checkout', '-q', '-b', 'fast-piece', self.live)
        (work / 'fast.txt').write_text('already on live\n')
        git(work, 'add', 'fast.txt')
        git(work, 'commit', '-q', '-m', 'Reviewed head already on live')
        fast_head = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'fast-piece')
        spec = json.loads(path.read_text())
        for field in ('source', 'carry', 'tree', 'base'):
            spec.pop(field, None)
        spec.update(approved_head=fast_head, review_head=fast_head)
        path.write_text(json.dumps(spec))
        fast = self.run_kit('carry_ordinary.sh', '1300', fast_head, self.live, 'fast-carry')
        self.assertEqual(fast.returncode, 0, fast.stdout + fast.stderr)
        self.assertEqual(json.loads(path.read_text())['source'], fast_head)
        self.assertEqual(git(self.root / 'remote.git', 'rev-parse', 'refs/heads/fast-carry'), fast_head)

        # Startup-archive regeneration path includes [skip ci] and preserves its SHA on reuse.
        path = self.archive_conflict()
        archive_run = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        self.assertEqual(archive_run.returncode, 0, archive_run.stdout + archive_run.stderr)
        archive_spec = json.loads(path.read_text())
        self.assertIn('[skip ci]', git(Path(archive_spec['wt']), 'log', '-1', '--format=%B', archive_spec['source']))
        archive_reused = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'archive-carry')
        self.assertEqual(archive_reused.returncode, 0, archive_reused.stdout + archive_reused.stderr)
        self.assertEqual(json.loads(path.read_text())['source'], archive_spec['source'])

    def test_ordinary_conflict_resolution_carry_marks_skip_ci(self):
        path = self.archive_conflict(source_conflict=True)
        resolver = self.root / 'resolve_conflict.py'
        resolver.write_text(
            "import subprocess, sys\nfrom pathlib import Path\n"
            "target = Path(sys.argv[1])\n"
            "if target.as_posix() == 'web/app.mjs':\n"
            "    target.write_text('resolved source\\n')\n"
            "else:\n"
            "    subprocess.run(['node', 'bundle.mjs'], cwd='tools/web-bundle', check=True)\n"
        )
        self.env['RESOLVER'] = str(resolver)
        resolved = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'resolved-carry')
        del self.env['RESOLVER']
        self.assertEqual(resolved.returncode, 0, resolved.stdout + resolved.stderr)
        resolved_spec = json.loads(path.read_text())
        self.assertIn('[skip ci]', git(Path(resolved_spec['wt']), 'log', '-1', '--format=%B', resolved_spec['source']))

    def test_judged_carry_and_release_branch_keep_full_checks(self):
        workflow = (ROOT / '.github' / 'workflows' / 'checks.yml').read_text()
        self.assertIn('\n  pull_request:\n', workflow)
        self.assertIn("- 'release/**'", workflow)
        self.stub_ordinary_preflight()
        path = self.landing / 'SPEC.json'
        spec = json.loads(path.read_text())
        spec['kind'] = 'judged-first'
        path.write_text(json.dumps(spec))
        clean = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'judged-carry', '--prepare-only')
        self.assertEqual(clean.returncode, 0, clean.stdout + clean.stderr)
        judged_clean = json.loads(path.read_text())['source']
        wt = Path(json.loads(path.read_text())['wt'])
        self.assertNotIn('[skip ci]', git(wt, 'log', '-1', '--format=%B', judged_clean))

        path = self.archive_conflict(source_conflict=True)
        spec = json.loads(path.read_text())
        spec['kind'] = 'judged-first'
        for field in ('source', 'carry', 'tree', 'base'):
            spec.pop(field, None)
        path.write_text(json.dumps(spec))
        resolver = self.root / 'resolve_judged.py'
        resolver.write_text(
            "import subprocess, sys\nfrom pathlib import Path\n"
            "target = Path(sys.argv[1])\n"
            "if target.as_posix() == 'web/app.mjs':\n"
            "    target.write_text('resolved judged\\n')\n"
            "else:\n"
            "    subprocess.run(['node', 'bundle.mjs'], cwd='tools/web-bundle', check=True)\n"
        )
        self.env['RESOLVER'] = str(resolver)
        resolved = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'judged-resolved', '--prepare-only')
        del self.env['RESOLVER']
        self.assertEqual(resolved.returncode, 0, resolved.stdout + resolved.stderr)
        judged_resolved = json.loads(path.read_text())['source']
        self.assertNotIn('[skip ci]', git(Path(json.loads(path.read_text())['wt']), 'log', '-1', '--format=%B', judged_resolved))

    def test_replacing_an_ordinary_carry_cancels_only_unconsumed_pull_request_checks_runs(self):
        self.stub_ordinary_preflight()
        path = self.landing / 'SPEC.json'
        first = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'carry-after-1')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        carry_1 = json.loads(path.read_text())['source']
        self.assertEqual(json.loads(self.gh_state.read_text())['calls'], [])

        # Sibling judged landing consuming run 106 prevents run 106 from being cancelled.
        sibling = self.folder('1301')
        sibling_spec = json.loads((sibling / 'SPEC.json').read_text())
        sibling_spec.update(kind='judged-first', judgment={'producer_runs': [106], 'verdict_checks': [206], 'audit': 'm-a'})
        (sibling / 'SPEC.json').write_text(json.dumps(sibling_spec))

        self.gh_state.write_text(json.dumps({
            'calls': [],
            'fail_cancel': {'107': {'code': 1, 'stderr': 'gh: Cannot cancel a workflow run that is completed. (HTTP 409)\n'}},
            'runs': [
                {'id': 101, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 102, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'queued', 'conclusion': None},
                {'id': 103, 'head_sha': carry_1, 'event': 'push', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 104, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'completed', 'conclusion': 'failure'},
                {'id': 105, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/verdict.yml',
                 'name': 'Verdict', 'status': 'in_progress', 'conclusion': None},
                {'id': 106, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 107, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
            ],
        }))

        work = self.root / 'work'
        git(work, 'checkout', '-q', 'live')
        (work / 'live-2.txt').write_text('second live release\n')
        git(work, 'add', 'live-2.txt')
        git(work, 'commit', '-q', '-m', 'live 2')
        live_2 = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')

        second = self.run_kit('carry_ordinary.sh', '1300', self.head, live_2, 'carry-after-2')
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        carry_2 = json.loads(path.read_text())['source']
        self.assertNotEqual(carry_2, carry_1)
        calls = json.loads(self.gh_state.read_text())['calls']
        cancelled = [call[1] for call in calls if call[0] == 'POST']
        self.assertEqual(cancelled, [
            'repos/o/r/actions/runs/101/cancel',
            'repos/o/r/actions/runs/102/cancel',
            'repos/o/r/actions/runs/107/cancel',
        ])

        # If another landing folder still names carry_2, replacing carry_2 does not cancel its run.
        shared = self.folder('1302')
        shared_spec = json.loads((shared / 'SPEC.json').read_text())
        shared_spec.update(source=carry_2, carry=carry_2, base=live_2)
        (shared / 'SPEC.json').write_text(json.dumps(shared_spec))
        self.gh_state.write_text(json.dumps({
            'calls': [], 'fail_cancel': {},
            'runs': [{'id': 201, 'head_sha': carry_2, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                      'name': 'Checks', 'status': 'in_progress', 'conclusion': None}],
        }))
        git(work, 'checkout', '-q', 'live')
        (work / 'live-3.txt').write_text('third live release\n')
        git(work, 'add', 'live-3.txt')
        git(work, 'commit', '-q', '-m', 'live 3')
        live_3 = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')
        third = self.run_kit('carry_ordinary.sh', '1300', self.head, live_3, 'carry-after-3')
        self.assertEqual(third.returncode, 0, third.stdout + third.stderr)
        self.assertEqual([c for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [])

        # Removing the sibling reference, a 2-parent carry commit that touched a guarded path is still never cancelled.
        shutil.rmtree(shared)
        git(work, 'checkout', '-q', '-b', 'guarded-piece', live_2)
        (work / 'tools').mkdir(exist_ok=True)
        (work / 'tools' / 'deploy.py').write_text('# guarded deploy tool\n')
        git(work, 'add', 'tools/deploy.py')
        git(work, 'commit', '-q', '-m', 'guarded change')
        guarded_head = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'guarded-piece')
        spec = json.loads(path.read_text())
        for field in ('source', 'carry', 'tree', 'base'):
            spec.pop(field, None)
        spec.update(approved_head=guarded_head, review_head=guarded_head)
        path.write_text(json.dumps(spec))
        fourth = self.run_kit('carry_ordinary.sh', '1300', guarded_head, live_3, 'guarded-after-3')
        self.assertEqual(fourth.returncode, 0, fourth.stdout + fourth.stderr)
        guarded_carry_3 = json.loads(path.read_text())['source']
        self.assertNotEqual(guarded_carry_3, guarded_head)
        self.gh_state.write_text(json.dumps({
            'calls': [], 'fail_cancel': {},
            'runs': [{'id': 301, 'head_sha': guarded_carry_3, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                      'name': 'Checks', 'status': 'in_progress', 'conclusion': None}],
        }))
        git(work, 'checkout', '-q', 'live')
        (work / 'live-4.txt').write_text('fourth live release\n')
        git(work, 'add', 'live-4.txt')
        git(work, 'commit', '-q', '-m', 'live 4')
        live_4 = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')
        fifth = self.run_kit('carry_ordinary.sh', '1300', guarded_head, live_4, 'guarded-after-4')
        self.assertEqual(fifth.returncode, 0, fifth.stdout + fifth.stderr)
        self.assertEqual([c for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [])

    def test_red_team_edge_cases_preserve_approved_head_remote_reviewed_carry_and_failed_merge_body(self):
        self.stub_ordinary_preflight()
        path = self.landing / 'SPEC.json'
        work = self.root / 'work'
        clone = Path(self.settings['clone'])

        # 1. Remote-only reviewed carry (not yet fetched into gitclone) is fetched and reused with its exact SHA.
        git(work, 'checkout', '-q', '--detach', self.head)
        git(work, 'merge', '-q', '--no-edit', '-m', 'Remote reviewed carry without skip marker', self.live)
        remote_reviewed = git(work, 'rev-parse', 'HEAD')
        remote_tree = git(work, 'rev-parse', 'HEAD^{tree}')
        git(work, 'push', '-q', self.settings['remote'], f'{remote_reviewed}:refs/heads/remote-reviewed-br')
        self.assertNotEqual(
            subprocess.run(['git', '-C', str(clone), 'cat-file', '-e', f'{remote_reviewed}^{{commit}}'],
                           capture_output=True).returncode, 0)
        spec = json.loads(path.read_text())
        spec.update(source=remote_reviewed, carry=remote_reviewed, tree=remote_tree, base=self.live)
        path.write_text(json.dumps(spec))
        reused_remote = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'remote-reviewed-br')
        self.assertEqual(reused_remote.returncode, 0, reused_remote.stdout + reused_remote.stderr)
        self.assertIn('Reusing carry ' + remote_reviewed, reused_remote.stdout)
        self.assertEqual(json.loads(path.read_text())['source'], remote_reviewed)

        # 2. Replacing an already-current ordinary approved_head never cancels an active run on approved_head itself.
        git(work, 'checkout', '-q', '-b', 'ordinary-current', self.live)
        (work / 'ordinary-current.txt').write_text('ordinary change\n')
        git(work, 'add', 'ordinary-current.txt')
        git(work, 'commit', '-q', '-m', 'Ordinary frozen head with deliberate run')
        ordinary_head = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'ordinary-current')
        spec = json.loads(path.read_text())
        for field in ('source', 'carry', 'tree', 'base'):
            spec.pop(field, None)
        spec.update(approved_head=ordinary_head, review_head=ordinary_head)
        path.write_text(json.dumps(spec))
        on_live_1 = self.run_kit('carry_ordinary.sh', '1300', ordinary_head, self.live, 'ordinary-br-1')
        self.assertEqual(on_live_1.returncode, 0, on_live_1.stdout + on_live_1.stderr)
        self.assertEqual(json.loads(path.read_text())['source'], ordinary_head)

        git(work, 'checkout', '-q', 'live')
        (work / 'live-next.txt').write_text('next live\n')
        git(work, 'add', 'live-next.txt')
        git(work, 'commit', '-q', '-m', 'live next')
        live_2 = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')
        self.gh_state.write_text(json.dumps({
            'calls': [], 'fail_cancel': {},
            'runs': [{'id': 401, 'head_sha': ordinary_head, 'event': 'pull_request',
                      'path': '.github/workflows/checks.yml', 'name': 'Checks', 'status': 'in_progress',
                      'conclusion': None}],
        }))
        on_live_2 = self.run_kit('carry_ordinary.sh', '1300', ordinary_head, live_2, 'ordinary-br-2')
        self.assertEqual(on_live_2.returncode, 0, on_live_2.stdout + on_live_2.stderr)
        carry_on_2 = json.loads(path.read_text())['source']
        self.assertNotEqual(carry_on_2, ordinary_head)
        self.assertEqual([c for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [])

        # 3. A refused MERGE-BODY.txt preserves SAVED in SPEC.json so rerunning after fixing cancels carry_on_2's run;
        #    also verifies PENDING_OLD_CARRY alongside SAVED, malformed sibling JSON shielding, non-*-land folders,
        #    and runs targeting a different base branch.
        (self.landing / 'MERGE-BODY.txt').write_text('Wrong trailer\n\nPipeline: 9999\n')
        git(work, 'checkout', '-q', 'live')
        (work / 'live-third.txt').write_text('third live\n')
        git(work, 'add', 'live-third.txt')
        git(work, 'commit', '-q', '-m', 'live third')
        live_3 = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')
        refused_body = self.run_kit('carry_ordinary.sh', '1300', ordinary_head, live_3, 'ordinary-br-3')
        self.assertEqual(refused_body.returncode, 3, refused_body.stdout + refused_body.stderr)
        self.assertEqual(json.loads(path.read_text())['carry'], carry_on_2)

        # Stage an extra superseded carry on ordinary_head + self.live in STARTUP-ARCHIVE-PENDING.json while SAVED is carry_on_2.
        wt = Path(json.loads(path.read_text())['wt'])
        staged_old_carry = git(wt, 'commit-tree', f'{ordinary_head}^{{tree}}', '-p', ordinary_head, '-p', self.live,
                               '-m', 'Staged carry')
        pending_file = self.landing / 'STARTUP-ARCHIVE-PENDING.json'
        pending_file.write_text(json.dumps({'branch': 'staged-br', 'receipt': {
            'carry': staged_old_carry, 'base': self.live, 'approved_head': ordinary_head,
        }}))

        # Non-*-land folder with stringified run ID.
        custom_dir = Path(self.settings['work']) / 'custom-judged-folder'
        custom_dir.mkdir()
        (custom_dir / 'JUDGED-PREFLIGHT.json').write_text(json.dumps({
            'judgment': {'producer_runs': [{'id': '404'}]},
        }))

        self.gh_state.write_text(json.dumps({
            'calls': [], 'fail_cancel': {},
            'runs': [
                {'id': 402, 'head_sha': carry_on_2, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 403, 'head_sha': staged_old_carry, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'queued', 'conclusion': None},
                {'id': 404, 'head_sha': carry_on_2, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 406, 'head_sha': carry_on_2, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None,
                 'pull_requests': [{'base': {'ref': 'another-release-branch'}}]},
            ],
        }))
        (self.landing / 'MERGE-BODY.txt').write_text('Fixed trailer\n\nPipeline: 1300\n')
        recovered = self.run_kit('carry_ordinary.sh', '1300', ordinary_head, live_3, 'ordinary-br-3')
        self.assertEqual(recovered.returncode, 0, recovered.stdout + recovered.stderr)
        self.assertFalse(pending_file.exists())
        cancelled = [c[1] for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST']
        self.assertEqual(cancelled, [
            'repos/o/r/actions/runs/402/cancel',
            'repos/o/r/actions/runs/403/cancel',
        ])

        # Readable malformed JSON still extracts referenced hashes/run IDs AND marks the scan incomplete.
        corrupt_dir = Path(self.settings['work']) / '1399-land'
        corrupt_dir.mkdir()
        (corrupt_dir / 'SPEC.json').write_text(f'{{bad json referencing run 405 and {carry_on_2}')
        commits, runs, complete = github_commands._collect_sibling_consumers(
            [self.settings['work']], self.landing, live_3)
        self.assertIn(405, runs)
        self.assertIn(carry_on_2, commits)
        self.assertFalse(complete)

    def test_unreadable_existing_consumer_suppresses_cancellation_and_keeps_carry_while_missing_optional_files_allow_it(self):
        self.stub_ordinary_preflight()
        path = self.landing / 'SPEC.json'
        work = self.root / 'work'

        first = self.run_kit('carry_ordinary.sh', '1300', self.head, self.live, 'unreadable-br-1')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        carry_1 = json.loads(path.read_text())['source']

        sibling = self.folder('1301')
        sibling_spec_path = sibling / 'SPEC.json'
        sibling_spec = json.loads(sibling_spec_path.read_text())
        sibling_spec.update(kind='judged-first', judgment={'producer_runs': [501], 'verdict_checks': [601], 'audit': 'm-a'})
        sibling_spec_path.write_text(json.dumps(sibling_spec))

        # Optional consumer files and configured cleanup_root are absent throughout.
        missing_cleanup = self.root / 'missing-cleanup-root'
        self.settings['cleanup_root'] = str(missing_cleanup)
        self.write_config()
        for optional in (sibling / 'TRAIN.json', sibling / 'JUDGED-PREFLIGHT.json', sibling / 'GROUP-PREMERGE.json',
                         self.landing / 'TRAIN.json', self.landing / 'JUDGED-PREFLIGHT.json', missing_cleanup):
            self.assertFalse(optional.exists(), optional)

        self.gh_state.write_text(json.dumps({
            'calls': [], 'fail_cancel': {},
            'runs': [
                {'id': 501, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 502, 'head_sha': carry_1, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
            ],
        }))

        git(work, 'checkout', '-q', 'live')
        (work / 'live-unreadable-2.txt').write_text('second live\n')
        git(work, 'add', 'live-unreadable-2.txt')
        git(work, 'commit', '-q', '-m', 'live unreadable 2')
        live_2 = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')

        # 1. Deterministic PermissionError on reading an existing sibling SPEC.json skips all automatic cancellation.
        real_read_text = Path.read_text
        target_resolved = sibling_spec_path.resolve()

        def fail_on_sibling_spec(file_path, *args, **kwargs):
            if file_path.resolve() == target_resolved:
                raise PermissionError(13, 'Permission denied', str(file_path))
            return real_read_text(file_path, *args, **kwargs)

        fake_new_carry = 'e' * 40
        with patch.dict(os.environ, self.env), patch.object(Path, 'read_text', fail_on_sibling_spec):
            result = github_commands.cancel_replaced_carry_runs(
                self.landing, fake_new_carry, live_2, [(carry_1, self.live)], settings=self.settings)
        self.assertEqual(result, [])
        self.assertEqual([c for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [])

        # 2. Real end-to-end carry_ordinary.sh replacement with chmod 0o000 keeps the completed carry and skips cancellation.
        self.addCleanup(lambda: sibling_spec_path.exists() and sibling_spec_path.chmod(0o644))
        sibling_spec_path.chmod(0o000)
        second = self.run_kit('carry_ordinary.sh', '1300', self.head, live_2, 'unreadable-br-2')
        sibling_spec_path.chmod(0o644)
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        carry_2 = json.loads(path.read_text())['source']
        self.assertNotEqual(carry_2, carry_1)
        self.assertEqual(git(self.root / 'remote.git', 'rev-parse', 'refs/heads/unreadable-br-2'), carry_2)
        if os.geteuid() != 0:
            self.assertEqual([c for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [])
            self.assertIn('incomplete', second.stderr)

        # 3. Empty, cut-off, or non-object existing consumer JSON marks the scan incomplete and skips cancellation
        #    while keeping the completed carry in place.
        sibling_spec_path.write_text('')
        self.gh_state.write_text(json.dumps({
            'calls': [], 'fail_cancel': {},
            'runs': [
                {'id': 551, 'head_sha': carry_2, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 552, 'head_sha': carry_2, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
            ],
        }))
        for bad_text in ('', '{"kind": "judged-first", "judg', '[]'):
            sibling_spec_path.write_text(bad_text)
            with patch.dict(os.environ, self.env):
                self.assertEqual(
                    github_commands.cancel_replaced_carry_runs(
                        self.landing, fake_new_carry, live_2, [(carry_2, live_2)], settings=self.settings),
                    [])
            self.assertEqual([c for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [])

        sibling_spec_path.write_text('')
        git(work, 'checkout', '-q', 'live')
        (work / 'live-empty-consumer.txt').write_text('empty consumer live\n')
        git(work, 'add', 'live-empty-consumer.txt')
        git(work, 'commit', '-q', '-m', 'live empty consumer')
        live_empty = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')
        empty_run = self.run_kit('carry_ordinary.sh', '1300', self.head, live_empty, 'unreadable-br-empty')
        self.assertEqual(empty_run.returncode, 0, empty_run.stdout + empty_run.stderr)
        carry_empty = json.loads(path.read_text())['source']
        self.assertNotEqual(carry_empty, carry_2)
        self.assertEqual(git(self.root / 'remote.git', 'rev-parse', 'refs/heads/unreadable-br-empty'), carry_empty)
        self.assertEqual([c for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [])
        self.assertIn('incomplete', empty_run.stderr)

        # 4. Once the existing consumer file holds valid JSON again, missing optional files still allow normal replacement cancellation.
        sibling_spec['judgment']['producer_runs'] = [601]
        sibling_spec_path.write_text(json.dumps(sibling_spec))
        self.gh_state.write_text(json.dumps({
            'calls': [], 'fail_cancel': {},
            'runs': [
                {'id': 601, 'head_sha': carry_empty, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
                {'id': 602, 'head_sha': carry_empty, 'event': 'pull_request', 'path': '.github/workflows/checks.yml',
                 'name': 'Checks', 'status': 'in_progress', 'conclusion': None},
            ],
        }))
        git(work, 'checkout', '-q', 'live')
        (work / 'live-unreadable-3.txt').write_text('third live\n')
        git(work, 'add', 'live-unreadable-3.txt')
        git(work, 'commit', '-q', '-m', 'live unreadable 3')
        live_3 = git(work, 'rev-parse', 'HEAD')
        git(work, 'push', '-q', self.settings['remote'], 'live')
        third = self.run_kit('carry_ordinary.sh', '1300', self.head, live_3, 'unreadable-br-3')
        self.assertEqual(third.returncode, 0, third.stdout + third.stderr)
        carry_3 = json.loads(path.read_text())['source']
        self.assertNotEqual(carry_3, carry_empty)
        self.assertEqual([c[1] for c in json.loads(self.gh_state.read_text())['calls'] if c[0] == 'POST'], [
            'repos/o/r/actions/runs/602/cancel',
        ])


class Execution(Seat):
    def events(self, name, rows):
        path = self.root / name
        path.write_text(''.join(json.dumps({'file': row[0], 'names': row[1], 'occurrence': row[3] if len(row) > 3 else 1,
                                            'status': row[2]}) + '\n' for row in rows))
        return path

    def compare(self, carry_rows, named=None):
        live = self.events('live.jsonl', [('tests/a.test.mjs', 'one', 'pass'), ('tests/a.test.mjs', 'two', 'pass')])
        carry = self.events('carry.jsonl', carry_rows)
        if named is None:
            return self.run_kit('execution_compare.py', carry, live)
        spec = self.root / 'SPEC.json'
        spec.write_text(json.dumps({'execution_changes': named}))
        return self.run_kit('execution_compare.py', carry, live, spec)

    def test_a_case_that_still_runs_passes(self):
        self.assertEqual(self.compare([('tests/a.test.mjs', 'one', 'pass'), ('tests/a.test.mjs', 'two', 'fail')]).returncode, 0)

    def test_a_passing_case_turned_skip_without_a_failing_name_refuses(self):
        out = self.compare([('tests/a.test.mjs', 'one', 'pass'), ('tests/a.test.mjs', 'two', 'skip')])
        self.assertEqual(out.returncode, 5)
        self.assertIn('tests/a.test.mjs :: two -> skip', out.stdout)

    def test_a_passing_case_gone_from_the_carry_refuses(self):
        out = self.compare([('tests/a.test.mjs', 'one', 'pass')])
        self.assertEqual(out.returncode, 5)
        self.assertIn('two -> gone', out.stdout)

    def test_a_case_the_spec_names_with_its_reason_is_listed_and_passes(self):
        out = self.compare([('tests/a.test.mjs', 'one', 'pass')],
                           named=[{'file': 'tests/a.test.mjs', 'names': 'two', 'why': 'retired with the old menu'}])
        self.assertEqual(out.returncode, 0, out.stdout)
        self.assertIn('tests/a.test.mjs :: two -> gone (retired with the old menu)', out.stdout)

    def test_a_reason_covers_only_the_case_it_names(self):
        out = self.compare([('tests/a.test.mjs', 'one', 'skip'), ('tests/a.test.mjs', 'two', 'skip')],
                           named=[{'file': 'tests/a.test.mjs', 'names': 'two', 'why': 'retired with the old menu'}])
        self.assertEqual(out.returncode, 5)
        self.assertIn('tests/a.test.mjs :: one -> skip', out.stdout)

    def test_an_entry_naming_its_case_as_a_list_refuses_with_the_shape(self):
        out = self.compare([('tests/a.test.mjs', 'one', 'pass')], named=[{'file': 'tests/a.test.mjs', 'names': ['two'], 'why': 'on purpose'}])
        self.assertEqual(out.returncode, 2, out.stdout)
        self.assertIn('each one non-empty string', out.stdout)

    def test_an_entry_without_a_reason_refuses(self):
        out = self.compare([('tests/a.test.mjs', 'one', 'pass')], named=[{'file': 'tests/a.test.mjs', 'names': 'two', 'why': ' '}])
        self.assertEqual(out.returncode, 2)

    def test_a_reason_for_a_repeated_name_covers_only_the_occurrence_it_names(self):
        live = self.events('live.jsonl', [('tests/a.test.mjs', 'dup', 'pass', 1), ('tests/a.test.mjs', 'dup', 'pass', 2)])
        carry = self.events('carry.jsonl', [('tests/a.test.mjs', 'dup', 'pass', 1), ('tests/a.test.mjs', 'dup', 'skip', 2)])
        spec = self.root / 'SPEC.json'

        def with_entry(**fields):
            spec.write_text(json.dumps({'execution_changes': [dict({'file': 'tests/a.test.mjs', 'names': 'dup', 'why': 'on purpose'}, **fields)]}))
            return self.run_kit('execution_compare.py', carry, live, spec)
        ambiguous = with_entry()
        self.assertEqual(ambiguous.returncode, 2, ambiguous.stdout)
        self.assertIn('names no occurrence', ambiguous.stdout)
        other = with_entry(occurrence=1)
        self.assertEqual(other.returncode, 5, other.stdout)
        self.assertIn('tests/a.test.mjs :: dup #2 -> skip', other.stdout)
        exact = with_entry(occurrence=2)
        self.assertEqual(exact.returncode, 0, exact.stdout)
        self.assertIn('dup #2 -> skip (on purpose)', exact.stdout)

    def test_the_reporter_names_each_case_with_its_file_and_how_it_ended(self):
        tests = self.root / 'tree' / 'tests'
        tests.mkdir(parents=True)
        (tests / 'a.test.mjs').write_text("import test from 'node:test';\ntest('runs', () => {});\n"
                                          "test('skipped', { skip: true }, () => {});\n"
                                          "test('outer', async (t) => { await t.test('inner', () => {}); });\n")
        events = self.root / 'events.jsonl'
        subprocess.run(['node', '--test', '--test-reporter=' + str(self.kit / 'node_reporter.mjs'),
                        '--test-reporter-destination=' + str(events), 'tests/a.test.mjs'], cwd=self.root / 'tree', check=True)
        got = {(e['file'], e['names'], e['status']) for e in map(json.loads, events.read_text().splitlines())}
        self.assertEqual(got, {('tests/a.test.mjs', 'runs', 'pass'), ('tests/a.test.mjs', 'skipped', 'skip'),
                               ('tests/a.test.mjs', 'outer > inner', 'pass'), ('tests/a.test.mjs', 'outer', 'pass')})


class NodeSuite(Seat):
    """node_suite_check.sh on two trees of one repository: live, and a carry that changes lib/flag.mjs."""

    SUITE = ("import test from 'node:test';\nimport { ready } from '../lib/flag.mjs';\n"
             "for (let i = 0; i < 1000; i++) test('case ' + i, () => {});\n"
             "test('needs the flag', { skip: !ready }, () => {});\n")

    def trees(self, carry_flag, carry_suite=None):
        live = self.root / 'livetree'
        (live / 'tests').mkdir(parents=True)
        (live / 'lib').mkdir()
        reporter = live / 'tools' / 'landing' / 'node_reporter.mjs'
        reporter.parent.mkdir(parents=True)
        shutil.copy(KIT / reporter.name, reporter)
        (live / 'tests' / 'a.test.mjs').write_text(self.SUITE)
        (live / 'lib' / 'flag.mjs').write_text('export const ready = true;\n')
        subprocess.run(['git', 'init', '-q', str(live)], check=True)
        git(live, 'add', '.'); git(live, 'commit', '-q', '-m', 'live')
        carry = self.root / 'carrytree'
        git(live, 'worktree', 'add', '-q', '--detach', str(carry))
        (carry / 'lib' / 'flag.mjs').write_text('export const ready = %s; // as the carry has it\n' % carry_flag)
        if carry_suite:
            (carry / 'tests' / 'a.test.mjs').write_text(carry_suite)
        git(carry, 'commit', '-q', '-am', 'carry')
        return carry, live

    def check(self, carry, live, named=(), *, inherit_env=False):
        spec = self.root / 'SPEC.json'
        spec.write_text(json.dumps({'execution_changes': list(named)}))
        options = ['--inherit-env'] if inherit_env else []
        return self.run_kit('node_suite_check.sh', carry, live, self.root / 'out', spec, *options)

    def test_a_case_the_carry_skips_from_outside_its_file_refuses(self):
        out = self.check(*self.trees('false'))
        self.assertEqual(out.returncode, 5, out.stdout + out.stderr)
        self.assertIn('tests/a.test.mjs :: needs the flag -> skip', out.stdout)

    def test_a_carry_that_keeps_every_case_running_passes(self):
        out = self.check(*self.trees('true'))
        self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
        self.assertIn('every case that passed on live runs on the carry', out.stdout)

    def test_comparison_uses_the_temp_root_for_the_instance_from_landing_config(self):
        self.assertNotIn('THESEUS_INSTANCE', self.env)
        carry, live = self.trees('true')
        key = hashlib.sha256(os.fsencode(os.path.realpath(self.settings['instance']))).hexdigest()[:12]
        owned = self.root / f'owned-test-temp-{key}'
        for _ in range(2):
            out = self.check(carry, live)
            self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
            self.assertTrue((owned / '.theseus-test-temp-v1').is_file())
            binding = (self.root / 'out' / 'binding.txt').read_text()
            self.assertIn(f'TMPDIR={owned}', binding)
        self.assertFalse((self.root / 'owned-test-temp').exists())

    def test_an_edit_to_the_test_file_does_not_excuse_a_skip(self):
        out = self.check(*self.trees('false', self.SUITE + '// the carry edits this file\n'))
        self.assertEqual(out.returncode, 5, out.stdout + out.stderr)
        self.assertIn('tests/a.test.mjs :: needs the flag -> skip', out.stdout)

    def test_a_skip_the_spec_names_with_its_reason_passes(self):
        out = self.check(*self.trees('false'), named=[{'file': 'tests/a.test.mjs', 'names': 'needs the flag', 'why': 'the flag is off until 1300'}])
        self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
        self.assertIn('needs the flag -> skip (the flag is off until 1300)', out.stdout)

    def watch_node(self, name='first-node'):
        real = shlex.quote(shutil.which('node'))
        bin_dir = self.root / name
        bin_dir.mkdir()
        node = bin_dir / 'node'
        self.calls = self.root / 'node-calls'
        self.node_version = bin_dir / 'version'
        self.node_version.write_text('v22.17.1\n')
        node.write_text('#!/bin/sh\nif [ "$1" = --version ]; then\n'
                        f'  cat {shlex.quote(str(self.node_version))}\n  exit 0\nfi\n'
                        f'echo run >> {shlex.quote(str(self.calls))}\n'
                        f'exec {real} "$@"\n')
        node.chmod(0o700)
        self.env.update(PATH=str(bin_dir) + ':' + os.environ['PATH'])

    def test_reuses_by_tree_and_runs_only_the_side_with_a_changed_tree(self):
        carry, live = self.trees('true')
        self.watch_node()
        self.assertEqual(self.check(carry, live).returncode, 0)
        before = git(carry, 'rev-parse', 'HEAD')
        git(carry, 'commit', '-q', '--allow-empty', '-m', 'same tree, different commit')
        self.assertNotEqual(git(carry, 'rev-parse', 'HEAD'), before)
        matched = self.check(carry, live)
        self.assertEqual(matched.returncode, 0, matched.stdout + matched.stderr)
        self.assertEqual(matched.stdout.count('reused from head'), 2)
        self.assertEqual(self.calls.read_text().splitlines(), ['run', 'run'])
        (carry / 'lib' / 'flag.mjs').write_text('export const ready = true; // changed tree\n')
        git(carry, 'commit', '-q', '-am', 'different tree')
        changed = self.check(carry, live)
        self.assertEqual(changed.returncode, 0, changed.stdout + changed.stderr)
        self.assertRegex(changed.stdout, r'carry:.*ran fresh')
        self.assertRegex(changed.stdout, r'live:.*reused from head')
        self.assertEqual(len(self.calls.read_text().splitlines()), 3)

    def test_changed_node_path_version_and_suite_command_each_run_fresh(self):
        trees = self.trees('true')
        self.watch_node()
        self.assertEqual(self.check(*trees).returncode, 0)
        self.node_version.write_text('v22.17.2\n')
        version = self.check(*trees)
        self.assertEqual(version.returncode, 0, version.stdout + version.stderr)
        self.assertEqual(version.stdout.count('ran fresh'), 2)
        self.watch_node('second-node')
        path = self.check(*trees)
        self.assertEqual(path.returncode, 0, path.stdout + path.stderr)
        self.assertEqual(path.stdout.count('ran fresh'), 2)
        script = self.kit / 'node_suite_check.sh'
        script.write_text(script.read_text().replace('--test --test-reporter=tap', '--test --test-concurrency=1 --test-reporter=tap'))
        command = self.check(*trees)
        self.assertEqual(command.returncode, 0, command.stdout + command.stderr)
        self.assertEqual(command.stdout.count('ran fresh'), 2)
        self.assertIn('--test-concurrency=1', (self.root / 'out' / 'binding.txt').read_text())
        self.assertEqual(len(self.calls.read_text().splitlines()), 8)

    def test_a_runner_restart_reuses_full_results_until_the_node_version_changes(self):
        trees = self.trees('true')
        self.watch_node()
        codex_home = self.root / 'codex-home'
        shims = codex_home / 'tmp' / 'arg0-macos'
        first = shims / 'codex-arg0A1B2C3'
        second = shims / 'codex-arg0D4E5F6'
        for directory in (first, second):
            directory.mkdir(parents=True)
        stable = self.env['PATH']
        self.env.update(CODEX_HOME=str(codex_home), PATH=str(first) + os.pathsep + stable)
        before = self.check(*trees)
        self.assertEqual(before.returncode, 0, before.stdout + before.stderr)
        self.assertEqual(before.stdout.count('ran fresh'), 2)
        self.env['PATH'] = str(second) + os.pathsep + stable
        after = self.check(*trees)
        self.assertEqual(after.returncode, 0, after.stdout + after.stderr)
        self.assertEqual(after.stdout.count('reused from head'), 2, after.stdout)
        self.assertEqual(self.calls.read_text().splitlines(), ['run', 'run'])
        receipt = (self.root / 'out' / 'binding.txt').read_text()
        self.assertNotIn(str(second), receipt)

        next_landing = self.check(*reversed(trees))
        self.assertEqual(next_landing.returncode, 0, next_landing.stdout + next_landing.stderr)
        self.assertRegex(next_landing.stdout, r'live:.*reused from head .* \(carry\)')
        self.assertEqual(self.calls.read_text().splitlines(), ['run', 'run'])

        self.node_version.write_text('v22.17.2\n')
        changed = self.check(*trees)
        self.assertEqual(changed.returncode, 0, changed.stdout + changed.stderr)
        self.assertEqual(changed.stdout.count('ran fresh'), 2)
        self.assertEqual(self.calls.read_text().splitlines(), ['run'] * 4)

    def test_rebuilds_a_damaged_saved_result(self):
        trees = self.trees('true')
        self.assertEqual(self.check(*trees).returncode, 0)
        cache = Path(self.settings['scratch']) / 'node-suite-results'
        for entry in cache.glob('*.zip'):
            with zipfile.ZipFile(entry) as saved:
                tag = json.loads(saved.read('source.json'))['tag']
            if tag == 'carry':
                entry.write_bytes(b'incomplete receipt')
        repaired = self.check(*trees)
        self.assertEqual(repaired.returncode, 0, repaired.stdout + repaired.stderr)
        self.assertRegex(repaired.stdout, r'carry:.*ran fresh \(saved result is unreadable\)')
        self.assertRegex(repaired.stdout, r'live:.*reused from head')
        self.assertEqual(self.check(*trees).stdout.count('reused from head'), 2)

    def test_dirty_tree_runs_and_its_result_does_not_replace_clean_evidence(self):
        carry, live = self.trees('true')
        self.assertEqual(self.check(carry, live).returncode, 0)
        flag = carry / 'lib' / 'flag.mjs'
        before = flag.read_text()
        flag.write_text('export const ready = false;\n')
        dirty = self.check(carry, live)
        self.assertEqual(dirty.returncode, 5, dirty.stdout + dirty.stderr)
        self.assertRegex(dirty.stdout, r'carry:.*ran fresh \(checkout does not match its clean committed tree\)')
        self.assertIn('needs the flag -> skip', dirty.stdout)
        flag.write_text(before)
        self.assertEqual(self.check(carry, live).stdout.count('reused from head'), 2)

    def test_reuse_checks_the_current_execution_changes(self):
        trees = self.trees('false')
        covered = self.check(*trees, named=[{'file': 'tests/a.test.mjs', 'names': 'needs the flag', 'why': 'named change'}])
        self.assertEqual(covered.returncode, 0, covered.stdout + covered.stderr)
        unapproved = self.check(*trees)
        self.assertEqual(unapproved.returncode, 5, unapproved.stdout + unapproved.stderr)
        self.assertEqual(unapproved.stdout.count('reused from head'), 2)
        self.assertIn('needs the flag -> skip', unapproved.stdout)

    def test_an_environment_selected_run_neither_reads_nor_writes_whole_suite_receipts(self):
        self.SUITE += ("if (process.env.ESCAPE1172_PHASE !== 'red') "
                       "test('normal Escape cases', () => {});\n")
        trees = self.trees('true')
        cache = Path(self.settings['scratch']) / 'node-suite-results'
        self.env['ESCAPE1172_PHASE'] = 'red'
        diagnostic = self.check(*trees, inherit_env=True)
        self.assertEqual(diagnostic.returncode, 0, diagnostic.stdout + diagnostic.stderr)
        self.assertEqual(diagnostic.stdout.count('tests 1001 pass 1001'), 2)
        self.assertFalse(cache.exists())

        full = self.check(*trees)
        self.assertEqual(full.returncode, 0, full.stdout + full.stderr)
        self.assertEqual(full.stdout.count('tests 1002 pass 1002'), 2)
        self.assertEqual(full.stdout.count('ran fresh'), 2)
        cached = {p.name: p.read_bytes() for p in cache.iterdir()}
        diagnostic = self.check(*trees, inherit_env=True)
        self.assertEqual(diagnostic.returncode, 0, diagnostic.stdout + diagnostic.stderr)
        self.assertEqual(diagnostic.stdout.count('tests 1001 pass 1001'), 2)
        self.assertEqual(diagnostic.stdout.count('diagnostic environment overrides; reuse disabled'), 2)
        self.assertEqual({p.name: p.read_bytes() for p in cache.iterdir()}, cached)

        del self.env['ESCAPE1172_PHASE']
        restored = self.check(*trees)
        self.assertEqual(restored.returncode, 0, restored.stdout + restored.stderr)
        self.assertEqual(restored.stdout.count('tests 1002 pass 1002'), 2)
        self.assertEqual(restored.stdout.count('reused from head'), 2)


STUB_CLI = r"""
import json, os, sys
state = os.path.join(os.environ['STUB_DIR'], 'ledger.json')
ledger = json.load(open(state)) if os.path.exists(state) else {'posts': {}, 'messages': []}
args = [a for a in sys.argv[1:] if a not in ('--json',)]
args = args[2:] if args[:1] == ['--profile'] else args
if args[0] == 'releases':
    print('release 10  def5678  2026-11-24T09:41:05-08:00  shipped 1301')
    print('release 9  abc1234  2026-11-24T09:31:05-08:00  shipped 1300')
elif args[0] == 'post':
    operation = args[args.index('--operation') + 1] if '--operation' in args else 'fresh-%d' % len(ledger['posts'])
    body = sys.stdin.read()
    if operation not in ledger['posts']:
        seq = 1001 + len(ledger['messages'])
        ledger['messages'].append({'id': 'm-%032x' % seq, 'seq': seq, 'topic_id': args[1], 'author_id': os.environ.get('STUB_AUTHOR', 'tester'),
                                   'body': os.environ.get('STUB_STORED_BODY', body), 'withheld': bool(os.environ.get('STUB_WITHHELD'))})
        ledger['posts'][operation] = {'id': 'm-%032x' % seq, 'body': body}
        json.dump(ledger, open(state, 'w'))
        if os.environ.get('STUB_LOSE_ANSWER'):
            sys.exit(1)
    elif ledger['posts'][operation]['body'] != body:
        print('rejected OPERATION_PAYLOAD_MISMATCH'); sys.exit(1)
    print('posted %s in %s' % (ledger['posts'][operation]['id'], args[1]))
elif args[0] == 'read':
    after = int(args[args.index('--after') + 1]) if '--after' in args else 0
    limit = int(args[args.index('--limit') + 1]) if '--limit' in args else 50
    page = [m for m in ledger['messages'] if m['topic_id'] == args[1] and m['seq'] > after][:limit]
    print(json.dumps({'topic': {'id': args[1]}}))
    print(json.dumps({'items': [dict(m, preview=False, sent_ms=1) for m in page], 'next_cursor': page[-1]['seq'] if page else None}))
"""


class Publication(Seat):
    DOSSIER = 'Release NNN is live: a thing.\n\nEvidence: read.\n'

    def setUp(self):
        super().setUp()
        (Path(self.settings['live']) / 'bin' / 'aim-next').write_text(STUB_CLI)
        self.env['STUB_DIR'] = str(self.root)
        self.posts_dir = Path(self.settings['posts'])
        (self.posts_dir / 'dossier-1300.txt').write_text(self.DOSSIER)

    def ledger(self):
        return json.loads((self.root / 'ledger.json').read_text())

    def post(self, release='9', item='1300', **env):
        self.env.update(env)
        out = self.run_kit('post_dossier.sh', release, item)
        for key in env:
            del self.env[key]
        return out

    def test_a_combined_landing_uses_the_source_approval_from_its_exact_offer(self):
        folder = self.folder()
        attempt = folder / 'attempts' / '1'
        attempt.mkdir(parents=True)
        (folder / 'SPEC.json').write_text(json.dumps({
            'items': [1300], 'piece': 'p-release', 'approved_head': A, 'source': CARRY, 'base': BASE,
        }))
        (attempt / 'node-suite.exit').write_text('0\n')
        (attempt / 'node-suite.out').write_text(
            'carry: tests 1 pass 1 fail 0\nlive: tests 1 pass 1 fail 0\nno new node failure\n'
            'every case that passed on live runs on the carry (1 cases, 0 stopped with a named reason)\n'
        )
        (attempt / 'land.out').write_text('06-migrate {"skipped":true,"schema":"85","why":"same"}\nDEPLOY EXIT0\n')
        record = {'item': {'pieces': [
            {'id': 'p-source', 'kind': 'piece',
             'freeze': {'head_commit': A, 'at_ms': 2000}, 'approval': {'at_ms': 3000}},
            {'id': 'p-release', 'kind': 'release'},
        ]}}
        (Path(self.settings['live']) / 'bin' / 'aim-next').write_text(f'print({json.dumps(record)!r})\n')
        offer = {'status': 'ready', 'head': CARRY, 'base': BASE, 'message_id': 'm-offer', 'source_piece_id': 'p-source'}
        premerge = folder / 'ITEM-STAGE-PREMERGE.json'
        dossier = self.posts_dir / 'dossier-1300.txt'
        for base in (B, BASE):
            offer['base'] = base
            premerge.write_text(json.dumps({'item': {'piece': {'id': 'p-release', 'landing_offer': offer}}}))
            out = self.run_kit('dossier_evidence.py', '1300', dossier, attempt)
            if base == BASE:
                self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
                self.assertIn('approved in Review', dossier.read_text())
            else:
                self.assertEqual(out.returncode, 2, out.stdout + out.stderr)
                self.assertEqual(dossier.read_text(), self.DOSSIER)

    def test_pair_publication_reads_members_from_the_live_release(self):
        folder = self.folder()
        attempt = folder / 'attempts' / '1'
        attempt.mkdir(parents=True)
        items, merge = [1300, 1301], 'd' * 40
        spec = {'items': items, 'piece': 'p-source', 'approved_head': A,
                'source': CARRY, 'base': BASE, 'release': 9, 'topic': 't-release'}
        (folder / 'SPEC.json').write_text(json.dumps(spec))
        (attempt / 'node-suite.exit').write_text('0\n')
        (attempt / 'node-suite.out').write_text(
            'carry: tests 1 pass 1 fail 0\nlive: tests 1 pass 1 fail 0\nno new node failure\n'
            'every case that passed on live runs on the carry (1 cases, 0 stopped with a named reason)\n'
        )
        (attempt / 'land.out').write_text(
            '06-migrate {"skipped":true,"schema":"85","why":"same"}\nDEPLOY EXIT0 ' + merge + '\n'
        )
        offer = {'status': 'ready', 'head': CARRY, 'base': BASE, 'items': items,
                 'message_id': 'm-offer', 'source_piece_id': 'p-source', 'merge_commit': merge}
        release = {'id': 'p-release', 'kind': 'release', 'items': items, 'commit': merge}
        before_deploy = dict(release, release_number=9, topic={'id': 't-release'}, landing_offer=offer)
        (folder / 'ITEM-STAGE-PREDEPLOY.json').write_text(json.dumps({'item': {'piece': before_deploy}}))
        (folder / 'ORDINARY-MERGE.json').write_text(json.dumps({'merge_commit': merge, 'offer_message_id': 'm-offer'}))
        source = {'id': 'p-source', 'kind': 'piece', 'items': [],
                  'freeze': {'head_commit': A, 'at_ms': 2000}, 'approval': {'at_ms': 3000}}
        cli = Path(self.settings['live']) / 'bin' / 'aim-next'
        dossier = self.posts_dir / 'dossier-1300.txt'

        for current, expected in ((dict(release, items=[1300]), 2), (release, 0)):
            record = {'item': {'pieces': [source, current]}}
            cli.write_text(f'print({json.dumps(record)!r})\n')
            out = self.run_kit('dossier_evidence.py', '1300', dossier, attempt)
            self.assertEqual(out.returncode, expected, out.stdout + out.stderr)
            if expected:
                self.assertEqual(dossier.read_text(), self.DOSSIER)
            else:
                self.assertIn('approved in Review', dossier.read_text())

    def test_a_post_whose_answer_was_lost_is_finished_without_a_second_post(self):
        first = self.post(STUB_LOSE_ANSWER='1')
        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(len(self.ledger()['posts']), 1)
        self.assertFalse((self.posts_dir / 'release-9.id').exists())
        second = self.post()
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        self.assertEqual(len(self.ledger()['messages']), 1)
        self.assertIn('seq 1001 in t-1, read back', (self.posts_dir / 'release-9.id').read_text())

    def test_an_older_release_recovers_after_a_later_one_published(self):
        (self.posts_dir / 'dossier-1301.txt').write_text('Release NNN is live: the next thing.\n\nEvidence: read.\n')
        self.assertNotEqual(self.post(STUB_LOSE_ANSWER='1').returncode, 0)
        later = self.post('10', '1301')
        self.assertEqual(later.returncode, 0, later.stdout + later.stderr)
        self.assertIn('seq 1002 in t-1, read back', (self.posts_dir / 'release-10.id').read_text())
        for attempt in ('recovery', 'rerun'):
            out = self.post()
            self.assertEqual(out.returncode, 0, attempt + ': ' + out.stdout + out.stderr)
            self.assertIn('seq 1001 in t-1, read back', (self.posts_dir / 'release-9.id').read_text(), attempt)
        self.assertEqual(len(self.ledger()['messages']), 2)

    def test_a_rerun_sends_the_saved_request_not_a_dossier_edited_since(self):
        self.assertEqual(self.post().returncode, 0)
        (self.posts_dir / 'dossier-1300.txt').write_text('Release NNN is live: another thing.\n')
        again = self.post()
        self.assertEqual(again.returncode, 0, again.stdout + again.stderr)
        self.assertEqual(len(self.ledger()['messages']), 1)
        self.assertEqual(self.ledger()['messages'][0]['body'], self.DOSSIER.replace('NNN', '9'))

    def test_a_different_request_under_the_same_operation_is_refused(self):
        self.post(STUB_LOSE_ANSWER='1')
        (self.posts_dir / 'release-9.post.txt').write_text('Release 9 is live: something else.\n')
        out = self.post()
        self.assertNotEqual(out.returncode, 0)
        self.assertEqual(len(self.ledger()['messages']), 1)
        self.assertFalse((self.posts_dir / 'release-9.id').exists())

    def test_a_post_beyond_the_first_page_of_the_topic_reads_back(self):
        others = [{'id': 'm-other%d' % i, 'seq': i + 1, 'topic_id': 't-1', 'author_id': 'fable', 'body': 'x', 'withheld': False} for i in range(120)]
        (self.root / 'ledger.json').write_text(json.dumps({'posts': {}, 'messages': others}))
        out = self.post()
        self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
        self.assertIn('seq 1121 in t-1, read back', (self.posts_dir / 'release-9.id').read_text())

    def test_a_post_that_reads_back_with_another_body_author_or_withheld_refuses(self):
        for env, what in (({'STUB_STORED_BODY': 'Release 9 is live: a thing.\n\nEvidence: other.\n'}, 'body'),
                          ({'STUB_AUTHOR': 'fable'}, 'author'), ({'STUB_WITHHELD': '1'}, 'readable body')):
            (self.root / 'ledger.json').unlink(missing_ok=True)
            (self.posts_dir / 'release-9.post.txt').unlink(missing_ok=True)
            out = self.post(**env)
            self.assertNotEqual(out.returncode, 0, what)
            self.assertIn(what, out.stdout)
            self.assertFalse((self.posts_dir / 'release-9.id').exists(), what)

    def test_the_card_states_when_the_release_went_live_not_when_it_was_published(self):
        self.assertEqual(cards_add.live_time('release 9  abc1234  2026-11-24T09:31:05-08:00  shipped 1300', 9), '9:31 AM')
        with self.assertRaises(SystemExit):
            cards_add.live_time('release 8  abc1234  2026-11-24T09:31:05-08:00  shipped 1299', 9)


class MessageRead(unittest.TestCase):
    def test_a_short_message_is_read_from_its_row(self):
        rows = [{'topic': {}}, {'items': [{'id': 'm-1', 'topic_id': 't', 'seq': 7, 'author_id': 'fable', 'body': 'whole', 'sent_ms': 5,
                                           'preview': False}]}]
        self.assertEqual(decisions.message_from_read(rows, 'm-1'), {'id': 'm-1', 'topic_id': 't', 'seq': 7, 'author_id': 'fable',
                                                                    'sent_ms': 5, 'withheld': False, 'body': 'whole'})

    def test_a_previewed_message_is_read_whole_from_its_source(self):
        rows = [{'topic': {}}, {'items': [{'id': 'm-1', 'topic_id': 't', 'seq': 7, 'author_id': 'fable', 'body': 'cut', 'sent_ms': 5, 'preview': True}]},
                {'source_ref': {'kind': 'message', 'id': 'm-1'}, 'topic_id': 't', 'author': 'fable', 'body': 'cut and the rest ' + CARRY, 'sent_ms': 5}]
        message = decisions.message_from_read(rows, 'm-1')
        self.assertEqual((message['author_id'], message['seq'], message['body']), ('fable', 7, 'cut and the rest ' + CARRY))
        spec = dict(Proof.SPEC, carry_read={'topic': 't', 'seq': 5, 'id': 'm-1'})
        self.assertIn('the carry read by fable', decisions.proof(spec, {}, message))

    def test_a_preview_without_its_source_or_a_withheld_message_proves_nothing(self):
        rows = [{'items': [{'id': 'm-1', 'author_id': 'fable', 'body': 'cut', 'sent_ms': 5, 'preview': True}]}]
        self.assertIsNone(decisions.message_from_read(rows, 'm-1'))
        rows = [{'items': [{'id': 'm-1', 'author_id': 'fable', 'body': CARRY, 'sent_ms': 5, 'withheld': True}]}]
        message = decisions.message_from_read(rows, 'm-1')
        self.assertEqual((message['withheld'], message['body']), (True, ''))


TAP = """TAP version 13
not ok 1 - a test
  ---
  duration_ms: {ms}
  failureType: 'testCodeFailure'
  error: |-
    {message}
  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  ...
1..1
"""


class CauseCompare(Seat):
    def compare(self, carry, live):
        (self.root / 'carry.tap').write_text(TAP.format(ms=1.5, message=carry))
        (self.root / 'live.tap').write_text(TAP.format(ms=9.25, message=live))
        return self.run_kit('cause_compare.py', self.root / 'carry.tap', self.root / 'live.tap').returncode

    def test_a_shared_failure_with_the_same_cause_passes(self):
        self.assertEqual(self.compare('expected 1 to equal 2', 'expected 1 to equal 2'), 0)

    def test_a_shared_failure_with_a_changed_cause_refuses(self):
        self.assertEqual(self.compare('expected 1 to equal 2', 'cannot read property x of undefined'), 4)


class Cards(unittest.TestCase):
    PAGE = '# Cards\n\n## Now\n\n### 1 · one\n\n## Done\n\n### 2 · two\n\n## TEAM SCRATCH\n\nnotes\n'

    def test_a_card_goes_at_the_top_of_done_and_the_scratch_is_untouched(self):
        new = cards_add.insert(self.PAGE, '### 3 · three\n')
        self.assertIn('## Done\n\n### 3 · three\n\n### 2 · two', new)
        self.assertEqual(cards_add.scratch(new), cards_add.scratch(self.PAGE))

    def test_a_page_without_done_refuses(self):
        with self.assertRaises(SystemExit):
            cards_add.insert('# Cards\n', '### 3 · three\n')


def answers(*pairs):
    calls = []

    def run(argv, **kwargs):
        calls.append(argv[-1])
        code, state = pairs[len(calls) - 1]
        return subprocess.CompletedProcess(argv, code, '{"state": "%s"}\n' % state if state else 'Traceback\n', '')
    return run, calls


class RunnerVisible(unittest.TestCase):
    def test_visible_passes_after_the_kits_own_check(self):
        run, calls = answers((0, 'VISIBLE'), (0, 'VISIBLE'))
        self.assertEqual(runner_visible.ensure('/x', run)['check'], 'VISIBLE')
        self.assertEqual(calls, [str(KIT / 'normalize_runner.py'), '--check'])

    def test_anything_but_a_visible_check_stops(self):
        for pairs in (((0, 'SWAPPED'), (3, 'RESUMED')), ((2, 'REFUSED'), (2, 'REFUSED')),
                      ((0, 'VISIBLE'), (2, 'VISIBLE')), ((0, 'VISIBLE'), (0, None))):
            run, _ = answers(*pairs)
            with self.assertRaises(runner_visible.NotVisible):
                runner_visible.ensure('/x', run)

    def test_the_hold_is_removed_after_and_on_error_and_an_existing_one_stays(self):
        with tempfile.TemporaryDirectory() as d:
            with runner_visible.hold(d):
                self.assertTrue((Path(d) / '.runner-hold').exists())
            self.assertFalse((Path(d) / '.runner-hold').exists())
            with self.assertRaises(ValueError):
                with runner_visible.hold(d):
                    raise ValueError
            self.assertFalse((Path(d) / '.runner-hold').exists())
            (Path(d) / '.runner-hold').touch()
            with runner_visible.hold(d):
                pass
            self.assertTrue((Path(d) / '.runner-hold').exists())


class DetachedLanding(Seat):
    def test_an_attached_process_gets_the_detached_launch_command(self):
        folder = self.folder()
        code = ('import sys; sys.path.insert(0, sys.argv[1]); import land_detached; '
                'land_detached.require_detached(sys.argv[2])')
        result = subprocess.run([sys.executable, '-I', '-c', code, str(self.kit), str(folder)],
                                start_new_session=True, capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Landings require a detached worker.', result.stderr)
        self.assertIn(shlex.join(['/usr/bin/python3', '-I', str(self.kit / 'land_detached.py'), str(folder)]),
                      result.stderr)

    def test_detached_landing_finishes_after_stopping_the_runner_group(self):
        folder = self.folder()
        path = folder / 'SPEC.json'
        spec = json.loads(path.read_text())
        spec.update(items=[1300], wt=str(self.root), release=2)
        path.write_text(json.dumps(spec))
        mock_deploy = self.root / 'mock_deploy.py'
        mock_deploy.write_text(
            'import json, os, sys, time\nfrom pathlib import Path\n'
            'folder = Path(sys.argv[1])\nsys.path.insert(0, sys.argv[2])\n'
            'from land_detached import require_detached\nrequire_detached(folder)\n'
            'assert "LANDING_LOCK_HELD" not in os.environ\n'
            'started = folder / "started.tmp"\n'
            'started.write_text(json.dumps({"group": os.getpgrp(), "session": os.getsid(0)}))\n'
            'started.replace(folder / "started.json")\n'
            'deadline = time.monotonic() + 12\n'
            'while not (folder / "runner-stopped").exists():\n'
            '    assert time.monotonic() < deadline\n'
            '    time.sleep(0.02)\n'
            'print("simulation reached the end of deployment")\n'
        )
        worker_command = [sys.executable, '-I', str(mock_deploy), str(folder), str(self.kit)]
        (self.kit / 'land_ordinary.sh').write_text('exec ' + shlex.join(worker_command) + '\n')
        runner_code = ('import subprocess, sys, time; subprocess.run(sys.argv[1:], check=True); time.sleep(30)')
        runner = subprocess.Popen(
            [sys.executable, '-I', '-c', runner_code, sys.executable, '-I',
             str(self.kit / 'land_detached.py'), str(folder)],
            start_new_session=True, env=dict(self.env, LANDING_LOCK_HELD='1'),
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        try:
            started = json.loads(self.wait_for_landing_file(folder / 'started.json'))
            self.assertEqual(started['group'], started['session'])
            self.assertNotEqual(started['group'], runner.pid)
            os.killpg(runner.pid, signal.SIGTERM)
            self.assertEqual(runner.wait(timeout=5), -signal.SIGTERM)
            (folder / 'runner-stopped').touch()
            log, = folder.glob('landing-*.log')
            self.assertEqual(self.wait_for_landing_file(log.with_suffix('.exit')).strip(), '0')
            self.assertIn('simulation reached the end of deployment', log.read_text())
        finally:
            if runner.poll() is None:
                os.killpg(runner.pid, signal.SIGTERM)
                runner.wait(timeout=5)
            (folder / 'runner-stopped').touch()


class AdmissionCompatibility(unittest.TestCase):
    def test_ordinary_uses_the_two_argument_deploy_api(self):
        def admit(config, candidate):
            return config, candidate

        options = decisions.admission_options('ordinary', admit, None)
        self.assertEqual(admit('config', A, **options), ('config', A))

    def test_judged_refuses_a_deploy_tool_without_explicit_producer_support(self):
        def old_admit(config, candidate, *, judgment=None, **extra):
            self.fail('An unrecognized deploy API must never be called for judged work')

        with self.assertRaisesRegex(ValueError, 'does not support judged preflight'):
            decisions.admission_options('judged-first', old_admit, {}, 1)

    def test_judgment_supplies_the_deploy_producer_selectors(self):
        def admit(config, candidate, *, producer=None):
            return producer

        judgment = {'producer_runs': [11, 9], 'verdict_checks': [10, 12], 'audit': 'm-audit'}
        options = decisions.admission_options('judged-first', admit, judgment, 1)
        self.assertEqual(admit(None, A, **options), {'pr': 1, 'run': 11, 'check': 12})
        with self.assertRaisesRegex(ValueError, 'needs producer_runs'):
            decisions.admission_options('judged-first', admit, None, 1)
        with self.assertRaisesRegex(ValueError, 'positive GitHub IDs'):
            decisions.admission_options('judged-first', admit, dict(judgment, producer_runs=[True]), 1)
        with self.assertRaisesRegex(ValueError, 'cannot carry a judgment'):
            decisions.admission_options('ordinary', admit, judgment)


class BackupAndRehearsal(Seat):
    def backed_up_board(self, *, with_media=False, unreadable_newer=False, with_people=False):
        from aim_next import Store, initialize
        from aim_next.profile import write_profile

        live = Path(self.settings['live'])
        for part in ('aim_next', 'bin', 'web'):
            shutil.copytree(ROOT / part, live / part, ignore=shutil.ignore_patterns('__pycache__'), dirs_exist_ok=True)
        (live / 'tools').mkdir()
        shutil.copyfile(ROOT / 'tools' / 'steps_for.py', live / 'tools' / 'steps_for.py')
        git = ['git', '-C', str(live)]
        subprocess.run(git + ['init', '-q'], check=True)
        subprocess.run(git + ['add', '.'], check=True)
        subprocess.run(git + ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c',
                              'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture'], check=True)
        head = subprocess.check_output(git + ['rev-parse', 'HEAD'], text=True).strip()

        instance = Path(self.settings['instance']).resolve()
        database = instance / 'data.sqlite3'
        instance.mkdir(mode=0o700)
        actors = [{'id': name, 'kind': 'human'} for name in ('tester', 'other')]
        binding = initialize(database, 'landing-fixture', actors,
                             authority_path=instance / 'authority.json')['binding']
        profile = instance / 'tester.json'
        write_profile(profile, str(database), 'landing-fixture', 'tester', binding=binding)
        board = Store(database, 'landing-fixture', expected_binding=binding)
        board.record_release({'release': 1, 'commit': head, 'deployed_at': '2026-11-26T10:00:00+00:00',
                              'items': [], 'source': 'deploy'})
        cli = [sys.executable, '-I', '-B', str(live / 'bin' / 'aim-next')]

        def call(*args, seat=profile):
            result = subprocess.run(cli + ['--profile', str(seat), *args], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            return result.stdout.split()

        workspace = call('new-outcome', '--title', 'Fixture outcome')[2]
        older = call('start', workspace, '--title', 'First', 'First root')
        newer_seat = profile
        if unreadable_newer:
            newer_seat = instance / 'other.json'
            write_profile(newer_seat, str(database), 'landing-fixture', 'other', binding=binding)
            workspace = call('new-outcome', '--title', 'Other outcome', seat=newer_seat)[2]
        newer = call('start', workspace, '--title', 'Second', 'Second root', seat=newer_seat)
        if with_people:
            now = int(time.time() * 1000)
            with sqlite3.connect(database) as db:
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("INSERT INTO person_passkeys VALUES (?,?,?,?,0,0,?,?,NULL,NULL,NULL)",
                           (b'credential-sentinel', 'tester', b'handle-sentinel', b'private-public-key-sentinel', 'fixture.ts.net', now))
                db.execute("INSERT INTO person_sessions VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL)",
                           ('session-sentinel', bytes(32), 'tester', b'credential-sentinel', binding['authority_id'],
                            binding['authority_epoch'], now, now, now + 3600_000))
                db.execute("INSERT INTO person_setup_links VALUES (?,?,?,?,?,NULL)",
                           ('link-sentinel', bytes(32), 'tester', 'tester', now + 3600_000))
        if with_media:
            media = database.with_name(database.name + '.media')
            media.mkdir(mode=0o700)
            blob = b'fixture attachment'
            (media / 'fixture').write_bytes(blob)
            (media / 'fixture').chmod(0o600)
            connection = sqlite3.connect(database)
            try:
                with connection:
                    connection.execute(
                        "INSERT INTO media_intents "
                        "(id, actor_id, revision, state, publish_operation_id, authority_id, authority_epoch, "
                        "name, content_type, size_bytes, sha256, blob_key) "
                        "VALUES ('media-fixture', 'tester', 1, 'ready', 'op-fixture', ?, ?, 'fixture.txt', 'text/plain', ?, ?, 'fixture')",
                        (binding['authority_id'], binding['authority_epoch'], len(blob), hashlib.sha256(blob).hexdigest()),
                    )
            finally:
                connection.close()
        self.settings['profile'] = str(profile)
        self.write_config()
        (Path(self.settings['coordinator']) / 'deploy-trains.json').write_text(
            json.dumps({'instance': str(instance), 'server_profile': profile.name}))
        folder = self.folder()
        (folder / 'SPEC.json').write_text(json.dumps({'base': head, 'release': 2, 'items': [1]}))
        self.assertFalse((instance / 'backups').exists())
        saved = self.run_kit('backup_live.py', folder)
        self.assertEqual(saved.returncode, 0, saved.stderr)
        backup = json.loads(saved.stdout)['bundle_path']
        self.assertEqual((instance / 'backups').stat().st_mode & 0o777, 0o700)
        self.assertTrue(json.loads((folder / 'BACKUP-VERIFIED.json').read_text())['verified'])
        return live, head, folder, backup, older, newer

    def test_fresh_instance_backup_and_rehearsal_use_the_configured_seat(self):
        live, _, folder, backup, older, newer = self.backed_up_board()
        for name, selected, expected in [('default', None, newer[-1]), ('selected', older[1], older[-1])]:
            with self.subTest(name=name):
                if selected:
                    self.settings['rehearsal_topic'] = selected
                    self.write_config()
                out = folder / name
                proof = self.run_kit('realdata_proof.py', backup, out, '--rehearse', live)
                output = json.loads((out / 'RESULT.json').read_text())
                diagnostic = '\n'.join(path.read_text() for path in sorted((out / 'runs').glob('*.stderr')))
                self.assertEqual(proof.returncode, 0, proof.stdout + proof.stderr + diagnostic + repr(output.get('error')))
                result = output['versions']['rehearse']
                self.assertTrue(result['passed'])
                self.assertEqual(result['read']['answer']['stack_root_sha256'], hashlib.sha256(expected.encode()).hexdigest())
                self.assertNotIn(expected, json.dumps(result['read']['answer']))
                self.assertEqual(result['rebind']['answer']['people_fence'], {
                    'sessions_ended': 0, 'passkeys_suspended': 0, 'links_dropped': 0, 'challenges_dropped': 0})

    def test_rehearsal_skips_newer_root_in_unreadable_topic(self):
        live, _, folder, backup, older, newer = self.backed_up_board(unreadable_newer=True)
        out = folder / 'unpinned'
        proof = self.run_kit('realdata_proof.py', backup, out, '--rehearse', live)
        result = json.loads((out / 'RESULT.json').read_text())['versions']['rehearse']
        read = result['read']['answer']
        self.assertEqual(proof.returncode, 0, read)
        self.assertTrue(result['passed'])
        self.assertTrue(read['stack_ok'])
        self.assertEqual(read['stack_root_sha256'], hashlib.sha256(older[-1].encode()).hexdigest())
        self.assertIn('level', read['stack_keys'])

        self.settings['rehearsal_topic'] = newer[1]
        self.write_config()
        out = folder / 'pinned'
        proof = self.run_kit('realdata_proof.py', backup, out, '--rehearse', live)
        result = json.loads((out / 'RESULT.json').read_text())['versions']['rehearse']
        self.assertEqual(proof.returncode, 1, proof.stdout + proof.stderr)
        self.assertFalse(result['passed'])
        read = result['read']['answer']
        self.assertFalse(read['stack_ok'])
        self.assertIsNone(read['stack_root_sha256'])
        self.assertEqual(read['stack_error'], 'NO_READABLE_ROOT')
        self.assertIn('The landing seat has no readable dossier root in the configured rehearsal topic.', proof.stdout)

    def test_rehearsal_fences_populated_copy_and_reports_only_fence_counts(self):
        live, _, folder, backup, older, newer = self.backed_up_board(with_people=True)
        self.settings['rehearsal_topic'] = newer[1]
        self.write_config()
        out = folder / 'people-rehearsal'
        proof = self.run_kit('realdata_proof.py', backup, out, '--rehearse', live)
        report = json.loads((out / 'RESULT.json').read_text())
        self.assertEqual(proof.returncode, 0, proof.stdout + proof.stderr + repr(report.get('error')))
        reading = report['versions']['rehearse']
        self.assertEqual(reading['rebind']['answer']['people_fence'], {
            'sessions_ended': 1, 'passkeys_suspended': 1, 'links_dropped': 1, 'challenges_dropped': 0})
        self.assertTrue(reading['serve']['ready'])
        evidence = proof.stdout + proof.stderr + ''.join(path.read_text() for path in out.rglob('*') if path.is_file())
        for private in ('credential-sentinel', 'handle-sentinel', 'session-sentinel', 'link-sentinel', 'landing-fixture',
                        older[-1], newer[-1], newer[1]):
            self.assertNotIn(private, evidence)

    def test_stop_to_ready_includes_fresh_backup_and_fast_forward(self):
        from aim_next.store import SCHEMA_VERSION

        live, base, folder, backup, _, _ = self.backed_up_board(with_media=True)
        next_version = str(int(SCHEMA_VERSION) + 1)
        migrations = live / 'aim_next' / 'migrations.py'
        text = migrations.read_text()
        end = text.index('\n)', text.index('STEPS = ('))
        step = (SCHEMA_VERSION, next_version, ("ALTER TABLE actors ADD COLUMN alias TEXT DEFAULT 'guest'",),
                ('ALTER TABLE actors DROP COLUMN alias',), 'SELECT 0')
        migrations.write_text(text[:end] + f'\n    {step!r},' + text[end:])
        store = live / 'aim_next' / 'store.py'
        store.write_text(store.read_text().replace(f'SCHEMA_VERSION = "{SCHEMA_VERSION}"', f'SCHEMA_VERSION = "{next_version}"'))
        git(live, '-c', 'commit.gpgsign=false', 'commit', '-qam', 'Disposable schema change')
        candidate = git(live, 'rev-parse', 'HEAD')
        tree = git(live, 'rev-parse', 'HEAD^{tree}')
        proposed = git(live, 'commit-tree', tree, '-p', base, '-p', candidate, '-m', 'Proposed landing')
        out = folder / 'timing'
        proof = self.run_kit('realdata_proof.py', backup, out, '--rehearse', live,
                             '--round-trip', '--base', base, '--proposed-merge', proposed, umask=0o022)
        result = json.loads((out / 'RESULT.json').read_text())
        measured = result['versions']['rehearse']
        diagnostic = "\n".join(path.read_text() for path in sorted((out / 'runs').glob('*.stderr')))
        observed = {key: measured.get(key) for key in ('changed_on_upgrade', 'changed_after_rollback', 'passed')}
        observed['upgrade'] = measured.get('up', {}).get('answer')
        self.assertEqual(proof.returncode, 0, proof.stdout + proof.stderr + diagnostic + repr(result.get('error')) + repr(observed))
        self.assertEqual(measured['readiness_copy']['head'], base)
        self.assertEqual(measured['readiness_fast_forward']['head'], proposed)
        self.assertEqual(measured['readiness_media']['answer']['files'], 1)
        stop, backup_phase = measured['readiness_stop'], measured['readiness_backup']
        self.assertTrue(stop['stopped'])
        self.assertIn('bundle_digest', backup_phase['answer'])
        self.assertEqual(measured['up']['answer']['written_tables'], [])
        self.assertEqual(measured['changed_after_rollback'], [])
        subtotal = (stop['stop_seconds'] + backup_phase['elapsed_seconds'] + measured['readiness_fast_forward']['seconds']
                    + measured['readiness_up']['elapsed_seconds'] + measured['serve']['ready_after_s'])
        self.assertGreaterEqual(measured['rehearsed_stop_to_ready_seconds'], subtotal)

        backfill = step[:2] + (step[2] + ("UPDATE actors SET alias=NULL WHERE id='tester'",),) + step[3:]
        migrations.write_text(text[:end] + f'\n    {backfill!r},' + text[end:])
        git(live, '-c', 'commit.gpgsign=false', 'commit', '-qam', 'Disposable NULL backfill')
        candidate = git(live, 'rev-parse', 'HEAD')
        out = folder / 'null-backfill'
        proof = self.run_kit('realdata_proof.py', backup, out, '--rehearse', live,
                             '--round-trip', '--base', base, '--proposed-merge', candidate)
        result = json.loads((out / 'RESULT.json').read_text())
        measured = result['versions']['rehearse']
        self.assertEqual(proof.returncode, 1, proof.stdout + proof.stderr)
        self.assertNotIn('error', result)
        self.assertEqual(measured['up']['answer']['written_tables'], ['actors'])
        self.assertEqual(measured['changed_on_upgrade'], ['actors'])
        self.assertEqual(measured['changed_after_rollback'], [])


if __name__ == '__main__':
    unittest.main()
