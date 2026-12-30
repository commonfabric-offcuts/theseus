// Run from either checkout against an isolated live fixture. Hold the first
// operation read to exercise normal sidebar interaction during recovery.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', phase = 'candidate', widthArg = '1280',
  look = engine === 'chromium' ? 'paper' : 'black',
  colorScheme = engine === 'chromium' ? 'light' : 'dark'] = process.argv.slice(2);
const width = Number(widthArg), phone = width === 390;
const engines = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, phase, width, look, colorScheme, traces: {}, errors: [] };
const unconfirmed = { status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'No confirmation' } } };
const saved = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser, page, release;
const shot = name => page.screenshot({ path: out + '/' + name + '.png' });

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const titles = ['Agenda', 'Brief', 'Calendar', 'Draft', 'Exhibit', 'Figures'];
  const topics = titles.map(title => ({ id: title.toLowerCase(), title, participants: [agent] }));
  const openings = (await control({ method: 'navigation_topics', topics })).map(saved);
  const question = 'Which agenda should we use?';
  saved(await control({ method: 'agent_message', topic_id: 'agenda', sender: agent, whole_topic: true,
    read: true, operation_id: 'review', body: question, post_args: { reply_to: openings[0].message_id,
      reply_without_quote: 'Requesting feedback.', intent: 'ask', addressees: [actor],
      ask_wait: { root_id: openings[0].message_id, cover_revision: 0, questions: [
        { actor_id: actor, text: question, options: ['Morning', 'Evening'], default: 'Morning', reason: null },
      ] } } }));
  const folder = async args => saved(await control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id: 'w1' }, operation_id: 'create-' + args.name })).folder.id;
  const home = await folder({ name: 'Inbox', topic_ids: topics.map(topic => topic.id) });
  const dest = await folder({ name: 'Library' });
  const archive = await folder({ name: 'Archive' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, colorScheme,
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(9500);
  let reloading = false;
  report.leaving = [];
  page.on('pageerror', error => {
    if (engine === 'webkit' && reloading && error.message.endsWith('/api/view due to access control checks.'))
      report.leaving.push(error.message);
    else report.errors.push(error.message);
  });
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  const operations = new Map(), bytes = new Map();
  const held = new Promise(resolve => { release = resolve; });
  let manual = false;
  await page.route('**/api/command', async route => {
    const request = route.request(), command = request.postDataJSON();
    if (command.kind !== 'folder.move' && (command.kind !== 'folder.place' || command.args.mode !== 'move'))
      return route.continue();
    const id = command.kind === 'folder.move' ? 'archive' : command.args.topic_ids[0], op = command.operation_id;
    operations.set(op, id);
    const trace = report.traces[id] ??= [];
    trace.push('write');
    if (!bytes.has(id)) bytes.set(id, request.postData());
    assert.equal(request.postData(), bytes.get(id));
    if (id === 'brief' && trace.length === 1) return route.abort('failed');
    // The control's transport can replay without checking. Keep that blind
    // replay inconclusive too, so the old confirmation UI remains visible.
    if (id === 'brief' && !trace.includes('receipt')) return route.fulfill(unconfirmed);
    if (id === 'draft') saved(await (await route.fetch()).json());
    if (trace.length === 1 || id === 'exhibit' && !manual) return route.fulfill(unconfirmed);
    await route.continue();
  });
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    const id = name === 'operation' && operations.get(args.operation_id);
    if (id) {
      report.traces[id].push('receipt');
      if (id === 'brief') await held;
    }
    await route.continue();
  });
  const box = id => page.locator('#outline .ol-folder[data-folder-id="' + id + '"]');
  const row = (id, folder = home) => box(folder).locator('a.nav-item[data-topic-id="' + id + '"]');
  const expand = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    if (phone && !await page.locator('#rail').isVisible()) await page.locator('#rail-open').tap();
    const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
    for (const button of [disclosure, ...[home, dest].map(id => box(id).locator(':scope > .ol-folder-name'))])
      if (await button.getAttribute('aria-expanded') === 'false') await button.click();
    await row('agenda').waitFor();
  };
  const bar = page.locator('.ol-selection-bar');
  const notice = () => box(home).locator('.ol-folder-change-feedback').filter({ hasText: 'Exhibit' });
  const pick = async id => {
    await row(id).click({ modifiers: ['Meta'] });
    await bar.getByRole('button', { name: 'Move to…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Move to' });
    await dialog.locator('select').selectOption(dest);
    await dialog.getByRole('button', { name: 'Move', exact: true }).click();
  };
  const silent = async () => {
    assert.equal(await bar.isVisible(), false);
    assert.equal(await page.locator('.toast-tray').getByText(/Moved|Check again|Try again/).count(), 0);
  };
  const checkRenameEscape = async () => {
    // Escape dismisses only the rename field, both while awaiting a
    // reply and when the same operation has become unconfirmed.
    for (const [folderId, prior, name, escapePending] of [
      [home, 'Inbox', 'Renamed inbox', true], [dest, 'Library', 'Renamed library', false],
    ]) {
      const events = [];
      const pause = new Promise(resolve => { release = resolve; });
      let original;
      const writeRename = async route => {
        const command = route.request().postDataJSON();
        if (command.kind !== 'folder.rename') return route.fallback();
        events.push('write');
        original = command;
        await pause;
        await route.fulfill(unconfirmed);
      };
      const readRename = async route => {
        const { name: view, args } = route.request().postDataJSON();
        if (view !== 'operation' || args.operation_id !== original?.operation_id) return route.fallback();
        events.push('check');
        if (events.length === 2) return route.fulfill(unconfirmed);
        saved(await control({ ...original, method: 'folder' }));
        await route.continue();
      };
      await page.route('**/api/command', writeRename);
      await page.route('**/api/view', readRename);
      const folderRow = box(folderId).locator(':scope > .ol-folder-name');
      await folderRow.press('Shift+F10');
      await page.getByRole('menu', { name: 'This folder', exact: true })
        .getByRole('menuitem', { name: 'Rename folder', exact: true }).press('Enter');
      const input = page.getByRole('textbox', { name: 'Folder name' });
      const rowFeedback = box(folderId).locator(':scope > .ol-folder-change-feedback');
      const check = rowFeedback.locator('button').filter({ hasText: /^Check folder change$/ });
      await input.fill(name);
      const submitted = page.waitForRequest(req => req.url().endsWith('/api/command') &&
        req.postDataJSON().kind === 'folder.rename');
      await input.press('Enter');
      await submitted;
      if (!escapePending) { release(); await check.waitFor(); }
      await input.press('Escape');
      await input.waitFor({ state: 'hidden' });
      assert.equal(await folderRow.locator('.ol-folder-title').textContent(), prior);
      if (escapePending) {
        assert.match(await rowFeedback.getByRole('status').textContent(), /Saving/);
        assert.equal(await check.isVisible(), false);
        await shot('rename-escape-pending');
        release();
      }
      await check.waitFor();
      assert.match(await rowFeedback.getByRole('status').textContent(), /unconfirmed/);
      await shot(escapePending ? 'rename-after-pending-unconfirmed' : 'rename-escape-unconfirmed');
      await check.click();
      await folderRow.getByText(name, { exact: true }).waitFor();
      await rowFeedback.waitFor({ state: 'detached' });
      assert.deepEqual(events, ['write', 'check', 'check']);
      await page.unroute('**/api/command', writeRename);
      await page.unroute('**/api/view', readRename);
    }
  };
  await page.goto(origin + '/?topic=agenda');
  await expand();
  if (phone && phase !== 'control') await checkRenameEscape();
  else {
    const read = page.waitForRequest(r => r.url().endsWith('/api/view') && r.postDataJSON().name === 'operation');
    await pick('brief');
    await read;
    await shot('pending');
    if (phase === 'control') {
      release();
      await bar.locator('.ol-folder-check').waitFor();
      await shot('failed');
      assert.equal(await row('brief').getAttribute('data-move-pending'), null);
    } else {
      await silent();
      const locked = row('brief');
      const clock = locked.locator(':scope > .ol-move-clock');
      await clock.waitFor();
      assert.equal(await clock.evaluate(node => node.getBoundingClientRect().width), 14);
      assert.equal(await locked.evaluate(el => getComputedStyle(el).cursor), 'not-allowed');
      assert.equal(await locked.evaluate(el => el.dispatchEvent(new DragEvent('dragstart',
        { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }))), false);
      assert.equal(await page.locator('.ol-topic-drag-tag').count(), 0);
      await row('agenda').click({ modifiers: ['Meta'] });
      await row('calendar').click({ modifiers: ['Shift'] });
      assert.equal(await locked.getAttribute('aria-selected'), null);
      assert.equal(await bar.locator('strong').textContent(), '2 selected');
      await shot('range');
      await page.keyboard.press('Escape');
      const other = row('calendar');
      if (engine === 'chromium') {
        const { x, y, width, height } = await other.boundingBox();
        await page.mouse.move(x + width / 2, y + height / 2);
        await page.mouse.down();
        await page.mouse.move(x + width / 2 + 12, y + height / 2, { steps: 3 });
        await page.locator('.ol-topic-drag-tag').waitFor();
        await page.mouse.move(800, 420, { steps: 8 });
        await page.mouse.up();
        await page.locator('.ol-topic-drag-tag').waitFor({ state: 'detached' });
      } else assert(await other.evaluate(el => {
        const dataTransfer = new DataTransfer();
        el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
        const tag = Boolean(document.querySelector('.ol-topic-drag-tag'));
        el.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
        return tag;
      }));
      release();
      await page.locator('#outline [data-move-pending]').waitFor({ state: 'detached' });
      assert.deepEqual(report.traces.brief, ['write', 'receipt', 'write']);
      assert.equal(await other.getAttribute('aria-selected'), 'true');
      await page.keyboard.press('Escape');
      await expand();
      await row('brief', dest).waitFor();
      await silent();
      await shot('recovered');
      // The live update can paint the destination between detaching the source
      // and checking the original operation. Wait for the receipt itself.
      const confirmed = page.waitForResponse(r => r.url().endsWith('/api/view') &&
        r.request().postDataJSON().name === 'operation' && operations.get(r.request().postDataJSON().args.operation_id) === 'draft');
      await pick('draft');
      saved(await (await confirmed).json());
      await page.locator('#outline [data-move-pending]').waitFor({ state: 'detached' });
      await expand();
      await row('draft', dest).waitFor();
      assert.deepEqual(report.traces.draft, ['write', 'receipt']);
      await silent();
      await pick('exhibit');
      await notice().waitFor();
      // Ignore only the source's own adjacent dossier containers.
      const sourceTopic = await notice().evaluate(line => {
        let previous = line.previousElementSibling;
        while (previous?.matches('.ol-dossiers[data-parent-topic-id="exhibit"]')) previous = previous.previousElementSibling;
        return previous?.dataset.topicId;
      });
      assert.equal(sourceTopic, 'exhibit');
      assert.equal(await notice().locator('[role=status]').textContent(), 'Move of “Exhibit” is unconfirmed.');
      assert.deepEqual(report.traces.exhibit, ['write', 'receipt', 'write']);
      assert.equal(await bar.isVisible(), false);
      await shot('failed');

      // A failed move must neither disable another folder's menu nor be cleared
      // by the other folder's receipt. Reconnect only the new move.
      const source = box(archive).locator(':scope > .ol-folder-name');
      await source.focus();
      await page.keyboard.press('Shift+F10');
      await page.getByRole('menu', { name: 'This folder', exact: true }).getByRole('menuitem', { name: /Move to/ }).press('Enter');
      await page.getByRole('menu', { name: 'Move folder to' }).getByRole('menuitem', { name: 'Library', exact: true }).press('Enter');
      await source.locator(':scope > .ol-move-clock').waitFor();
      assert.equal(await source.evaluate(el => getComputedStyle(el).cursor), 'not-allowed');
      assert.equal(await page.locator('#outline [data-move-pending]').count(), 2);
      report.names = await page.locator('#outline [data-move-pending] > :is(.topic-rail-title,.ol-folder-title)').evaluateAll(names =>
        names.map(name => {
          const { x, y, width, height } = name.getBoundingClientRect();
          return { title: name.textContent, opacity: getComputedStyle(name.parentElement).opacity, x, y, width, height };
        }));
      await shot('parallel');
      await box(dest).locator('.ol-folder[data-folder-id="' + archive + '"]').waitFor({ state: 'attached' });
      assert.deepEqual(report.traces.archive, ['write', 'receipt', 'write']);
      assert.equal(await notice().count(), 1);
      assert.equal(await page.locator('#outline [data-move-pending]').count(), 1);

      await row('figures').click();
      await page.waitForURL(url => url.searchParams.get('topic') === 'figures');
      await page.locator('body[data-ready=true]').waitFor();
      await notice().waitFor();
      assert.equal(await notice().count(), 1);
      assert.deepEqual(report.traces.exhibit, ['write', 'receipt', 'write']);
      await page.waitForLoadState('networkidle');
      reloading = true;
      try { await page.reload(); } finally { reloading = false; }
      await expand();
      await notice().waitFor();
      await row('exhibit').locator(':scope > .ol-move-clock').waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForTimeout(1800);
      assert.equal(await notice().count(), 1);
      assert.equal(await bar.isVisible(), false);
      assert.deepEqual(report.traces.exhibit, ['write', 'receipt', 'write']);
      await shot('restored');
      manual = true;
      await notice().locator('button').filter({ hasText: /^Check folder change$/ }).click();
      await row('exhibit', dest).waitFor();
      assert.deepEqual(report.traces.exhibit, ['write', 'receipt', 'write', 'receipt', 'write']);
      assert.equal(await page.locator('#outline [data-move-pending]').count(), 0);
      await silent();
      await shot('manual');

      await checkRenameEscape();

      // Outcome cards share the sidebar's topic locks without its DOM marker.
      // Hold the middle card's move while the two outer cards move together.
      // The outcome shows top-level topics only. The earlier six all live in folders.
      const rootTopics = ['Red', 'Green', 'Blue'].map(title => ({ id: 'card-' + title.toLowerCase(), title }));
      (await control({ method: 'navigation_topics', topics: rootTopics })).forEach(saved);
      const cards = page.locator('.outcome-topic-cards a[data-folder-selectable][data-topic-id^="card-"]:visible');
      reloading = true;
      try { await page.goto(origin + '/?workspace=w1'); } finally { reloading = false; }
      await cards.nth(2).waitFor();
      const [a, b, c] = await cards.evaluateAll(rows => rows.map(row => row.dataset.topicId));
      const card = id => cards.and(page.locator('[data-topic-id="' + id + '"]'));
      const middle = new Promise(resolve => { release = resolve; });
      report.cardMoves = [];
      await page.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (command.kind !== 'folder.place') return route.fallback();
        report.cardMoves.push(command.args.topic_ids);
        if (command.args.topic_ids[0] === b) await middle;
        await route.continue();
      });
      const moveCards = async () => {
        await bar.getByRole('button', { name: 'Move to…' }).click();
        const dialog = page.getByRole('dialog', { name: 'Move to' });
        await dialog.locator('select').selectOption(archive);
        await dialog.getByRole('button', { name: 'Move', exact: true }).click();
      };
      const placement = r => r.url().endsWith('/api/command') && r.postDataJSON().kind === 'folder.place';
      // On the unchanged control, opening the card selection bar in desktop
      // WebKit can report one resize notice. Record it only during selection.
      const selectCard = async (id, modifier) => {
        assert.deepEqual(report.errors, []);
        await card(id).click({ modifiers: [modifier] });
        if (engine !== 'webkit') return;
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        if (!report.resizeNotice && report.errors.length === 1 &&
            report.errors[0] === 'ResizeObserver loop completed with undelivered notifications.') {
          report.resizeNotice = report.errors.pop();
        }
      };
      const started = page.waitForRequest(placement);
      await selectCard(b, 'Meta');
      await moveCards();
      await started;
      await selectCard(a, 'Meta');
      await selectCard(c, 'Shift');
      const selected = () => cards.and(page.locator('[data-folder-selected]')).evaluateAll(rows => rows.map(row => row.dataset.topicId));
      assert.deepEqual(await selected(), [a, c]);
      await selectCard(b, 'Meta');
      assert.deepEqual(await selected(), [a, c]);
      await shot('cards');
      const placed = page.waitForResponse(r => placement(r.request()));
      await moveCards();
      saved(await (await placed).json());
      assert.deepEqual(report.cardMoves, [[b], [a, c]]);
      const last = page.waitForResponse(r => placement(r.request()));
      release();
      saved(await (await last).json());
    }
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.message;
  if (page) await shot('failure');
  throw error;
} finally {
  release?.();
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
