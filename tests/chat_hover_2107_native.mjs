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

async function seed({ agent, actor }, topic, edges = false) {
  const peer = 'fixture-other-person';
  const [opening] = await control({ method: 'navigation_topics',
    topics: [{ id: topic, title: 'Harbor watch', participants: [agent, peer] }] });
  const root = opening.result.message_id;
  let serial = 0;
  async function write(sender, body) {
    const sent = await control({ method: 'agent_message', topic_id: topic, sender, read: true,
      operation_id: topic + '-' + ++serial, body, whole_topic: true,
      post_args: { reply_to: root, ...(sender === agent && { reply_without_quote: 'Here is the morning report.' }) } });
    assert.equal(sent.status, 'committed', JSON.stringify(sent));
    return sent.result.message_id;
  }
  const report = await write(agent, [
    'The overnight watch checked the north pier, the boarding ramp and the new lights along the path. Both boats returned before the tide turned.',
    'The ferry is running again. The crew will meet the first group at the ticket office and walk them to the east gate together.',
    'Rain is expected later this morning. Bring a jacket and leave a few minutes for the detour around the old bridge.',
  ].join('\n\n'));
  // Short paragraphs give us a bubble taller than the window within the
  // 600-character Chat limit. Leave room to scroll the words to either edge.
  const list = Array.from({ length: 55 }, (_, i) => 'Pier ' + (i + 1) + '.').join('\n\n');
  const tall = edges && await write(agent, list);
  const own = await write(actor, 'OK');
  const short = await write(peer, 'Yes');
  if (edges) await write(agent, list);
  const level = await control({ method: 'stack_act', sender: actor, message_id: root,
    operation_id: topic + '-open', kind: 'stack.level', args: { view: 'chat', level: 'open' } });
  assert.equal(level.status, 'committed');
  return { report, own, short, tall };
}

async function scene(facts, width, look, scheme, edges = false, hybrid = false) {
  const phone = width === 390;
  const name = [engine, width, look, scheme].join('-') + (edges ? '-edges' : hybrid ? '-hybrid' : '');
  const result = { name, sample: [], acts: [], errors: [] };
  cases.push(result);
  const { report, own, short, tall } = await seed(facts, name, edges);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone || hybrid, isMobile: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => result.errors.push(error.message));
  const shot = stage => page.screenshot({ path: join(out, name + '-' + stage + '.png') });
  const bar = page.locator('.message-bar:visible');
  const card = id => page.locator('#messages .reply-stack .message-card[data-id="' + id + '"]');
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
  async function checkEdges() {
    await surface(tall).evaluate(el => scrollBy(0, el.getBoundingClientRect().top + 20));
    await frames();
    const bubble = await surface(tall).boundingBox();
    assert.ok(bubble.y < 0 && bubble.y + bubble.height > 900, 'tall bubble spans the window');
    await page.mouse.move(bubble.x + 18, 450);
    await bar.waitFor();
    await frames();
    const tools = await bar.boundingBox();
    result.tall = { bubble, tools };
    await shot('tall');
    if (!base) assert.ok(Math.abs(tools.y + tools.height - 896) <= 1, 'tools within reach');
    result.edges = [];
    for (const [id, label] of [[own, 'own'], [short, 'peer']]) {
      for (const y of [55, 70, 96, 855]) {
        await page.mouse.move(10, 650);
        await surface(id).evaluate((el, y) => scrollBy(0, el.getBoundingClientRect().top - y), y);
        await frames();
        const b = await surface(id).boundingBox();
        assert.ok(Math.abs(b.y - y) <= 1, 'scroll to ' + y + ', got ' + b.y);
        const before = await widths(id);
        await page.mouse.move(b.x + 18, b.y + b.height / 2);
        await bar.waitFor();
        await frames();
        const box = await bar.boundingBox();
        const hit = await words(id).evaluate(el => {
          const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
          const range = document.createRange();
          range.selectNodeContents(text);
          const r = range.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        result.edges.push({ label, y, bubble: b, box, hit });
        if (y === 55 || y === 855) await shot(label + '-' + y);
        assert.ok(hit, label + ' word under toolbar at ' + y);
        assert.deepEqual(await widths(id), before);
        if (base) continue;
        assert.ok(Math.abs(box.x + box.width - b.x - b.width) <= 1);
        const overlap = y < 96 ? b.y + b.height - box.y : box.y + box.height - b.y;
        assert.ok(Math.abs(overlap - 4) <= 1, label + ' edge overlap ' + overlap);
      }
    }
  }
  async function checkHybrid() {
    const actions = () => bar.locator('button:visible').evaluateAll(nodes => nodes.map(n => n.dataset.act));
    const center = async id => {
      await surface(id).evaluate(el => el.scrollIntoView({ block: 'center' }));
      await frames();
    };
    result.taps = [];
    const tap = async id => {
      const b = await surface(id).boundingBox();
      await page.evaluate(() => {
        window.tapTargets = [];
        for (const type of ['pointerdown', 'click']) {
          window.addEventListener(type, event => {
            const card = event.target.closest('.message-card');
            window.tapTargets.push([type, card?.dataset.id ?? null, card?.getBoundingClientRect().top ?? null]);
          }, { once: true, capture: true });
        }
      });
      await page.touchscreen.tap(b.x + 6, b.y + b.height / 2);
      await bar.waitFor();
      await frames();
      const targets = await page.evaluate(() => window.tapTargets);
      result.taps.push({ id, targets });
      assert.deepEqual(targets.map(([type, target]) => [type, target]), [['pointerdown', id], ['click', id]]);
      assert.equal(await card(id).evaluate(el => el.classList.contains('lit')), true);
      const hit = await actions(), box = await bar.boundingBox(), bubble = await surface(id).boundingBox();
      assert.ok(!hit.includes('thumb') && !hit.includes('fold') && box.y >= bubble.y + bubble.height, 'tap puts tools below');
      return hit;
    };
    result.switches = [];
    async function desktop(id, input) {
      await frames();
      const hit = await actions(), box = await bar.boundingBox(), bubble = await surface(id).boundingBox();
      result.switches.push({ input, hit, box, bubble });
      assert.equal(await card(id).evaluate(el => el.classList.contains('lit')), true, input);
      if (base) return;
      assert.equal(hit[0] === 'thumb', id !== own, input);
      assert.ok(hit.includes('fold'), input);
      assert.ok(Math.abs(box.x + box.width - bubble.x - bubble.width) <= 1, input);
      assert.ok(Math.abs(box.y + box.height - bubble.y - 4) <= 1, input);
      assert.equal(await card(id).evaluate(el => el.style.getPropertyValue('--chat-bar-space')), '');
    }
    await center(short);
    const lower = await tap(own);
    await page.mouse.move(10, 650);
    await frames();
    assert.deepEqual(await actions(), lower, 'the first move keeps the touch bar');
    await words(short).hover();
    await desktop(short, 'tap own, hover peer');
    await center(report);
    await tap(report);
    const r = await surface(report).boundingBox();
    await page.mouse.move(r.x + 12, r.y + 20);
    await frames();
    assert.ok(!(await actions()).includes('fold'), 'first move within a tapped bubble');
    await page.mouse.move(r.x + 24, r.y + 20);
    await desktop(report, 'two moves in the same peer bubble');
    await shot('hybrid');
    if (!base) {
      const folds = [];
      page.on('request', req => {
        if (new URL(req.url()).pathname === '/api/command' && req.postDataJSON()?.kind === 'message.fold')
          folds.push(req.postDataJSON().target.message_id);
      });
      await act('message.fold', report, () => bar.getByRole('button', { name: 'Fold message' }).tap());
      await card(report).locator(':scope > .message-folded').waitFor();
      assert.deepEqual(folds, [report], 'one finger tap on a mouse-revealed Fold');
    }
    await center(own);
    await tap(own);
    await card(own).focus();
    await page.keyboard.press('Tab');
    await desktop(own, 'tap own, keyboard focus');
    await tap(short);
    await card(short).focus();
    await page.keyboard.press('Tab');
    await desktop(short, 'tap peer, keyboard focus');
    if (base) return;
    await bar.locator('[data-act=fold]').focus();
    await act('message.fold', short, () => page.keyboard.press('Enter'));
    await card(short).locator(':scope > .message-folded').waitFor();
  }
  async function checkMessages() {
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
    if (hybrid) await checkHybrid();
    else if (edges) await checkEdges();
    else await checkMessages();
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
  await scene(facts, 1280, 'paper', 'light', false, true);
  if (!process.argv.includes('--hybrid')) for (const width of [1280, 390]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark']) {
    if (process.argv.includes('--quick') && (look !== 'paper' || scheme !== 'light')) continue;
    await scene(facts, width, look, scheme);
    // A fresh page avoids interrupting the command receipts from the first dossier.
    if (width === 1280) await scene(facts, width, look, scheme, true);
  }
  console.log(engine, browser.version(), cases.filter(c => c.passed).length, 'of', cases.length, 'passed');
  if (cases.some(c => !c.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser?.version(), base, cases }, null, 2));
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
