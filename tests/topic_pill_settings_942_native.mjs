import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
assert.ok(out && process.env.AIM_CHROME && process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);

async function check(browser, operator) {
  const server = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py',
    '--topic-pill-menu', '--topic-pill-settings', ...(operator ? [] : ['--topic-pill-menu-reader'])]);
  const fixture = fixtureControl(server);
  const context = await browser.newContext({ viewport: { width: 1280, height: 650 }, reducedMotion: 'reduce' });
  try {
    const { origin } = await fixture.control({ method: 'ready' });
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
    const menu = page.getByRole('menu', { name: 'People pill actions' });
    const row = name => menu.getByRole('menuitem', { name, exact: true });
    const order = () => menu.getByRole('menuitem').allTextContents();
    const open = async id => {
      const edge = page.locator('.topic-header-pin-edge');
      if (await edge.evaluate(node => node.getBoundingClientRect().top < 0))
        await header.locator('.topic-header-compact').click();
      const pill = roster.locator(`button[data-topic-team="${id}"]:not(.topic-header-measure *)`);
      if (!await pill.isVisible()) await roster.locator('.topic-header-more').click();
      await pill.click({ button: 'right' });
      await menu.waitFor();
    };

    const bootstrap = page.waitForResponse(origin + '/api/bootstrap');
    await page.goto(origin + '/?topic=t1');
    const identity = await (await bootstrap).json();
    assert.equal(identity.actor, operator ? 'owner' : 'visitor-person');
    assert.equal(identity.people_admin === true, operator);
    await page.locator('body[data-ready=true]').waitFor();
    await open('agent-a');
    assert.equal(await row('People settings').count(), 0);
    assert.equal(await row('Agent settings').count(), Number(operator));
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
      await page.screenshot({ path: join(out, 'agent-setup.png') });
      await day.getByRole('button', { name: 'Done', exact: true }).click();
      await day.locator('.agent-setup-tag').waitFor({ state: 'detached' });
      await open('agent-a');
      await row('Agent settings').click();
      await day.locator('.agent-setup-advanced > summary').waitFor();
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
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
      assert.ok(await name.evaluate(element => {
        const box = element.getBoundingClientRect();
        return scrollY > 0 && box.top >= 0 && box.bottom <= innerHeight;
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
} finally {
  await browser.close();
}
