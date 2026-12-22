// Run in either checkout with OUT chromium|webkit [--before] [WIDTH-LOOK].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), only = flags.find(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css', 'pin-panel.mjs', 'notebook-page.mjs', 'wiki-header-actions.mjs']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const committed = answer => {
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
};

async function check(width, look) {
  const phone = width === 390;
  const key = [engine, width, look].join('-');
  const row = { key, before, version: browser.version(), writes: [], errors: [] };
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--wiki-research-home-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light',
    reducedMotion: look === 'paper' ? 'reduce' : 'no-preference' });
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  const onError = error => row.errors.push(error.message);
  const press = target => phone ? target.tap() : target.click();
  const capture = async name => {
    const strip = page.locator('#topic-pins');
    if (name !== 'failed') {
      await strip.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await strip.screenshot({ path: join(out, key + '-' + name + '-pins.png'), animations: 'disabled' });
    }
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  try {
    const { origin, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const command = async (kind, target, args, operation_id = crypto.randomUUID(), expected = {}) =>
      committed(await api.command({ v: 1, instance_id, operation_id, kind, target, args,
        expected: { authority: { authority_id, authority_epoch }, ...expected } }));
    const visit = async path => {
      // Close the previous app before starting the next capture. WebKit
      // reports its cancelled in-flight views on document unload.
      page.off('pageerror', onError);
      await page.goto('about:blank');
      page.on('pageerror', onError);
      await page.goto(origin + '/?' + path);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const topic = { topic_id: 't1' };
    const person = (await command('knowledge.page_create', topic, { kind: 'person', name: 'Avery Chen' })).page_id;
    const pin = async (page_id, pinned) =>
      assert.ok((await command('topic_pin.set', { ...topic, page_id }, { kind: 'wiki_page', pinned })).changed);
    const order = async () => (await api.view('topic_pins', topic)).pins.map(item => item.id);
    await pin(person, true);
    const { home } = await control({ method: 'wiki_research_home_setup' });
    row.afterRun = await order();
    assert.deepEqual(row.afterRun, before ? [person] : [home, person]);
    const tiles = page.locator('#topic-pins .topic-pin[data-kind=wiki_page]');
    const captions = tiles.locator('.topic-pin-kind');
    const open = async count => {
      await visit('topic=t1');
      await captions.nth(count - 1).waitFor();
      assert.equal(await tiles.count(), count);
    };
    await open(row.afterRun.length);
    row.served = await verifyPencilBuild(page, build);
    await capture('after-run');
    if (before) {
      // Give the control the same two rows, in the same order, for a caption comparison.
      await pin(person, false);
      await pin(home, true);
      await pin(person, true);
      await open(2);
    }
    row.widths = await captions.evaluateAll(list => list.map(el => [el.clientWidth, el.scrollWidth]));
    row.captions = await captions.allInnerTexts();
    assert.deepEqual(row.captions, before ? ['home', 'person'] : ['Wiki', 'Wiki · Person']);
    row.titles = await tiles.locator('.topic-pin-title').allInnerTexts();
    assert.deepEqual(row.titles, ['Home', 'Avery Chen']);
    for (const [index, title] of row.titles.entries()) {
      const tile = tiles.nth(index);
      await tile.getByRole('button', { name: title + ', ' + row.captions[index], exact: true }).waitFor();
      await tile.locator('.topic-pin-icon > .glyph').waitFor();
      const [visible, content] = row.widths[index];
      assert.ok(content <= visible + 1, row.captions[index] + ' was clipped');
    }
    await capture('strip');
    const first = tiles.first();
    await press(first.locator('.topic-pin-title'));
    const panel = first.locator('.topic-pin-panel');
    await panel.getByText('Open page ›').waitFor();
    await capture('preview');
    // On wider panels the expanded actions can expose Unpin directly.
    let unpin = panel.locator('[data-pin-action=unpin]');
    row.directUnpin = await unpin.isVisible();
    if (!row.directUnpin) {
      await press(panel.locator('.topic-pin-menu'));
      unpin = page.getByRole('menuitem', { name: 'Unpin', exact: true });
    }
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON()?.kind === 'topic_pin.set'),
      press(unpin),
    ]);
    const request = response.request().postDataJSON();
    assert.ok(committed(await response.json()).changed);
    assert.deepEqual(request.target, { ...topic, page_id: home });
    assert.deepEqual(request.args, { kind: 'wiki_page', pinned: false });
    row.writes.push(request.target);
    assert.deepEqual(await order(), [person]);
    await open(1);
    assert.deepEqual(await captions.allInnerTexts(), [row.captions[1]]);
    await capture('reopened');
    assert.deepEqual(row.errors, []);
    console.log(key, 'passed');
  } catch (error) {
    console.error(key, row.errors, await page.locator('body').innerText().then(text => text.slice(0, 650)));
    await capture('failed').catch(() => {});
    throw error;
  } finally {
    await writeFile(join(out, key + '.json'), JSON.stringify(row, null, 2));
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) {
    if (!only || only === width + '-' + look) await check(width, look);
  }
} finally { await browser.close(); }
