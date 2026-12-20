// Run against either checkout from its root. Use the same harness on both.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { head, engine, version: browser.version(), frames: [], failures: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const topic = 'harbour-walk';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbour walk' }] });
  const post = async (key, sender, body, extra = {}) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'walk-' + key, topic_id: topic,
      sender, join: sender === agent, read: true, whole_topic: !extra.reply_to, body, ...extra });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const neighbour = await post('neighbour', 'fixture-other-person', 'I can bring the binoculars.', { join: true });
  const own = await post('own', actor, 'I’ll bring the tide tables and a spare copy of the trail map.');
  const question = 'May I reserve the picnic tables for Saturday?';
  const other = await post('other', agent, 'The tide will be out until noon. The lower path should be clear.',
    { post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'The forecast for our walk.' } });
  const ask = await post('ask', agent, question, { post_args: {
    addressees: [actor], intent: 'ask', go_ahead: true, divergence_reason: 'A separate reservation.',
    ask_wait: { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text: question, options: [], default: null, reason: 'The organizer approves the reservation.' },
    ] },
  } });
  const opening = await post('head', actor, 'Let’s meet by the lighthouse. The path to the west gate is open again.');
  const reply = await post('reply', agent, 'The west gate opens at nine. I’ll add the meeting point to the map.',
    { reply_to: opening, reply_without_quote: 'Answering the whole plan.' });
  const ids = { own, other, ask, reply, head: opening };
  for (const [width, look] of [[1280, 'black'], [1280, 'paper'], [390, 'black']]) {
    const phone = width === 390, label = [engine, width, look].join('-');
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => report.errors.push([label, e.message]));
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const check = (condition, detail) => { if (!condition) report.failures.push(label + ' ' + detail); };
    const card = name => page.locator('#messages .message-card[data-id="' + ids[name] + '"]:visible');
    const bar = page.locator('.message-bar:visible'), pin = bar.locator('[data-act=pin]');
    const light = async name => {
      const target = card(name);
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (!await target.locator(':scope > .message-preview').isVisible()) await press(target.locator(':scope > .message-folded'));
      if (phone) await target.tap({ position: { x: 5, y: 26 } });
      else await target.locator(':scope > .message-preview').hover();
      await target.and(page.locator('.lit')).waitFor();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    };
    const press = target => phone ? target.tap() : target.click();
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      if (phone) await page.evaluate(() => {
        window.presses = [];
        document.addEventListener('pointerdown', e => window.presses.push([e.clientX, e.clientY, e.target.outerHTML.slice(0, 140)]), true);
      });
      await page.locator('#messages .message-card[data-id="' + neighbour + '"] .message-card-reply [data-glyph=reply]')
        .waitFor({ state: 'attached' });
      const toggle = page.locator('#messages .reply-stack[data-stack="' + opening + '"] > .stack-toggle');
      if (!phone && await toggle.isVisible() && await toggle.getAttribute('data-state') !== 'open') await press(toggle);
      for (const name of phone ? ['other'] : Object.keys(ids)) {
        await light(name);
        const buttons = await bar.locator('button:visible').evaluateAll(nodes =>
          nodes.map(b => ({ name: b.dataset.act, label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'),
            width: b.offsetWidth, height: b.offsetHeight })));
        const key = label + '-' + name;
        if (name === 'reply') {
          await card(name).locator('[data-reply-pill] [data-glyph=reply]').waitFor({ state: 'attached' });
          await card(name).locator('[data-react=thumb]').first().waitFor({ state: 'attached' });
        }
        report.frames.push({ key, buttons, card: await card(name).boundingBox(), bar: await bar.isVisible() ? await bar.boundingBox() : null });
        await page.screenshot({ path: out + '/' + key + '.png' });
        const expected = { own: ['pin', 'more'], other: ['update', 'pin', 'more'], ask: ['yes', 'no', 'update', 'pin', 'more'],
          reply: ['update', 'pin', 'more'], head: ['pin', 'more', 'keep'] };
        check(buttons.map(b => b.name).join() === expected[name].join(), name + ' controls');
        if (phone) check(buttons.every(b => b.width >= 44 && b.height >= 44), 'finger targets');
      }
      if (!await pin.isVisible()) continue;
      if (phone) {
        await press(pin);
        await page.locator('[data-menu-key=pin-dossier]').waitFor();
        await page.screenshot({ path: out + '/' + label + '-choices.png' });
        continue;
      }
      const choice = kind => page.locator('.message-menu-list [data-menu-key="pin-' + kind + '"]');
      const wantPin = async on => {
        await bar.locator('[data-act=pin][aria-pressed="' + on + '"]').waitFor();
        assert.equal(await pin.getAttribute('aria-label'), on ? 'Unpin' : 'Pin to top');
      };
      for (const kind of ['dossier', 'cover']) {
        await light('head');
        await wantPin(false);
        await pin.click();
        assert.equal(await pin.getAttribute('aria-expanded'), 'true');
        assert.equal(await choice('dossier').textContent(), 'Whole dossier');
        assert.equal(await choice('cover').textContent(), 'Cover card');
        await page.screenshot({ path: out + '/' + label + '-' + kind + '-choices.png' });
        await choice(kind).click();
        await wantPin(true);
        await pin.click();
        assert.equal(await choice(kind).textContent(), kind === 'cover' ? 'Unpin cover card' : 'Unpin whole dossier');
        await choice(kind).click();
        await wantPin(false);
      }
      for (let i = 0; i < 2; ++i) {
        await light('reply');
        await pin.click();
        await wantPin(true);
        await page.screenshot({ path: out + '/' + label + '-pinned.png' });
        await pin.click();
        await wantPin(false);
      }
      for (const name of ['own', 'other', 'reply']) {
        await light(name);
        await bar.locator('[data-act=more]').click();
        await page.locator('.message-menu-list [data-menu-key=keep-dossier]').waitFor();
        if (name === 'own') await page.locator('.message-menu-list [data-menu-key=rename]').waitFor();
        await page.keyboard.press('Escape');
        await bar.locator('[data-act=more]:focus').waitFor();
      }
      await light('own');
      await page.keyboard.press('Alt+KeyT');
      await page.getByRole('dialog', { name: 'Tags', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await light('reply');
      await page.keyboard.press('r');
      await page.waitForFunction(() => document.activeElement?.matches('textarea,[contenteditable=true]'));
      check(await page.evaluate(id => document.activeElement.closest('.message-card')?.dataset.id === id, reply), 'R targets reply');
    } catch (error) {
      report.failures.push(label + ' ' + error.stack);
      await page.screenshot({ path: out + '/' + label + '-failure.png' });
      console.error(label, error.message, await page.evaluate(() => window.presses), await page.locator('#messages .reply-stack').evaluateAll(nodes =>
        nodes.map(node => [node.dataset.stack, node.dataset.single, node.dataset.level, node.dataset.unframed,
          [...node.querySelectorAll('.message-card')].map(c => [c.dataset.id, c.clientHeight, c.dataset.folded, c.className])])));
    } finally { await page.close(); }
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) report.errors.push(errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
assert.deepEqual(report.errors, []);
assert.deepEqual(report.failures, []);
