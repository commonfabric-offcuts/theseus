// Run with OUTPUT, chromium|webkit and optionally "control" or "live".
// "live" captures the 375 px Feed fixture on a release without the compact card.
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
const live = mode === 'live';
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
  const actionGeometry = card => card.evaluate(panel => {
    const bounds = panel.getBoundingClientRect();
    const content = panel.querySelector('.wh-summary-body');
    const buttons = ['.wh-show-all', '.wh-more'].map(selector => {
      const el = panel.querySelector(selector), rect = el?.getBoundingClientRect();
      return rect?.height ? { ...rect.toJSON(), inside: rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1,
        hit: el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)) } : null;
    });
    const title = panel.querySelector('.wh-status');
    const summary = title.getBoundingClientRect();
    const before = content.scrollTop;
    content.scrollTop += 50;
    const scrolled = content.scrollTop !== before;
    content.scrollTop = before;
    const shown = [...panel.children].filter(child =>
      !child.matches('.wh-moving-actions') && child.getClientRects().length).map(child => child.className);
    const heading = document.createRange();
    heading.selectNodeContents(title);
    const headingRect = heading.getBoundingClientRect();
    const action = panel.querySelector('.wh-moving-actions').getBoundingClientRect();
    const slotBottom = panel.parentElement.querySelector(':scope > .feed-summary-space').getBoundingClientRect().bottom;
    return { buttons, summaryBottom: summary.bottom, scrolled, shown, headingTop: headingRect.top,
      headingBottom: headingRect.bottom, bodyTop: summary.top, actionTop: action.top,
      actionBottom: action.bottom, cardBottom: bounds.bottom, slotBottom,
      actionDocumentTop: action.top + window.scrollY, scrollHeight: content.scrollHeight, clientHeight: content.clientHeight };
  });
  const checkActionTargets = ({ buttons: [expand, dock], summaryBottom, scrolled, shown, headingTop,
    headingBottom, bodyTop, actionTop, actionBottom, cardBottom, slotBottom }) => {
    assert.ok(expand?.inside && dock?.inside && expand.hit && dock.hit, 'both actions can be tapped without scrolling');
    assert.ok([expand, dock].every(box => box.height >= 44 && box.width >= 44), 'both actions have full touch size');
    assert.ok(Math.abs(expand.y - dock.y) <= 1 && expand.right <= dock.x, 'Show all and Dossiers share the reserved row');
    assert.ok(Math.abs(actionTop - summaryBottom) <= 1, 'the action row follows the heading immediately');
    assert.equal(scrolled, false, 'the first-visit summary cannot scroll inside its slot');
    assert.deepEqual(shown, ['wh-status'], 'the compact summary shows only the question heading');
    assert.ok(headingTop >= bodyTop - 1 && headingBottom <= actionTop + 1, 'the full heading fits on its line');
    assert.ok(Math.abs(slotBottom - cardBottom) <= 1, 'the placeholder and card end at the same height');
    assert.ok(Math.abs(cardBottom - actionBottom) <= 1, 'the compact card ends at its action row');
  };
  async function run(width, look, state, feed = false, touch = width <= 760) {
    const phone = width <= 760;
    const key = [width, look, state, ...(feed ? ['feed'] : []), ...(touch && !phone ? ['touch'] : [])].join('-');
    const topic = 'trails-' + key;
    const ids = await seed(topic, state);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: touch, hasTouch: touch, reducedMotion: 'reduce' });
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
    const press = locator => touch ? locator.tap() : locator.click();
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
      else await (before ? card : row.first()).waitFor({ state: !before && feed && phone ? 'attached' : 'visible' });
      const dismiss = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await dismiss.isVisible()) await press(dismiss);
      await page.evaluate(async () => {
        await document.fonts.ready;
        document.querySelector('#messages')?.closest('.scroll')?.scrollTo(0, 0);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const readSnapshot = () => page.evaluate(host => {
        const card = document.querySelector(host + ' .wheelhouse');
        const visible = selector => [...document.querySelectorAll(selector)].some(node => node.getClientRects().length);
        const box = selector => card?.querySelector(selector)?.getBoundingClientRect();
        const style = card && getComputedStyle(card);
        const title = card?.querySelector('.wh-headline');
        const firstDossier = [...document.querySelectorAll('#messages .reply-stack')]
          .find(stack => stack.getBoundingClientRect().height > 0);
        const dossierBounds = firstDossier?.getBoundingClientRect();
        const tabBounds = firstDossier?.querySelector('.stack-head')?.getBoundingClientRect();
        const dossierTop = tabBounds?.height ? Math.min(dossierBounds.top, tabBounds.top) : dossierBounds?.top;
        const dossierGap = firstDossier ? parseFloat(getComputedStyle(firstDossier).marginBottom) : null;
        const summaryEnd = box('.wh-moving-actions')?.bottom ?? card?.getBoundingClientRect().bottom;
        const questionsEnd = box('.wh-waits')?.bottom;
        return {
          status: card?.querySelector('.wh-status')?.innerText, rows: card?.querySelectorAll('.wh-moving-row').length,
          old: visible('.wh-mark, .wh-map, .wh-chart, .wh-toggle, .wh-counts, .one-dossier-caught-up, .wh-people, .wh-heading'),
          chips: visible('.topic-header-wait, #phone-for-you'), tooltips: card?.querySelectorAll('[title]').length,
          frame: style && [style.borderTopWidth, style.backgroundImage, style.backgroundColor, style.boxShadow],
          overflow: card && card.scrollWidth - card.clientWidth,
          update: box('.wh-update')?.toJSON(), graph: box('.wh-summary > svg')?.toJSON(),
          byline: box('.wh-byline')?.toJSON(), headline: box('.wh-headline')?.toJSON(), width: card?.clientWidth,
          lines: title && title.clientHeight / parseFloat(getComputedStyle(title).lineHeight),
          dossierTop, dossierGap, summaryEnd, questionsEnd, gapBelowSummary: dossierTop - summaryEnd,
          gapBelowQuestions: dossierTop - questionsEnd,
        };
      }, host);
      const snapshot = await readSnapshot();
      await shot('');
      if (!before && !live && feed && phone) snapshot.summaryActions = await actionGeometry(card);
      results.push({ key, snapshot, calls, faults, updates });
      console.log(key, snapshot.status, snapshot.rows, 'old UI', snapshot.old, 'chips', snapshot.chips);
      if (before) {
        assert.ok(snapshot.old);
        return;
      }
      if (touch && !phone) {
        const layout = await page.evaluate(() => ({
          coarse: matchMedia('(pointer: coarse)').matches,
          compact: document.querySelector('#feed-wheelhouse').hasAttribute('data-fixed-feed-summary'),
        }));
        assert.deepEqual(layout, { coarse: true, compact: false }, 'a wide touch Feed keeps the full summary');
      }
      if (live) {
        assert.equal(snapshot.status, '2 questions for you');
        assert.ok(Number.isFinite(snapshot.gapBelowQuestions), 'Live shows the question block and the first dossier');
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
      let expanded = snapshot;
      if (snapshot.summaryActions) {
        checkActionTargets(snapshot.summaryActions);
        assert.ok(Number.isFinite(snapshot.dossierGap) && Math.abs(snapshot.gapBelowSummary - snapshot.dossierGap) <= 1,
          'the first dossier follows the compact actions at the normal Feed gap');
        await press(card.getByRole('button', { name: 'Show all', exact: true }));
        await card.locator('.wh-depth:visible').waitFor();
        expanded = await readSnapshot();
      }
      assert.equal(await card.locator('.wh-depth').innerText(), 'Dive deeper ›');
      const firstLine = async () => (await card.locator('.wh-first').innerText()).replace(/\s+/g, ' ').trim().replace(/\s*Dive deeper ›$/, '');
      if (state === 'archive') {
        assert.equal(await card.locator('.wh-update, .wh-heartbeat').count(), 0);
        assert.equal(await firstLine(), 'No summary of this topic yet');
        return;
      }
      if (phone) assert.ok(expanded.update.height >= 44 && expanded.update.width >= 44);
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
        assert.ok(expanded.lines <= 2.05);
        if (phone) assert.ok(expanded.graph.width >= expanded.width - 1 && expanded.graph.y >= expanded.byline.bottom);
        else if (feed) assert.ok(snapshot.graph.x > snapshot.byline.right);
        else assert.ok(snapshot.graph.x > snapshot.headline.right && snapshot.graph.bottom <= snapshot.byline.top + 1);
      }
      if (state === 'busy') {
        await card.locator('.wh-question strong').first().waitFor();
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
        const ridge = row.filter({ hasText: 'Ridge map' });
        await ridge.waitFor({ state: phone ? 'attached' : 'visible' });
        if (phone && !await ridge.isVisible()) await press(card.getByRole('button', { name: 'Show all', exact: true }));
        await ridge.waitFor();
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
  if (!live) for (const width of [390, 1280]) for (const look of ['black', 'paper'])
    for (const state of ['caught', 'fresh', 'busy', 'archive']) await run(width, look, state);
  await setOrder(false, revision);
  await commit({ method: 'targets', kind: 'target.propose', args: { text: 'The trail map reaches every ranger.' } });
  for (const width of live ? [375] : [375, 390, 1280]) await run(width, 'black', 'busy', true);
  if (!before) await run(375, 'paper', 'busy', true);
  if (!before && !live) await run(1280, 'black', 'busy', true, true);
  // The first forty Dock rows have six Working and 34 quiet roots. An
  // unread reply on the next page must beat all six, including after a
  // live invalidation. Two older questions retain their own answer fences.
  async function pagedFeed(width) {
    const phone = width < 760, topic_id = 'older-questions-' + width;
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
    const quiet = await post('Stream gauges');
    for (let i = 0; i < 33; i++) await post('Trail report ' + (i + 1));
    for (const title of titles.slice(0, 6)) await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover',
      message_id: await post(title), args: { nature: 'Tracking', stands: 'Preparing for winter',
        sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | Clear the trail |\n| Next | Walk it |' }, waiting: [] } });
    await commit({ method: 'agent_pulse', topic_id, revision: 0, sender: agent, args: { headline, moves: [] } });
    const page = await browser.newPage({ viewport: { width, height: width === 375 ? 667 : phone ? 844 : 1000 },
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
      const initialRowState = phone ? 'attached' : 'visible';
      await row.nth(5).waitFor({ state: initialRowState });
      assert.equal(await row.count(), 6);
      if (!phone) assert.equal(await card.locator('.wh-show-all').count(), 0);
      const opening = reads.length;
      await commit({ method: 'agent_message', sender: agent, topic_id, whole_topic: true, body: 'The bridge is clear.',
        post_args: { reply_to: old, reply_without_quote: 'An update on the older route.', addressees: [actor], intent: 'tell' } });
      await card.locator('[data-unread][data-wh-focus="moving:' + old + '"]').waitFor({ state: initialRowState });
      assert.equal(await (phone ? row.first().textContent() : row.first().innerText()), 'Lower bridge repairs');
      assert.equal(await answers.innerText(), '2 questions for you');
      assert.equal(await footer.innerText(), '37 more in Dossiers ›');
      assert.equal(reads.some(args => args.cursor), false, JSON.stringify(reads));
      const show = card.getByRole('button', { name: 'Show all', exact: true });
      const visibleRows = await row.evaluateAll(links => links.filter(link => link.getClientRects().length).length);
      const summaryActions = phone ? await actionGeometry(card) : null;
      if (summaryActions) checkActionTargets(summaryActions);
      await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
      await press(show);
      await row.nth(6).waitFor();
      assert.equal(await row.count(), 7);
      assert.equal(await row.first().innerText(), 'Lower bridge repairs');
      assert.equal(await row.nth(visibleRows).evaluate(link => document.activeElement === link), true,
        'Show all focuses the first newly exposed title');
      let expandedSummary;
      if (phone) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const expandedActions = await actionGeometry(card);
        assert.ok(Math.abs(expandedActions.actionDocumentTop - summaryActions.actionDocumentTop) <= 1,
          'the action row stays in place in the document when details open');
        assert.ok(Math.abs(expandedActions.actionTop - summaryActions.actionTop) <= 1,
          'Show all keeps the action row in the same place in the viewport');
        expandedSummary = await card.locator('.wh-summary-body').evaluate(body => ({
          overflow: getComputedStyle(body).overflowY, clientHeight: body.clientHeight, scrollHeight: body.scrollHeight,
        }));
        expandedSummary.actionTop = expandedActions.actionTop;
        expandedSummary.actionDocumentTop = expandedActions.actionDocumentTop;
        assert.equal(expandedSummary.overflow, 'visible', 'the expanded summary scrolls with the page');
        assert.ok(expandedSummary.clientHeight + 1 >= expandedSummary.scrollHeight);
        assert.ok(expandedSummary.clientHeight > summaryActions.clientHeight, 'Show all grows the summary slot');
        await page.screenshot({ path: join(out, key + '-expanded.png'), animations: 'disabled' });
      }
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
      let collapsedSummary, collapseTops;
      if (phone) {
        const host = page.locator('#feed-wheelhouse');
        const less = card.getByRole('button', { name: 'Show less', exact: true });
        if (width === 375) {
          await host.evaluate(feed => {
            const selector = '.wh-show-all[aria-expanded="true"]';
            const button = feed.querySelector(selector);
            const ancestors = new Set();
            for (let node = button; node; node = node.parentElement) ancestors.add(node);
            let removed = false;
            const recordRemoval = records => {
              removed ||= records.some(record => [...record.removedNodes].some(node => ancestors.has(node)));
            };
            const observer = new MutationObserver(recordRemoval);
            observer.observe(document, { childList: true, subtree: true });
            window.calmShowLessRefill = currentFeed => {
              recordRemoval(observer.takeRecords());
              observer.disconnect();
              return { same: !!button && currentFeed.querySelector(selector) === button,
                connected: button?.isConnected === true, removed };
            };
          });
        }
        await commit({ method: 'agent_message', sender: agent, topic_id, whole_topic: true, body: 'The gauges are readable.',
          post_args: { reply_to: quiet, reply_without_quote: 'A gauge reading.', addressees: [actor], intent: 'tell' } });
        const newRow = card.locator('[data-unread][data-wh-focus="moving:' + quiet + '"]');
        await newRow.waitFor({ state: 'visible' });
        if (width === 375) {
          assert.deepEqual(await host.evaluate(feed => window.calmShowLessRefill(feed)),
            { same: true, connected: true, removed: false },
            'the 375 px refresh leaves Show less and its ancestors mounted throughout repaint');
        }
        await host.evaluate(host => {
          // Measure the action that receives the real press and the next frame.
          const expanded = '.wh-show-all[aria-expanded="true"]';
          host.querySelector(expanded)?.scrollIntoView({ block: 'center', behavior: 'instant' });
          let pressTop = null, pressScroll = null;
          window.calmCollapseTops = null;
          host.addEventListener('pointerdown', event => {
            const pressed = event.target.closest(expanded);
            if (!pressed) return;
            pressTop = pressed.getBoundingClientRect().top;
            pressScroll = window.scrollY;
          }, { capture: true, once: true });
          host.addEventListener('click', event => {
            if (!event.target.closest(expanded)) return;
            requestAnimationFrame(() => {
              const next = host.querySelector('.wh-show-all[aria-expanded="false"]');
              window.calmCollapseTops = {
                pressTop, pressScroll, nextFrameTop: next?.getBoundingClientRect().top ?? null, nextFrameScroll: window.scrollY,
              };
            });
          }, { capture: true, once: true });
        });
        await press(less);
        await card.getByRole('button', { name: 'Show all', exact: true }).waitFor();
        collapseTops = await page.evaluate(() => new Promise(resolve => {
          requestAnimationFrame(() => resolve(window.calmCollapseTops));
        }));
        assert.ok(collapseTops, 'the next frame after Show less was recorded');
        console.log(key, 'Show less viewport tops', JSON.stringify(collapseTops));
        assert.equal(await newRow.count(), 1, 'Show less keeps the current Dock refill');
        collapsedSummary = await actionGeometry(card);
        assert.equal(collapsedSummary.scrolled, false);
      }
      assert.deepEqual(faults, []);
      results.push({ key, old, refreshed, reads, summaryActions, expandedSummary, collapsedSummary, collapseTops,
        status: await answers.innerText() });
      if (phone) assert.ok(collapseTops.pressTop !== null && collapseTops.nextFrameTop !== null &&
        Math.abs(collapseTops.nextFrameTop - collapseTops.pressTop) <= 1, 'Show less keeps the action row under the tap');
      console.log(key, 'oldest first, seven expanded, footer opened twice, 2 → 1 → 0', refreshed.length);
    } catch (error) {
      await page.screenshot({ path: join(out, key + '-error.png') });
      console.error(key, faults, reads.slice(-4), (await card.allTextContents()).join('').slice(-500));
      throw error;
    } finally { await page.close(); }
  }
  if (!before && !live) for (const width of [375, 390, 1280]) await pagedFeed(width);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  assert.equal((await exit).code, 0, errors());
}
