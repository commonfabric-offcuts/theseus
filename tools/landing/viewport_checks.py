"""Run the required native viewport checks on an ordinary landing's exact carry."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from aim_next.host_work import test_environment
from tools import release_check

PHONE_SURFACES = {
    'Agents grid', 'Agent Day', 'Person page', 'Team page',
    'Pipeline & pages', 'Health', 'Notebook', 'pop-up sheet',
}
SCRIPTS = {
    'phone-pan': 'tests/phone_pan_639_native.mjs',
    'clew': 'tools/landing/clew_viewport.mjs',
}


def phone_surfaces(result):
    if result['dimensions'] != {'width': 390, 'height': 844} or result['fixtureExit']['code'] != 0:
        raise ValueError('The phone check needs its 390 × 844 fixture and a clean fixture exit')
    rows = result['results']
    names = [row['name'] for row in rows]
    if (len(names) != len(set(names)) or set(names) != PHONE_SURFACES
            or any(row.get('passed') is not True or row.get('unguarded', {}).get('guard') is not False for row in rows)):
        raise ValueError('The phone check must pass every required surface with the guard off')
    return names


def clew_surfaces(result):
    remaining = {(engine, width, screen)
                 for engine, width in [('webkit', 390), ('chromium', 1280)]
                 for screen in ('topic', 'thread')}
    names = []
    for row in result['results']:
        width, screen = row['width'], row['screen']
        case = row['engine'], width, screen
        if case not in remaining:
            raise ValueError('Unexpected or repeated Clew viewport case: %s' % (case,))
        remaining.remove(case)
        label = 'Clew %s at %d px' % (screen, width)
        height = 844 if width == 390 else 800
        if not (row['innerWidth'] == width and row['innerHeight'] == height and abs(row['visualWidth'] - width) <= 0.5
                and row['scale'] == 1 and 0 < row['documentWidth'] <= width):
            raise ValueError('%s does not fit the page' % label)
        required = {'row'} if screen == 'topic' else {'card', 'reply', 'field'}
        if set(row['boxes']) != required:
            raise ValueError('%s needs all its measurements' % label)
        for name, box in row['boxes'].items():
            if not (-0.5 <= box['left'] < box['right'] <= width + 0.5
                    and -0.5 <= box['top'] < box['bottom'] <= height + 0.5
                    and 0 <= box['overflow'] <= 1):
                raise ValueError('%s has a missing or overflowing %s' % (label, name))
        if screen == 'thread':
            card, reply, field = (row['boxes'][name] for name in ('card', 'reply', 'field'))
            if reply['top'] < card['bottom']:
                raise ValueError('%s has a card and reply box that overlap' % label)
            if not (reply['left'] <= field['left'] and field['right'] <= reply['right']
                    and reply['top'] <= field['top'] and field['bottom'] <= reply['bottom']):
                raise ValueError('%s has a text field outside the reply box' % label)
        names.append(label)
    if remaining or result['fixtureExit']['code'] != 0:
        raise ValueError('Clew needs a topic and thread at both widths and a clean fixture exit')
    return names


VALIDATORS = {'phone-pan': phone_surfaces, 'clew': clew_surfaces}


def check_carry(repo, source, tree):
    state = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD', 'HEAD^{tree}'], text=True)
    dirty = subprocess.check_output(['git', '-C', str(repo), 'status', '--porcelain'], text=True)
    if state.splitlines() != [source, tree] or dirty:
        raise ValueError('The viewport phase needs the exact clean carry')


def check_webkit(node, env):
    probe = (
        "const {webkit}=require(process.argv[1]); "
        "const fs=require('node:fs'); "
        "fs.accessSync(webkit.executablePath(), fs.constants.X_OK);"
    )
    result = subprocess.run([node, '-e', probe, env['AIM_PLAYWRIGHT_CORE']], env=env, capture_output=True)
    if result.returncode:
        raise ValueError('WebKit is unavailable for the landing’s Playwright installation. Set viewport_webkit_browsers to its browser directory.')


def run_phase(settings, spec, attempt):
    repo = Path(spec['wt'])
    receipt = {'source': spec['source'], 'tree': spec['tree'], 'checks': {}, 'passed': False}
    evidence = attempt / 'viewport'
    evidence.mkdir()
    started = time.monotonic()
    try:
        check_carry(repo, receipt['source'], receipt['tree'])
        node = shutil.which('node')
        if not node:
            raise ValueError('The viewport phase needs Node')
        chrome = release_check.chrome_path(settings.get('viewport_chrome'))
        playwright = release_check.playwright_path(settings.get('viewport_playwright'))
        with test_environment(instance=settings['instance']) as (env, lease):
            env.update(AIM_CHROME=chrome, AIM_PLAYWRIGHT_CORE=playwright)
            if settings.get('viewport_webkit_browsers'):
                env['PLAYWRIGHT_BROWSERS_PATH'] = settings['viewport_webkit_browsers']
            check_webkit(node, env)
            for name, script in SCRIPTS.items():
                output = evidence / name
                log = evidence / (name + '.log')
                if name == 'phone-pan':
                    pattern = '^(?:' + '|'.join(map(re.escape, sorted(PHONE_SURFACES))) + ')$'
                    command = [node, script, str(output), '--only', pattern]
                else:
                    # The guard can be installed before the carry contains this check.
                    command = [node, str(Path(__file__).resolve().parents[2] / script), str(output)]
                with log.open('w') as stream:
                    run = subprocess.run(command, cwd=repo, env=env,
                                         stdout=stream, stderr=subprocess.STDOUT, pass_fds=lease)
                receipt['checks'][name] = {'script': script, 'exit': run.returncode}
                if run.returncode:
                    print(log.read_text(errors='replace'), end='')
                    raise ValueError('%s failed. Read %s.' % (name, log))
                data = (output / 'result.json').read_bytes()
                validate = VALIDATORS[name]
                receipt['checks'][name].update(
                    surfaces=validate(json.loads(data)), sha256=hashlib.sha256(data).hexdigest())
        check_carry(repo, receipt['source'], receipt['tree'])
        receipt['passed'] = True
    except (OSError, ValueError, KeyError, TypeError, AttributeError,
            subprocess.SubprocessError, release_check.Refused) as error:
        receipt['failure'] = str(error)
    receipt['seconds'] = round(time.monotonic() - started, 3)
    (evidence / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    if receipt['passed']:
        print('Viewport checks passed in %.2f seconds' % receipt['seconds'])
        return 0
    print('STOP: %s' % receipt['failure'])
    return 2


def require_receipt(attempt, source, tree):
    evidence = attempt / 'viewport'
    try:
        if (attempt / 'viewport.exit').read_text().strip() != '0':
            raise ValueError('the viewport phase did not pass')
        receipt = json.loads((evidence / 'receipt.json').read_text())
        if (receipt['source'], receipt['tree']) != (source, tree) or receipt['passed'] is not True:
            raise ValueError('the viewport receipt does not name this exact carry')
        if set(receipt['checks']) != set(SCRIPTS):
            raise ValueError('both native checks are required')
        for name, check in receipt['checks'].items():
            data = (evidence / name / 'result.json').read_bytes()
            validate = VALIDATORS[name]
            if (check['script'] != SCRIPTS[name] or check['exit'] != 0
                    or check['sha256'] != hashlib.sha256(data).hexdigest()
                    or check['surfaces'] != validate(json.loads(data))):
                raise ValueError('%s has an invalid or incomplete receipt' % name)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise ValueError('A passing viewport phase receipt is required before merge: %s' % error) from error
    return receipt


if __name__ == '__main__':
    from tools.landing import config

    folder, attempt = map(Path, sys.argv[1:])
    spec = json.loads((folder / 'SPEC.json').read_text())
    sys.exit(run_phase(config.load(), spec, attempt))
