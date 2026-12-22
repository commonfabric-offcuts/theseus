import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { fixtureControl } from './fixture_control.mjs';
import { contrast } from '../web/phone-check.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);

async function withDraft(use, route = '?topic=t1', touch = false) {
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  let browser;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    await fixture.control({ method: 'creation-coordinator', actor: 'owner' });
    browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    const page = await browser.newPage(touch ? { hasTouch: true, viewport: { width: 390, height: 950 } } : {});
    page.setDefaultTimeout(12000);
    const errors = [];
    let navigating = false;
    page.on('pageerror', error => {
      const line = error.stack?.split('\n')[0] ?? error.message;
      if (engine === 'webkit' && navigating && ['view', 'command'].some(path =>
        line === 'Fetch API cannot load ' + origin + '/api/' + path + ' due to access control checks.')) {
        console.log('WebKit cancelled during navigation', line);
      } else errors.push(line || { message: error.message, stack: error.stack, navigating });
    });
    const open = async (resume = false) => {
      navigating = true;
      try { await page.goto(origin + '/' + route); } finally { navigating = false; }
      await page.locator('body[data-ready=true]').waitFor();
      if (route.startsWith('?topic=')) await page.locator('#topic-team-link').click();
      if (resume) return page.locator('[data-creation-setup]');
      if (route.startsWith('?topic=')) {
        const shelf = page.locator('.topic-roster-toggle[aria-expanded]');
        if (await shelf.getAttribute('aria-expanded') === 'false') await shelf.click();
      }
      await page.getByRole('button', { name: route.startsWith('?topic=') ? 'New agent…' : '+ New agent', exact: true }).click();
      const draft = page.locator('[data-agent-draft]');
      await draft.locator('[data-outcome="health-work"]').waitFor();
      return draft;
    };
    await use({ page, fixture, open });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}

async function fillMac(draft, name) {
  await draft.getByRole('button', { name: 'Codex', exact: true }).click();
  await draft.getByRole('textbox', { name: 'Agent name' }).fill(name);
}

async function promptFor(draft, actor) {
  const prompt = draft.getByRole('textbox', { name: 'Sign-in prompt' });
  await prompt.waitFor();
  const profile = (await prompt.inputValue()).match(/^Your sign-in file is (.+)\. It is private:/m)?.[1];
  assert.ok(profile?.endsWith('/' + actor + '.profile.json'));
  return profile;
}

for (const look of ['black', 'paper']) {
  test(`the chosen outcome chip has readable contrast in ${look}`, async t => {
    await withDraft(async ({ page, open }) => {
      await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
      const draft = await open();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const chip = draft.locator('[data-outcome="health-work"]');
      await chip.click();
      assert.equal(await chip.getAttribute('aria-pressed'), 'true');
      const colorsOfChip = () => chip.evaluate(node => {
        const css = getComputedStyle(node);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        return [css.color, css.backgroundColor].map(color => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
          return { rgb: `rgb(${r}, ${g}, ${b})`, alpha };
        });
      });
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        for (const state of ['rest', 'hover']) {
          if (state === 'hover') await chip.hover();
          else await page.mouse.move(1, 1);
          const colors = await colorsOfChip();
          assert.ok(colors.every(color => color.alpha === 255), 'chip text and background are opaque');
          const ratio = contrast(...colors.map(color => color.rgb));
          const cell = `${look}, ${colorScheme} system, ${state}`;
          t.diagnostic(`${cell}: ${ratio}:1`);
          assert.ok(ratio >= 4.5, `${cell} chosen outcome contrast is ${ratio}:1`);
        }
      }
    }, '?team=w1');
  });

  test(`hosted names flag pasted Markdown and explain ended-seat reservations in ${look}`, async () => {
    await withDraft(async ({ page, fixture, open }) => {
      const result = await fixture.control({ method: 'create-outsider-seat' });
      const ended = await fixture.control({ method: 'end-outsider-seat', seat: result.seat });
      assert.equal(ended.state, 'ended');
      // Only the template catalogue is synthetic. The refusal comes from the fixture's Core.
      await page.route('**/api/view', async route => {
        if (route.request().postDataJSON()?.name !== 'hosted_seat_templates') return route.continue();
        const response = await route.fetch();
        const catalogue = await response.json();
        return route.fulfill({ response, json: { ...catalogue, available: true } });
      });
      await page.addInitScript(theme => {
        localStorage.setItem('theseus-look', theme);
        window.namePasted = false;
        document.addEventListener('input', event => {
          if (event.target.classList.contains('agent-creation-name') && event.inputType === 'insertFromPaste')
            window.namePasted = event.isTrusted;
        });
      }, look);
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      const additions = [];
      const seatAdd = request => request.url().endsWith('/api/command') &&
        request.postDataJSON()?.kind === 'workspace.hosted_seat_add';
      page.on('request', request => { if (seatAdd(request)) additions.push(request.postDataJSON().args.name); });
      const draft = await open();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const name = draft.getByRole('textbox', { name: 'Agent name' });
      const submit = draft.getByRole('button', { name: 'Create and start', exact: true });
      const copied = '`cf-weaver-builder`';
      await name.focus();
      await page.evaluate(words => navigator.clipboard.writeText(words), copied);
      await name.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
      await draft.getByText('Use a plain name without Markdown formatting.', { exact: true }).waitFor();
      assert.equal(await name.inputValue(), copied);
      assert.equal(await page.evaluate(() => window.namePasted), true);
      assert.equal(await name.getAttribute('aria-invalid'), 'true');
      assert.equal(await submit.isDisabled(), true);
      await name.press('Enter');
      assert.deepEqual(additions, []);

      await name.fill('Outside hosted seat');
      await page.waitForFunction(() => !document.querySelector('.agent-creation-submit').disabled);
      const refused = page.waitForResponse(response => seatAdd(response.request()));
      await submit.click();
      const receipt = await (await refused).json();
      assert.equal(receipt.error.code, 'SEAT_NAME_RESERVED');
      const note = draft.getByText(receipt.error.message, { exact: true });
      await note.waitFor();
      assert.match(await note.innerText(), /ended seat.*reserved for its history.*Choose a different name/);
      assert.equal(await name.getAttribute('aria-invalid'), 'true');
      assert.deepEqual(await name.evaluate(input => [input.selectionStart, input.selectionEnd]), [0, 19]);
      assert.deepEqual(additions, ['Outside hosted seat']);
      if (process.env.AIM_AGENT_NAME_EVIDENCE) {
        await mkdir(process.env.AIM_AGENT_NAME_EVIDENCE, { recursive: true });
        await draft.screenshot({ path: resolve(process.env.AIM_AGENT_NAME_EVIDENCE, `${look}-ended-name.png`) });
      }
      await name.fill('Different seat');
      assert.equal(await name.getAttribute('aria-invalid'), null);
      assert.equal(await note.count(), 0);
    }, '?team=w1');
  });
}

async function outlinedTouchTarget(button) {
  const size = await button.boundingBox();
  const border = await button.evaluate(node => getComputedStyle(node).borderTopStyle);
  assert.ok(size.width >= 44 && size.height >= 44);
  assert.equal(border, 'solid');
}

function signIn(profile) {
  execFileSync('/usr/bin/python3', ['-I', resolve('bin/aim-next'), '--profile', profile, 'sign-in']);
}

test('a saved invitation survives an unknown and then refused secondary membership', async () => {
  await withDraft(async ({ page, fixture, open }) => {
    const requests = [];
    let invitations = 0;
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request.kind === 'workspace.agent_invite') invitations++;
      if (request.kind !== 'workspace.member_set' || request.target.workspace_id !== 'health-work') {
        await route.continue();
        return;
      }
      requests.push(request);
      if (requests.length === 1) {
        const response = await route.fetch();
        const receipt = await response.json();
        assert.equal(receipt.status, 'rejected');
        assert.equal(receipt.error.code, 'FORBIDDEN');
        await route.abort();
      } else await route.continue();
    });
    let draft = await open();
    await fillMac(draft, 'Partial create');
    await draft.locator('[data-outcome="health-work"]').click();
    await fixture.control({ method: 'creation-coordinator', actor: null });
    await draft.getByRole('button', { name: 'Create', exact: true }).click();
    draft = page.locator('[data-creation-setup][data-team-actor="partial-create"]');
    await draft.locator('[data-phase=error]').waitFor();
    const profile = await promptFor(draft, 'partial-create');
    const omit = draft.getByRole('button', { name: 'Continue without Shared until removed' });
    assert.equal(await omit.isVisible(), false, 'an unknown operation cannot be skipped');

    draft = await open(true);
    await draft.getByRole('button', { name: 'Continue creation' }).click();
    await omit.waitFor();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1], 'recovery submits the saved envelope unchanged');
    draft = await open(true);
    await omit.waitFor();
    assert.equal(await promptFor(draft, 'partial-create'), profile);
    const retry = draft.getByRole('button', { name: 'Try Shared until removed again' });
    const copy = draft.getByRole('button', { name: 'Copy', exact: true });
    const warning = draft.getByText('Partial create is created. Shared until removed refused it: no permission there.');
    assert.equal(await warning.isVisible(), true);
    assert.ok((await warning.boundingBox()).y < (await retry.boundingBox()).y);
    for (const choice of [retry, omit, copy]) await outlinedTouchTarget(choice);
    await omit.click();
    await draft.getByText('Waiting for it to sign in…', { exact: true }).waitFor();
    signIn(profile);
    await page.locator('[data-team-actor="partial-create"][data-creation-arrival]').waitFor();
    assert.equal(invitations, 1);
    assert.equal(requests.length, 2, 'skipping a settled refusal sends no more membership requests');
  }, '?topic=t1', true);
});

test('standalone Team retains the arrival when creation selects another outcome only', async () => {
  await withDraft(async ({ page, open }) => {
    const draft = await open();
    await fillMac(draft, 'Other team arrival');
    await draft.locator('[data-outcome="w1"]').click();
    await draft.locator('[data-outcome="health-work"]').click();
    const submitted = page.waitForRequest(request => request.method() === 'POST' &&
      request.url().endsWith('/api/command') && request.postDataJSON().kind === 'workspace.agent_invite');
    await draft.getByRole('button', { name: 'Create', exact: true }).click();
    assert.equal((await submitted).postDataJSON().target.workspace_id, 'health-work');
    signIn(await promptFor(page.locator('[data-creation-setup]'), 'other-team-arrival'));
    const card = page.locator('[data-team-actor="other-team-arrival"][data-creation-arrival]');
    await card.waitFor();
    assert.equal(await card.getByText('Signed in just now', { exact: true }).count(), 1);
    assert.equal(await card.getByText('Not on Release work’s team', { exact: true }).count(), 1);
    assert.equal(await card.getByRole('button', { name: 'Add Other team arrival to this team' }).isEnabled(), true);
    assert.equal(await draft.count(), 0);
  }, '?team=w1');
});

test('a committed invitation with an unwritten sign-in file keeps its identity on replay', async () => {
  await withDraft(async ({ page, open }) => {
    const requests = [];
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request.kind !== 'workspace.agent_invite') return route.continue();
      requests.push(request);
      if (requests.length > 1) return route.continue();
      const response = await route.fetch();
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed');
      await route.fulfill({ response, json: { ...receipt, sign_in: { written: false, message: 'Retry the sign-in file.' } } });
    });
    const draft = await open();
    await fillMac(draft, 'Ink test');
    await draft.getByRole('button', { name: 'Create', exact: true }).click();
    const setup = page.locator('[data-team-actor="ink-test"][data-creation-setup]');
    await setup.getByText('Retry the sign-in file.').waitFor();
    await open(true);
    assert.equal(await draft.count(), 0);
    await setup.getByRole('button', { name: 'Continue creation' }).click();
    const profile = await promptFor(setup, 'ink-test');
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    signIn(profile);
    await page.locator('[data-team-actor="ink-test"][data-creation-arrival]').waitFor();
  }, '?team=w1');
});

test('inline creation supports Carbon with its sign-in prompt and fits phone width without overflow', async () => {
  await withDraft(async ({ page, open }) => {
    const draft = await open();
    const carbon = draft.getByRole('button', { name: 'Carbon', exact: true });
    await carbon.click();
    assert.equal(await carbon.getAttribute('aria-pressed'), 'true');
    assert.equal(await draft.getByText('You start a Carbon session; it signs in with a profile Theseus writes. Core records it as a Mac agent.').count(), 1);
    const overflow = await draft.locator('.agent-creation-segments').evaluate(node => node.scrollWidth - node.clientWidth);
    assert.equal(overflow, 0, 'harness segments fit 390px phone width without horizontal overflow');
    for (const seg of await draft.locator('.agent-creation-segment').all()) {
      const box = await seg.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, `segment touch target ${box.width}x${box.height} < 44px`);
    }
    await page.setViewportSize({ width: 320, height: 640 });
    const narrowOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.equal(narrowOverflow, 0, '320px phone width has no horizontal overflow with 4 harness segments');
    await page.setViewportSize({ width: 390, height: 950 });
    await draft.getByRole('textbox', { name: 'Agent name' }).fill('Carbon Neon');
    const submitted = page.waitForRequest(request => request.method() === 'POST' &&
      request.url().endsWith('/api/command') && request.postDataJSON().kind === 'workspace.agent_invite');
    await draft.getByRole('button', { name: 'Create', exact: true }).click();
    assert.equal((await submitted).postDataJSON().args.harness, 'carbon');
    const setup = page.locator('[data-creation-setup]');
    const promptBox = setup.getByRole('textbox', { name: 'Sign-in prompt' });
    await promptBox.waitFor();
    const words = await promptBox.inputValue();
    for (const part of ['You run in Carbon.', 'Use your existing workspace access', 'IsDaemon: false', 'watch --once']) {
      assert.ok(words.includes(part), `expected ${part} in Carbon sign-in prompt`);
    }
    const profile = await promptFor(setup, 'carbon-neon');
    await setup.getByText('Waiting for it to sign in…', { exact: true }).waitFor();
    await open(true);
    assert.equal(await promptFor(setup, 'carbon-neon'), profile);
    signIn(profile);
    await page.locator('[data-team-actor="carbon-neon"][data-creation-arrival]').waitFor();
  }, '?team=w1', true);
});
