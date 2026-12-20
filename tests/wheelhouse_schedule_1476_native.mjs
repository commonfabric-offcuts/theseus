// Run from the checkout under test with OUTPUT, chromium|webkit and optionally "control".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse.css', 'wheelhouse-heartbeat.mjs']);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, agent, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = async (enabled, order_revision) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'dossier_order.set', target: {}, args: { enabled },
      expected: { order_revision, authority: { authority_id, authority_epoch } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.revision;
  };
  const revision = await order(true, 0);
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  async function run(width, look, feed = false) {
    const phone = width === 390, topic_id = [feed ? 'feed' : 'caught', width, look].join('-');
    const [seed] = await control({ method: 'navigation_topics',
      topics: [{ id: topic_id, title: 'Trail maintenance', participants: [agent] }] });
    assert.equal(seed.status, 'committed');
    const pulse = await control({ method: 'agent_pulse', topic_id, revision: 0, sender: agent,
      operation_id: crypto.randomUUID(), args: { headline: 'The west trail is open and repairs are underway on the east bridge.' } });
    assert.equal(pulse.status, 'committed');
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const faults = [], writes = [];
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/command') return;
      const { kind, args } = request.postDataJSON();
      if (kind === 'topic.pulse_cadence') writes.push(args.cadence);
    });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const url = origin + '/?topic=' + topic_id;
    const card = page.locator((feed ? '#feed-wheelhouse' : '#messages') + ' .wh-topic');
    const line = card.locator('.wh-byline');
    const chip = line.locator('.wh-heartbeat');
    const menu = line.getByRole('menu', { name: 'Keep this summary current', exact: true });
    const press = button => phone ? button.tap() : button.click();
    const shot = state => page.screenshot({ path: join(out, topic_id + '-' + state + '.png'), animations: 'disabled' });
    async function checkLine(label) {
      await line.getByRole('button', { name: 'Summary updates · ' + label, exact: true }).waitFor();
      assert.equal(await chip.innerText(), label);
      assert.equal(await chip.locator('svg').isVisible(), false);
      const box = await line.evaluate(el => {
        const rect = selector => el.closest('.wh-topic').querySelector(selector).getBoundingClientRect();
        const button = rect('.wh-heartbeat'), refresh = rect('.wh-update');
        return { width: button.width, height: button.height, gap: rect('.wh-summary > svg').top - el.getBoundingClientRect().bottom,
          follows: button.left >= refresh.right || button.top >= refresh.bottom,
          overflow: el.scrollWidth - el.clientWidth };
      });
      assert.ok(box.follows && box.overflow <= 1, JSON.stringify(box));
      if (phone) assert.ok(box.width >= 44 && box.height >= 44 && box.gap >= 0, JSON.stringify(box));
      return box;
    }
    try {
      await page.goto(url);
      await verifyPencilBuild(page, build);
      await line.getByRole('button', { name: 'Update now', exact: true }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await shot('rest');
      if (mode === 'control') {
        assert.equal(await chip.count(), 0);
        results.push({ topic_id, missing: true });
        return;
      }
      const rest = await checkLine('By hand');
      await press(chip);
      await menu.waitFor();
      assert.deepEqual(await menu.locator('small').allTextContents().then(words => words.slice(0, 3)), [
        'Only when someone presses Update now', 'Rewrites once something new has happened, at most hourly',
        'A fresh one at 7 AM, if anything moved']);
      const margins = await menu.evaluate(el => {
        const rect = el.getBoundingClientRect(), outer = el.closest('.wh-topic').getBoundingClientRect();
        const button = el.parentNode.querySelector('.wh-heartbeat').getBoundingClientRect();
        return [rect.left - outer.left, outer.right - rect.right, outer.bottom - rect.bottom,
          rect.top - button.bottom, el.clientWidth - el.scrollWidth, innerWidth - rect.right];
      });
      await shot('menu');
      assert.ok(margins.every(value => value >= -1), JSON.stringify(margins));
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      assert.ok(await chip.evaluate(el => document.activeElement === el));
      for (const [choice, label] of [['Every morning', 'Every morning'], ['By hand', 'By hand'],
        ['After activity', 'After activity · hourly']]) {
        await press(chip);
        await press(menu.getByRole('menuitemradio').filter({ hasText: choice }));
        await checkLine(label);
      }
      await shot('after-activity');
      assert.deepEqual(writes, ['morning', 'hand', 'after_activity']);
      assert.equal((await api.view('topic_pulse', { topic_id })).heartbeat.cadence, 'after_activity');
      // The fixture viewer owns the outcome. Vary only the permission in the returned topic view.
      await page.route('**/api/view*', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name !== 'topic_pulse' || args.topic_id !== topic_id) return route.continue();
        const response = await route.fetch(), body = await response.json();
        body.heartbeat.can_change = false;
        await route.fulfill({ response, json: body });
      });
      await page.goto(url);
      await line.locator('.wh-cadence-label').waitFor();
      assert.equal(await line.locator('.wh-cadence-label').innerText(), 'After activity · hourly');
      assert.equal(await chip.count(), 0);
      await shot('reader');
      assert.deepEqual(faults, []);
      results.push({ topic_id, rest, margins, writes });
      console.log(topic_id, JSON.stringify({ rest, margins, writes }));
    } catch (error) {
      await shot('error');
      console.error(topic_id, faults, await card.allTextContents());
      throw error;
    } finally { await page.close(); }
  }
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) await run(width, look);
  await order(false, revision);
  await run(390, 'paper', true);
  await run(1280, 'black', true);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  assert.equal((await exit).code, 0, errors());
}
