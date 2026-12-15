import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', scenario = 'all'] = process.argv.slice(2);
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, checks: [], pageErrors: [] };
let browser;

async function scrollPage(page) {
  const positions = await page.evaluate(async () => {
    const before = window.scrollY;
    const root = document.scrollingElement;
    const down = root.scrollHeight - window.innerHeight - before > 45;
    const moved = new Promise(resolve => window.addEventListener('scroll', resolve, { once: true }));
    window.scrollBy({ top: down ? 40 : -40, behavior: 'instant' });
    if (window.scrollY !== before) await moved;
    return [before, window.scrollY];
  });
  assert.equal(Math.abs(positions[1] - positions[0]), 40, JSON.stringify(positions));
}

async function holdButton(page, input, button) {
  const started = await button.elementHandle();
  const { x, y, width, height } = await started.boundingBox();
  const point = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  if (input) await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  else {
    // WebKit exposes a native tap and separate mouse press/lift through Playwright.
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
  }
  return {
    same: () => started.evaluate((target, { x, y }) => target.contains(document.elementFromPoint(x, y)), point),
    lift: () => input ? input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) : page.mouse.up(),
  };
}

try {
  const { origin, actor, instance_id, token } = await control({ method: 'ready' });
  const { wiki, project_name: original } = await control({ method: 'wiki_frame_setup' });
  const contents = () => control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents', args: { wiki_id: wiki } });
  const id = (await contents()).items.find(page => page.name === original).id;
  const route = { topic: 't1', wiki, page: id };
  const baseRoute = origin + '/?' + new URLSearchParams(route);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const setup = async touch => {
    const page = await browser.newPage({ viewport: { width: touch ? 390 : 1280, height: 760 },
      hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => report.pageErrors.push(error.message));
    await page.addInitScript(() => {
      window.copied = [];
      window.shared = [];
      Object.defineProperty(navigator.clipboard, 'writeText', { value: words => new Promise(resolve => {
        window.copied.push(words);
        window.finishCopy = resolve;
      }) });
      Object.defineProperty(navigator, 'share', { value: async data => { window.shared.push(data); } });
    });
    await page.goto(baseRoute);
    await page.locator('.wiki-page-frame .wiki-page-header').waitFor();
    await page.locator('.wiki-page-frame').evaluate(frame => { frame.style.minHeight = '170vh'; });
    return page;
  };
  const phone = await setup(true);
  const frame = phone.locator('.wiki-page-frame');
  const actions = frame.getByRole('button', { name: 'Page actions', exact: true });
  const menu = phone.getByRole('menu', { name: 'Page actions', exact: true });
  const openMenu = async () => { await actions.tap(); await menu.waitFor(); };
  const heading = name => frame.getByRole('heading', { name, exact: true });

  if (scenario !== 'refresh') {
    await openMenu();
    await scrollPage(phone);
    assert.equal(await menu.isVisible(), true, 'page scroll keeps the phone sheet');
    await phone.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await openMenu();
    await phone.touchscreen.tap(10, 100);
    await menu.waitFor({ state: 'detached' });
    const contentsToggle = frame.getByRole('button', { name: /^Contents/ });
    await contentsToggle.tap();
    await openMenu();
    const home = frame.getByRole('link', { name: 'Harbor Field Guide', exact: true });
    await home.press('Enter');
    await menu.waitFor({ state: 'detached' });
    await frame.getByRole('button', { name: 'Wiki actions', exact: true }).waitFor();
    await contentsToggle.tap();
    await frame.getByRole('link', { name: new RegExp(original) }).tap();
    await actions.waitFor();
    await phone.locator('.wiki-page-frame').evaluate(frame => { frame.style.minHeight = '170vh'; });

    const desktop = await setup(false);
    const desktopActions = desktop.getByRole('button', { name: 'Page actions', exact: true });
    const desktopMenu = desktop.getByRole('menu', { name: 'Page actions', exact: true });
    await desktopActions.click();
    await desktopMenu.waitFor();
    await scrollPage(desktop);
    await desktopMenu.waitFor({ state: 'detached' });
    await desktop.close();
    report.checks.push('phone scroll and normal dismissal; desktop scroll closes');
  }

  if (scenario !== 'scroll') {
    const commands = [];
    phone.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') commands.push(request.postDataJSON());
    });
    const headers = { Authorization: `Bearer ${token}`, Origin: origin, 'Content-Type': 'application/json' };
    const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
    const renameInBackground = async (name, step) => {
      const { page } = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_sections',
        args: { wiki_id: wiki, page_id: id } });
      const response = await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
        v: 1, instance_id, operation_id: '1194-background-rename-' + step,
        kind: 'knowledge.page_rename', target: { page_id: id }, args: { name },
        expected: { page_revision: page.page_revision, authority: { authority_id, authority_epoch } },
      }) });
      const renamed = await response.json();
      assert.equal(renamed.status, 'committed', JSON.stringify(renamed));
      assert.ok(Number.isSafeInteger(renamed.result.page_revision));
      await heading(name).waitFor();
      return renamed.result.page_revision;
    };
    const input = engine === 'chromium' ? await phone.context().newCDPSession(phone) : null;
    for (const [index, label] of ['Copy link', 'Share…', 'Rename…', 'Delete page…'].entries()) {
      await openMenu();
      const press = await holdButton(phone, input, menu.getByRole('menuitem', { name: label, exact: true }));
      const current = `Harbor survey revision ${index + 1}`;
      let revision;
      try {
        revision = await renameInBackground(current, index + 1);
        if (scenario !== 'refresh') await scrollPage(phone);
        assert.equal(await press.same(), true, `same ${label} button under the pointer after refresh`);
      } finally {
        await press.lift();
      }
      await menu.waitFor({ state: 'detached' });
      if (label === 'Copy link') {
        await phone.waitForFunction(() => window.copied.length === 1);
        await renameInBackground('Harbor survey after copy', 'copy-answer');
        await phone.evaluate(() => window.finishCopy());
        await frame.locator('.wiki-links-tools .wiki-copy-notice').filter({ hasText: /^Link copied$/ }).waitFor();
        const copied = await phone.evaluate(() => window.copied);
        assert.equal(copied.length, 1);
        assert.deepEqual(Object.fromEntries(new URL(copied[0]).searchParams), route);
      } else if (label === 'Share…') {
        const shared = await phone.evaluate(() => window.shared);
        assert.deepEqual(shared.map(item => item.title), [current]);
        assert.deepEqual(Object.fromEntries(new URL(shared[0].url).searchParams), route);
      } else if (label === 'Rename…') {
        const form = frame.getByRole('form', { name: 'Rename ' + current, exact: true });
        assert.equal(await form.getByLabel('Page name').inputValue(), current);
        await form.getByLabel('Page name').fill('Harbor survey saved');
        await form.getByRole('button', { name: 'Save', exact: true }).tap();
        await heading('Harbor survey saved').waitFor();
        const sent = commands.filter(command => command.kind === 'knowledge.page_rename');
        assert.equal(sent.length, 1);
        assert.equal(sent[0].target.page_id, id);
        assert.equal(sent[0].expected.page_revision, revision);
      } else {
        const form = frame.getByRole('form', { name: 'Delete ' + current, exact: true });
        await form.waitFor();
        assert.equal(commands.filter(command => command.kind === 'knowledge.page_retire').length, 0);
        assert.ok((await contents()).items.some(page => page.id === id));
        await form.getByRole('button', { name: 'Delete page', exact: true }).tap();
        await phone.getByText(current + ' deleted. Its facts stay in Knowledge.', { exact: true }).waitFor();
        const sent = commands.filter(command => command.kind === 'knowledge.page_retire');
        assert.equal(sent.length, 1);
        assert.equal(sent[0].target.page_id, id);
        assert.equal(sent[0].expected.page_revision, revision);
      }
      report.checks.push(label);
    }
  }
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
