import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { checkWheelhouseLabels } from './wheelhouse_labels.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse-heartbeat.mjs', 'wheelhouse-activity.mjs', 'wheelhouse.css', 'wheelhouse-map.mjs', 'outcome-page.css', 'outcome-refresh.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit } = fixtureControl(fixture);
const widths = [1280, 390], looks = ['black', 'paper'];
const cardFor = page => page.locator('#outcome-wheelhouse .wheelhouse');
const outcomePage = async (browser, width, look) => {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  return page;
};
async function checkOutcomeHeader(card, phone, editable = true) {
  assert.equal(await card.getAttribute('aria-label'), 'Wheelhouse');
  assert.equal(await card.locator('.wh-mark, .wh-title').count(), 0);
  const top = card.locator('.wh-top');
  if (!editable) {
    assert.equal(await top.count(), 0);
    return;
  }
  const buttons = top.locator('button');
  assert.deepEqual(await buttons.evaluateAll(nodes => nodes.map(node => node.dataset.whFocus)), ['heartbeat', 'update']);
  const [schedule, update] = await Promise.all([buttons.first().boundingBox(), buttons.last().boundingBox()]);
  const row = await top.boundingBox();
  assert.ok(Math.abs(update.x + update.width - row.x - row.width) <= 1, 'Header controls touch the right edge');
  const gap = update.x - schedule.x - schedule.width;
  assert.ok(gap >= 0 && gap <= 12, 'Schedule and Update stay adjacent');
  if (phone) for (const button of [schedule, update])
    assert.ok(button.width >= 44 && button.height >= 44, 'Phone controls have 44 px targets');
}
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  await api.bootstrap();
  const target = 'The trail map reaches every ranger before the morning briefing.';
  for (const [kind, args] of [['target.propose', { text: target + '\nCheck again on Friday.' }],
    ['check.define', { check: { check_id: 'map', name: 'Map delivery', kind: 'pass', source: 'reported', position: 1, group_name: 'Checks' } }]]) {
    const receipt = await control({ method: 'targets', kind, args, operation_id: crypto.randomUUID() });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : { executablePath: process.env.AIM_WEBKIT });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: 'trail-team' });
  const topics = ['Trail plans', 'Weather', 'West ridge', 'Forest patrols', 'Ranger station',
    'First aid', 'Visitor center', 'Campsites', 'Equipment', 'River crossings'].map((title, i) =>
    ({ id: 'trail-' + i, title, participants: [agent] }));
  for (const seed of await control({ method: 'navigation_topics', topics })) assert.equal(seed.status, 'committed');
  const post = (i, body, hours, post_args = { divergence_reason: 'New trail report.' }) => commit({ method: 'agent_message', topic_id: topics[i].id,
    sender: agent, body, whole_topic: true, read: true, at_ms: Math.floor(Date.now() - hours * 3600000), post_args });
  for (const hours of [22, 19, 18, 18, 15, 12, 11, 11, 11, 10, 9, 6, 6, 6])
    await post(2, 'Rangers checked the new path at the ridge.', hours);
  const moves = [];
  for (const [i, title, next, words] of [[0, 'North footbridge', 'Print the new map.', 'Rangers reopened the bridge.'],
    [1, 'Storm warning', 'Call the ranger station at noon.', 'The storm has passed.']]) {
    const { message_id } = await post(i, words, 0.5, { divergence_reason: 'Separate trail report.' });
    const act = (kind, args) => commit({ method: 'stack_act', sender: agent, message_id, kind, args });
    await act('stack.name', { name: title });
    await act('stack.cover', { nature: 'Build', sections: {
      how: '| Slot | Work |\n| --- | --- |\n| Now | Check opening hours. |\n| Next | ' + next + ' |',
    } });
    moves.push({ root_id: message_id, words });
  }
  const question = 'Which trail should we mark first?';
  const choice = await post(3, question, 0.25, { intent: 'ask', addressees: [actor], divergence_reason: 'Separate trail decision.',
    ask_wait: { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text: question, options: ['North', 'South'], default: 'North', reason: null },
    ] } });
  await commit({ method: 'stack_act', sender: agent, message_id: choice.message_id, kind: 'stack.name',
    args: { name: 'Trail signs' } });
  const permission = 'Can I post the new hours?';
  const confirm = await post(4, permission, 0.1, { intent: 'ask', addressees: [actor], go_ahead: true,
    divergence_reason: 'Separate approval.', ask_wait: { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text: permission, options: [], default: null, reason: 'The station needs approval.' },
    ] } });
  await commit({ method: 'stack_act', sender: agent, message_id: confirm.message_id, kind: 'stack.name',
    args: { name: 'Opening hours' } });
  const headline = 'The footbridge is open again and one trail decision is ready for you.';
  for (const width of widths) for (const look of looks) {
    const page = await outcomePage(browser, width, look);
    try {
      await page.goto(origin + '/?workspace=w1');
      const card = cardFor(page);
      await card.locator('.wh-empty').waitFor();
      await checkOutcomeHeader(card, width === 390);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      await card.screenshot({ path: join(out, [engine, 'no-summary', width, look].join('-') + '.png') });
    } finally { await page.close(); }
  }
  const first = await outcomePage(browser, 1280, 'black');
  try {
    await first.goto(origin + '/?workspace=w1');
    await first.locator('#outcome-wheelhouse .wh-empty').waitFor({ timeout: 10000 });
    assert.equal(await first.locator('#target-panel').isVisible(), true);
    await commit({ method: 'agent_outcome_pulse', sender: agent, args: { headline, moves } });
    await first.locator('#outcome-wheelhouse .wh-headline').filter({ hasText: headline }).waitFor({ timeout: 10000 });
    console.log('PASS', engine, 'first summary arrives on the open outcome');
  } finally { await first.close(); }
  const workspace = { workspace_id: 'w1' };
  const read = () => api.view('outcome_pulse', workspace);
  const pipeline = (kind, args) => commit({ method: 'pipeline', kind, target: workspace, args });
  for (const mode of ['topics', 'pipeline']) {
    if (mode === 'pipeline') {
      await pipeline('pipeline.configure', { enabled: true });
      for (const [section, title] of [['now', 'Post signs at the bridge'], ['next', 'Print trail maps']])
        await pipeline('pipeline.item_add', { title, section, size: 'small', sources: [{ note: 'Trail plan' }] });
    }
    const data = await read();
    assert.equal(data.course_kind, mode);
    assert.ok(data.course.length >= 2, JSON.stringify(data.course));
    for (const width of widths) for (const look of looks) {
      const phone = width === 390;
      const page = await outcomePage(browser, width, look);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const press = button => phone ? button.tap() : button.click();
      const prefix = [engine, mode, width, look].join('-');
      const card = page.locator('#outcome-wheelhouse .wheelhouse');
      try {
        await page.goto(origin + '/?workspace=w1');
        await card.locator('.wh-heading').waitFor();
        await verifyPencilBuild(page, build);
        assert.equal(await page.locator('html').getAttribute('data-look'), look);
        assert.equal(await card.locator('.wh-headline').textContent(), headline);
        await checkOutcomeHeader(card, phone);
        assert.ok((await card.locator('.wh-goal').textContent()).startsWith(target));
        assert.doesNotMatch(await card.locator('.wh-goal').textContent(), /Friday/);
        assert.equal(await page.locator('#target-panel').isVisible(), true);
        assert.equal(await card.locator('.wh-step').count(), data.course.length);
        for (const [i, step] of data.course.entries()) {
          const row = card.locator('.wh-step').nth(i);
          const href = new URL(await row.getAttribute('href'), origin);
          if (mode === 'pipeline') {
            assert.equal(href.searchParams.get('pipeline'), 'w1');
            assert.equal(href.searchParams.get('item'), String(step.number));
            const section = step.section === 'now' ? 'Now' : 'Next';
            assert.equal(await row.textContent(), section + ' · #' + step.number + ' ' + step.title);
          } else {
            assert.equal(href.searchParams.get('topic'), step.topic_id);
            assert.equal(href.searchParams.get('message'), step.root_id);
            assert.ok((await row.textContent()).includes(step.next));
          }
        }
        assert.equal(await card.locator('.wh-step-wait').count(), data.course.filter(step => step.source === 'wait').length);
        assert.equal(await card.locator('.wh-missing').count(), Number(data.course_missing > 0));
        assert.equal(await card.locator('.wh-move').count(), 2);
        for (const [i, move] of moves.entries()) {
          const href = new URL(await card.locator('.wh-move').nth(i).getAttribute('href'), origin);
          assert.equal(href.searchParams.get('topic'), topics[i].id);
          assert.equal(href.searchParams.get('message'), move.root_id);
        }
        assert.equal(await card.locator('a.wh-tile').count(), 9);
        assert.equal(await card.locator('a.wh-tile[data-waiting]').count(), 2);
        assert.ok(await card.locator('a.wh-tile[data-working]').count());
        assert.ok(await card.locator('.wh-person').count());
        assert.equal(await card.locator('.wh-question').count(), 2);
        assert.ok((await card.locator('.wh-waits').textContent()).includes(question));
        assert.equal(await card.locator('button[data-answer]').count(), 2);
        assert.equal(await card.locator('button[data-option]').count(), 2);
        await checkWheelhouseLabels(card);
        assert.doesNotMatch(await card.textContent(), /pulse/i);
        assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1 &&
          node.getBoundingClientRect().right <= innerWidth + 1 && node.getBoundingClientRect().left >= -1));
        await page.screenshot({ path: join(out, prefix + '-page.png'), animations: 'disabled' });
        const close = page.getByRole('button', { name: 'Close For you', exact: true });
        if (!phone && await close.isVisible()) await press(close);
        await card.screenshot({ path: join(out, prefix + '.png'), animations: 'disabled' });
        if (mode === 'topics' && look === 'black') {
          await press(card.getByRole('button', { name: 'All topics' }));
          await page.locator('a.outcome-topic-card:focus').waitFor();
        }
        if (mode === 'topics' && look === 'paper') {
          const panel = page.locator('#target-panel');
          await press(panel.locator('[data-key="write-open"]'));
          const writer = panel.locator('textarea.tg-write-text');
          assert.equal(await writer.inputValue(), target + '\nCheck again on Friday.');
          await press(panel.getByRole('button', { name: 'Cancel', exact: true }));
          await writer.waitFor({ state: 'detached' });
        }
        if (mode === 'pipeline' && phone && look === 'paper') {
          await press(card.locator('.wh-heartbeat'));
          await press(card.getByRole('menuitemradio', { name: /After activity/ }));
          await card.getByRole('button', { name: /Wheelhouse updates · After activity/ }).waitFor();
          assert.equal((await read()).heartbeat.cadence, 'after_activity');
          await press(card.getByRole('button', { name: 'Update now' }));
          await card.locator('.wh-update .item-waiting').waitFor();
          assert.equal((await read()).refresh.pending, true);
          await checkWheelhouseLabels(card);
          await press(card.locator('button[data-option="North"]'));
          await card.locator('button[data-option]').first().waitFor({ state: 'detached' });
          assert.deepEqual((await read()).asks.map(ask => ask.message_id), [confirm.message_id]);
          await press(card.locator('button[data-answer="yes"]'));
          await card.locator('.wh-waits').waitFor({ state: 'detached' });
          assert.equal((await read()).asks.length, 0);
          for (const revision of [1, 2]) {
            const news = 'The rangers have the revised map, edition ' + revision + '.';
            await commit({ method: 'agent_outcome_pulse', sender: agent, revision, args: { headline: news, moves } });
            await card.locator('.wh-headline').filter({ hasText: news }).waitFor();
            await card.getByRole('button', { name: 'Update now' }).waitFor();
            await checkWheelhouseLabels(card);
          }
        }
        if (mode === 'pipeline' && !phone && look === 'paper') {
          const schedule = card.locator('.wh-heartbeat');
          await schedule.press('ArrowDown');
          const menu = card.getByRole('menu');
          await menu.waitFor();
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'detached' });
          assert.equal(await schedule.evaluate(button => button === document.activeElement), true);
          await press(card.getByRole('button', { name: 'Reply…', exact: true }));
          await page.waitForURL(url => url.searchParams.get('topic') === topics[3].id);
          assert.deepEqual(errors, []);
          console.log('PASS', prefix, 'Other opens the question in its topic');
          continue;
        }
        const tile = card.locator('a.wh-tile').first();
        const id = new URL(await tile.getAttribute('href'), origin).searchParams.get('topic');
        await press(tile);
        await page.waitForURL(url => url.searchParams.get('topic') === id);
        assert.deepEqual(errors, []);
        console.log('PASS', prefix, 'Course', data.course.length, 'Target, questions, Log, topic navigation');
      } catch (error) {
        await page.screenshot({ path: join(out, prefix + '-failed.png') });
        console.error(prefix, await page.locator('#outcome-wheelhouse').allTextContents(), errors);
        throw error;
      } finally { await page.close(); }
    }
  }
  // A new revision changes the actor's source without changing the outcome.
  // The old permission must not stay actionable after its wording changes.
  const original = 'May I add the closing time?';
  const editAsk = await post(4, original, 0, { intent: 'ask', addressees: [actor], go_ahead: true,
    divergence_reason: 'Separate closing decision.', ask_wait: { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text: original, options: [], default: null, reason: 'Approval is needed.' },
    ] } });
  const reader = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    reader.setDefaultTimeout(10000);
    await reader.goto(origin + '/?workspace=w1');
    const row = reader.locator('#outcome-wheelhouse .wh-wait[data-ask="' + editAsk.message_id + '"]');
    const yes = row.locator('button[data-answer="yes"]');
    await yes.waitFor();
    const close = reader.getByRole('button', { name: 'Close For you', exact: true });
    if (await close.isVisible()) await close.click();
    const changed = 'May I add the holiday closing time instead?';
    await commit({ method: 'agent_edit', sender: agent, message_id: editAsk.message_id, body: changed });
    await yes.waitFor({ state: 'detached' });
    await row.locator('.wh-question').filter({ hasText: changed }).waitFor();
    await row.locator('.wh-open').waitFor();
    console.log('PASS', engine, 'live edit retires old permission with For you closed');
  } finally { await reader.close(); }
  // Change just the actor-side source of each line. The page stays open and
  // the original summary stays published throughout.
  await pipeline('pipeline.configure', { enabled: false });
  const before = await read();
  assert.equal(before.course_kind, 'topics');
  const plain = await commit({ method: 'agent_message', sender: 'person', whole_topic: true,
    topic_id: topics[5].id, body: 'First aid is near the gate.' });
  const livePage = await browser.newPage();
  try {
    livePage.setDefaultTimeout(10000);
    await livePage.goto(origin + '/?workspace=w1');
    const card = livePage.locator('#outcome-wheelhouse .wheelhouse');
    const step = id => card.locator('[data-wh-focus="course:' + id + '"]');
    const tile = card.locator('[data-wh-focus="tile-' + topics[5].id + '"]');
    await tile.filter({ hasText: 'First aid is near the gate.' }).waitFor();
    await step(moves[0].root_id).filter({ hasText: 'Print the new map.' }).waitFor();
    assert.equal(await step(plain.message_id).count(), 0);
    const change = async (kind, id, request) => {
      const seen = livePage.waitForResponse(async response => {
        if (!response.url().endsWith('/api/view')) return false;
        const query = response.request().postDataJSON();
        if (query.name !== 'changes' || query.args.scope.kind !== 'actor') return false;
        return (await response.json()).items?.some(row => row.resource_kind === kind && row.resource_id === id);
      });
      await Promise.all([seen, commit(request)]);
    };
    const cover = (sender, topic, message_id, next) => change('acts', topic.id, {
      method: 'stack_act', sender, message_id, kind: 'stack.cover',
      args: { nature: 'Build', sections: { how: '| Slot | Work |\n| --- | --- |\n| Next | ' + next + ' |' } },
    });
    for (const revision of [1, 2]) {
      const body = 'First aid is at post ' + revision + '.';
      await change('edit', plain.message_id, { method: 'agent_edit', sender: actor,
        message_id: plain.message_id, revision, body });
      await tile.locator('.wh-tile-stage').filter({ hasText: body }).waitFor();
      assert.ok((await tile.getAttribute('aria-label')).includes(body));
      await checkWheelhouseLabels(card);
    }
    console.log('PASS', engine, 'plain edits replace tile text and accessible name without a tooltip');
    for (const next of ['Print the north map.', 'Print the south map.']) {
      await cover(agent, topics[0], moves[0].root_id, next);
      await step(moves[0].root_id).filter({ hasText: next }).waitFor();
    }
    console.log('PASS', engine, 'cover-only edits replace Course twice');
    const added = 'Restock the first aid tent.';
    await cover(actor, topics[5], plain.message_id, added);
    await step(plain.message_id).filter({ hasText: added }).waitFor();
    assert.equal((await read()).pulse.revision, before.pulse.revision);
    console.log('PASS', engine, 'a topic gains its first Course step without a new summary');
  } finally { await livePage.close(); }

  await commit({ method: 'item_738_end', state: 'archived' });
  for (const width of widths) for (const look of looks) {
    const archived = await outcomePage(browser, width, look);
    try {
      await archived.goto(origin + '/?workspace=w1');
      const card = cardFor(archived);
      await card.locator('.wh-headline').waitFor();
      await checkOutcomeHeader(card, width === 390, false);
      assert.equal(await archived.locator('html').getAttribute('data-look'), look);
      assert.equal(await card.locator('.wh-heartbeat, .wh-update, .wh-next').count(), 0);
      assert.equal(await card.locator('[title], title').count(), 0);
      assert.equal(await archived.locator('#target-panel').isVisible(), true);
      await card.screenshot({ path: join(out, [engine, 'read-only', width, look].join('-') + '.png') });
      console.log('PASS', engine, width, look, 'archived outcome retains the card without an empty header');
    } finally { await archived.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
