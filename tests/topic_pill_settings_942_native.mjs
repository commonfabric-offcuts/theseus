import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
assert.ok(out && process.env.AIM_CHROME && process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);

async function check(browser, operator, handoff = false) {
  const server = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py',
    '--topic-pill-menu', '--topic-pill-settings', ...(operator ? [] : ['--topic-pill-menu-reader']),
    ...(handoff ? ['--topic-pill-settings-handoff'] : [])]);
  const fixture = fixtureControl(server);
  const context = await browser.newContext({ viewport: { width: 1280, height: 650 }, reducedMotion: 'reduce' });
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const seat = operator ? await fixture.control({ method: 'topic-pill-settings-seat' }) : null;
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const peoplePages = [];
    await page.route('**/api/view', async route => {
      const envelope = route.request().postDataJSON();
      if (envelope.name !== 'people_admin') return route.continue();
      peoplePages.push(envelope.args.cursor ?? null);
      // Use the real directory continuation even with the fixture's small roster.
      return route.continue({ postData: JSON.stringify({ ...envelope, args: { ...envelope.args, limit: 1 } }) });
    });
    const header = page.locator('.topic-header-bar');
    const roster = page.locator('.topic-header-roster');
    const more = roster.locator('.topic-header-more');
    const popup = page.locator('.topic-header-people-popover');
    const menu = page.getByRole('menu', { name: 'People pill actions' });
    const row = name => menu.getByRole('menuitem', { name, exact: true });
    const order = () => menu.getByRole('menuitem').allTextContents();
    const open = async (id, withMore = false) => {
      const edge = page.locator('.topic-header-pin-edge');
      if (await edge.evaluate(node => node.getBoundingClientRect().top < 0))
        await header.locator('.topic-header-compact').click();
      const pill = roster.locator(`button[data-topic-team="${id}"]:not(.topic-header-measure *)`);
      if ((withMore || !await pill.isVisible()) && !await popup.isVisible()) await more.click();
      if (withMore) await popup.waitFor();
      await pill.click({ button: 'right' });
      await menu.waitFor();
    };

    const bootstrap = page.waitForResponse(origin + '/api/bootstrap');
    await page.goto(origin + '/?topic=t1');
    const identity = await (await bootstrap).json();
    assert.equal(identity.actor, operator ? 'owner' : 'visitor-person');
    assert.equal(identity.people_admin === true, operator);
    await page.locator('body[data-ready=true]').waitFor();
    await open('agent-a', operator);
    assert.equal(await row('People settings').count(), 0);
    assert.equal(await row('Agent settings').count(), Number(operator || handoff));
    if (handoff) {
      const setupRead = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/view')) return false;
        const request = response.request().postDataJSON();
        return request?.name === 'workspace_team_agent_setup' && request.args.limit === 12;
      });
      await row('Agent settings').click();
      const day = page.locator('.team-agent-day[data-agent-view="agent-a"]');
      await day.locator('.agent-setup-tag').waitFor();
      const setup = await (await setupRead).json();
      assert.equal(setup.actor_id, 'agent-a');
      assert.equal(setup.can_edit_roles, false);
      assert.equal(setup.can_edit_setup, true);
      assert.equal(setup.items.find(item => item.workspace_id === 'w1').may_edit, true);
      const outcome = day.getByRole('button', { name: /Release work/ });
      await outcome.waitFor();
      assert.equal(await outcome.isEnabled(), true);
      assert.deepEqual(errors, []);
      await page.screenshot({ path: join(out, 'agent-setup-handoff.png') });
      console.log('PASS outcome owner handoff enables Outcomes in Agent settings while roles stay read-only');
      return;
    }
    if (operator) {
      const actions = await order();
      const show = actions.indexOf('Show in Agents');
      assert.deepEqual(actions.slice(show, show + 3), ['Show in Agents', 'Agent settings', 'Copy @name']);
      await page.screenshot({ path: join(out, 'agent-menu.png') });
      const setupRead = page.waitForResponse(response => response.url().endsWith('/api/view') &&
        response.request().postDataJSON()?.name === 'workspace_team_agent_setup');
      await row('Agent settings').click();
      const day = page.locator('.team-agent-day[data-agent-view="agent-a"]');
      await day.locator('.agent-setup-tag').getByText('Setup', { exact: true }).waitFor();
      const setup = await (await setupRead).json();
      assert.equal(setup.actor_id, 'agent-a');
      assert.equal(setup.can_edit_roles, true);
      await day.locator('.agent-setup-advanced > summary').waitFor();
      await popup.waitFor({ state: 'hidden' });
      await menu.waitFor({ state: 'detached' });
      await page.waitForFunction(() => {
        const element = document.querySelector('.team-agent-day[data-agent-view="agent-a"] .agent-setup-header');
        const box = element.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      });
      await page.screenshot({ path: join(out, 'agent-setup.png') });
      await day.getByRole('button', { name: 'Done', exact: true }).click();
      await day.locator('.agent-setup-tag').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#topic-team-link').getAttribute('aria-selected'), 'true');
      await page.setViewportSize({ width: 1640, height: 900 });
      await open('agent-a');
      await row('Agent settings').click();
      await day.locator('.agent-setup-advanced > summary').waitFor();
      await page.screenshot({ path: join(out, 'agent-setup-wide.png') });
      await page.setViewportSize({ width: 1280, height: 650 });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await open(seat.agent_id);
      const rosterRead = page.waitForResponse(async response => response.url().endsWith('/api/view') &&
        response.request().postDataJSON()?.name === 'workspace_members' &&
        (await response.json()).items?.some(member => member.actor_id === seat.agent_id && member.can_edit_setup === false));
      const priorPill = await roster.locator(`button[data-topic-team="${seat.agent_id}"]:not(.topic-header-measure *)`).elementHandle();
      await fixture.control({ method: 'topic-pill-settings-end', seat: seat.id, version: seat.version });
      await rosterRead;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await priorPill.evaluate(pill => pill.isConnected), true);
      await row('Agent settings').click();
      await menu.waitFor({ state: 'detached' });
      await page.locator('#app-status', { hasText: 'Agent settings are no longer available.' }).waitFor({ state: 'attached' });
      assert.equal(await page.locator('#topic-team-link').getAttribute('aria-selected'), 'false');
    } else {
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
    }

    await open('visitor-person');
    assert.equal(await row('Agent settings').count(), 0);
    assert.equal(await row('People settings').count(), Number(operator));
    if (operator) {
      const actions = await order();
      const settings = actions.indexOf('People settings');
      assert.deepEqual(actions.slice(settings, settings + 2), ['People settings', 'Copy @name']);
      await page.screenshot({ path: join(out, 'person-menu.png') });
      await row('People settings').click();
      await page.waitForURL('**/?people&person=visitor-person');
      const name = page.locator('.people-card[data-person="visitor-person"] .team-card-name');
      await name.and(page.locator(':focus')).waitFor();
      assert.equal(await name.innerText(), 'Lin');
      assert.deepEqual(peoplePages, [null, 'directory-alba', 'directory-beth', 'owner']);
      assert.ok(await name.locator('xpath=ancestor::article').evaluate(element => {
        const box = element.getBoundingClientRect();
        const pane = element.closest('.settings-scroll'), bounds = pane.getBoundingClientRect();
        return pane.scrollTop > 0 && box.top >= bounds.top && box.bottom <= bounds.bottom + 1;
      }));
      await page.screenshot({ path: join(out, 'people-settings.png') });
      await page.reload();
      await name.and(page.locator(':focus')).waitFor();
      await page.goto(origin + '/?people');
      await name.waitFor();
      assert.notEqual(await name.evaluate(element => element === document.activeElement), true);
    } else {
      await page.screenshot({ path: join(out, 'non-operator-menu.png') });
      await page.goto(origin + '/?people&person=owner');
      await page.getByRole('heading', { name: 'Health', exact: true }).waitFor();
      assert.deepEqual(peoplePages, []);
    }
    assert.deepEqual(errors, []);
    console.log('PASS', operator ? 'operator and Setup editor destinations, including paged People focus' :
      'non-operator and non-editor menus and direct People route');
  } finally {
    await context.close();
    server.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}

const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
try {
  await check(browser, true);
  await check(browser, false);
  await check(browser, false, true);
} finally {
  await browser.close();
}
