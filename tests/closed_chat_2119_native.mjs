// From either checkout, run this driver with chromium|webkit OUT [--before] [--smoke] [--long-run].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), smoke = flags.includes('--smoke');
const longRun = flags.includes('--long-run');
const pw = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['reply-stacks.mjs', 'dossier-chat.mjs', 'dossier-fill.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, cases: [] };
let browser;

async function seed({ actor, agent }, topic_id, view) {
  const helper = 'fixture-planning-agent';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Harbor survey', participants: [agent, helper] }] });
  async function send(fields) {
    const answer = await control({ operation_id: crypto.randomUUID(), ...fields });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result.message_id;
  }
  const ids = [];
  const act = (kind, message_id, args, sender = actor) => send({ method: 'stack_act', sender, kind, message_id, args });
  // Twenty synthetic messages with alternating speakers, an older star, a
  // second star among three unread replies and an older history page.
  // Append eighteen unread updates to exceed the six-slot attention preview.
  const authors = 'PAPPABBBPAPPAPPPAPAA' + (longRun ? 'A'.repeat(18) : '');
  const answering = new Map([[4, 2], [9, 8], [10, 6], [12, 11], [16, 15], [19, 17]]);
  for (const [n, author] of [...authors].entries()) {
    const sender = { P: actor, A: agent, B: helper }[author];
    const body = !n ? 'Which path should we survey first? @' + agent :
      sender === actor ? 'Can we check stop ' + n + '?' :
      n % 3 ? 'I checked stop ' + n + '. The path is open.' :
        '**The path at stop ' + n + ' is clear.**\n\n- Check the crossing by the gate.\n- Bring the maps and a spare flashlight.';
    const parent = ids[answering.get(n) ?? 0];
    const post_args = n ? { reply_to: parent } : { divergence_reason: 'A separate survey.' };
    if (sender === actor && [2, 8, 11, 15, 17].includes(n)) {
      Object.assign(post_args, { addressees: [agent], intent: 'ask' });
    } else if (sender !== actor) {
      Object.assign(post_args, { addressees: [actor], intent: 'tell' }, n % 3 ?
        { reply_without_quote: 'Survey update.' } :
        { reply_passage: { source: { kind: 'message', id: parent, revision: 1 }, start: 0, end: 16 } });
      if (n === 6 || n === 18) {
        const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: ids[0] } });
        Object.assign(post_args, { intent: 'ask', go_ahead: false, ask_wait: { root_id: ids[0], cover_revision,
          questions: [{ actor_id: actor, text: 'Should we bring the maps?', options: ['Yes', 'No'], default: 'Yes', reason: null }] } });
      }
    }
    ids.push(await send({ method: 'agent_message', sender, topic_id, body, post_args, read: n < 16, whole_topic: true }));
    if (n === 1) await act('stack.birth', ids[0], { nature: 'Question', reply_id: ids[1],
      stands: 'We are surveying the harbor.', done_when: 'We have a safe route.' }, agent);
  }
  for (const n of [4, 18]) await act('message.star', ids[n], { starred: true });
  await act('stack.level', ids[0], { level: 'folded', view });
  return ids;
}

function inspect(section, ids) {
  const cards = [...section.querySelectorAll('.message-card[data-id]')].filter(card =>
    ids.includes(card.dataset.id) && card.getClientRects().length &&
    (card.dataset.id !== ids[0] || section.dataset.headOpen === 'true'));
  const index = card => ids.indexOf(card.dataset.id);
  const shown = card => card.dataset.folded !== 'true' && card.querySelector('.message-preview')?.getClientRects().length;
  const more = section.querySelector('.stack-chat-more');
  return { rows: cards.map(index), whole: cards.filter(shown).map(index),
    label: more?.textContent ?? null, focused: ids.indexOf(document.activeElement?.closest('.message-card')?.dataset.id),
    record: Boolean(section.querySelector('.stack-record-toggle')), earlier: section.querySelector('.stack-earlier:not(.stack-chat-more)')?.textContent,
    cover: section.innerText.includes('We are surveying the harbor.'), width: section.scrollWidth - section.clientWidth };
}

async function scene(facts, width, look, colorScheme, view) {
  const key = [width, look, colorScheme, view].join('-'), phone = width === 390;
  const topic = 'survey-' + key, ids = await seed(facts, topic, view);
  const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: 'reduce' });
  const result = { key, errors: [] };
  report.cases.push(result);
  page.on('pageerror', e => result.errors.push(e.message));
  page.setDefaultTimeout(12000);
  const stack = page.locator('.reply-stack[data-stack="' + ids[0] + '"]');
  const inspectNow = () => stack.evaluate(inspect, ids);
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.addInitScript(() => {
      window.chatLabels = [];
      new MutationObserver(() => {
        const label = document.querySelector('.stack-chat-more')?.textContent;
        if (label && label !== window.chatLabels.at(-1)) window.chatLabels.push(label);
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await stack.waitFor();
    await page.evaluate(() => document.fonts.ready);
    report.served ??= await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    await stack.locator('.message-card[data-id="' + ids[4] + '"]').waitFor();
    if (!before && view === 'chat') {
      await stack.locator('.stack-chat-more').waitFor();
      if (longRun) await stack.locator('.message-card[data-id="' + ids[23] + '"]').waitFor();
    }
    result.closed = await inspectNow();
    await shot('closed');
    if (view === 'chat' && !before) {
      const button = stack.locator('.stack-chat-more');
      await button.scrollIntoViewIfNeeded();
      if (phone) await button.tap();
      else await button.click();
      await page.locator('.reply-stack[data-fold=open][data-stack="' + ids[0] + '"]').waitFor();
      await page.waitForFunction(id => document.activeElement?.closest('.message-card')?.dataset.id === id, ids[16]);
      await page.waitForFunction(root => [...document.querySelectorAll('.reply-stack[data-stack="' + root + '"] .message-card')]
        .filter(el => el.getClientRects().length).length >= 9, ids[0]);
      result.open = await inspectNow();
      await shot('open');
      assert.equal(result.closed.width, 0);
      assert.equal(result.open.width, 0);
      assert.equal(result.closed.cover, true);
      assert.equal(result.closed.record, false);
      assert.deepEqual(result.closed.rows, [4, 16, ...ids.slice(18).map((_, i) => i + 18)]);
      assert.deepEqual(result.closed.whole, result.closed.rows);
      const added = result.open.rows.filter(i => !result.closed.rows.includes(i));
      assert.equal(result.closed.label, added.length + ' more in this chat · Open');
      assert.deepEqual(await page.evaluate(() => window.chatLabels), [result.closed.label]);
      assert.equal(result.open.label, null);
      assert.equal(result.open.focused, 16);
      assert.ok(result.closed.rows.every(i => result.open.rows.includes(i)));
    } else assert.equal(result.closed.label, null);
    assert.deepEqual(result.errors, []);
  } catch (error) {
    result.last = await inspectNow().catch(() => null);
    await shot('failure').catch(() => {});
    console.error(JSON.stringify(result));
    throw error;
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await pw[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of smoke ? [390] : [390, 1280]) for (const look of smoke ? ['paper'] : ['paper', 'black'])
    for (const scheme of smoke ? ['light'] : ['light', 'dark'])
      for (const view of longRun ? ['chat'] : ['chat', 'cards']) await scene(facts, width, look, scheme, view);
  console.log(engine, report.version, report.cases.length, 'cases passed');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
