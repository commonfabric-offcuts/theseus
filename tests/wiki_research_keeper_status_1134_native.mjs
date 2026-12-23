import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--other-person', '--wiki-keeper-fixture']);
const { control, errors, exit } = fixtureControl(fixture);
let browser;

const now = Date.now();
const day = 24 * 60 * 60 * 1000;
const receipt = { keeper_id: 'fixture-keeper-b', told_ms: now - 1000, read: false };

async function contrast(locator) {
  return locator.evaluate(node => {
    function luminance(color) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const value = ctx.getImageData(0, 0, 1, 1).data[i] / 255;
        return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      }, 0);
    }
    const color = luminance(getComputedStyle(node).color);
    const background = luminance(getComputedStyle(node).getPropertyValue('--knowledge-paper').trim());
    return (Math.max(color, background) + 0.05) / (Math.min(color, background) + 0.05);
  });
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const { learns } = await control({ method: 'wiki_keeper_setup' });
  const view = () => control({ method: 'agent_view', actor, name: 'knowledge_wiki', args: { wiki_id: learns } });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) {
    for (const look of ['black', 'paper']) {
      const touch = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch,
        colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce', locale: 'en-US' });
      const press = node => touch ? node.tap() : node.click();
      await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
      let header = null, readOnly = false, homeReads = 0, holdHome = null;
      const commands = [];
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request.name === 'knowledge_research' && !request.args.section) {
          homeReads += 1;
          if (holdHome) await holdHome;
        }
        if ((request.name !== 'knowledge_research' || !header || request.args.section) &&
            (request.name !== 'knowledge_wiki_contents' || !readOnly)) return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (request.name === 'knowledge_research') Object.assign(body.header, header);
        else body.can_manage = false;
        return route.fulfill({ response, json: body });
      });
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/command') commands.push(request.postDataJSON());
      });

      async function openHome() {
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.getByRole('tab', { name: /^Knowledge/ }));
        await press(page.getByRole('button', { name: 'Coastal research Learns', exact: true }));
        await page.locator('.research-home-meta').waitFor();
      }
      const meta = page.locator('.research-home-meta');
      let releaseHome;
      if (width === 390 && look === 'black') holdHome = new Promise(resolve => { releaseHome = resolve; });
      await openHome();
      if (width === 390 && look === 'black') {
        try {
          await meta.getByRole('button', { name: 'Researched by Robin' }).waitFor();
          assert.equal(await meta.locator('.research-home-keeper-state').textContent(), '');
        } finally {
          holdHome = null;
          releaseHome();
        }
        await meta.getByText('Robin hasn’t been told yet', { exact: true }).waitFor();
        assert.equal(homeReads, 1);
        await press(meta.getByRole('button', { name: 'Tell Robin', exact: true }));
        await meta.getByText(/^is looking into this\s· started /).waitFor();
        const told = (await view()).wiki.keeper_tell;
        assert.equal(told.keeper_id, 'fixture-keeper-b');
        assert.equal(commands.filter(command => command.kind === 'wiki.tell_keeper').length, 1);
      }

      const policy = await view();
      const current = policy.wiki.approve_first ? 'Asks before recording' : 'Records by itself';
      await press(meta.getByRole('button', { name: new RegExp(current) }));
      const picker = page.getByRole('menu', { name: 'Wiki recording policy', exact: true });
      await picker.waitFor();
      async function checkPicker(approveFirst) {
        for (const [name, checked, unselectedGlyph] of [
          [/^Ask before recording/, approveFirst, 'waits'],
          [/^Record by itself/, !approveFirst, 'pencil'],
        ]) {
          const choice = picker.getByRole('menuitemcheckbox', { name });
          assert.ok(await choice.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
          assert.equal(await choice.getAttribute('aria-checked'), String(checked));
          assert.equal(await choice.locator('[data-glyph]').getAttribute('data-glyph'),
            checked ? 'seat-done' : unselectedGlyph);
        }
      }
      await checkPicker(policy.wiki.approve_first);
      await page.screenshot({ path: join(output, engine + '-' + width + '-' + look + '-policy.png') });
      const select = policy.wiki.approve_first
        ? 'Record by itself Facts go straight on the page'
        : 'Ask before recording Facts wait in Proposed until you record them';
      await press(page.getByRole('menuitemcheckbox', { name: select, exact: true }));
      await meta.getByRole('button', { name: new RegExp(policy.wiki.approve_first
        ? 'Records by itself' : 'Asks before recording') }).waitFor();
      assert.equal((await view()).wiki.approve_first, !policy.wiki.approve_first);
      await press(meta.getByRole('button', { name: new RegExp(policy.wiki.approve_first
        ? 'Records by itself' : 'Asks before recording') }));
      await checkPicker(!policy.wiki.approve_first);
      const original = policy.wiki.approve_first ? /^Ask before recording/ : /^Record by itself/;
      await press(picker.getByRole('menuitemcheckbox', { name: original }));
      await meta.getByRole('button', { name: new RegExp(current) }).waitFor();
      assert.equal((await view()).wiki.approve_first, policy.wiki.approve_first);

      // The scheduler ships separately. These fixtures supply its agreed Home fields.
      for (const [fields, status, action] of [
        [{ keeper_tell: null }, 'Robin hasn’t been told yet', 'Tell Robin'],
        [{ keeper_tell: receipt }, /^is looking into this\s· started /, null],
        [{ keeper_tell: { ...receipt, read: true } }, /^is looking into this\s· started /, null],
        [{ keeper_tell: null, cadence: 'on_request' }, 'Looks when you ask', 'Ask Robin'],
        [{ keeper_tell: null, cadence: 'weekly', next_due_ms: now - 2 * day }, /^Was due /, 'Ask Robin'],
        [{ keeper_tell: null, cadence: 'paused' }, 'Paused', null],
        [{ keeper_tell: null, cadence: 'paused', paused_ms: now }, /^Paused since /, 'Start again'],
        [{ keeper_tell: null, cadence: 'weekly', last_run_ms: now - day, next_due_ms: now + day }, /^Updated /, null],
      ]) {
        header = { last_run_ms: null, next_due_ms: null, ...fields };
        await openHome();
        const state = meta.locator('.research-home-keeper-state');
        await state.filter({ hasText: status }).waitFor();
        if (action) await meta.getByRole('button', { name: action, exact: true }).waitFor();
        if (fields.last_run_ms) await meta.locator('.research-home-next-run').filter({ hasText: /^Next / }).waitFor();
        if (String(status).includes('Was due')) {
          assert.ok(await contrast(state) >= 4.5);
          await page.screenshot({ path: join(output, engine + '-' + width + '-' + look + '-overdue.png') });
        }
      }
      readOnly = true;
      await openHome();
      await meta.locator('.research-home-recording-policy').waitFor();
      assert.equal(await meta.getByRole('button', { name: /Asks before recording|Records by itself/ }).count(), 0);
      await page.screenshot({ path: join(output, engine + '-' + width + '-' + look + '.png') });
      await page.close();
      console.log(engine, width, look, 'passed');
    }
  }
} catch (error) {
  error.message += '\n' + errors();
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
