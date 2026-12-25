// Run from either checkout with OUTPUT, chromium|webkit and optionally "control".
// Each visit uses the real API, the reader's own Dock and the served startup bundle.
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
const before = mode === 'control';
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse.css', 'wheelhouse-map.mjs', 'wheelhouse-heartbeat.mjs']);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const setOrder = async (enabled, order_revision) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'dossier_order.set', target: {}, args: { enabled },
      expected: { order_revision, authority: { authority_id, authority_epoch } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.revision;
  };
  const revision = await setOrder(true, 0);
  const commit = async args => {
    const reply = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(reply.status, 'committed', JSON.stringify(reply.error));
    return reply.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const headline = 'The west trail is open and repairs are underway on the east bridge.';
  const titles = ['Signage at Oak Hill', 'River crossing', 'First aid kits', 'Bridge decking',
    'Volunteer training', 'Campsite map', 'Ranger handover', 'Winter trail survey'];
  async function seed(topic_id, state) {
    const [seeded] = await control({ method: 'navigation_topics',
      topics: [{ id: topic_id, title: 'Trail maintenance', participants: [agent] }] });
    assert.equal(seeded.status, 'committed');
    const ids = [];
    for (const [i, body] of [...titles, 'Camp permits', 'Ridge map'].entries()) {
      const { message_id } = await commit({ method: 'agent_message', sender: 'person', topic_id,
        at_ms: Date.now() - [21, 19, 13, 13, 12, 11, 6, 5, 5, 3][i] * 3600000, whole_topic: true, read: true, body });
      ids.push(message_id);
      if (i >= titles.length) continue;
      await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id,
        args: { nature: 'Tracking', stands: 'Preparing for winter',
          sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | Check near the lodge |\n| Next | Walk the trail |' }, waiting: [] } });
    }
    if (state === 'busy') for (const [text, permission] of [
      ['Which **trail** should reopen first?', false], ['Send the updated map to the rangers?', true],
    ]) await commit({ method: 'agent_message', sender: agent, topic_id, body: text, read: true, whole_topic: true,
      post_args: { intent: 'ask', addressees: [actor], go_ahead: permission, divergence_reason: 'A separate trail decision.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text,
          options: permission ? [] : ['North', 'South'], default: permission ? null : 'North',
          reason: permission ? 'The rangers need your approval.' : null }] } } });
    if (state === 'busy' || state === 'caught') await commit({
      method: 'agent_pulse', topic_id, revision: 0, sender: agent, args: { headline, moves: [] } });
    if (state === 'archive') await commit({ method: 'topic_state', topic_id, args: { archived: true } });
    return ids;
  }

  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  async function run(width, look, state, feed = false) {
    const phone = width === 390;
    const key = [width, look, state, ...(feed ? ['feed'] : [])].join('-');
    const topic = 'trails-' + key;
    const ids = await seed(topic, state);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8500);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const faults = [], calls = [], updates = [];
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path === '/api/view') calls.push(req.postDataJSON().name);
      if (path === '/api/command' && req.postDataJSON()?.kind === 'topic.pulse_refresh')
        updates.push(req.postDataJSON().expected.pulse_revision);
    });
    const press = locator => phone ? locator.tap() : locator.click();
    const host = feed ? '#feed-wheelhouse' : '#messages';
    const card = page.locator(host + ' .wheelhouse');
    const row = card.locator('.wh-moving-row');
    const center = page.locator('#messages [data-center-dossier]:visible');
    const close = center.locator('button[data-center-put-away]');
    const status = card.locator('.wh-status');
    const shot = suffix => page.screenshot({ path: join(out, key + suffix + '.png'), animations: 'disabled' });
    try {
      await page.goto(origin + '/?topic=' + topic);
      await verifyPencilBuild(page, build);
      if (state === 'busy' && !feed) {
        for (let i = 0; i < 2; i++) {
          const arrival = before ? page.locator('[data-dossier-arrival]:visible') : close;
          await close.or(arrival).or(card).first().waitFor();
          if (await card.isVisible()) break;
          if (before && await arrival.isVisible()) await press(arrival);
          await close.waitFor();
          const selected = await center.getAttribute('data-dossier');
          await press(close);
          await page.locator('#messages [data-center-dossier][data-dossier="' + selected + '"]').waitFor({ state: 'hidden' });
        }
      }
      if (before && state === 'archive') await page.locator('.one-dossier-caught-up').waitFor();
      else await (before ? card : row.first()).waitFor();
      const dismiss = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await dismiss.isVisible()) await press(dismiss);
      await page.evaluate(async () => {
        await document.fonts.ready;
        document.querySelector('#messages')?.closest('.scroll')?.scrollTo(0, 0);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const snapshot = await page.evaluate(host => {
        const card = document.querySelector(host + ' .wheelhouse');
        const visible = selector => [...document.querySelectorAll(selector)].some(node => node.getClientRects().length);
        const box = selector => card?.querySelector(selector)?.getBoundingClientRect();
        const style = card && getComputedStyle(card);
        const title = card?.querySelector('.wh-headline');
        return {
          status: card?.querySelector('.wh-status')?.innerText, rows: card?.querySelectorAll('.wh-moving-row').length,
          old: visible('.wh-mark, .wh-map, .wh-chart, .wh-toggle, .wh-counts, .one-dossier-caught-up, .wh-people, .wh-heading'),
          chips: visible('.topic-header-wait, #phone-for-you'), tooltips: card?.querySelectorAll('[title]').length,
          frame: style && [style.borderTopWidth, style.backgroundImage, style.backgroundColor, style.boxShadow],
          overflow: card && card.scrollWidth - card.clientWidth,
          update: box('.wh-update')?.toJSON(), graph: box('.wh-summary > svg')?.toJSON(),
          byline: box('.wh-byline')?.toJSON(), headline: box('.wh-headline')?.toJSON(), width: card?.clientWidth,
          lines: title && title.clientHeight / parseFloat(getComputedStyle(title).lineHeight),
        };
      }, host);
      await shot('');
      results.push({ key, snapshot, calls, faults, updates });
      console.log(key, snapshot.status, snapshot.rows, 'old UI', snapshot.old, 'chips', snapshot.chips);
      if (before) {
        assert.ok(snapshot.old);
        return;
      }
      assert.equal(snapshot.old, false);
      assert.equal(snapshot.chips, state === 'busy');
      assert.equal(snapshot.tooltips, 0);
      assert.ok(snapshot.overflow <= 1);
      assert.deepEqual(snapshot.frame, ['0px', 'none', 'rgba(0, 0, 0, 0)', 'none']);
      assert.equal(snapshot.rows, 6);
      assert.ok(!calls.includes('releases'));
      assert.equal(snapshot.status.replace(/\s+/g, ' '), state === 'busy' ? '2 questions for you' : '✓ All clear');
      assert.equal(await card.locator('.wh-depth').innerText(), 'Dive deeper ›');
      const firstLine = async () => (await card.locator('.wh-first').innerText()).replace(/\s+/g, ' ').replace(/\s*Dive deeper ›$/, '');
      if (state === 'archive') {
        assert.equal(await card.locator('.wh-update, .wh-heartbeat').count(), 0);
        assert.equal(await firstLine(), 'No summary of this topic yet');
        return;
      }
      if (phone) assert.ok(snapshot.update.height >= 44 && snapshot.update.width >= 44);
      assert.ok((await row.allTextContents()).every(title => titles.includes(title)));
      if (state === 'fresh') {
        assert.equal(await firstLine(), 'No summary of this topic yet · Start · After activity · hourly');
        for (let i = 0; i < 2; i++) {
          await press(card.getByRole('button', { name: 'Summary updates · After activity · hourly' }));
          await card.getByRole('menuitemradio', { name: /By hand/ }).waitFor();
          const menu = await card.getByRole('menu').boundingBox();
          const button = await card.locator('.wh-heartbeat').boundingBox();
          assert.ok(menu.x <= button.x + button.width && menu.x + menu.width >= button.x);
          assert.ok(menu.x >= 0 && menu.x + menu.width <= width);
          await page.keyboard.press('Escape');
          await card.getByRole('menu').waitFor({ state: 'hidden' });
        }
      } else {
        assert.equal(await card.locator('.wh-headline').textContent(), headline);
        assert.ok(snapshot.lines <= 2.05);
        if (phone) assert.ok(snapshot.graph.width >= snapshot.width - 1 && snapshot.graph.y >= snapshot.byline.bottom);
        else if (feed) assert.ok(snapshot.graph.x > snapshot.byline.right);
        else assert.ok(snapshot.graph.x > snapshot.headline.right && snapshot.graph.bottom <= snapshot.byline.top + 1);
      }
      if (state === 'busy') {
        await card.locator('.wh-question strong').waitFor();
        await card.locator('button[data-answer=yes]').waitFor();
        await press(card.locator('button[data-option="North"]'));
        await status.filter({ hasText: '1 question for you' }).waitFor();
        await press(card.locator('button[data-answer=yes]'));
        await card.locator('.wh-clear').waitFor();
        await page.locator('.topic-header-wait:visible, #phone-for-you:visible').waitFor({ state: 'hidden' });
      }
      if (feed) {
        await page.locator('#topic-target:visible').waitFor();
        await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: ids[9],
          args: { nature: 'Tracking', stands: 'Mapping the ridge',
            sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | Mark the ridge |\n| Next | Walk it |' }, waiting: [] } });
        await row.filter({ hasText: 'Ridge map' }).waitFor();
      }
      if (state === 'caught') {
        for (const reply_to of [ids[0], ids[8]]) await commit({ method: 'agent_message', sender: agent,
          topic_id: topic, whole_topic: true, body: 'A trail update is ready.',
          post_args: { reply_to, reply_without_quote: 'Update for this trail.', addressees: [actor], intent: 'tell' } });
        await card.locator('.wh-moving-row[data-unread]').nth(1).waitFor();
        assert.equal(await card.locator('.wh-moving-row[data-unread]').count(), 2);
        assert.deepEqual(new Set((await row.allTextContents()).slice(0, 2)), new Set([titles[0], 'Camp permits']));
        const folders = await row.evaluateAll(links => links.map(link => {
          const icons = link.querySelectorAll('svg[data-glyph="dossier"][aria-hidden="true"]');
          return [icons.length, icons[0]?.getBoundingClientRect().width, getComputedStyle(link, '::before').content];
        }));
        assert.deepEqual(folders, Array.from({ length: 6 }, () => [1, 14, 'none']));
        assert.equal(await card.locator('.wh-more').innerText(), '2 more in Dossiers ›');
        await shot('-unread');
        await press(card.locator('.wh-show-all'));
        await row.nth(8).waitFor();
        const footer = card.locator('.wh-more');
        assert.match(await footer.innerText(), /^\d+ more in Dossiers ›$/);
        for (let i = 0; i < 2; i++) {
          await press(footer);
          await page.locator('#open-dossiers-popup[open]').waitFor();
          await page.keyboard.press('Escape');
          await page.locator('#open-dossiers-popup[open]').waitFor({ state: 'hidden' });
        }
        // An unread Open dossier leaves Moving as its read receipt lands.
        // Select by identity across that reorder, never by a changing index.
        for (const id of [ids[8], ids[7]]) {
          await press(card.locator('.wh-moving-row[data-wh-focus="moving:' + id + '"]'));
          await page.locator('#messages [data-center-dossier][data-dossier="' + id + '"]').waitFor();
          assert.equal(await card.count(), 0);
          await press(close);
          await row.first().waitFor();
        }
      }
      if (state !== 'busy') {
        await press(card.getByRole('button', { name: state === 'fresh' ? 'Start summary' : 'Update now', exact: true }));
        await card.locator('.wh-update .item-waiting').waitFor();
        assert.deepEqual(updates, [state === 'fresh' ? 0 : 1]);
      }
      assert.deepEqual(faults, []);
    } catch (error) {
      await shot('-error');
      console.error(key, faults, (await page.locator('body').innerText()).slice(-1250));
      throw error;
    } finally { await page.close(); }
  }
  for (const width of [390, 1280]) for (const look of ['black', 'paper'])
    for (const state of ['caught', 'fresh', 'busy', 'archive']) await run(width, look, state);
  await setOrder(false, revision);
  await commit({ method: 'targets', kind: 'target.propose', args: { text: 'The trail map reaches every ranger.' } });
  for (const width of [390, 1280]) await run(width, 'black', 'busy', true);
  // The first forty Dock rows have six Working and 34 quiet roots. An
  // unread reply on the next page must beat all six, including after a
  // live invalidation. Two older questions retain their own answer fences.
  async function pagedFeed(width) {
    const phone = width === 390, topic_id = 'older-questions-' + width;
    const [seeded] = await control({ method: 'navigation_topics',
      topics: [{ id: topic_id, title: 'Trail conditions', participants: [agent] }] });
    assert.equal(seeded.status, 'committed');
    for (const [text, permission] of [['Which trail?', false], ['Send the map?', true]]) {
      await commit({ method: 'agent_message', sender: agent, topic_id, body: text, read: true, whole_topic: true,
        post_args: { intent: 'ask', addressees: [actor], go_ahead: permission, divergence_reason: 'Separate question.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text,
            options: permission ? [] : ['North', 'South'], default: permission ? null : 'North',
            reason: permission ? 'Approve the route.' : null }] } } });
    }
    const post = async body => (await commit({ method: 'agent_message', sender: 'person', topic_id, body,
      whole_topic: true, read: true })).message_id;
    const old = await post('Lower bridge repairs');
    for (let i = 0; i < 34; i++) await post('Trail report ' + (i + 1));
    for (const title of titles.slice(0, 6)) await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover',
      message_id: await post(title), args: { nature: 'Tracking', stands: 'Preparing for winter',
        sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | Clear the trail |\n| Next | Walk it |' }, waiting: [] } });
    await commit({ method: 'agent_pulse', topic_id, revision: 0, sender: agent, args: { headline, moves: [] } });
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const faults = [], reads = [];
    const key = width + '-older-feed';
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/view') return;
      const { name, args } = request.postDataJSON();
      if (name === 'topic_open_dossiers' && args.topic_id === topic_id) reads.push(args);
    });
    const press = el => phone ? el.tap() : el.click();
    const card = page.locator('#feed-wheelhouse .wheelhouse');
    const row = card.locator('.wh-moving-row'), footer = card.locator('.wh-more');
    const answers = card.locator('.wh-status');
    try {
      await page.goto(origin + '/?topic=' + topic_id);
      await verifyPencilBuild(page, build);
      await answers.filter({ hasText: '2 questions for you' }).waitFor();
      const dismiss = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await dismiss.isVisible()) await press(dismiss);
      await row.nth(5).waitFor();
      assert.equal(await row.count(), 6);
      assert.equal(await card.locator('.wh-show-all').count(), 0);
      const opening = reads.length;
      await commit({ method: 'agent_message', sender: agent, topic_id, whole_topic: true, body: 'The bridge is clear.',
        post_args: { reply_to: old, reply_without_quote: 'An update on the older route.', addressees: [actor], intent: 'tell' } });
      await card.locator('[data-unread][data-wh-focus="moving:' + old + '"]').waitFor();
      assert.equal(await row.first().innerText(), 'Lower bridge repairs');
      assert.equal(await answers.innerText(), '2 questions for you');
      assert.equal(await footer.innerText(), '37 more in Dossiers ›');
      assert.equal(reads.some(args => args.cursor), false, JSON.stringify(reads));
      await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
      await press(card.getByRole('button', { name: 'Show all', exact: true }));
      await row.nth(6).waitFor();
      assert.equal(await row.count(), 7);
      assert.equal(await row.first().innerText(), 'Lower bridge repairs');
      assert.equal(reads.some(args => args.cursor), false);
      const refreshed = reads.slice(opening);
      for (let i = 0; i < 2; i++) {
        await press(footer);
        await page.locator('#open-dossiers-popup[open]').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('#open-dossiers-popup').waitFor({ state: 'hidden' });
      }
      await press(card.locator('button[data-option="North"]'));
      await answers.filter({ hasText: '1 question for you' }).waitFor();
      await press(card.locator('button[data-answer=yes]'));
      await card.locator('.wh-clear').waitFor();
      assert.deepEqual(faults, []);
      results.push({ key, old, refreshed, reads, status: await answers.innerText() });
      console.log(key, 'oldest first, seven expanded, footer opened twice, 2 → 1 → 0', refreshed.length);
    } catch (error) {
      await page.screenshot({ path: join(out, key + '-error.png') });
      console.error(key, faults, reads.slice(-4), (await card.allTextContents()).join('').slice(-500));
      throw error;
    } finally { await page.close(); }
  }
  if (!before) for (const width of [390, 1280]) await pagedFeed(width);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  assert.equal((await exit).code, 0, errors());
}
