// A real topic switch with the separate editor read held, through the stamped build.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
assert.ok(['baseline', 'candidate'].includes(mode));
await mkdir(output, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, mode, samples: [], routes: [] };
let browser;

const topic = 'early-dossiers', other = 'other-dossiers';
const row = id => `#ol-topics-w1 a[data-topic-id="${id}"]`;
const words = 'Fixture conversation ' + topic;
const otherWords = 'Fixture conversation ' + other;
const ready = page => page.locator('body[data-ready=true]').waitFor();
const visible = 'body[data-ready=true] #messages:not([inert]):not([hidden]) .message-card';
const startupRead = args => ['topic_dossiers', 'topic_messages', 'editor_state'].includes(args.name) &&
  args.args.topic_id === topic && !args.args.cursor && (args.name !== 'editor_state' || args.args.source_ref.kind === 'topic');

async function until(read, name) {
  const deadline = performance.now() + 7000;
  do {
    const value = await read();
    if (value) return value;
    await delay(15);
  } while (performance.now() < deadline);
  assert.fail('Timed out waiting for ' + name);
}

async function holdPencil(holdId, open, phase = 'close') {
  const { next } = await control({ method: 'admission_events' });
  await control({ method: 'read_hold', hold_id: holdId, name: 'editor_state', phase, read_class: 'foreground' });
  await open();
  await until(async () => (await control({ method: 'admission_events', after: next })).events
    .some(event => event.event === 'hold-enter' && event.hold_id === holdId), holdId);
  return () => control({ method: 'read_release', hold_id: holdId });
}

function record(page) {
  const traffic = { commands: [], reads: [], documents: [], errors: [] };
  page.on('pageerror', error => traffic.errors.push(error.message));
  page.on('request', request => {
    if (request.resourceType() === 'document') traffic.documents.push(request.url());
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') traffic.reads.push(request.postDataJSON());
    if (path === '/api/command') traffic.commands.push(request.postDataJSON());
  });
  return traffic;
}

async function observePaint(page) {
  await page.evaluate(({ selector, words }) => {
    // Start on the trusted click and sample the incoming card on a frame. A
    // warm switch keeps this document and its performance clock.
    document.querySelector(selector).addEventListener('click', () => {
      const start = performance.now();
      window.dossierPaint = null;
      const frame = () => {
        const card = [...document.querySelectorAll('#messages .message-card')]
          .find(card => card.textContent.includes(words) && card.getClientRects().length);
        if (!card) {
          if (performance.now() - start < 8000) requestAnimationFrame(frame);
          return;
        }
        window.dossierPaint = { ms: performance.now() - start, inert: card.closest('#messages').inert };
      };
      requestAnimationFrame(frame);
    }, { once: true });
  }, { selector: row(topic), words });
}

try {
  const { origin, actor, instance_id } = await control({ method: 'ready' });
  const created = await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Dossiers before the pencil' },
    { id: other, title: 'Another topic' },
  ] });
  assert.ok(created.every(receipt => receipt.status === 'committed'), JSON.stringify(created));
  const topicUrl = id => origin + '/?topic=' + id;
  const root = created[0].result.message_id;
  assert.ok(root, JSON.stringify(created[0]));
  browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  report.version = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  context.setDefaultTimeout(7500);
  // Exercise the server fallback where opening the feed and editor use
  // different reads. The bundled opening has its own native timing check.
  const separateOpening = route => route.request().postDataJSON()?.name === 'topic_opening'
    ? route.fulfill({ status: 200, json: { instance_id, error: { code: 'UNKNOWN_VIEW', message: 'Separate opening reads' } } })
    : route.continue();
  await context.route('**/api/view', separateOpening);
  const page = await context.newPage();
  const traffic = record(page);
  await page.goto(topicUrl('t1'));
  await ready(page);
  report.served = await verifyPencilBuild(page, pencilBuild(['inline-composer.mjs', 'stack-feed.mjs']));
  const disclosure = page.locator('#outline button.ol-disclosure[aria-controls="ol-topics-w1"]');
  await disclosure.waitFor();
  if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();

  for (let run = 1; run <= 3; run++) {
    await page.locator(row(topic)).waitFor();
    await observePaint(page);
    const readStart = traffic.reads.length, commandStart = traffic.commands.length;
    const release = await holdPencil('warm-' + run, () => page.locator(row(topic)).click());
    const held = performance.now();
    let heldMs;
    try {
      if (mode === 'candidate') {
        const card = page.locator('#messages .message-card').filter({ hasText: words });
        await card.waitFor();
        assert.equal(await card.evaluate(card => {
          card.focus();
          return card.closest('#messages').inert && document.activeElement !== card;
        }), true, 'a painted dossier cannot take focus while the pencil loads');
        assert.equal(await page.locator('#messages').getAttribute('aria-busy'), 'true');
        const { x, y, width, height } = await card.boundingBox();
        const point = [x + width / 2, y + height / 2];
        await page.mouse.move(...point);
        assert.equal(await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, point), 'progress');
        await card.click({ force: true });
        assert.equal(await page.locator('#new-message-sheet').evaluate(dialog => dialog.open), false);
        assert.equal(await page.locator('#reader').evaluate(dialog => dialog.open), false);
      } else {
        assert.equal(await page.locator('#messages .message-card').filter({ hasText: words }).count(), 0);
      }
      await delay(Math.max(0, 400 - (performance.now() - held)));
      assert.equal(await page.locator('body').getAttribute('data-ready'), null);
      assert.equal(traffic.commands.length, commandStart, 'early paint and pointer input caused no command');
    } finally {
      heldMs = performance.now() - held;
      await release();
    }
    await page.locator(visible).filter({ hasText: words }).waitFor();
    assert.equal(await page.locator('#messages').getAttribute('aria-busy'), null);
    assert.equal(await page.locator('#main').evaluate(main => getComputedStyle(main).cursor), 'auto');
    const sample = await until(() => page.evaluate(() => window.dossierPaint), 'the first painted frame');
    assert.equal(sample.inert, mode === 'candidate');
    const reads = traffic.reads.slice(readStart).filter(startupRead);
    assert.equal(reads.filter(read => read.name === 'topic_dossiers').length, 1, 'one first dossier window');
    assert.equal(reads.filter(read => read.name === 'editor_state').length, 1, 'one startup pencil read');
    report.samples.push({ ...sample, heldMs, reads });
    if (run < 3) {
      await page.locator(row(other)).click();
      await page.locator(visible).filter({ hasText: otherWords }).waitFor();
    }
  }
  assert.equal(traffic.documents.length, 1, 'all measured switches used the same document');

  if (mode === 'candidate') {
    const field = page.locator('#inline-writing-body');
    const draft = 'A draft kept while switching topics.';
    await page.locator('#new-message').click();
    await field.fill(draft);
    await page.locator('#new-message-close').click();
    await until(async () => (await control({ method: 'agent_view', actor, name: 'editor_state',
      args: { topic_id: topic, source_ref: { kind: 'topic', id: topic } } })).draft?.body === draft, 'the saved draft in Core');
    await page.locator(row(other)).click();
    await page.locator(visible).filter({ hasText: otherWords }).waitFor();
    const release = await holdPencil('saved-draft', () => page.locator(row(topic)).click());
    try {
      await page.locator('#messages[inert] .message-card').filter({ hasText: words }).waitFor();
      assert.equal(await field.inputValue(), '', 'the saved writing waits for the editor');
    } finally {
      await release();
    }
    await ready(page);
    if (!await field.isVisible()) await page.locator('#new-message').click();
    assert.equal(await field.inputValue(), draft);
    await page.locator('#inline-send').click();
    await page.locator(visible).filter({ hasText: draft }).waitFor();
    report.savedDraftSent = true;

    // Another choice during the held startup follows the same shell handoff
    // as before. Its page and pencil both belong to the second topic.
    await page.close();
    const quick = await context.newPage();
    const quickTraffic = record(quick);
    await quick.goto(topicUrl(other));
    await quick.locator(visible).filter({ hasText: otherWords }).waitFor();
    const leave = await holdPencil('rapid-switch', () => quick.locator(row(topic)).click());
    try {
      await quick.locator('#messages[inert] .message-card').filter({ hasText: words }).waitFor();
      await quick.goBack({ waitUntil: 'commit' });
    } finally {
      await leave();
    }
    await quick.locator(visible).filter({ hasText: otherWords }).waitFor();
    assert.equal(await quick.locator('#messages .message-card').filter({ hasText: words }).count(), 0);
    assert.equal(await quick.locator('#inline-writing-body').inputValue(), '');
    assert.deepEqual(quickTraffic.errors, []);
    report.rapidSwitch = true;
    await quick.close();

    for (const [kind, address, after] of [
      ['message link', topicUrl(topic) + '&message=' + root, '#reader[open]'],
      ['unread landing', topicUrl(topic) + '&at=unread', visible],
      ['topic settings', topicUrl(topic) + '#act=topic-settings', '#topic-settings[open]'],
      ['Conversation', origin + '/?conversation=w1', 'body[data-ready=true]'],
    ]) {
      const next = await context.newPage();
      const routeTraffic = record(next);
      const letPencilAnswer = await holdPencil(kind, () => next.goto(address, { waitUntil: 'domcontentloaded' }));
      try {
        if (kind !== 'Conversation') await next.locator('#messages[inert] .message-card').first().waitFor();
        assert.equal(routeTraffic.commands.length, 0);
      } finally {
        await letPencilAnswer();
      }
      await next.locator(after).first().waitFor();
      assert.deepEqual(routeTraffic.errors, []);
      report.routes.push(kind);
      await next.close();
    }

    const note = await control({ method: 'agent_page', operation_id: 'early-dossier-note',
      item_id: 'early-dossier-note', topic_id: 't1', title: 'Notes to return to',
      body: '## Notes\n\nKeep the card open when returning from the Reader.' });
    assert.equal(note.status, 'committed');
    const returning = await context.newPage();
    const returnTraffic = record(returning);
    const sheet = returning.locator('dialog.notebook-sheet-dialog[open]');
    // The saved return marker is the handoff from the Reader, as written
    // by NotebookSheet.back() just before it opens the topic again.
    await returning.addInitScript(() => sessionStorage.setItem('notebook-return', JSON.stringify({
      id: 'early-dossier-note', back: true, from: '/?topic=t1', x: 0, y: 0,
    })));
    const resume = await holdPencil('Notebook return', () => returning.goto(topicUrl('t1'), { waitUntil: 'domcontentloaded' }));
    try {
      await returning.locator('#messages[inert] .message-card').first().waitFor();
    } finally {
      await resume();
    }
    await sheet.locator('.notebook-sheet-title').filter({ hasText: 'Notes to return to' }).waitFor();
    assert.deepEqual(returnTraffic.errors, []);
    report.routes.push('Notebook return');
    await returning.close();

    const reload = await context.newPage();
    const reloadTraffic = record(reload);
    await reload.goto(topicUrl(topic));
    await ready(reload);
    // Let initial HTTP reads finish so WebKit doesn't report their cancellation
    // when this test reloads the document.
    await reload.waitForLoadState('networkidle');
    await reload.evaluate(({ key, root }) => sessionStorage.setItem(key, JSON.stringify({ root, offset: 16 })), {
      key: JSON.stringify(['theseus.topicPlace', instance_id, actor, topic]), root,
    });
    const restore = await holdPencil('saved feed position', () => reload.reload({ waitUntil: 'domcontentloaded' }));
    try {
      await reload.locator('#messages[inert] .message-card').filter({ hasText: words }).waitFor();
    } finally {
      await restore();
    }
    await reload.locator(visible).filter({ hasText: words }).waitFor();
    assert.deepEqual(reloadTraffic.errors, []);
    report.routes.push('saved feed position');
    await reload.close();

    const refused = await context.newPage();
    const refusedTraffic = record(refused);
    await control({ method: 'read_fault', name: 'editor_state', status: 403, body: { error: { code: 'FORBIDDEN',
      message: 'Fixture denied the first pencil read' } } });
    await refused.goto(topicUrl(topic));
    await refused.locator('body[data-ready=true] #messages[inert] .message-card').filter({ hasText: words }).waitFor();
    assert.equal(refusedTraffic.commands.filter(command => command.kind.startsWith('draft.')).length, 0);
    assert.deepEqual(refusedTraffic.errors, []);
    report.editorRefusal = true;
    await refused.close();

    const retryTopic = 'retry-dossiers';
    const [retrySeed] = await control({ method: 'navigation_topics', topics: [
      { id: retryTopic, title: 'Dossiers before composer retry' },
    ] });
    assert.equal(retrySeed.status, 'committed');
    const retryRoot = retrySeed.result.message_id;
    const alternate = await control({ method: 'agent_message', sender: actor, source: 'topic', topic_id: retryTopic,
      operation_id: 'early-dossiers-newer-destination', divergence_reason: 'A separate dossier for the outline landing.',
      body: 'A newer choice in the same topic.', read: true });
    assert.equal(alternate.status, 'committed');
    const alternateRoot = alternate.result.message_id;
    const starred = await control({ method: 'stack_act', kind: 'message.star', sender: actor, topic_id: retryTopic,
      operation_id: 'early-dossiers-star-destination', message_id: alternateRoot, args: { starred: true } });
    assert.equal(starred.status, 'committed');
    const retry = await context.newPage();
    const retryTraffic = record(retry);
    await retry.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      let refusedJournal = false;
      IDBFactory.prototype.open = function (name, ...args) {
        if (!refusedJournal && name === 'aim-next-pending') {
          refusedJournal = true;
          throw Error('The first startup journal was refused.');
        }
        return open.call(this, name, ...args);
      };
    });
    await retry.goto(topicUrl(retryTopic) + '&message=' + retryRoot + '&land=dossier');
    await retry.locator('body[data-ready=true] #messages[inert]').waitFor();
    const openTopics = retry.locator('#outline button.ol-disclosure[aria-controls="ol-topics-w1"]');
    if (await openTopics.getAttribute('aria-expanded') !== 'true') await openTopics.click();
    const isDossierRead = id => read => read.name === 'topic_messages' && read.args.dossier_id === id;
    const selection = retry.waitForResponse(response => new URL(response.url()).pathname === '/api/view' &&
      isDossierRead(alternateRoot)(response.request().postDataJSON()));
    await retry.locator(`#outline a[data-dossier-id="${alternateRoot}"]`).click();
    await (await selection).finished();
    await retry.locator('#new-message').click();
    await retry.locator('#inline-retry').click();
    await retry.locator('#messages:not([inert]):not([aria-busy])').waitFor();
    assert.equal(retryTraffic.reads.filter(isDossierRead(retryRoot)).length, 0,
      'composer recovery does not replay the superseded dossier landing');
    assert.equal(retryTraffic.reads.filter(isDossierRead(alternateRoot)).length, 1);
    assert.deepEqual(retryTraffic.errors, []);
    report.routes.push('refused journal, newer outline landing, composer retry');
    await retry.close();

    const privateWords = 'A dossier in a topic the reader leaves.';
    const shared = await control({ method: 'agent_topic', operation_id: 'early-dossiers-access',
      title: 'A shared topic', body: privateWords });
    const access = await context.newPage();
    const accessTraffic = record(access);
    const editor = await holdPencil('access-change', () => access.goto(topicUrl(shared.topic_id),
      { waitUntil: 'domcontentloaded' }), 'callback');
    try {
      await access.locator('#messages[inert] .message-card').filter({ hasText: privateWords }).waitFor();
      const removed = await control({ method: 'item_721_participation', operation_id: 'early-dossiers-remove',
        topic_id: shared.topic_id, present: false });
      assert.equal(removed.status, 'committed');
      assert.equal(accessTraffic.commands.length, 0, 'no early command while access changes');
    } finally {
      await editor();
    }
    await access.locator('#messages[hidden]').waitFor({ state: 'attached' });
    assert.equal(await access.locator('#topic-title').textContent(), 'Topic unavailable');
    assert.equal(await access.locator('#inline-writing-body').isEnabled(), false);
    const accessWrites = accessTraffic.commands.filter(command => command.kind !== 'performance.record');
    report.accessCommands = accessWrites.map(command => command.kind);
    for (const command of accessWrites) {
      assert.equal(command.kind, 'topic.read_through');
      const receipt = await control({ method: 'agent_view', actor, name: 'operation',
        args: { operation_id: command.operation_id } });
      assert.equal(receipt.error?.code, 'FORBIDDEN');
    }
    assert.deepEqual(accessTraffic.errors, []);
    report.accessChange = true;
    await access.close();

    const archiveTopic = 'early-dossiers-archive';
    const [archiveOpening] = await control({ method: 'navigation_topics', topics: [
      { id: archiveTopic, title: 'Field notes and their archive' },
    ] });
    assert.equal(archiveOpening.status, 'committed');
    const archived = archiveOpening.result.message_id;
    const recent = await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: archiveTopic, direction: 'before', limit: 12 } });
    const archiveReceipt = await control({ method: 'stack_act', kind: 'stack.aside', sender: actor,
      message_id: archived, operation_id: 'early-dossier-put-away',
      args: { through: recent.items.find(item => item.id === archived).seq } });
    assert.equal(archiveReceipt.status, 'committed');
    const activeWords = 'Notes for the next field visit.';
    const active = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id: archiveTopic,
      operation_id: 'early-dossier-current', body: activeWords, divergence_reason: 'Current field notes.' });
    assert.equal(active.status, 'committed');

    const replica = p => p.locator(`#things .shelf-dossier[data-id="${archived}"]`);
    const reference = await context.newPage();
    await reference.goto(topicUrl(archiveTopic));
    await replica(reference).waitFor();
    const normalPosition = await replica(reference).boundingBox();
    assert.ok(normalPosition);
    await reference.close();

    const archive = await context.newPage();
    const archiveTraffic = record(archive);
    const archiveReads = () => archiveTraffic.reads.filter(read => read.name === 'dossier_archive').length;
    const bringBack = () => archiveTraffic.commands.filter(command => command.kind === 'stack.aside' &&
      command.target.message_id === archived && command.args.through === null);
    const startArchive = await holdPencil('desktop archive', () =>
      archive.goto(topicUrl(archiveTopic), { waitUntil: 'domcontentloaded' }));
    try {
      await archive.locator('#messages[inert] .message-card').filter({ hasText: activeWords }).waitFor();
      const earlyPosition = await replica(archive).count() ? await replica(archive).boundingBox() : null;
      const { x, y, width, height } = earlyPosition ?? normalPosition;
      await archive.mouse.click(x + width / 2, y + height / 2);
      // Allow the real click's handlers and the browser request observers to run.
      await archive.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      report.archive = { width: 1440, earlyReplica: Boolean(earlyPosition), earlyReads: archiveReads(),
        earlyCommands: bringBack().map(command => command.args) };
      assert.deepEqual(report.archive.earlyCommands, [], 'the desktop shelf cannot send Bring back while the pencil is held');
      assert.ok(report.archive.earlyReads <= 1, 'the foreground editor hold does not duplicate the archive read');
    } finally {
      await startArchive();
    }
    await ready(archive);
    await replica(archive).click();
    await archive.locator(`#messages .reply-stack[data-stack="${archived}"]`).waitFor();
    assert.equal(bringBack().length, 1);
    const restored = await control({ method: 'agent_view', actor, name: 'operation',
      args: { operation_id: bringBack()[0].operation_id } });
    assert.equal(restored.status, 'committed');
    report.archive.restored = true;
    assert.deepEqual(archiveTraffic.errors, []);
    await archive.close();

    for (const [width, colorScheme] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) {
      const preview = await browser.newPage({ viewport: { width, height: 844 }, colorScheme, reducedMotion: 'reduce' });
      await preview.route('**/api/view', separateOpening);
      const answer = await holdPencil(`preview-${width}-${colorScheme}`, () =>
        preview.goto(topicUrl(topic), { waitUntil: 'domcontentloaded' }));
      try {
        await preview.locator('#messages[inert] .message-card').filter({ hasText: words }).waitFor();
        await preview.screenshot({ path: `${output}/held-${width}-${colorScheme}.png` });
      } finally {
        await answer();
      }
      await preview.close();
    }
  }
  assert.deepEqual(traffic.errors, []);
  assert.deepEqual((await control({ method: 'admission_events' })).fatal, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(output + '/early-dossier-feed.json', JSON.stringify(report, null, 2) + '\n');
  assert.equal(report.fixture.code, 0, report.fixtureErrors);
}
