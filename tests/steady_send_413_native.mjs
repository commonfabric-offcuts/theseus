// Native regression for viewport ownership during Live updates and Send.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const engines = process.env.AIM_ENGINE ? [process.env.AIM_ENGINE] : ['chromium', 'webkit'];
const widths = process.env.AIM_WIDTH ? [Number(process.env.AIM_WIDTH)] : [390, 1280];
const baseline = process.argv.includes('--baseline');
const previewDir = process.env.AIM_RECORD_PREVIEW_DIR;
const recordTheme = process.env.AIM_RECORD_THEME ?? 'light';
const fieldEditor = 'aim-lead', trailLead = 'aim-spec';
const longNameAuthor = 'aim-ux';
const longAuthorName = 'Alexandria Montgomery-Williams '.repeat(10).trim();
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
let facts;
const card = (page, id) => page.locator('#messages .message-card[data-id="' + id + '"]');
const frames = page => page.evaluate(() => new Promise(resolve => {
  let remaining = 5;
  const tick = () => --remaining ? requestAnimationFrame(tick) : resolve();
  requestAnimationFrame(tick);
}));
const deferred = () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  return { release, waiting };
};
async function committed(request) {
  const receipt = await control(request).catch(error => {
    throw Error(`${request.method} ${request.operation_id}: ${error.message}`, { cause: error });
  });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}
function message(topic, key, args = {}) {
  return committed({ method: 'agent_message', source: 'topic', operation_id: topic + '-' + key,
    topic_id: topic, sender: facts.agent, body: 'Field notes ' + key,
    divergence_reason: 'Independent fixture note.', ...args });
}
async function seed(topic, withLongDossier, withRecord) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Viewport checks' }] });
  if (withRecord) for (let index = 0; index < 3; index++) {
    await message(topic, 'previous-' + index, { join: index === 0, read: true });
  }
  const items = [];
  for (let index = 0; index < 7; index++) {
    items.push(await message(topic, 'root-' + index, { join: index === 0 && !withRecord, read: true,
      ...(withRecord && index === 6 && { sender: 'person' }),
      // The separate legacy reading case exercises the uncovered dossier's
      // latest-and-unread view, which still opens the latest reply whole.
      ...(withLongDossier && index === 6 && { whole_topic: true, sender: 'person' }),
      body: (withRecord && index === 6 ? 'Riverside trail field guide' : 'Field note ' + index) + '\n\n' + 'A distinct paragraph to give the reader room to scroll. '.repeat(9) }));
  }
  if (withLongDossier) for (let index = 0; index < 4; index++) {
    await message(topic, 'long-reply-' + index, { reply_to: items[6].message_id, read: true,
      reply_without_quote: 'Fixture reply to the whole note.',
      body: 'Earlier reply ' + index + '\n\n' + 'A distinct paragraph to give the reader room to scroll. '.repeat(9) });
  }
  const root = items[6].message_id, replies = [];
  if (withRecord) {
    for (let index = 0; index < 16; index++) {
      replies.push(await message(topic, 'record-' + index, {
        sender: index % 2 ? trailLead : fieldEditor, join: index < 2, reply_to: root, read: true,
        reply_without_quote: 'Fixture reply to the whole note.',
        body: 'Site visit ' + (index + 1) + ' confirmed the trail signs.\n\n' +
          'We recorded the marker and sent the edit to the field team. '.repeat(5),
      }));
    }
    await committed({ method: 'stack_act', sender: fieldEditor, message_id: root, operation_id: topic + '-cover',
      kind: 'stack.birth', args: { reply_id: replies[0].message_id, nature: 'Question',
        stands: 'The field team has checked the route and updated the handout.',
        done_when: 'The route, trail markers, and printable handout agree.' } });
    await committed({ method: 'stack_act', sender: facts.actor, message_id: root, operation_id: topic + '-closed',
      kind: 'stack.level', args: { level: 'folded' } });
  }
  const latest = await message(topic, 'last-reply', { reply_to: root, read: true,
    ...(withRecord && { sender: fieldEditor }),
    reply_without_quote: 'Fixture reply to the whole note.',
    body: withRecord ? 'The new handout is ready for the field team.\n\n' +
      'The routes and turn-by-turn directions agree with the signs we saw at the trail. '.repeat(6) : 'The previous newest reply.' });
  return { items, root, latest, replies };
}
async function seedRecordRetention(topic) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Record reading checks' }] });
  for (let index = 0; index < 4; index++) {
    await message(topic, 'previous-' + index, { join: index === 0, read: true });
  }
  const { message_id: root } = await message(topic, 'root', { sender: 'person', whole_topic: true,
    read: true, body: 'Record reading test' });
  const older = await message(topic, 'older', { reply_to: root, reply_without_quote: 'Fixture reply.',
    body: 'The earlier reply holds the notes from the site visit.\n\n' +
      'We checked the trail and wrote down the marker at each junction.\n\n'.repeat(26) });
  const latest = await message(topic, 'latest', { reply_to: root, reply_without_quote: 'Fixture reply.',
    body: 'The latest reply confirms the handout arrived.' });
  await committed({ method: 'stack_act', kind: 'stack.level', sender: facts.actor, message_id: root,
    operation_id: topic + '-closed', args: { level: 'folded' } });
  return { root, older, latest };
}

async function seedCoverRevisions(topic) {
  const setup = await seedRecordRetention(topic);
  const write = (key, args) => committed({ method: 'stack_act', kind: 'stack.cover', sender: facts.agent,
    message_id: setup.root, operation_id: topic + '-' + key, args });
  const initial = await write('revisions-initial', { nature: 'Tracking', stands: 'The trail route is ready for review.',
    sections: { what: '| Item | State |\n| --- | --- |\n| Map | Ready |\n| Map | Ready |\n| Signs | Draft |' },
    note: 'Field team marked the last junction.' });
  const interleaved = await message(topic, 'between-cover-changes', { sender: trailLead, join: true,
    reply_to: setup.root, read: true, reply_without_quote: 'Fixture reply.',
    body: 'The revised route goes past the footbridge.\n\n' +
      'We checked the trail and wrote down the marker at each junction.\n\n'.repeat(18) });
  const revised = await write('revisions-section', { sections: { when: 'Saturday morning',
    what: '| Item | State |\n| --- | --- |\n| Checklist | Added |\n| Map | Ready |\n| Map | Ready |\n| Signs | Printed |' },
    note: 'The field team chose Saturday.' });
  return { ...setup, interleaved, initial, revised, write };
}

async function seedCoverRevisionReplyPage(topic) {
  const { root } = await seedRecordRetention(topic);
  const write = (note, sender = facts.agent, extra = {}) => committed({ method: 'stack_act', kind: 'stack.cover', sender,
    message_id: root, operation_id: topic + '-' + note, args: { nature: 'Tracking', note, ...extra } });
  const first = await write('Marked the crossing.', facts.agent, { stands: 'The routes and trail markers are ready to review.' });
  const boundary = await message(topic, 'older-boundary', { sender: trailLead, join: true, read: true, reply_to: root,
    reply_without_quote: 'Fixture reply.', body: 'Use the crossing past the old mill.' });
  const second = await write('Added the return route.', trailLead);
  const third = await write('Checked the return route.');
  for (let index = 0; index < 12; index++) {
    await message(topic, 'newer-reply-' + index, { read: true, reply_to: root,
      reply_without_quote: 'Fixture reply.' });
  }
  await write('Formatted the guide.');
  const newest = await write('Printed the guide.', trailLead);
  return { root, first, boundary, second, third, newest };
}

const box = locator => locator.evaluate(element => {
  const { top, bottom, height } = element.getBoundingClientRect();
  return { y: scrollY, top, bottom, height, focus: document.activeElement === element };
});
const y = page => page.evaluate(() => scrollY);
function readingAnchor(page) {
  return page.evaluate(() => {
    const entries = document.querySelectorAll('#messages > [data-id], #messages > .reply-stack > [data-id], #messages > .reply-stack > .stack-replies > [data-id]');
    return [...entries].find(entry => {
      const { height, bottom, top } = entry.getBoundingClientRect();
      return height > 0 && bottom > 0 && top < innerHeight;
    })?.dataset.id;
  });
}
async function wheel(page, dy) {
  await page.mouse.move(230, 630);
  await page.mouse.wheel(0, dy);
  await frames(page);
}
async function position(page, locator, desired = 0) {
  for (let tries = 0; tries < 8; tries++) {
    const delta = (await box(locator)).top - desired;
    if (Math.abs(delta) <= 1) return;
    await wheel(page, delta);
  }
  assert.ok(Math.abs((await box(locator)).top - desired) <= 1, JSON.stringify(await box(locator)));
}
function exact(before, after, description) {
  assert.ok(Math.abs(before - after) <= 1, JSON.stringify({ description, before, after }));
}
function command(request, kind) {
  return request.url().endsWith('/api/command') && request.postDataJSON()?.kind === kind;
}
const record = fields => process.stdout.write(JSON.stringify(fields) + '\n');

async function replyOrderCase(page, topic, { items }) {
  const root = items[1].message_id;
  const reading = card(page, items[4].message_id);
  const leader = () => page.locator('#messages > .reply-stack[data-dossier]').first().getAttribute('data-dossier');
  assert.notEqual(await leader(), root);
  const second = await page.context().newPage();
  try {
    await second.goto(facts.origin + '/?topic=' + topic);
    await card(second, items[6].message_id).waitFor({ state: 'visible' });
    await page.bringToFront();
    await position(page, reading, 4);
    const before = await box(reading);
    assert.ok(before.y > 0 && before.top < 6 && before.bottom > 0, JSON.stringify(before));
    const update = await message(topic, 'dossier-raised', { reply_to: root,
      reply_without_quote: 'This update answers the field note as a whole.' });
    await page.waitForFunction(id => document.querySelector('#messages > .reply-stack[data-dossier]')?.dataset.dossier === id, root);
    await card(page, update.message_id).waitFor({ state: 'attached' });
    await frames(page);
    const after = await box(reading);
    exact(before.top, after.top, 'a dossier rising across the reading card preserves its screen position');
    assert.equal(await leader(), root);
    await second.bringToFront();
    await second.waitForFunction(id => document.querySelector('#messages > .reply-stack[data-dossier]')?.dataset.dossier === id, root);
    assert.equal(await card(second, update.message_id).count(), 1);
    record({ phase: 'dossier rises', before, after, root, secondTab: true });
  } finally { await second.close(); }
}

async function recordCase(page, topic, { root, latest, replies }, viewReads) {
  const section = page.locator('#messages > .reply-stack[data-dossier="' + root + '"]');
  const cover = section.locator(':scope > .dossier-cover');
  const control = section.getByRole('button', { name: 'Record', exact: true });
  const earlier = section.getByRole('button', { name: 'Show earlier replies', exact: true });
  const rows = () => section.locator('.stack-record-row');
  const writes = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) writes.push(request.postDataJSON().kind);
  });
  await cover.waitFor({ state: 'visible' });
  assert.equal(await control.getAttribute('aria-expanded'), 'false');
  assert.equal(await section.locator(':scope > .stack-replies > [data-id]:visible').count(), 0);
  assert.equal(await earlier.count(), 0);
  assert.equal(await page.locator('#messages > .reply-stack').count(), 8, 'the initial topic draws eight dossiers');
  assert.equal(viewReads.filter(read => ['topic_opening', 'topic_dossiers'].includes(read.name) &&
    read.args.topic_id === topic).length, 1, JSON.stringify(viewReads));
  assert.equal(viewReads.filter(read => read.name === 'topic_messages' && read.args.dossier_id).length, 0);
  assert.equal(viewReads.filter(read => read.name === 'dossier_cover').length, 0);
  const width = page.viewportSize().width;
  const touch = width === 390;
  const press = locator => touch ? locator.tap() : locator.click();
  const snapshot = async label => {
    if (!previewDir) return;
    if (width === 390) await section.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 120));
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await frames(page);
      await page.screenshot({ path: join(previewDir, `record-${width}-${theme}-${label}.png`), animations: 'disabled' });
    }
  };
  await snapshot('folded');
  const countRead = read => read.name === 'topic_dossier_counts' && read.args.topic_id === topic;
  if (!viewReads.some(countRead)) await page.waitForResponse(response =>
    response.url().endsWith('/api/view') && countRead(response.request().postDataJSON()));
  await frames(page);
  let closedArrival;
  if (!baseline) {
    const preview = control.locator('.stack-record-preview');
    await preview.getByText('The new handout is ready for the field team.').waitFor();
    assert.match(await preview.locator('time').textContent(), /\d+:\d{2}/);
    await control.scrollIntoViewIfNeeded();
    const closedBefore = await box(control);
    closedArrival = await message(topic, 'closed-record-arrival', { reply_to: root, sender: longNameAuthor, join: true,
      reply_without_quote: 'Fixture reply to the whole note.', body: 'The new trail map reached the field team.' });
    await preview.getByText('The new trail map reached the field team.').waitFor();
    const longAuthor = await preview.evaluate(row => {
      const author = row.querySelector('.folded-author');
      const words = row.querySelector('.folded-words');
      const style = getComputedStyle(author);
      return {
        name: author.textContent,
        clipped: author.scrollWidth > author.clientWidth && style.overflowX === 'hidden' && style.textOverflow === 'ellipsis',
        separated: author.getBoundingClientRect().right < words.getBoundingClientRect().left,
        readable: words.clientWidth >= 70,
      };
    });
    assert.equal(longAuthor.name, longAuthorName);
    assert.equal(longAuthor.clipped && longAuthor.separated && longAuthor.readable, true, JSON.stringify(longAuthor));
    await frames(page);
    const closedAfter = await box(control);
    exact(closedBefore.top, closedAfter.top, 'arrival leaves the closed Record at the same reading position');
    assert.equal(closedBefore.height, closedAfter.height);
    assert.equal(await preview.getAttribute('data-unread'), 'true');
    await snapshot('long-author');
  }
  const readsAt = viewReads.length;
  await press(control);
  assert.equal(await control.getAttribute('aria-expanded'), 'true');
  if (closedArrival) {
    assert.equal(await control.locator('.stack-record-preview').isVisible(), false);
    assert.equal(await card(page, closedArrival.message_id).evaluate(node => node === document.activeElement), true);
  }
  const first = card(page, root).locator('.stack-record-row');
  assert.match(await first.locator('time').textContent(), /\d+:\d{2}/);
  assert.match(await first.locator('.folded-words').textContent(), /^Riverside trail field guide/);
  const dot = id => card(page, id).locator('.stack-record-row .folded-author').evaluate(author => {
    const probe = author.ownerDocument.createElement('span');
    probe.style.backgroundColor = 'color-mix(in srgb, var(--agent-tag) 50%, var(--ink))';
    author.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { expected, actual: getComputedStyle(author, '::before').backgroundColor };
  });
  const hues = {};
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    const [editor, lead] = await Promise.all([dot(latest.message_id), dot(replies.at(-1).message_id)]);
    assert.equal(editor.actual, editor.expected, `Field editor dot in ${theme}`);
    assert.equal(lead.actual, lead.expected, `Trail lead dot in ${theme}`);
    assert.notEqual(editor.actual, lead.actual, `the two agent dots are distinct in ${theme}`);
    hues[theme] = { fieldEditor: editor.actual, trailLead: lead.actual };
  }
  await snapshot('unfolded');
  const old = card(page, latest.message_id);
  await press(old.locator('.stack-record-row'));
  assert.notEqual(await old.getAttribute('data-folded'), 'true');
  if (!touch) {
    const previous = card(page, replies.at(-1).message_id);
    await previous.focus();
    await page.keyboard.press('x');
    assert.notEqual(await previous.getAttribute('data-folded'), 'true');
  }
  assert.deepEqual(viewReads.slice(readsAt).filter(read => read.name === 'dossier_cover' ||
    read.name === 'topic_dossiers' || countRead(read) ||
    read.name === 'topic_messages' && read.args.dossier_id), [], 'opening Record and peeking use resident data');
  if (touch) {
    await old.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 90));
    await frames(page);
  } else await position(page, old, 90);
  const before = await box(old);
  exact(90, before.top, 'the reply is positioned inside the viewport before arrival');
  const update = await message(topic, 'record-live-arrival', { reply_to: root,
    reply_without_quote: 'Fixture reply to the whole note.', body: 'The field team collected the new handout.' });
  const arrival = card(page, update.message_id);
  await arrival.locator('.stack-record-row').waitFor({ state: 'visible' });
  await frames(page);
  const after = await box(old);
  exact(before.top, after.top, 'a reply arriving below an open record row keeps its reading position');
  assert.notEqual(await old.getAttribute('data-folded'), 'true');
  assert.equal(await section.locator(':scope > .stack-replies > [data-id]:visible').last().getAttribute('data-id'), update.message_id);

  const earlierCursors = [];
  while (await earlier.count()) {
    const earlierRead = page.waitForResponse(response => {
      const req = response.request();
      return req.url().endsWith('/api/view') && req.postDataJSON().name === 'topic_messages' &&
        req.postDataJSON().args.dossier_id === root;
    });
    await press(earlier);
    const response = await earlierRead;
    const { limit, cursor } = response.request().postDataJSON().args;
    assert.equal(limit, 12);
    assert.ok(cursor && !earlierCursors.includes(cursor));
    earlierCursors.push(cursor);
    const result = await response.json();
    assert.ok(result.items?.length > 0, JSON.stringify(result));
    const oldest = result.items.find(item => item.id !== root);
    await card(page, oldest.id).locator('.stack-record-row').waitFor();
    assert.ok(earlierCursors.length <= 2);
  }
  const ids = await section.locator(':scope > .stack-replies > [data-id]:visible').evaluateAll(nodes => nodes.map(node => node.dataset.id));
  assert.deepEqual(ids, [...replies.map(reply => reply.message_id), latest.message_id,
    ...(closedArrival ? [closedArrival.message_id] : []), update.message_id]);
  assert.equal(viewReads.filter(read => read.name === 'topic_messages' && read.args.dossier_id === root).length, earlierCursors.length);
  assert.equal(earlierCursors.length, 2);
  await press(control);
  assert.equal(await control.getAttribute('aria-expanded'), 'false');
  if (touch) await press(control);
  else await control.press('Enter');
  assert.equal(await control.getAttribute('aria-expanded'), 'true');
  assert.equal(await rows().count(), ids.length + 1);
  assert.ok(!writes.some(kind => kind === 'message.fold' || kind === 'message.unfold' || kind === 'stack.level'), JSON.stringify(writes));
  record({ phase: 'closed record', width, before, after, earlierCursors, hues, topicOpen: viewReads.slice(0, readsAt).map(read => read.name), writes });
}

async function recordCoverRevisionsCase(page, topic, { root, interleaved, initial, revised, write }, viewReads) {
  const section = page.locator('#messages > .reply-stack[data-dossier="' + root + '"]');
  const control = section.getByRole('button', { name: 'Record', exact: true });
  const revisionLines = section.locator(':scope > .stack-cover-changes-panel > [data-cover-revision]');
  const changes = section.getByRole('button', { name: 'Cover changes', exact: true });
  const reading = card(page, interleaved.message_id), width = page.viewportSize().width;
  const press = locator => width === 390 ? locator.tap() : locator.click();
  const historyReads = () => viewReads.filter(read => read.name === 'dossier_cover_revisions');
  const detailReads = () => viewReads.filter(read => read.name === 'dossier_cover_revision');
  const gate = deferred(), requested = deferred(), staleGate = deferred(), staleReady = deferred();
  const olderGate = deferred(), olderReady = deferred();
  let delay = true, capHistory = false, delayStale = false, delayOlder = false;
  await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (delay && request.name === 'dossier_cover_revisions') {
      delay = false;
      requested.release();
      await gate.waiting;
    }
    if (request.name === 'dossier_cover_revisions' && delayStale) {
      delayStale = false;
      const snapshot = await route.fetch();
      staleReady.release();
      await staleGate.waiting;
      await route.fulfill({ response: snapshot });
    } else if (request.name === 'dossier_cover_revisions' && delayOlder) {
      delayOlder = false;
      olderReady.release();
      await olderGate.waiting;
      await route.continue({ postData: JSON.stringify({ ...request, args: { ...request.args, limit: 2 } }) });
    } else if (request.name === 'dossier_cover_revisions' && capHistory) {
      await route.continue({ postData: JSON.stringify({ ...request, args: { ...request.args, limit: 2 } }) });
    } else await route.continue();
  });
  try {
    await control.waitFor({ state: 'visible' });
    assert.equal(historyReads().length, 0, 'topic open and folded Record make no revision lookup');
    await press(control);
    await Promise.race([requested.waiting, page.locator('.stack-cover-revision[role=status]').waitFor()]);
    await reading.locator('.stack-record-row').waitFor();
    await press(reading.locator('.stack-record-row'));
    const cover = section.locator(':scope > .dossier-cover');
    await cover.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().bottom - 70));
    await frames(page);
    const beforeHistory = await box(reading);
    const coverBefore = await box(cover);
    assert.ok(coverBefore.bottom > 0 && beforeHistory.y > 0 && beforeHistory.top > coverBefore.bottom &&
      beforeHistory.top < page.viewportSize().height, JSON.stringify({ beforeHistory, coverBefore }));
    const response = page.waitForResponse(reply => reply.url().endsWith('/api/view') &&
      reply.request().postDataJSON()?.name === 'dossier_cover_revisions');
    await page.mouse.move(1, 1);
    await page.mouse.down();
    try {
      gate.release();
      await response;
      await frames(page);
      assert.equal(await revisionLines.count(), 0, 'history waits for the held pointer to release');
    } finally { await page.mouse.up(); }
    await revisionLines.last().waitFor({ state: 'attached' });
    assert.equal(await changes.getAttribute('aria-expanded'), 'false');
    await frames(page);
    const afterHistory = await box(reading);
    exact(beforeHistory.top, afterHistory.top, 'cover history arriving above an open reply holds the reading position');
    assert.notEqual(await reading.getAttribute('data-folded'), 'true');
    const order = await section.locator(':scope > .stack-cover-changes-panel > [data-cover-revision], :scope > .stack-replies > [data-id]').evaluateAll(nodes =>
      nodes.map(node => node.dataset.id ?? Number(node.dataset.coverRevision)));
    assert.ok(order.indexOf(initial.cover_revision) < order.indexOf(interleaved.message_id), JSON.stringify(order));
    assert.ok(order.indexOf(revised.cover_revision) < order.indexOf(interleaved.message_id), JSON.stringify(order));
    assert.deepEqual(await revisionLines.locator('.stack-cover-revision-note').allTextContents(),
      ['Field team marked the last junction.', 'The field team chose Saturday.']);
    assert.match(await revisionLines.last().textContent(), /When/);
    assert.deepEqual(historyReads().map(read => read.args), [{ message_id: root }]);
    assert.equal(detailReads().length, 0, 'opening the Record only reads the revision list');

    const live = await message(topic, 'cover-history-live-reply', { reply_to: root,
      reply_without_quote: 'Fixture reply.', body: 'The new route notes arrived.' });
    await card(page, live.message_id).locator('.stack-record-row').waitFor();
    await frames(page);
    const afterArrival = await box(reading);
    exact(afterHistory.top, afterArrival.top, 'a reply arriving after cover history preserves reading position');
    assert.equal(historyReads().length, 1);

    await press(changes);
    assert.equal(historyReads().length, 1, 'the Cover changes heading makes no read');
    const change = revisionLines.last();
    const summary = change.getByRole('button');
    if (width === 390) await press(summary);
    else await summary.press('Enter');
    assert.equal(await summary.getAttribute('aria-expanded'), 'true');
    const detail = change.locator('.stack-cover-revision-detail');
    await detail.getByText('Saturday morning').waitFor();
    assert.deepEqual(detailReads().map(read => read.args), [{ message_id: root, revision: revised.cover_revision }]);
    assert.deepEqual(await detail.locator('del tbody > tr').allTextContents(), ['SignsDraft']);
    assert.equal(await detail.getByText('Draft', { exact: true }).evaluate(node =>
      getComputedStyle(node).textDecorationLine), 'line-through');
    assert.deepEqual(await detail.locator('.stack-cover-change-current tbody > tr').allTextContents(),
      ['ChecklistAdded', 'SignsPrinted']);
    assert.equal(await detail.locator('thead').count(), 2);
    const columns = selector => detail.locator(selector + ' thead th').evaluateAll(cells =>
      cells.map(cell => {
        const { left, width } = cell.getBoundingClientRect();
        return { left, width };
      }));
    assert.deepEqual(await columns('del'), await columns('.stack-cover-change-current'));
    if (previewDir) {
      const engine = page.context().browser().browserType().name();
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme });
        await change.screenshot({ path: join(previewDir, `revision-detail-${engine}-${width}-${theme}.png`),
          animations: 'disabled' });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }
    if (width === 390) await press(summary);
    else await summary.press('Enter');
    await detail.waitFor({ state: 'hidden' });
    await press(summary);
    await detail.getByText('Saturday morning').waitFor();
    assert.equal(detailReads().length, 1, 'reopening retains the fetched detail for this Record visit');
    await press(summary);

    const firstGrouped = await write('revisions-location', { note: 'Meet at the footbridge.' });
    const correction = await write('revisions-correction', { note: 'Corrected the junction label.', sections: {
      what: '| Item | State |\n| --- | --- |\n| Map | Ready |\n| Map | Ready |\n| Signs | Printed |',
    } });
    const latestGrouped = await write('revisions-guide', { note: 'Have the printed guide ready.' });
    await press(control);
    assert.equal(await revisionLines.count(), 0);
    assert.equal(await section.locator('.stack-cover-changes-panel').count(), 0);
    assert.equal(historyReads().length, 1);
    capHistory = true;
    await press(control);
    await changes.waitFor();
    assert.equal(await changes.getAttribute('aria-expanded'), 'true', 'closing and reopening the Record preserves the choice');
    await press(changes);
    assert.equal(await changes.getAttribute('aria-expanded'), 'false');
    assert.equal(await changes.locator('.stack-cover-changes-count').textContent(), '2+');
    assert.equal(Number(await revisionLines.last().getAttribute('data-cover-revision')), latestGrouped.cover_revision);
    assert.equal(await revisionLines.filter({ visible: true }).count(), 0);
    assert.equal(historyReads().length, 2);
    const beforeGroupDetailReads = detailReads().length;
    if (width === 390) await press(changes);
    else await changes.press('Enter');
    assert.equal(await changes.getAttribute('aria-expanded'), 'true');
    assert.equal(detailReads().length, beforeGroupDetailReads, 'opening a group only reveals its summaries');
    const removedChange = revisionLines.filter({ hasText: 'Corrected the junction label.' });
    assert.equal(await removedChange.getAttribute('data-cover-revision'), String(correction.cover_revision));
    await press(removedChange.getByRole('button'));
    const removedDetail = removedChange.locator('.stack-cover-revision-detail');
    await removedDetail.getByText('Checklist').waitFor();
    assert.deepEqual(await removedDetail.locator('del tbody > tr').allTextContents(), ['ChecklistAdded']);
    assert.equal(await removedDetail.locator('.stack-cover-change-current').count(), 0);
    await press(removedChange.getByRole('button'));
    const more = section.getByRole('button', { name: 'Show earlier cover changes' });
    const sameGroup = changes;
    await sameGroup.evaluate(node => { node.dataset.fixtureHeld = 'true'; });
    delayOlder = true;
    if (width === 390) await press(more);
    else await more.press('Enter');
    await olderReady.waiting;
    await sameGroup.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 4));
    await frames(page);
    const groupBefore = await box(sameGroup);
    olderGate.release();
    await revisionLines.getByText('Meet at the footbridge.').waitFor();
    await frames(page);
    exact(groupBefore.top, (await box(sameGroup)).top, 'an open group keeps its position as older pages extend it');
    assert.equal(await sameGroup.getAttribute('data-fixture-held'), 'true');
    assert.equal(await sameGroup.getAttribute('aria-expanded'), 'true');
    await revisionLines.getByText('Meet at the footbridge.').waitFor();
    assert.equal(historyReads().at(-1).args.cursor, correction.cover_revision);
    assert.equal(await revisionLines.count(), 4);
    assert.equal(await changes.count(), 1, 'the heading persists as pages are added');
    assert.equal(await revisionLines.getByText('Meet at the footbridge.').evaluate(node =>
      node.closest('[data-cover-revision]').dataset.coverRevision), String(firstGrouped.cover_revision));
    if (width === 390) await press(more);
    else await more.press('Enter');
    await revisionLines.first().getByText('Field team marked the last junction.').waitFor();
    assert.equal(historyReads().length, 4);
    assert.equal(historyReads().at(-1).args.cursor, revised.cover_revision);
    assert.equal(await revisionLines.count(), 5);
    assert.equal(await changes.locator('.stack-cover-changes-count').textContent(), '5');
    if (width !== 390) assert.equal(await changes.evaluate(node => document.activeElement === node), true);
    if (previewDir) {
      const engine = page.context().browser().browserType().name();
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme });
        await press(sameGroup);
        for (const mode of ['closed', 'open']) {
          if (mode === 'open') await press(sameGroup);
          await sameGroup.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 130));
          await frames(page);
          await page.screenshot({ path: join(previewDir, `cover-group-${mode}-${engine}-${width}-${theme}.png`), animations: 'disabled' });
        }
      }
    }
    capHistory = false;
    await press(control);
    delayStale = true;
    await press(control);
    await staleReady.waiting;
    await press(control);
    await write('revisions-after-close', { note: 'The field guide was sent.' });
    await press(control);
    await revisionLines.getByText('The field guide was sent.').waitFor({ state: 'attached' });
    const oldResponse = page.waitForResponse(reply => reply.url().endsWith('/api/view') &&
      reply.request().postDataJSON()?.name === 'dossier_cover_revisions');
    staleGate.release();
    await oldResponse;
    await frames(page);
    assert.equal(await revisionLines.count(), 6, 'a closed visit never appends history to the reopened Record');
    assert.equal(historyReads().length, 6);
    record({ phase: 'cover revisions', width, beforeHistory, afterHistory, afterArrival, historyReads: historyReads().length, order });
  } finally { gate.release(); staleGate.release(); olderGate.release(); }
}

async function recordCoverRevisionReplyPageCase(page, topic, { root, first, boundary, second, third, newest }, viewReads) {
  const section = page.locator('#messages > .reply-stack[data-dossier="' + root + '"]');
  const recordButton = section.getByRole('button', { name: 'Record', exact: true });
  const earlier = section.getByRole('button', { name: 'Show earlier replies', exact: true });
  const changes = section.getByRole('button', { name: 'Cover changes', exact: true });
  const panel = section.locator(':scope > .stack-cover-changes-panel');
  const reads = name => viewReads.filter(read => read.name === name);
  const width = page.viewportSize().width, press = node => width === 390 ? node.tap() : node.click();
  await press(recordButton);
  await changes.waitFor();
  assert.equal(await changes.count(), 1);
  assert.equal(await changes.getAttribute('aria-expanded'), 'false');
  assert.equal(await panel.isVisible(), false);
  assert.equal(await changes.evaluate(node => node.previousElementSibling.classList.contains('stack-record-toggle')), true);
  assert.equal(await changes.locator('.stack-cover-changes-count').textContent(), '5');
  assert.ok(await changes.locator('time').getAttribute('datetime'));
  assert.equal(await changes.locator('.stack-cover-changes-writers').textContent(),
    (await panel.locator('.stack-cover-writer').allTextContents()).join(', '));
  if (width === 390) {
    const fits = await changes.evaluate(node => {
      const time = node.querySelector('time'), writers = node.querySelector('.stack-cover-changes-writers');
      const original = [time.textContent, writers.textContent];
      time.textContent = '11:16 AM Thu Nov 12 – 12:16 PM Thu Dec 24';
      writers.textContent = 'Alexandria Montgomery-Williams, Marguerite Leclerc, Francisco Pereira';
      try {
        const right = node.getBoundingClientRect().right;
        return [time, writers].every(part => part.getBoundingClientRect().right <= right && part.scrollWidth <= part.clientWidth);
      } finally {
        [time.textContent, writers.textContent] = original;
      }
    });
    assert.equal(fits, true, 'the summary fits with a longer date range and writer names');
  }
  assert.equal(await card(page, boundary.message_id).count(), 0);
  assert.equal(reads('topic_messages').filter(read => read.args.dossier_id === root).length, 0);
  assert.equal(reads('dossier_cover_revisions').length, 1);

  await press(changes);
  if (width === 390) {
    assert.deepEqual(await changes.evaluate(node => {
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.webkitTapHighlightColor];
    }), ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
  }
  if (width !== 390) {
    assert.equal(await changes.evaluate(node => document.activeElement === node), true);
    await changes.evaluate(node => { node.style.outline = 'none'; });
    await page.keyboard.press('Enter');
    assert.equal(await changes.getAttribute('aria-expanded'), 'false', 'Return stays with the pointer-focused disclosure');
    await page.keyboard.press('Enter');
    assert.equal(await changes.getAttribute('aria-expanded'), 'true');
    await changes.evaluate(node => { node.style.removeProperty('outline'); });
  }
  const groups = () => panel.locator(':scope > :is([data-cover-revision], .stack-cover-writer)').evaluateAll(nodes => {
    const byWriter = [];
    for (const node of nodes) {
      if (node.matches('.stack-cover-writer')) byWriter.push([]);
      else byWriter.at(-1).push(Number(node.dataset.coverRevision));
    }
    return byWriter;
  });
  const grouped = await groups();
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped[0].slice(0, 2), [first.cover_revision, third.cover_revision]);
  assert.deepEqual(grouped[1], [second.cover_revision, newest.cover_revision]);
  assert.equal(await panel.locator('time').count(), 5);
  assert.equal(reads('dossier_cover_revisions').length, 1);
  assert.equal(reads('dossier_cover_revision').length, 0);

  if (width === 390) {
    const held = deferred();
    const isEarlierReplyRead = request => {
      if (!request.url().endsWith('/api/view')) return false;
      const view = request.postDataJSON();
      return view?.name === 'topic_messages' && view.args.dossier_id === root;
    };
    let continueEarlier;
    const holdEarlierReply = route => {
      if (!isEarlierReplyRead(route.request())) return route.continue();
      continueEarlier = held.waiting.then(() => route.continue());
      return continueEarlier;
    };
    await page.route('**/api/view', holdEarlierReply);
    try {
      // Keep the actual button visible after the tap while its older page is in flight.
      await Promise.all([page.waitForRequest(isEarlierReplyRead), press(earlier)]);
      await frames(page);
      const feedback = await earlier.evaluate(node => {
        const style = getComputedStyle(node);
        return { touch: matchMedia('(hover: none)').matches, hovered: node.matches(':hover'),
          background: style.backgroundColor, highlight: style.webkitTapHighlightColor };
      });
      record({ phase: 'earlier replies after tap', width, theme: recordTheme, ...feedback });
      if (previewDir) await page.screenshot({
        path: join(previewDir, `earlier-replies-after-tap-${width}-${recordTheme}.png`), animations: 'disabled',
      });
      assert.equal(feedback.touch, true);
      assert.equal(feedback.background, 'rgba(0, 0, 0, 0)', 'the tapped earlier replies control has no sticky fill');
      assert.equal(feedback.highlight, 'rgba(0, 0, 0, 0)', 'the earlier replies control has no platform tap highlight');
    } finally {
      held.release();
      await continueEarlier;
      await page.unroute('**/api/view', holdEarlierReply);
    }
  } else {
    const background = () => earlier.evaluate(node => getComputedStyle(node).backgroundColor);
    const beforeHover = await background();
    await earlier.hover();
    const afterHover = await background();
    record({ phase: 'earlier replies desktop hover', width, theme: recordTheme, beforeHover, afterHover });
    assert.notEqual(afterHover, beforeHover, 'desktop hover still fills the earlier replies control');
    if (previewDir) await page.screenshot({
      path: join(previewDir, `earlier-replies-desktop-hover-${width}-${recordTheme}.png`), animations: 'disabled',
    });
    await press(earlier);
  }
  await card(page, boundary.message_id).locator('.stack-record-row').waitFor();
  if (width === 390 && previewDir) {
    await frames(page);
    await page.screenshot({
      path: join(previewDir, `earlier-replies-loaded-${width}-${recordTheme}.png`), animations: 'disabled',
    });
  }
  assert.deepEqual(await groups(), grouped);
  assert.equal(await changes.getAttribute('aria-expanded'), 'true');
  assert.equal(reads('topic_messages').filter(read => read.args.dossier_id === root).length, 1);
  assert.equal(reads('dossier_cover_revisions').length, 1);
  assert.equal(reads('dossier_cover_revision').length, 0);
  record({ phase: 'cover groups with older replies', width, messageReads: 1, historyReads: 1, detailReads: 0 });
  if (previewDir) {
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await section.locator(':scope > .dossier-cover').evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 115));
      await frames(page);
      await page.screenshot({ path: join(previewDir, `cover-changes-${width}-${theme}.png`), animations: 'disabled' });
      await press(changes);
      await frames(page);
      await page.screenshot({ path: join(previewDir, `cover-changes-folded-${width}-${theme}.png`), animations: 'disabled' });
      await press(changes);
    }
  }
}

async function recordRetentionCase(page, topic, { root, older, latest }) {
  const section = page.locator('#messages > .reply-stack[data-dossier="' + root + '"]');
  const reading = card(page, older.message_id), newest = card(page, latest.message_id);
  const disclosure = section.locator('.stack-unread-disclosure');
  const recordButton = section.getByRole('button', { name: 'Record', exact: true });
  const width = page.viewportSize().width, height = page.viewportSize().height;
  const press = locator => width === 390 ? locator.tap() : locator.click();
  const at = async offset => {
    await reading.evaluate((node, top) => window.scrollBy(0, node.getBoundingClientRect().top - top), offset);
    await frames(page);
  };
  await press(disclosure);
  await reading.waitFor({ state: 'visible' });
  assert.notEqual(await reading.getAttribute('data-folded'), 'true');
  await at(275);
  const beforeCover = await box(reading);
  assert.ok(beforeCover.top < height && beforeCover.bottom > 0);
  assert.ok((await box(newest)).top >= height, 'the newest reply is below the screen');
  await committed({ method: 'stack_act', kind: 'stack.cover', sender: facts.agent, message_id: root,
    operation_id: topic + '-first-cover', args: { nature: 'Tracking', stands: 'The field team has checked the route.' } });
  await recordButton.waitFor({ state: 'visible' });
  assert.equal(await recordButton.getAttribute('aria-expanded'), 'false');
  await frames(page);
  const afterCover = await box(reading);
  assert.ok(afterCover.height > 0 && afterCover.top < height && afterCover.bottom > 0, JSON.stringify(afterCover));
  assert.notEqual(await reading.getAttribute('data-folded'), 'true');
  exact(beforeCover.top, afterCover.top, 'the first cover keeps the older open reply in position');
  await press(recordButton);
  await press(recordButton);
  assert.equal(await reading.isVisible(), false, 'closing Record releases the first cover hold');
  await press(recordButton);
  await reading.locator('.stack-record-row').waitFor();

  const otherDeviceStar = starred => committed({ method: 'stack_act', kind: 'message.star', sender: facts.actor,
    message_id: older.message_id, operation_id: topic + '-star-' + starred, args: { starred } });
  const waitStar = starred => page.waitForFunction(({ id, value }) =>
    document.querySelector('#messages .message-card[data-id="' + id + '"]')?.dataset.starred === value,
  { id: older.message_id, value: String(starred) });
  await otherDeviceStar(true);
  await waitStar(true);
  assert.notEqual(await reading.getAttribute('data-folded'), 'true');
  await at(80);
  const beforeUnstar = await box(reading);
  await otherDeviceStar(false);
  await waitStar(false);
  await frames(page);
  const afterUnstar = await box(reading);
  assert.notEqual(await reading.getAttribute('data-folded'), 'true');
  exact(beforeUnstar.top, afterUnstar.top, 'unstar keeps the open reply in position');
  await press(recordButton);
  assert.equal(await reading.isVisible(), false, 'closing Record releases the unstar hold');
  await press(recordButton);
  await reading.locator('.stack-record-row').waitFor();
  record({ phase: 'record retention', width, beforeCover, afterCover, beforeUnstar, afterUnstar });
}

async function readCase(page, topic, { items }) {
  const below = await message(topic, 'below-viewport', { reply_to: items[6].message_id,
    reply_without_quote: 'Fixture reply to the whole note.' });
  const old = card(page, below.message_id);
  await old.waitFor({ state: 'visible' });
  await frames(page);
  const belowBox = await box(old);
  assert.ok(belowBox.top >= 844, JSON.stringify(belowBox));
  exact(0, belowBox.y, 'a reply below the viewport leaves the window offset unchanged');
  const section = old.locator('xpath=ancestor::div[contains(@class,"reply-stack")][1]');
  const toggle = section.locator(':scope > .stack-toggle');
  assert.equal(await toggle.getAttribute('data-state'), 'open');
  const folded = page.waitForResponse(response => command(response.request(), 'stack.level'));
  await toggle.click();
  assert.equal((await (await folded).json()).status, 'committed');
  await frames(page);
  await position(page, old, 50);
  const priorFocus = await page.evaluateHandle(() => document.activeElement);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(node => document.activeElement === node, priorFocus), false);
  await priorFocus.dispose();
  const before = await box(old);
  assert.ok(before.height > 0 && before.bottom > 0 && before.top < 844);
  const newer = await message(topic, 'newest-visible', { reply_to: items[6].message_id,
    reply_without_quote: 'Fixture reply to the whole note.' });
  await card(page, newer.message_id).waitFor({ state: 'visible' });
  await frames(page);
  const after = await box(old);
  const held = after.height > 0 && await old.getAttribute('data-folded') !== 'true';
  record({ phase: 'visible newest', before, after, held });
  assert.equal(held, true);
  if (before.y > 0) exact(before.top, after.top, 'hold compensates if an unread marker enters above the reader');
  else exact(before.y, after.y, 'a reader at document top remains there');

  await toggle.click();
  await toggle.click();
  await frames(page);
  assert.ok((await box(old)).height === 0 || await old.getAttribute('data-folded') === 'true');
  const anchor = card(page, items[2].message_id);
  await position(page, anchor);
  const at = await box(anchor);
  assert.ok((await box(card(page, newer.message_id))).bottom <= 0);
  const offscreen = await message(topic, 'newest-offscreen', { reply_to: items[6].message_id,
    reply_without_quote: 'Fixture reply to the whole note.' });
  await card(page, offscreen.message_id).waitFor({ state: 'visible' });
  await frames(page);
  assert.ok((await box(card(page, newer.message_id))).height === 0 ||
    await card(page, newer.message_id).getAttribute('data-folded') === 'true');
  exact(at.top, (await box(anchor)).top, 'arrival above compensates against the reading card');

  const image = await message(topic, 'late-image', { body: 'An incoming note with a picture.',
    attachments: [{ name: 'late.png', png: [80, 140] }] });
  const imageCard = card(page, image.message_id);
  await imageCard.waitFor({ state: 'visible' });
  const second = await message(topic, 'arrival-before-resize');
  await card(page, second.message_id).waitFor({ state: 'visible' });
  await frames(page);
  // Thumbnails reserve a square while bytes load. Change the real strip's
  // height after admission to exercise the resize observer's late layout path.
  const beforeResize = await box(anchor), oldHeight = (await box(imageCard)).height;
  const strip = imageCard.locator('.card-images');
  await strip.evaluate(node => { node.style.minHeight = '164px'; });
  await frames(page);
  assert.ok((await box(imageCard)).height > oldHeight);
  const resized = await box(anchor);
  record({ phase: 'late image', beforeResize, resized });
  exact(beforeResize.top, resized.top, 'late image above holds the card');

  const oldY = await y(page);
  await wheel(page, -255);
  const deliberate = await y(page);
  assert.ok(Math.abs(deliberate - oldY) >= 40);
  await strip.evaluate(node => { node.style.minHeight = '245px'; });
  await frames(page);
  exact(deliberate, await y(page), 'late image does not reverse a later user scroll');
}

async function sendCase(page, topic, { items }, { delayed, reader, at, fallback = false }) {
  const parent = card(page, items[at].message_id);
  await parent.locator(':scope > .message-preview').click();
  const root = page.locator('[id="reply-' + items[at].message_id + '-composer"]');
  await root.waitFor();
  if (reader) {
    await parent.locator(':scope > .message-preview').click();
    await page.locator('#reader[open]').waitFor();
  }
  const field = reader ? page.locator('#writing-body') : root.locator('[id$="-writing-body"]');
  const send = reader ? page.locator('#send-reply') : root.locator('[id="reply-' + items[at].message_id + '-send"]');
  const words = ['Sent from', reader ? 'Reader' : 'Inline', delayed ? 'after a delay.' : 'immediately.'].join(' ');
  if (fallback) await page.addStyleTag({ content: '#messages [data-pending-send] { display: none !important; }' });
  await field.fill(words);
  await send.scrollIntoViewIfNeeded();
  await frames(page);
  const before = await box(parent), received = deferred(), sendGate = deferred();
  const anchor = card(page, await readingAnchor(page)), readingBefore = await box(anchor);
  await page.evaluate(() => { window.sendScrolls = []; });
  let sends = 0;
  await page.route('**/api/command', async route => {
    if (!command(route.request(), 'message.send')) return route.continue();
    sends++;
    const response = await route.fetch(), receipt = await response.json();
    received.release(receipt);
    if (delayed) await sendGate.waiting;
    await route.fulfill({ response });
  });
  try {
    const request = page.waitForRequest(req => command(req, 'message.send'));
    await page.keyboard.press('Meta+Enter');
    if (delayed) await page.keyboard.press('Meta+Enter');
    await request;
    const receipt = await received.waiting;
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const sent = card(page, receipt.result.message_id);
    if (delayed) {
      const arrival = await message(topic, 'during-send', { body: 'Different author, while Send is waiting.' });
      await card(page, arrival.message_id).waitFor({ state: 'attached' });
      await sent.waitFor({ state: 'attached' });
      await frames(page);
      const placed = await box(sent), heldBy = await box(parent);
      sendGate.release();
      await page.locator('#messages [data-pending-send]').waitFor({ state: 'detached' });
      await frames(page);
      exact(heldBy.y, await y(page), 'receipt of an already placed card cannot scroll');
      if (placed.height > 0) exact(placed.top - heldBy.bottom, (await box(sent)).top - (await box(parent)).bottom,
        'canonical keeps its place below the source even if the empty composer collapses');
    }
    await sent.waitFor({ state: 'visible' });
    await frames(page);
    const after = await box(parent), destination = await box(sent);
    const readingAfter = await box(anchor);
    record({ phase: 'send', reader, delayed, at, fallback, before, after, readingBefore, readingAfter, destination, sends,
      scrolls: await page.evaluate(() => window.sendScrolls) });
    assert.equal(sends, 1);
    if (delayed) exact(readingBefore.top, readingAfter.top, 'the same visible card holds through Send and an arrival');
    else exact(before.top, after.top, 'Send preserves the source card viewport position');
    assert.ok(destination.focus || fallback && after.focus, 'focus follows the submission or its visible source');
    assert.equal((await page.evaluate(() => window.sendScrolls)).some(event => event.name === 'scrollIntoView'), false);
    const source = await control({ method: 'agent_view', actor: facts.actor, name: 'source',
      args: { source_ref: { kind: 'message', id: receipt.result.message_id } } });
    assert.equal(source.body, words);
  } finally { sendGate.release(); }
}

async function rootCase(page, explicit) {
  const field = page.locator('#inline-writing-body');
  await field.scrollIntoViewIfNeeded();
  await field.fill('A new independent observation.');
  await frames(page);
  const anchor = card(page, await readingAnchor(page)), readingBefore = await box(anchor);
  const before = await y(page), published = deferred(), gate = deferred();
  await page.evaluate(() => { window.sendScrolls = []; });
  let blockPlacement = explicit, sent;
  if (explicit) await page.route('**/api/view', route => {
    const call = route.request().postDataJSON();
    return blockPlacement && sent && call?.name === 'topic_messages'
      ? route.fulfill({ status: 503, json: { error: 'Fixture delays opening the sent card' } }) : route.continue();
  });
  await page.route('**/api/command', async route => {
    if (!command(route.request(), 'message.send')) return route.continue();
    const response = await route.fetch(), receipt = await response.json();
    sent = receipt.result?.message_id;
    published.release(receipt);
    await gate.waiting;
    await route.fulfill({ response });
  });
  try {
    const waiting = page.waitForRequest(req => command(req, 'message.send'));
    await page.keyboard.press('Meta+Enter');
    await waiting;
    assert.equal((await published.waiting).status, 'committed');
    const pending = page.locator('#messages [data-pending-send]');
    await pending.waitFor({ state: 'visible' });
    const pendingFocus = await pending.evaluate(node => document.activeElement === node);
    const afterHandoff = await y(page);
    gate.release();
    const destination = card(page, sent);
    if (explicit) {
      const show = pending.getByRole('button', { name: 'Show sent reply' });
      await show.waitFor({ state: 'visible' });
      exact(afterHandoff, await y(page), 'automatic placement did not land');
      blockPlacement = false;
      await show.click();
      await destination.waitFor({ state: 'visible' });
      await frames(page);
      const landed = await box(destination);
      assert.equal(landed.focus, true);
      assert.ok(landed.bottom > 0 && landed.top < 844);
      record({ phase: 'explicit show', afterHandoff, landed });
    } else {
      await destination.waitFor({ state: 'visible' });
      await frames(page);
      const after = await y(page), naturalEnd = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      const readingAfter = await box(anchor), scrolls = await page.evaluate(() => window.sendScrolls);
      record({ phase: 'root send', before, afterHandoff, after, naturalEnd, pendingFocus, readingBefore, readingAfter, scrolls });
      assert.equal(pendingFocus, true);
      exact(before, afterHandoff, 'pending focus never reveals the root submission');
      exact(readingBefore.top, readingAfter.top, 'root confirmation keeps the existing reading position');
      assert.equal(scrolls.some(event => event.name === 'scrollIntoView'), false);
      assert.equal((await box(destination)).focus, true);
    }
  } finally { gate.release(); }
}

try {
  facts = await control({ method: 'ready' });
  if (!baseline) await control({ method: 'actor_name', actor_id: longNameAuthor, name: longAuthorName });
  if (previewDir) {
    await mkdir(previewDir, { recursive: true });
    await control({ method: 'actor_name', actor_id: fieldEditor, name: 'Field editor' });
    await control({ method: 'actor_name', actor_id: trailLead, name: 'Trail lead' });
    await control({ method: 'actor_name', actor_id: facts.agent, name: 'Route editor' });
  }
  for (const engine of engines) {
    const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of widths) {
        const cases = [
          ['reading', readCase],
          ['record', recordCase],
          ['record-retention', recordRetentionCase],
          ['record-cover-revisions', recordCoverRevisionsCase],
          ['record-cover-revisions-reply-page', recordCoverRevisionReplyPageCase],
          ['reply-order', replyOrderCase],
          ['inline-fast-top', (page, topic, setup) => sendCase(page, topic, setup, { reader: false, delayed: false, at: 6 })],
          ['inline-delayed-middle', (page, topic, setup) => sendCase(page, topic, setup, { reader: false, delayed: true, at: 3 })],
          ['reader-fast-middle', (page, topic, setup) => sendCase(page, topic, setup, { reader: true, delayed: false, at: 4 })],
          ['reader-delayed-bottom', (page, topic, setup) => sendCase(page, topic, setup, { reader: true, delayed: true, at: 1 })],
          ['inline-fallback', (page, topic, setup) => sendCase(page, topic, setup, { reader: false, delayed: false, at: 3, fallback: true })],
          ['reader-fallback', (page, topic, setup) => sendCase(page, topic, setup, { reader: true, delayed: false, at: 4, fallback: true })],
          ['root-at-bottom', page => rootCase(page, false)],
          ['show-sent', page => rootCase(page, true)],
        ].filter(([name]) => !process.env.AIM_CASE || name.startsWith(process.env.AIM_CASE));
        for (const [name, check] of cases) for (const attempt of [1, 2]) {
          const topic = ['steady-413', engine, width, name, attempt].join('-');
          let context;
          try {
            const retention = name === 'record-retention';
            const setup = name === 'record-cover-revisions' ? await seedCoverRevisions(topic)
              : name === 'record-cover-revisions-reply-page' ? await seedCoverRevisionReplyPage(topic)
                : retention ? await seedRecordRetention(topic) : await seed(topic, name === 'reading', name === 'record');
            const recordView = name.startsWith('record');
            const phone = recordView && width === 390;
            context = await browser.newContext({ viewport: { width, height: 844 },
              ...(recordView && { colorScheme: recordTheme, reducedMotion: 'reduce', isMobile: phone, hasTouch: phone }) });
            const page = await context.newPage(), pageErrors = [], viewReads = [];
            if (name === 'record' || name.startsWith('record-cover-revisions')) page.on('request', request => {
              if (request.url().endsWith('/api/view')) viewReads.push(request.postDataJSON());
            });
            page.setDefaultTimeout(10000);
            page.on('pageerror', error => pageErrors.push(error.message));
            if (name === 'show-sent') await page.routeWebSocket('**/api/live', socket => socket.close());
            await page.addInitScript(() => {
              for (const [target, name] of [[window, 'scrollBy'], [window, 'scrollTo'], [Element.prototype, 'scrollIntoView']]) {
                const original = target[name];
                target[name] = function (...args) {
                  if (window.sendScrolls && (name !== 'scrollBy' || args[0]?.top)) {
                    const before = window.scrollY;
                    const result = original.apply(this, args);
                    window.sendScrolls.push({ name, args, before, after: window.scrollY });
                    return result;
                  }
                  return original.apply(this, args);
                };
              }
            });
            await page.goto(facts.origin + '/?topic=' + topic);
            if (recordView) await page.locator('body[data-ready=true]').waitFor();
            else await card(page, setup.items[6].message_id).waitFor({ state: 'visible' });
            await frames(page);
            await check(page, topic, setup, viewReads);
            assert.deepEqual(pageErrors, []);
            record({ engine, width, name, passed: true });
          } catch (error) {
            if (attempt === 1 && error.message === 'The selected instance is busy') {
              record({ engine, width, name, retrying: 'fixture is busy' });
              continue;
            }
            if (!baseline) process.exitCode = 1;
            process.stderr.write(JSON.stringify({ engine, width, name, error: error.stack }) + '\n');
          } finally { await context?.close(); }
          break;
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
