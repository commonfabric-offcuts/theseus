import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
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
      } else errors.push(line);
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
    const create = async (name, { delayReceipt = false } = {}) => {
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
    assert.equal(requests.filter(r => r.kind === 'workspace.hosted_seat_add').length, 1);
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
      if (states.length === 1) { pending.resolve(); await release.promise; }
      await route.fulfill({ response });
    });
    const { card, transition, agent } = await create('Zinnia');
    await pending.promise;
    const position = () => card.evaluate(node => [node === node.parentElement.firstElementChild,
      node.classList.contains('agent-violet'), node.offsetLeft, node.offsetTop]);
    try {
      await card.locator('.agent-card-gear').waitFor();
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
      await card.locator('.agent-creation-arrived').waitFor({ timeout: 4000 }).catch(() => {});
      console.log({ duplicates, before, states, after: await position() });
      assert.equal(duplicates, 1);
      assert.deepEqual(before.slice(0, 2), [true, true]);
      assert.equal(states.at(-1), 'ready');
      await card.getByText('Ready · first task in Conversation', { exact: true }).waitFor();
      await page.mouse.move(2, 2);
      await page.waitForTimeout(2000); // Beyond the old 1.8 second dismissal.
      assert.deepEqual(await position(), before);
      await capture('ready');
      await card.locator('.agent-card-gear').click();
      await card.locator('.team-inline-setup .agent-setup-topics-button').waitFor();
      await reload();
      await card.waitFor();
      assert.equal((await position())[0], false);
      assert.equal(await grid.locator('[data-agent-draft], [data-creation-arrival]').count(), 0);
    } finally {
      release.resolve();
    }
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
    assert.equal(await card.evaluate(el => el === el.parentElement.firstElementChild && el.scrollWidth <= el.clientWidth), true);
    await capture('phone-ready');
  }, true);
});
