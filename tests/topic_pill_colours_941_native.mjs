import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, only] = process.argv.slice(2);
assert.ok(out && process.env.AIM_CHROME && process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const palette = ['green', 'blue', 'indigo', 'violet', 'rose', 'peach', 'cyan', 'olive'];

async function check(browser, phone) {
  const server = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-pill-menu',
    ...(phone ? ['--topic-pill-menu-reader'] : [])]);
  const fixture = fixtureControl(server);
  const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: 880 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const carbonDossier = await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'Check this colour sample.' });
    const linDossier = phone ? null : await fixture.control({ method: 'desktop-header-unread', actor: 'visitor-person' });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const header = page.locator('.topic-header-bar');
    const people = page.locator('.topic-header-roster');
    const carbon = people.locator('button[data-topic-agent="agent-a"]:not(.topic-header-measure *)');
    const lin = people.getByRole('button', { name: 'Lin', exact: true });
    const self = people.locator('button[data-topic-team="owner"]:not(.topic-header-measure *)');
    const menu = page.getByRole('menu', { name: 'People pill actions' });
    const group = menu.getByRole('radiogroup', { name: 'Colour' });
    const radio = name => group.getByRole('radio', { name, exact: true });
    const tap = item => phone ? item.tap() : item.click();
    const touch = phone ? await context.newCDPSession(page) : null;
    const ready = async () => {
      await page.locator('body[data-ready=true]').waitFor();
      const edge = page.locator('.topic-header-pin-edge');
      if (await edge.evaluate(node => node.getBoundingClientRect().top < 0))
        await tap(header.locator('.topic-header-compact'));
      await people.waitFor();
    };
    const open = async (pill, keyboard = false) => {
      await ready();
      if (!await pill.isVisible()) await tap(people.locator('.topic-header-more'));
      await pill.waitFor();
      if (keyboard) await pill.press('Shift+F10');
      else if (!phone) await pill.click({ button: 'right' });
      else {
        const box = await pill.boundingBox();
        const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        try { await menu.waitFor(); }
        finally { await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
      }
      await menu.waitFor();
    };
    const close = async () => {
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
    };
    const choose = async (name, id, value, act = () => tap(radio(name))) => {
      const opened = await menu.elementHandle();
      const reply = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/command') || response.request().method() !== 'POST') return false;
        const command = response.request().postDataJSON();
        return command.kind === 'color.set' && command.target.actor_id === id && command.args.color === value;
      });
      await act();
      assert.equal((await (await reply).json()).status, 'committed');
      await radio(name).and(group.locator('[aria-checked=true]')).waitFor();
      assert.equal(await group.locator('[aria-checked=true]').count(), 1);
      assert.equal(await opened.evaluate(node => node.isConnected), true, 'choosing a swatch keeps the same menu open');
      assert.equal(await menu.isVisible(), true);
    };
    const wears = async (pill, dossier, name) => {
      await pill.locator(`xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," agent-${name} ")][1]`).waitFor({ state: 'attached' });
      await page.locator(`#messages .reply-stack[data-stack="${dossier}"].agent-${name}`).waitFor({ state: 'attached' });
      await page.locator(`#messages .message-card[data-id="${dossier}"].agent-${name} .author-name`).waitFor({ state: 'attached' });
    };

    await page.goto(origin + '/?topic=t1');
    await open(carbon, !phone);
    await group.waitFor({ timeout: 2000 });
    assert.deepEqual(await group.getByRole('radio').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
      [...palette, 'Default (olive)']);
    assert.equal(await group.evaluate(node => node.parentElement.previousElementSibling.textContent.trim()), 'Whisper carbon…');
    if (phone) {
      assert.equal(await menu.getByRole('menuitem', { name: 'Remove from topic' }).count(), 0);
      await choose('blue', 'agent-a', 'blue');
      assert.equal(await group.evaluate(node => {
        const row = node.getBoundingClientRect();
        return row.left >= 0 && row.right <= innerWidth && scrollX === 0;
      }), true);
      await page.screenshot({ path: join(out, 'phone-colours.png') });
    } else {
      assert.equal(await radio('violet').getAttribute('aria-checked'), 'true');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await radio('violet').and(page.locator(':focus')).waitFor();
      await page.keyboard.press('ArrowUp');
      await menu.getByRole('menuitem', { name: 'Whisper carbon…' }).and(page.locator(':focus')).waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowRight');
      await radio('rose').and(page.locator(':focus')).waitFor();
      assert.equal(await radio('rose').getAttribute('aria-checked'), 'false', 'arrow keys move focus before selection');
      await choose('rose', 'agent-a', 'rose', () => page.keyboard.press('Enter'));
      await wears(carbon, carbonDossier, 'rose');
      await page.screenshot({ path: join(out, 'desktop-colours.png') });
      await page.reload();
      await open(carbon);
      assert.equal(await radio('rose').getAttribute('aria-checked'), 'true');
      await wears(carbon, carbonDossier, 'rose');
      await choose('Default (olive)', 'agent-a', null);
      await wears(carbon, carbonDossier, 'olive');
      await close();

      await open(lin);
      assert.ok(await lin.evaluate(node => node.closest('.topic-header-folded-pills') !== null));
      assert.equal(await radio('No color').getAttribute('aria-checked'), 'true');
      await choose('indigo', 'visitor-person', 'indigo');
      await wears(lin, linDossier, 'indigo');
      await page.screenshot({ path: join(out, 'desktop-person.png') });
      await choose('No color', 'visitor-person', null);
      const folder = page.locator(`#messages .reply-stack[data-stack="${linDossier}"]`);
      assert.equal(await folder.getAttribute('data-color'), '');
      await close();

      await open(self);
      assert.equal(await menu.getByRole('radiogroup').count(), 0);
      assert.equal(await menu.getByRole('menuitem', { name: 'Copy @name' }).isVisible(), true);
      await close();
    }
    assert.deepEqual(pageErrors, []);
    console.log('PASS', phone ? 'phone member long-press and personal swatches' : 'desktop keyboard, repaint, reload, reset, and self menu');
  } finally {
    await context.close();
    server.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}

const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
try {
  if (only !== 'phone') await check(browser, false);
  if (only !== 'desktop') await check(browser, true);
} finally {
  await browser.close();
}
