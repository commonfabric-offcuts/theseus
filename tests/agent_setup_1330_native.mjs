import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const browsers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.env.AIM_AGENT_SETUP_EVIDENCE;
const viewName = request => request.url().endsWith('/api/view') && request.postDataJSON().name;
const command = request => request.url().endsWith('/api/command') && request.postDataJSON().kind;

async function withTeam(run, phone = false) {
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  let browser;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : {});
    page.setDefaultTimeout(12000);
    const errors = [], requests = [];
    let reloading = false;
    const reload = async () => {
      reloading = true;
      try { await page.reload(); } finally { reloading = false; }
    };
    page.on('pageerror', e => {
      const line = e.stack?.split('\n')[0] ?? e.message;
      if (engine === 'webkit' && reloading && ['view', 'command'].some(path =>
        line === 'Fetch API cannot load ' + origin + '/api/' + path + ' due to access control checks.')) {
        console.log('WebKit cancelled during reload', line);
      } else errors.push(line || { message: e.message, stack: e.stack, reloading });
    });
    page.on('request', request => { if (command(request)) requests.push(request.postDataJSON()); });
    // The fixture has no host template service. Create, retry and reads use real Core receipts.
    await page.route('**/api/view', async route => {
      if (viewName(route.request()) !== 'hosted_seat_templates') return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), available: true } });
    });
    const capture = async name => {
      if (!output) return;
      await mkdir(output, { recursive: true });
      await page.screenshot({ path: join(output, engine + '-' + name + '.png') });
    };
    await page.goto(origin + '/?team=w1');
    await page.locator('body[data-ready=true]').waitFor();
    const add = page.locator('.team-add-agent');
    const grid = page.locator('#team-page .team-grid').first();
    let creations = 0;
    const create = async (name, { delayReceipt = false } = {}) => {
      creations++;
      await add.click();
      const draft = grid.locator('[data-agent-draft]');
      await draft.getByRole('textbox', { name: 'Agent name' }).fill(name);
      await draft.locator('[data-family=violet]').click();
      const added = r => command(r.request()) === 'workspace.hosted_seat_add';
      const response = page.waitForResponse(added);
      const release = Promise.withResolvers();
      const summary = page.locator('.team-summary');
      const previous = await summary.textContent();
      if (delayReceipt) await page.route('**/api/command', async route => {
        if (!added(route)) return route.continue();
        const actual = await route.fetch();
        await release.promise;
        await route.fulfill({ response: actual });
      });
      await draft.getByRole('button', { name: 'Create and start' }).click();
      if (delayReceipt) {
        try {
          await page.waitForFunction(old => document.querySelector('.team-summary').textContent !== old, previous);
          assert.equal(await draft.count(), 1);
          assert.equal(await grid.getByRole('button', { name, exact: true }).count(), 0,
            'Team heard the join before the tab had an agent ID');
        } finally { release.resolve(); }
      }
      const receipt = await (await response).json();
      assert.equal(receipt.status, 'committed', receipt.error?.message);
      const { agent, seat } = receipt.result;
      const card = grid.locator('[data-team-actor="' + agent.id + '"]');
      const transition = state => fixture.control({ method: 'creation-seat-state', state, seat: seat.id });
      return { card, transition, agent };
    };
    await run({ page, grid, create, capture, reload, requests });
    assert.equal(requests.filter(r => r.kind === 'workspace.hosted_seat_add').length, creations);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}

test('one card replaces Create, follows a delayed seat read through Ready and unpins on reopen', async () => {
  await withTeam(async ({ page, grid, create, capture, reload }) => {
    const pending = Promise.withResolvers(), release = Promise.withResolvers();
    const states = [];
    await page.route('**/api/view', async route => {
      if (viewName(route.request()) !== 'hosted_seat') return route.fallback();
      const response = await route.fetch();
      const { seat } = await response.json();
      states.push(seat.state);
      if (states.length === 1) { pending.resolve(seat.state); await release.promise; }
      await route.fulfill({ response });
    });
    const { card, transition, agent } = await create('Zinnia');
    const position = () => card.evaluate(node => [node === node.parentElement.firstElementChild,
      node.classList.contains('agent-violet'), node.offsetLeft, node.offsetTop]);
    try {
      await card.locator('.agent-card-gear').waitFor();
      // Wait for the actual pending snapshot before changing the fixture.
      assert.equal(await Promise.race([pending.promise, delay(12000, 'timeout', { ref: false })]), 'pending');
      await capture('pending');
      const before = await position();
      const duplicates = await grid.locator('[data-agent-draft], [data-team-actor="' + agent.id + '"]').count();
      const refreshed = page.waitForResponse(async res => viewName(res.request()) === 'workspace_team' &&
        (await res.json()).items.some(row => row.actor_id === agent.id && row.seat_state === 'ready'));
      await transition('ready');
      await refreshed;
      // Let the newer roster paint before releasing the only pending status. No more commits.
      await card.getByText('Setting up seat', { exact: true }).waitFor({ state: 'hidden' });
      release.resolve();
      const arrived = await card.locator('.agent-creation-arrived').waitFor({ timeout: 4000 }).then(() => true, () => false);
      console.log({ duplicates, before, states, after: await position() });
      assert.equal(duplicates, 1);
      assert.deepEqual(before.slice(0, 2), [true, true]);
      assert.equal(states.at(-1), 'ready');
      assert.ok(arrived, 'Ready appeared without a later commit');
      await card.getByText('Ready · first task in Conversation', { exact: true }).waitFor();
      await page.mouse.move(2, 2);
      await page.waitForTimeout(2000); // Beyond the old 1.8 second dismissal.
      assert.deepEqual(await position(), before);
      await capture('ready');
      await card.locator('.agent-card-gear').click();
      await card.locator('.team-inline-setup .agent-setup-topics-button').waitFor();
      const color = page.waitForResponse(r => command(r.request()) === 'color.set');
      await card.locator('[data-color=peach]').click();
      const changed = await (await color).json();
      assert.equal(changed.status, 'committed', changed.error?.message);
      await card.locator('[data-color=peach][aria-pressed=true]').waitFor();
      await card.getByRole('button', { name: 'Done', exact: true }).click();
      assert.ok(await card.evaluate(node => node.classList.contains('agent-peach')));
      await reload();
      await card.waitFor();
      assert.equal((await position())[0], false);
      assert.equal(await grid.locator('[data-agent-draft], [data-creation-arrival]').count(), 0);
    } finally {
      release.resolve();
    }
  });
});

for (const color of ['violet', 'peach']) test(`a saved ${color} card survives reload through Ready when colors cannot be read`, async () => {
  await withTeam(async ({ page, create, reload, capture, requests }) => {
    const saved = page.waitForResponse(r => command(r.request()) === 'color.set');
    const started = page.waitForResponse(r => viewName(r.request()) === 'hosted_seat');
    const { card, transition, agent } = await create('Zinnia');
    const receipt = await (await saved).json();
    assert.equal(receipt.status, 'committed');
    assert.equal(receipt.result.actor_id, agent.id);
    assert.equal(receipt.result.color, 'violet');
    assert.equal(receipt.result.color_revision, 1);
    await started;
    if (color === 'peach') {
      await card.locator('.agent-card-gear').click();
      const edited = page.waitForResponse(r => command(r.request()) === 'color.set');
      await card.locator('[data-color=peach]').click();
      const changed = await (await edited).json();
      assert.equal(changed.status, 'committed');
      assert.equal(changed.result.color_revision, 2);
      await card.locator('[data-color=peach][aria-pressed=true]').waitFor();
    }
    let failures = 0;
    await page.route('**/api/view', async route => {
      if (viewName(route.request()) !== 'colors') return route.fallback();
      failures++;
      await route.fulfill({ status: 502, json: { error: { message: 'Colors unavailable.' } } });
    });
    await reload();
    await page.locator('body[data-ready=true]').waitFor();
    await card.getByText('Setting up seat', { exact: true }).waitFor();
    const tint = () => card.evaluate(node => [...node.classList].find(c => /^agent-(olive|violet|peach)$/.test(c)));
    const pending = await tint();
    await capture(color + '-pending');
    await transition('ready');
    await card.locator('.agent-creation-arrived').waitFor();
    const ready = await tint();
    await capture(color + '-ready');
    console.log({ failures, pending, ready });
    assert.ok(failures > 0);
    assert.deepEqual([pending, ready], ['agent-' + color, 'agent-' + color]);
    assert.equal(requests.filter(r => r.kind === 'color.set').length, color === 'peach' ? 2 : 1);
  });
});

test('an open settings editor follows Ready and another creation keeps both agents in place', async () => {
  await withTeam(async ({ page, grid, create }) => {
    const release = Promise.withResolvers();
    await page.route('**/api/command', async route => {
      if (command(route.request()) === 'color.set') await release.promise;
      await route.continue();
    });
    const first = await create('Zinnia One');
    const gear = first.card.locator('[data-team-action=more]');
    try {
      await gear.waitFor();
      assert.ok(await gear.isDisabled(), 'settings cannot race the initial configuration');
    } finally { release.resolve(); }
    await gear.click();
    const editor = first.card.locator('.team-inline-setup');
    await editor.locator('.agent-setup-topics-button').waitFor();
    await first.transition('ready');
    await first.card.locator('.agent-creation-arrived').waitFor({ state: 'attached' });
    await editor.getByText(/Seat: ready\./).waitFor();
    await editor.getByRole('button', { name: 'Done', exact: true }).click();
    await first.card.locator('.agent-creation-arrived').waitFor();
    assert.equal(await first.card.getByText('Setting up seat', { exact: true }).count(), 0);
    const second = await create('Zinnia Two');
    await second.card.locator('.agent-card-gear').waitFor();
    await second.transition('ready');
    await second.card.locator('.agent-creation-arrived').waitFor();
    assert.deepEqual(await grid.evaluate(el => Array.from(el.children, n => n.dataset.teamActor).slice(0, 2)),
      [second.agent.id, first.agent.id]);
  });
});

test('retry after reload uses the same seat and keeps the card in place on a phone', async () => {
  await withTeam(async ({ page, create, capture, reload, requests }) => {
    const { card, transition } = await create('Zinnia Retry', { delayReceipt: true });
    await card.getByText('Setting up seat', { exact: true }).waitFor();
    await transition('refused');
    const retry = card.getByRole('button', { name: 'Retry setup' });
    await retry.waitFor();
    await capture('refused');
    await reload();
    await page.locator('body[data-ready=true]').waitFor();
    await retry.waitFor();
    assert.equal(await card.count(), 1);
    assert.equal(await page.locator('[data-agent-draft]').count(), 0);
    const retried = page.waitForResponse(r => command(r.request()) === 'workspace.hosted_seat_retry');
    await retry.tap();
    assert.equal((await (await retried).json()).status, 'committed');
    await card.getByText('Setting up seat', { exact: true }).waitFor();
    assert.equal(requests.filter(r => r.kind === 'workspace.hosted_seat_retry').length, 1);
    await transition('ready');
    await card.getByText('Ready · first task in Conversation', { exact: true }).waitFor();
    assert.equal(await card.getByText('Setting up seat', { exact: true }).count(), 0);
    assert.equal(await card.evaluate(el => el === el.parentElement.firstElementChild && el.scrollWidth <= el.clientWidth), true);
    await capture('phone-ready');
  }, true);
});

test('creating under a different filter and losing the retry response keeps an actionable card', async () => {
  await withTeam(async ({ page, grid, create, requests }) => {
    await page.locator('.team-filter').filter({ hasText: /^On Tony's Mac/ }).click();
    const { card, transition } = await create('Zinnia Filter');
    await card.locator('.agent-card-header').waitFor();
    await transition('refused');
    const retry = card.getByRole('button', { name: 'Retry setup' });
    await retry.waitFor();
    // The host committed the retry. Lose only the response and let Team
    // learn about Ready before the user checks that saved operation.
    const kind = 'workspace.hosted_seat_retry';
    let refused = false, committed;
    await page.route('**/api/command', async route => {
      if (command(route.request()) !== kind || committed) return route.continue();
      if (!refused) {
        refused = true;
        const { instance_id, operation_id } = route.request().postDataJSON();
        return route.fulfill({ json: { v: 1, kind, instance_id, operation_id, recorded: true,
          status: 'rejected', error: { code: 'SEAT_LIMIT', message: 'Seat limit reached.' } } });
      }
      committed = await (await route.fetch()).json();
      // A network abort can transparently replay at the connection gate.
      // A gateway error loses the receipt even for the command caller.
      await route.fulfill({ status: 502, json: { error: { message: 'Confirmation unavailable.' } } });
    });
    await retry.click();
    await card.getByText('Seat limit reached.').waitFor();
    const done = card.getByRole('button', { name: 'Done', exact: true });
    await done.waitFor();
    await retry.click();
    await card.getByText('Confirmation unavailable.').waitFor();
    assert.equal(committed.status, 'committed');
    assert.ok(await done.isHidden(), 'an unknown retry needs its original request confirmed');
    await transition('ready');
    await card.locator('.agent-card-ask-chip').waitFor();
    await retry.click();
    await card.getByText('Ready · first task in Conversation', { exact: true }).waitFor();
    assert.equal(await grid.locator(':scope > :first-child').getAttribute('data-team-actor'), 'zinnia-filter');
    const retries = requests.filter(request => request.kind === kind);
    assert.equal(retries.length, 3);
    assert.notEqual(retries[0].operation_id, retries[1].operation_id);
    assert.deepEqual(retries[1], retries[2]);
  });
});
