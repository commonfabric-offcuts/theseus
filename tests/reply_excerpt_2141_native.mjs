// From each checkout run node PATH_TO_THIS_DRIVER OUT chromium|webkit [--control].
// Repeat with --plain in a fresh OUT for short names and no reaction chips.
// Use AIM_PLAYWRIGHT_CORE (index.mjs) and AIM_CHROME (Chrome for Testing).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const base = process.argv.includes('--control');
const plain = process.argv.includes('--plain');
const build = pencilBuild(['message-menu.mjs', 'stack-look.css']);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--other-person']);
const { control, exit, errors } = fixtureControl(child);
const cases = [];
let browser;

async function seed({ agent, actor }, topic, view) {
  const peer = 'fixture-other-person';
  if (!plain) await control({ method: 'actor_name', actor_id: view === 'cards' ? agent : peer,
    name: 'Field Research and Editorial Coordination Assistant for the Coastal Survey' });
  const [opening] = await control({ method: 'navigation_topics',
    topics: [{ id: topic, title: 'The orchard', participants: [agent, peer] }] });
  const root = opening.result.message_id;
  let serial = 0;
  async function post(sender, body, parent = root) {
    const sent = await control({ method: 'agent_message', topic_id: topic, sender, read: true,
      operation_id: topic + '-' + ++serial, body, whole_topic: true,
      post_args: { reply_to: parent, ...(sender === agent && { reply_without_quote: 'A separate field report.' }),
        ...(sender === agent && parent !== root && { addressees: [actor], intent: 'tell' }) } });
    assert.equal(sent.status, 'committed', JSON.stringify(sent));
    return sent.result.message_id;
  }
  const notes = Array.from({ length: 14 }, (_, i) => 'Row ' + (i + 1) + ' is ready.').join('\n\n');
  await post(agent, notes);
  const pears = await post(view === 'cards' ? actor : agent, 'Pear trees');
  const apples = await post(peer, 'The apple trees along the path need another week before we can pick the fruit. '.repeat(4));
  await post(actor, 'I checked the west gate.');
  // Keep both targets in the open Cards run, not among replies between others.
  const short = await post(view === 'cards' ? agent : peer, 'Plant here.', pears);
  const long = await post(actor, 'Let us wait until Friday.', apples);
  if (!plain) for (const emoji of ['🔥', '🙌', '🌱']) {
    const reaction = await control({ method: 'agent_react', sender: actor, message_id: short,
      operation_id: topic + '-chip-' + ++serial, emoji });
    assert.equal(reaction.status, 'committed', JSON.stringify(reaction));
  }
  if (view === 'chat') await post(agent, notes);
  const level = await control({ method: 'stack_act', sender: actor, message_id: root,
    operation_id: topic + '-open', kind: 'stack.level', args: { view, level: 'open' } });
  assert.equal(level.status, 'committed');
  return { short, long };
}

async function scene(facts, width, view) {
  const phone = width === 390;
  const name = [engine, width, view].join('-');
  const result = { name, samples: [], errors: [] };
  cases.push(result);
  const ids = await seed(facts, name, view);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => result.errors.push(error.message));
  const shot = stage => page.screenshot({ path: join(out, name + '-' + stage + '.png') });
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const bar = page.locator('.message-bar:visible');
  try {
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await page.goto(facts.origin + '/?topic=' + name);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => innerWidth), width);
    // Give the last reply enough scroll travel to reach the pinned header.
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '1100px';
      document.body.append(spacer);
    });
    for (const [size, id] of Object.entries(ids)) {
      const card = page.locator('#messages .reply-stack .message-card[data-id="' + id + '"]');
      const face = view === 'chat' ? card.locator(':scope > .chat-surface') : card;
      await face.waitFor();
      if (await card.getAttribute('data-earlier') === 'true') await card.click();
      if (await card.getAttribute('data-folded') === 'true') await card.locator(':scope > .message-folded').click();
      await card.locator(':scope > .message-preview').waitFor();
      if (!phone) await page.mouse.move(2, 200);
      await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await frames();
      const sample = async input => {
        await bar.waitFor();
        await frames();
        const measured = await card.evaluate(el => {
          const echo = el.previousElementSibling, tools = document.querySelector('.message-bar');
          if (!el.classList.contains('lit') || !echo?.matches('.reply-echo[data-echo-words]')) throw Error('lit reply with parent required');
          // The words are CSS content. Check the entire link including its
          // padding and both lines, not just the DOM text nodes.
          const rect = node => node.getBoundingClientRect().toJSON();
          const box = rect(tools), link = rect(echo), words = rect(echo.querySelector('.reply-echo-excerpt'));
          const hits = r => r.width && r.height && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
          const byline = Array.from(el.querySelectorAll(':scope > .message-author > *'), rect);
          const stack = el.closest('.reply-stack');
          const neighbors = [...stack.querySelectorAll('.reply-echo, .message-reactions button, .message-preview, .message-author > *')];
          const collisions = neighbors.filter(node => hits(rect(node))).map(node => node.className);
          const above = echo.previousElementSibling;
          const chips = above.querySelectorAll('.emoji-chip').length;
          const pop = above.querySelector('[data-card-tool=pop]')?.getBoundingClientRect().width || 0;
          return { box, link, words, chips, pop, collisions, covered: !!hits(link), bylineCovered: byline.some(hits),
            length: echo.querySelector('.reply-echo-excerpt').dataset.words.length };
        });
        assert.ok(measured.words.width > 0 && measured.words.height > 0);
        assert.equal(measured.length > 30, size === 'long');
        result.samples.push({ size, input, ...measured });
        await shot(size + '-' + input);
      };
      if (phone) {
        const b = await face.boundingBox();
        await page.touchscreen.tap(b.x + 6, b.y + b.height / 2);
        await sample('touch');
      } else {
        await card.focus();
        await page.keyboard.press('ArrowUp');
        assert.ok(!await card.evaluate(el => el === document.activeElement));
        await page.keyboard.press('ArrowDown');
        assert.ok(await card.evaluate(el => el === document.activeElement));
        await sample('keyboard');
        const b = await card.locator(':scope > .message-preview').boundingBox();
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await sample('pointer');
        if (view === 'chat') assert.ok(await page.locator('#messages[data-dossier-pointer]').count());
        const more = bar.locator('[data-act=more]');
        const target = await more.boundingBox();
        await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 64 });
        await frames();
        const reached = await bar.locator('[data-act=more]:hover').count() === 1 && await card.evaluate(el => el.classList.contains('lit'));
        result.samples.at(-1).reached = reached;
        if (!base) assert.ok(reached, 'move from the reply to More');
      }
      await card.evaluate(el => scrollBy(0, el.previousElementSibling.getBoundingClientRect().top - 64));
      await frames();
      await sample('pinned');
      assert.ok(Math.abs(result.samples.at(-1).link.top - 64) < 2);
    }
    assert.deepEqual(result.errors, []);
    if (!base) for (const s of result.samples) {
      assert.equal(s.covered, false, s.size + ' ' + s.input + ' excerpt');
      assert.equal(s.bylineCovered, false, s.size + ' ' + s.input + ' byline');
      assert.deepEqual(s.collisions, [], s.size + ' ' + s.input + ' other controls and words');
      if (s.size === 'long') {
        if (!plain) assert.ok(s.chips >= 2, 'several reactions on the previous reply');
        if (!phone && view === 'cards') assert.ok(s.pop, 'Pop out is visible on the previous card');
      }
    }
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
  for (const width of [390, 1280]) for (const view of ['cards', 'chat']) await scene(facts, width, view);
  console.log(engine, browser.version(), cases.filter(c => c.passed).length, 'of', cases.length, 'passed');
  if (cases.some(c => !c.passed)) process.exitCode = 1;
} finally {
  await browser?.close();
  child.stdin.end();
  const teardown = await exit;
  await writeFile(join(out, engine + '.json'), JSON.stringify({ engine, version: browser?.version(), base, plain, cases, teardown }, null, 2));
  assert.deepEqual(teardown, { code: 0, signal: null }, errors());
}
