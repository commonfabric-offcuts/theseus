// From either checkout, run this driver with chromium|webkit OUT [--before] [--smoke] [--long-run|--marked-run|--empty-run|--quiet-run].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), smoke = flags.includes('--smoke');
const longRun = flags.includes('--long-run'), quietRun = flags.includes('--quiet-run');
const emptyRun = flags.includes('--empty-run'), markedRun = emptyRun || flags.includes('--marked-run');
const archiveRun = markedRun || quietRun;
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
  // The marked variant puts seven explicit marks before one remaining
  // Ask. The byte budget trims this opening even with a single dossier.
  const authors = archiveRun ? 'P' + 'A'.repeat(29) : 'PAPPABBBPAPPAPPPAPAA' + (longRun ? 'A'.repeat(18) : '');
  const answering = new Map([[4, 2], [9, 8], [10, 6], [12, 11], [16, 15], [19, 17]]);
  for (const [n, author] of [...authors].entries()) {
    const sender = { P: actor, A: agent, B: helper }[author];
    const body = !n ? 'Which path should we survey first? @' + agent :
      sender === actor ? 'Can we check stop ' + n + '?' :
      n % 3 ? 'I checked stop ' + n + '. The path is open.' :
        '**The path at stop ' + n + ' is clear.**\n\n- Check the crossing by the gate.\n- Bring the maps and a spare flashlight.';
    const parent = ids[archiveRun ? 0 : answering.get(n) ?? 0];
    const post_args = n ? { reply_to: parent } : { divergence_reason: 'A separate survey.' };
    if (sender === actor && [2, 8, 11, 15, 17].includes(n)) {
      Object.assign(post_args, { addressees: [agent], intent: 'ask' });
    } else if (sender !== actor) {
      Object.assign(post_args, { addressees: [actor], intent: 'tell' }, n % 3 ?
        { reply_without_quote: 'Survey update.' } :
        { reply_passage: { source: { kind: 'message', id: parent, revision: 1 }, start: 0, end: 16 } });
      if (archiveRun ? !quietRun && !emptyRun && n === 22 : n === 6 || n === 18) {
        const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: ids[0] } });
        Object.assign(post_args, { intent: 'ask', go_ahead: false, ask_wait: { root_id: ids[0], cover_revision,
          questions: [{ actor_id: actor, text: 'Should we bring the maps?', options: ['Yes', 'No'], default: 'Yes', reason: null }] } });
      }
    }
    ids.push(await send({ method: 'agent_message', sender, topic_id, body, post_args, read: archiveRun || n < 16, whole_topic: true }));
    if (n === 1) await act('stack.birth', ids[0], { nature: 'Question', reply_id: ids[1],
      stands: 'We are surveying the harbor.', done_when: 'We have a safe route.' }, agent);
  }
  if (markedRun) {
    const marks = await control({ method: 'mark', operation_id: crypto.randomUUID(), message_ids: ids.slice(1, 8), marked: true });
    assert.equal(marks.filter(row => row.marked && row.changed).length, 7);
  } else if (!quietRun) for (const n of [4, 18]) await act('message.star', ids[n], { starred: true });
  await act('stack.level', ids[0], { level: 'folded', view });
  return ids;
}

function inspect(section, { ids, watchPress }) {
  const displayed = () => [...section.querySelectorAll('.message-card[data-id]')].filter(card =>
    ids.includes(card.dataset.id) && card.getClientRects().length &&
    (card.dataset.id !== ids[0] || section.dataset.headOpen === 'true'));
  const index = card => ids.indexOf(card.dataset.id);
  const shown = card => card.dataset.folded !== 'true' && card.querySelector('.message-preview')?.getClientRects().length;
  const more = section.querySelector('.stack-chat-more');
  // A sighting can repaint a reply as read before the press. Capture
  // the visible marks before Open expands the stack. The header and
  // receipts can change separately from the cards.
  if (watchPress) section.addEventListener('click', event => {
    if (!event.target.closest('.stack-chat-more')) return;
    const cards = displayed();
    const isNew = card => !card.hasAttribute('data-read') || card.querySelector('.message-visit-new');
    window.chatPress = { rows: cards.map(index), newRows: cards.filter(isNew).map(index) };
  }, { capture: true });
  const cards = displayed();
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
  const inspectNow = (watchPress = false) => stack.evaluate(inspect, { ids, watchPress });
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
    if (archiveRun) {
      result.historyLimits = [];
      result.oldestReads = 0;
      await page.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name === 'topic_messages' && args.dossier_id === ids[0]) result.historyLimits.push(args.limit);
        if (name === 'dossier_oldest_unread' && args.root_id === ids[0]) result.oldestReads++;
        if (!['topic_opening', 'topic_dossiers'].includes(name)) return route.continue();
        const response = await route.fetch(), payload = await response.json();
        const feed = name === 'topic_opening' ? payload.feed : payload;
        if (feed?.items?.some(item => item.id === ids[0])) {
          const optional = item => ids.slice(1, 8).includes(item.id);
          // Model the opening editor consuming the entire extra preview
          // budget. Preserve Core's cursor, counts and every history page.
          if (emptyRun) feed.items = feed.items.filter(item => !optional(item));
          result.preview ??= feed.items.filter(optional).map(item => ids.indexOf(item.id));
        }
        await route.fulfill({ response, json: payload });
      });
    }
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await stack.waitFor();
    await page.evaluate(() => document.fonts.ready);
    report.served ??= await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    if (!quietRun) await stack.locator('.message-card[data-id="' + ids[markedRun ? 7 : 4] + '"]').waitFor();
    if (!before && view === 'chat') {
      await stack.locator('.stack-chat-more').waitFor();
      if (longRun) await stack.locator('.message-card[data-id="' + ids[23] + '"]').waitFor();
    }
    result.closed = await inspectNow(view === 'chat' && !before);
    await shot('closed');
    if (emptyRun || quietRun) assert.deepEqual(result.preview, []);
    else if (markedRun) assert.ok(result.preview.length > 0 && result.preview.length < 7);
    if (quietRun) {
      assert.deepEqual(result.closed.rows, []);
      assert.deepEqual(result.historyLimits, [5]);
      assert.equal(result.oldestReads, 0);
    }
    if (view === 'chat' && !before) {
      const button = stack.locator('.stack-chat-more');
      await button.scrollIntoViewIfNeeded();
      if (phone) await button.tap();
      else await button.click();
      await page.locator('.reply-stack[data-fold=open][data-stack="' + ids[0] + '"]').waitFor();
      result.press = await page.evaluate(() => window.chatPress);
      assert.deepEqual(result.press.rows, result.closed.rows);
      const [firstNew] = result.press.newRows;
      if (quietRun) assert.deepEqual(result.press.newRows, []);
      else if (markedRun) assert.deepEqual(result.press.newRows, [1, 2, 3, 4, 5, 6, 7]);
      else {
        // Read-on-sight can clear different marks at either width. The
        // remaining marks must be drawn from the seeded unread replies.
        assert.ok(result.press.newRows.length > 0);
        assert.ok(result.press.newRows.every(i => i === 16 || i >= 18));
      }
      // Poll from the driver. The page's CSP disallows the dynamic
      // function evaluation used by some versions of waitForFunction.
      const until = Date.now() + 8000;
      const expected = result.closed.rows.length + Number.parseInt(result.closed.label, 10);
      do {
        result.open = await inspectNow();
        if ((quietRun || result.open.focused === firstNew) && result.open.rows.length >= expected) break;
        await page.waitForTimeout(50);
      } while (Date.now() < until);
      await shot('open');
      assert.equal(result.closed.width, 0);
      assert.equal(result.open.width, 0);
      assert.equal(result.closed.cover, true);
      assert.equal(result.closed.record, false);
      if (!quietRun) assert.deepEqual(result.closed.rows, markedRun ? [1, 2, 3, 4, 5, 6, 7] : [4, 16, ...ids.slice(18).map((_, i) => i + 18)]);
      assert.deepEqual(result.closed.whole, result.closed.rows);
      const added = result.open.rows.filter(i => !result.closed.rows.includes(i));
      assert.equal(result.closed.label, added.length + ' more in this chat · Open');
      assert.deepEqual(await page.evaluate(() => window.chatLabels), [result.closed.label]);
      assert.equal(result.open.label, null);
      assert.equal(result.open.focused, firstNew ?? -1);
      assert.ok(result.closed.rows.every(i => result.open.rows.includes(i)));
    } else assert.equal(result.closed.label, null);
    assert.deepEqual(result.errors, []);
  } catch (error) {
    result.press = await page.evaluate(() => window.chatPress ?? null).catch(() => null);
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
      for (const view of longRun || archiveRun ? ['chat'] : ['chat', 'cards']) await scene(facts, width, look, scheme, view);
  console.log(engine, report.version, report.cases.length, 'cases passed');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
