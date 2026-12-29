// Run from the checkout under test with AIM_CHROME and AIM_PLAYWRIGHT_CORE.
// Pass an output directory and chromium or webkit. Use --control on the base.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const base = process.argv.includes('--control');
const build = pencilBuild(['message-menu.mjs', 'stack-look.css']);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--other-person']);
const { control, exit, errors } = fixtureControl(child);
const cases = [];
let browser;

async function seed({ agent, actor }, topic) {
  const peer = 'fixture-other-person';
  const [opening] = await control({ method: 'navigation_topics',
    topics: [{ id: topic, title: 'Harbor watch', participants: [agent, peer] }] });
  const root = opening.result.message_id;
  async function write(sender, body) {
    const sent = await control({ method: 'agent_message', topic_id: topic, sender, read: true,
      operation_id: topic + '-' + sender, body, whole_topic: true,
      post_args: { reply_to: root, ...(sender === agent && { reply_without_quote: 'Here is the morning report.' }) } });
    assert.equal(sent.status, 'committed', JSON.stringify(sent));
    return sent.result.message_id;
  }
  const report = await write(agent, [
    'The overnight watch checked the north pier, the boarding ramp and the new lights along the path. Both boats returned before the tide turned.',
    'The ferry is running again. The crew will meet the first group at the ticket office and walk them to the east gate together.',
    'Rain is expected later this morning. Bring a jacket and leave a few minutes for the detour around the old bridge.',
  ].join('\n\n'));
  const own = await write(actor, 'OK');
  const short = await write(peer, 'Yes');
  const level = await control({ method: 'stack_act', sender: actor, message_id: root,
    operation_id: topic + '-open', kind: 'stack.level', args: { view: 'chat', level: 'open' } });
  assert.equal(level.status, 'committed');
  return { root, report, own, short };
}

async function scene(facts, width, look, scheme) {
  const phone = width === 390;
  const name = [engine, width, look, scheme].join('-');
  const result = { name, sample: [], acts: [], errors: [] };
  cases.push(result);
  const { root, report, own, short } = await seed(facts, name);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => result.errors.push(error.message));
  const shot = stage => page.screenshot({ path: join(out, name + '-' + stage + '.png') });
  const bar = page.locator('.message-bar:visible');
  const stack = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
  const card = id => stack.locator('.message-card[data-id="' + id + '"]');
  const surface = id => card(id).locator(':scope > .chat-surface');
  const words = id => card(id).locator(':scope > .message-preview');
  const widths = id => card(id).evaluate(el => [el, el.querySelector('.chat-surface'), el.querySelector('.message-preview')]
    .map(node => node.getBoundingClientRect().width));
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  async function act(kind, id, fire) {
    const [response] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
      r.request().postDataJSON()?.kind === kind), fire()]);
    const cmd = response.request().postDataJSON();
    assert.equal(cmd.target.message_id, id);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    result.acts.push([kind, id, cmd.args]);
    await frames();
  }
  try {
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    await surface(short).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), scheme === 'dark');
    for (const [id, label] of [[own, 'own'], [short, 'peer'], [report, 'report']]) {
      await surface(id).evaluate(el => el.scrollIntoView({ block: 'center' }));
      await frames();
      const before = await widths(id);
      const side = await card(id).getAttribute('data-chat-bubble');
      assert.equal(side, id === own ? 'own' : 'peer');
      if (phone) {
        const b = await surface(id).boundingBox();
        await page.touchscreen.tap(b.x + 6, b.y + b.height / 2);
      } else await words(id).hover();
      await bar.waitFor();
      await frames();
      const bubble = await surface(id).boundingBox(), box = await bar.boundingBox();
      const actions = await bar.locator('button:visible').evaluateAll(nodes => nodes.map(n => n.dataset.act));
      const after = await widths(id);
      result.sample.push({ label, before, after, bubble, box, actions });
      await shot(label);
      assert.deepEqual(after, before);
      assert.ok(box.x >= 0 && box.x + box.width <= width);
      if (phone || base) {
        assert.ok(!actions.includes('thumb') && !actions.includes('fold'));
        if (phone) {
          assert.ok(box.y >= bubble.y + bubble.height);
          await bar.getByRole('button', { name: 'More for this message' }).tap();
          await page.getByRole('menu').waitFor();
          await page.keyboard.press('Escape');
        }
        continue;
      }
      assert.ok(Math.abs(box.x + box.width - bubble.x - bubble.width) <= 1, 'right corner');
      assert.ok(box.y < bubble.y && box.y + box.height >= bubble.y && box.y + box.height <= bubble.y + 8, 'top edge');
      assert.equal(actions[0] === 'thumb', id !== own);
      assert.ok(actions.includes('fold') && actions.includes('reply') && actions.includes('more'));
      await card(id).focus();
      for (let n = 0; n < 4 && !await bar.locator('button:focus').count(); n++) await page.keyboard.press('Tab');
      assert.equal(await bar.locator('button:focus').getAttribute('data-act'), actions[0]);
      assert.deepEqual(await widths(id), before);
      assert.deepEqual(await bar.boundingBox(), box);
    }
    if (!phone && !base) {
      const thumb = bar.locator('[data-act=thumb]');
      for (const on of [true, false]) {
        await act('message.thumb', report, () => thumb.click());
        await bar.locator('[data-act=thumb][aria-pressed="' + on + '"]:enabled').waitFor();
      }
      for (const id of [report, own]) {
        await words(id).hover();
        await act('message.fold', id, () => bar.getByRole('button', { name: 'Fold message' }).click());
        const folded = card(id).locator(':scope > .message-folded');
        await folded.waitFor();
        await shot('fold-' + (id === own ? 'own' : 'report'));
        await act('message.fold', id, () => folded.click());
        await surface(id).waitFor();
      }
    }
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.error = error.stack;
    await shot('failure').catch(() => {});
    console.error(name, error.message.slice(0, 300));
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (process.argv.includes('--quick') && (look !== 'paper' || scheme !== 'light')) continue;
    await scene(facts, width, look, scheme);
  }
  console.log(engine, browser.version(), cases.filter(c => c.passed).length, 'of', cases.length, 'passed');
  if (cases.some(c => !c.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser?.version(), base, cases }, null, 2));
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
