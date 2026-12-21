import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const out = process.argv[2], engine = process.env.AIM_ENGINE ?? 'chromium', roomy = process.env.AIM_RAIL_ROOMY === '1';
await mkdir(out, { recursive: true });
const browsers = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, density: roomy ? 'roomy' : 'regular', head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  verified: [], commands: [], pageErrors: [], nameBoxStyles: {} };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser, page;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const other = 'rail-exit-other';
  (await control({ method: 'navigation_topics', topics: [{ id: other, title: 'Other topic' }] })).forEach(committed);
  const { folder } = committed(await control({ method: 'folder', kind: 'folder.create',
    args: { name: 'Original folder' }, target: { workspace_id: 'w1' }, operation_id: '1046-folder' }));
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(roomy => localStorage.setItem('theseus-rail-spacing', roomy ? 'roomy' : 'regular'), roomy);
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => report.pageErrors.push(error.stack ?? error.message));
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) report.commands.push(request.postDataJSON().kind);
  });
  const command = kind => {
    const response = page.waitForResponse(response =>
      response.url().endsWith('/api/command') && response.request().postDataJSON().kind === kind);
    response.catch(() => {});
    return response;
  };
  const topicAt = id => page.waitForURL(url => url.searchParams.get('topic') === id);
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const outcome = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const topicPencil = outcome.locator('#ol-pencil-w1');
  const topicBox = outcome.locator('#ol-new-topic-w1');
  const outcomePencil = page.locator('#outline-new-outcome');
  const outcomeBox = page.locator('#outline-new-outcome-title');
  const topicRow = id => outcome.locator(`a[data-topic-id="${id}"]`);
  const folderRow = id => outcome.locator(`.ol-folder[data-folder-id="${id}"] > .ol-folder-name`);
  const name = outcome.getByRole('textbox', { name: 'Folder name' });
  const captureNameBox = async (label, box) => {
    report.nameBoxStyles[label] = await box.evaluate(input => {
      const style = getComputedStyle(input);
      const { width, height } = input.getBoundingClientRect();
      const { fontSize, fontFamily, borderRadius, borderWidth, paddingBlockStart, paddingInlineStart,
        backgroundColor, color } = style;
      return { width, style: { height, fontSize, fontFamily, borderRadius, borderWidth,
        paddingBlockStart, paddingInlineStart, backgroundColor, color } };
    });
    await page.screenshot({ path: out + '/' + label + '.png', animations: 'disabled' });
  };
  const openFolderMenu = async (row, label) => {
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: label, exact: true }).click();
  };
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  await page.goto(origin + '/?topic=t1');
  await ready();
  const disclosure = outcome.locator('.ol-disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  await topicRow(other).waitFor();

  // A real click reaches the row below the inline editor, even though saving
  // the editor can change the rail's layout. Repeat on a different row.
  for (const [title, dest] of [['Saved beside another topic', other], ['Second outside save', 't1']]) {
    const measure = dest === other;
    let delayList = false, heldRefresh = false;
    const delayPublication = async route => {
      if (route.request().postDataJSON().kind !== 'opening.publish') return route.fallback();
      await pause(2000);
      delayList = true;
      await route.fallback();
    };
    const delayProjection = async route => {
      const { name, args } = route.request().postDataJSON();
      if (delayList && !heldRefresh && name === 'workspace_topics' && args.workspace_id === 'w1') {
        heldRefresh = true;
        await pause(350);
      }
      await route.fallback();
    };
    if (measure) {
      await page.route('**/api/command', delayPublication);
      await page.route('**/api/view', delayProjection);
    }
    await topicPencil.click();
    await topicBox.fill(title);
    if (measure) {
      await captureNameBox('new-topic-box', topicBox);
      await topicRow(dest).scrollIntoViewIfNeeded();
      await topicRow(dest).evaluate((row, title) => {
        const initial = row.getBoundingClientRect().top;
        const started = performance.now();
        const trace = { displacement: 0, pendingFrames: 0, pendingFor: 0, simultaneous: 0, frames: 0 };
        let firstPending;
        const sample = now => {
          trace.frames++;
          trace.displacement = Math.max(trace.displacement, Math.abs(row.getBoundingClientRect().top - initial));
          const outcome = row.closest('.ol-outcome');
          const pending = outcome.querySelector('.rail-topic-pending');
          if (pending?.textContent.trim() === title && pending.getClientRects().length) {
            trace.pendingFrames++;
            firstPending ??= now;
            trace.pendingFor = now - firstPending;
            if ([...outcome.querySelectorAll('a[data-topic-id]')].some(link =>
              link.textContent.trim().startsWith(title) && link.getClientRects().length))
              trace.simultaneous++;
          }
          trace.elapsed = now - started;
          window.railNameFrame = requestAnimationFrame(sample);
        };
        window.railNameTrace = trace;
        window.railNameFrame = requestAnimationFrame(sample);
      }, title);
    }
    const published = command('opening.publish');
    await topicRow(dest).click();
    await topicAt(dest);
    const { topic } = committed(await (await published).json());
    await topicBox.waitFor({ state: 'detached' });
    await topicRow(topic.id).waitFor();
    if (measure) {
      report.stability = await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        cancelAnimationFrame(window.railNameFrame);
        return window.railNameTrace;
      });
      await page.unrouteAll({ behavior: 'wait' });
      assert.ok(heldRefresh, 'the refreshed list is held separately from the create');
      assert.ok(report.stability.displacement <= 8, JSON.stringify(report.stability));
      assert.ok(report.stability.pendingFor >= 1950, JSON.stringify(report.stability));
      assert.equal(report.stability.simultaneous, 0);
    }
    assert.equal((await view('topic', { topic_id: topic.id })).topic.title, title);
    assert.equal(new URL(page.url()).searchParams.get('topic'), dest);
    report.verified.push(title);
  }

  const publications = () => report.commands.filter(kind => kind === 'opening.publish').length;
  const beforeEmpty = publications();
  await topicPencil.click();
  await topicRow(other).click();
  await topicAt(other);
  await topicBox.waitFor({ state: 'detached' });
  assert.equal(publications(), beforeEmpty);
  await outcomePencil.click();
  await outcomeBox.fill('Outcome from a focus change');
  const created = command('workspace.create');
  await outcomeBox.press('Tab');
  const workspace = committed(await (await created).json()).workspace.id;
  await outcomeBox.waitFor({ state: 'detached' });
  assert.equal((await view('workspace', { workspace_id: workspace })).workspace.title, 'Outcome from a focus change');
  await page.locator(`#outline .ol-outcome[data-workspace-id="${workspace}"]`).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('topic'), other);
  report.verified.push('empty topic click and outcome Tab');

  await topicPencil.click();
  await topicBox.fill('Saved with the pencil');
  const pencilSave = command('opening.publish');
  await topicPencil.click();
  const pencilTopic = committed(await (await pencilSave).json()).topic.id;
  await topicBox.waitFor({ state: 'detached' });
  await topicRow(pencilTopic).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('topic'), other);
  await outcomePencil.click();
  await outcomePencil.click();
  await outcomeBox.waitFor({ state: 'detached' });
  report.verified.push('typed pencil save and empty pencil close');

  await openFolderMenu(folderRow(folder.id), 'Rename folder');
  await name.fill('Renamed from the rail');
  await captureNameBox('rename-folder-box', name);
  assert.deepEqual(report.nameBoxStyles['rename-folder-box'].style, report.nameBoxStyles['new-topic-box'].style,
    'the folder rename uses the New topic field styling');
  const renamed = command('folder.rename');
  await topicRow('t1').click();
  await topicAt('t1');
  assert.equal(committed(await (await renamed).json()).folder.name, 'Renamed from the rail');
  await folderRow(folder.id).getByText('Renamed from the rail', { exact: true }).waitFor();
  await openFolderMenu(folderRow(folder.id), 'Rename folder');
  await name.fill('');
  const beforeRename = report.commands.filter(kind => kind === 'folder.rename').length;
  await name.press('Tab');
  await name.waitFor({ state: 'detached' });
  assert.equal(report.commands.filter(kind => kind === 'folder.rename').length, beforeRename);
  await folderRow(folder.id).getByText('Renamed from the rail', { exact: true }).waitFor();
  report.verified.push('folder rename click and empty folder Tab');

  await openFolderMenu(folderRow(folder.id), 'New folder inside');
  await name.fill('Named from create');
  await captureNameBox('new-folder-box', name);
  assert.deepEqual(report.nameBoxStyles['new-folder-box'].style, report.nameBoxStyles['new-topic-box'].style,
    'the new folder uses the New topic field styling');
  const named = command('folder.rename');
  await name.press('Tab');
  const child = committed(await (await named).json()).folder;
  assert.equal(child.name, 'Named from create');
  assert.equal(child.parent_id, folder.id);
  await folderRow(child.id).getByText(child.name, { exact: true }).waitFor();
  report.verified.push('new folder name Tab');

  await openFolderMenu(folderRow(folder.id), 'Rename folder');
  await name.fill('Saved while selecting a topic');
  const selectionRename = command('folder.rename');
  await topicRow(other).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await topicRow(other).and(outcome.locator('[aria-selected=true]')).waitFor();
  assert.equal(committed(await (await selectionRename).json()).folder.name, 'Saved while selecting a topic');
  await page.keyboard.press('Escape');
  report.verified.push('outside click still selects a topic');

  await topicPencil.click();
  await topicBox.fill('Opened with Return');
  const returned = command('opening.publish');
  await topicBox.press('Enter');
  await topicAt(committed(await (await returned).json()).topic.id);
  await ready();
  report.verified.push('Return opens the new topic');

  const title = 'Saved before following Health';
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/api/command', async route => {
    const { kind, args } = route.request().postDataJSON();
    if (kind === 'opening.save' && args.title === title) {
      held.resolve(args.topic_id);
      await release.promise;
    }
    await route.continue();
  });
  await topicPencil.click();
  await topicBox.fill(title);
  const beforeHealth = page.url();
  let last;
  try {
    await page.locator('#settings-open').click();
    await page.locator('#health-link').click({ noWaitAfter: true });
    last = await Promise.race([held.promise, page.waitForURL(url => url.searchParams.has('health'))]);
    assert.ok(last, 'the name save starts before leaving the document');
    assert.equal(page.url(), beforeHealth);
  } finally {
    release.resolve();
  }
  await page.waitForURL(url => url.searchParams.has('health'));
  await ready();
  assert.equal((await view('topic', { topic_id: last })).topic.title, title);
  report.verified.push('full-document link waits for the rail save');

  await page.goto(origin + '/?topic=t1');
  await ready();
  await folderRow(folder.id).waitFor();
  await topicRow(other).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await openFolderMenu(folderRow(folder.id), 'Rename folder');
  await name.fill('Saved after another folder write');
  const releaseFolder = Promise.withResolvers();
  await page.route('**/api/command', async route => {
    if (route.request().postDataJSON().kind === 'folder.create') {
      await releaseFolder.promise;
    }
    await route.fallback();
  });
  const beforeDeparture = page.url();
  const folderRequested = page.waitForRequest(request =>
    request.url().endsWith('/api/command') && request.postDataJSON().kind === 'folder.create');
  folderRequested.catch(() => {});
  try {
    await page.getByRole('group', { name: 'Topic selection' }).getByRole('button', { name: 'New folder', exact: true }).click();
    await folderRequested;
    await page.locator('#settings-open').click();
    await page.locator('#health-link').click({ noWaitAfter: true });
    assert.equal(page.url(), beforeDeparture);
  } finally {
    releaseFolder.resolve();
  }
  await page.waitForURL(url => url.searchParams.has('health'));
  await ready();
  const { folders } = await view('workspace_topics', { workspace_id: 'w1', scope: 'root', limit: 20 });
  assert.equal(folders.find(row => row.id === folder.id)?.name, 'Saved after another folder write');
  report.verified.push('folder action and queued rename both finish before departure');

  // Leave even when the preceding create cannot be confirmed. Returning to
  // the rail recovers the same create and the same unsent rename.
  const recoveryTopic = 'rail-exit-recovery';
  (await control({ method: 'navigation_topics', topics: [{ id: recoveryTopic, title: 'Recovery selection' }] })).forEach(committed);
  await page.waitForLoadState('networkidle');
  await page.goto(origin + '/?topic=t1');
  await ready();
  await folderRow(folder.id).waitFor();
  await topicRow(recoveryTopic).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await openFolderMenu(folderRow(folder.id), 'Rename folder');
  const keptTitle = 'Kept through an unconfirmed folder write';
  await name.fill(keptTitle);
  const releaseUnconfirmed = Promise.withResolvers();
  const creates = [], renames = [];
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    if (command.kind === 'folder.create') {
      creates.push(command);
      if (creates.length === 1) {
        await releaseUnconfirmed.promise;
        await route.fulfill({ json: { instance_id: command.instance_id, operation_id: command.operation_id,
          kind: command.kind, status: 'unknown', recorded: false,
          error: { code: 'REQUEST_UNCONFIRMED', message: 'The fixture did not confirm the create.' } } });
        return;
      }
    }
    if (command.kind === 'folder.rename' && command.args.name === keptTitle) renames.push(command);
    await route.fallback();
  });
  const unconfirmed = page.waitForRequest(request =>
    request.url().endsWith('/api/command') && request.postDataJSON().kind === 'folder.create');
  unconfirmed.catch(() => {});
  try {
    await page.getByRole('group', { name: 'Topic selection' }).getByRole('button', { name: 'New folder', exact: true }).click();
    await unconfirmed;
    await page.locator('#settings-open').click();
    await page.locator('#health-link').click({ noWaitAfter: true });
  } finally {
    releaseUnconfirmed.resolve();
  }
  await page.waitForURL(url => url.searchParams.has('health'));
  await ready();
  assert.deepEqual(renames, [], 'a queued name stays unsent while the create is unconfirmed');
  const kept = await page.evaluate(() => Object.keys(sessionStorage)
    .filter(key => key.startsWith('aim-next.folder-action.v1:')).map(key => JSON.parse(sessionStorage.getItem(key))));
  const recovery = kept.find(record => record.renames?.some(rename => rename.envelope.args.name === keptTitle));
  assert.deepEqual(recovery?.pending?.envelope, creates[0]);
  const keptRename = recovery.renames.find(rename => rename.envelope.args.name === keptTitle).envelope;
  await page.waitForLoadState('networkidle');
  await page.goto(origin + '/?topic=t1');
  await ready();
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await folderRow(folder.id).getByText(keptTitle, { exact: true }).waitFor();
  assert.deepEqual(creates, [creates[0], creates[0]], 'the create recovers under its original operation');
  assert.deepEqual(renames, [keptRename], 'the queued rename sends once under the saved operation');
  report.verified.push('unconfirmed create releases the link and retains both operation identities');

  // The folded list keeps its existing set under the pointer. The placeholder
  // remains until the newly added quiet topic is visible in that list.
  const extra = Array.from({ length: 8 }, (_, i) => ({ id: '1046-fold-' + i, title: 'Fold topic ' + i }));
  (await control({ method: 'navigation_topics', topics: extra })).forEach(committed);
  await page.waitForLoadState('networkidle');
  await page.goto(origin + '/?topic=t1');
  await ready();
  await outcome.locator('button.ol-topic-more').waitFor();
  await topicRow(extra.at(-1).id).waitFor();
  await folderRow(folder.id).waitFor();
  if (await folderRow(folder.id).getAttribute('aria-expanded') === 'false') await folderRow(folder.id).click();
  // Deliver a folder count after the old page retires, before the next
  // route's module begins. A retired read must not paint a Retry notice.
  await page.evaluate(async folderId => {
    const { shell } = await import('/in-place-navigation.mjs');
    const outline = shell.outline, outcome = outline.outcomes.get('w1'), handles = shell.handles;
    const view = handles.view, load = shell.load;
    let releaseCounts;
    const heldCounts = new Promise(resolve => { releaseCounts = resolve; });
    handles.view = (name, args, ...options) => {
      const answer = view(name, args, ...options);
      if (name !== 'workspace_counts' || !args.folder_counts) return answer;
      handles.view = view;
      return answer.then(async result => {
        window.foldedFolderCountsHeld = true;
        await heldCounts;
        return result;
      });
    };
    shell.load = async function (...args) {
      this.load = load;
      releaseCounts();
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const list = outcome.folders.rows.get(folderId).rail;
      window.foldedFolderRead = {
        retired: !handles.current() && !handles.topicReadAllowed(),
        notice: list && !list.message.hidden ? list.message.textContent : '',
      };
      return load.apply(this, args);
    };
    outline.refreshFolders(outcome);
  }, folder.id);
  const countsDeadline = performance.now() + 7000;
  while (!await page.evaluate(() => window.foldedFolderCountsHeld === true)) {
    assert.ok(performance.now() < countsDeadline, 'the folder count read reached the hold');
    await pause(25);
  }
  const visibleTopic = outcome.locator('.ol-topic-list a[data-topic-id]:visible:not([aria-current=page])').first();
  const foldedDest = await visibleTopic.getAttribute('data-topic-id');
  const foldedTarget = topicRow(foldedDest), pendingTitle = 'Saved while the topic list is folded';
  await topicPencil.click();
  await topicBox.fill(pendingTitle);
  await foldedTarget.scrollIntoViewIfNeeded();
  await foldedTarget.evaluate(row => {
    const rail = row.closest('.rail'), outcome = row.closest('.ol-outcome').querySelector(':scope > .ol-row');
    const position = () => ({ row: row.getBoundingClientRect().top, outcome: outcome.getBoundingClientRect().bottom,
      scroll: rail.scrollTop, pageScroll: window.scrollY });
    const beforePointer = position();
    row.addEventListener('pointerdown', event => {
      if (!event.isTrusted) return;
      const pressed = position();
      const trace = { beforePointer, pressed, viewport: 0, withinOutcome: 0, frames: 0 };
      const frame = () => {
        const now = position();
        const viewport = Math.abs(now.row - pressed.row);
        const withinOutcome = Math.abs((now.row - now.outcome) - (pressed.row - pressed.outcome));
        if (viewport > trace.viewport) {
          trace.viewport = viewport;
          const notice = row.closest('.ol-outcome').querySelector('.ol-folder-topics > .notice:not([hidden])');
          trace.furthest = { ...now, folderNotice: notice?.textContent ?? '' };
        }
        trace.withinOutcome = Math.max(trace.withinOutcome, withinOutcome);
        trace.frames++;
        window.foldedRailFrame = requestAnimationFrame(frame);
      };
      window.foldedRailTrace = trace;
      window.foldedRailPosition = position;
      window.foldedRailFrame = requestAnimationFrame(frame);
    }, { capture: true, once: true });
  });
  const foldedPublish = command('opening.publish');
  await foldedTarget.click();
  await topicAt(foldedDest);
  const savedInFold = committed(await (await foldedPublish).json()).topic.id;
  await outcome.locator(`a[data-topic-id="${savedInFold}"][data-rail-fold=folded]`).waitFor({ state: 'attached' });
  await outcome.locator('.rail-topic-pending').filter({ hasText: pendingTitle }).waitFor();
  report.foldedStability = await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    cancelAnimationFrame(window.foldedRailFrame);
    return { ...window.foldedRailTrace, settled: window.foldedRailPosition?.() };
  });
  report.foldedFolderRead = await page.evaluate(() => window.foldedFolderRead);
  assert.deepEqual(report.foldedFolderRead, { retired: true, notice: '' });
  assert.ok(report.foldedStability?.frames > 0, 'sample the folded row from the native pointer press');
  assert.ok(report.foldedStability.viewport <= 8, JSON.stringify(report.foldedStability));
  await page.locator('#main').click({ position: { x: 40, y: 180 } });
  await topicRow(savedInFold).waitFor();
  await outcome.locator('.rail-topic-pending').waitFor({ state: 'detached' });
  report.verified.push('folded list keeps the pending slot until the saved row is shown');

  const freshTopic = 'folder-name-only-new';
  const [freshOpening] = (await control({ method: 'navigation_topics', topics: [
    { id: freshTopic, title: 'Unread topic in this folder' },
  ] })).map(committed);
  committed(await control({ method: 'folder', kind: 'folder.place', operation_id: '1127-only-new-placement',
    target: { workspace_id: 'w1' }, args: { topic_ids: [freshTopic], dest: folder.id, mode: 'move' } }));
  committed(await control({ method: 'agent_message', operation_id: '1127-only-new-badge', topic_id: freshTopic,
    join: true, sender: agent, reply_to: freshOpening.message_id, body: 'Unread reply in the folder.',
    reply_without_quote: 'Isolated unread fixture.' }));
  const onlyNew = page.locator('#outline-only-new');
  await onlyNew.click();
  assert.equal(await onlyNew.getAttribute('aria-pressed'), 'true');
  await openFolderMenu(folderRow(folder.id), 'Rename folder');
  await name.waitFor();
  assert.equal(await name.evaluate(input => input === document.activeElement), true);
  await name.press('Escape');
  await name.waitFor({ state: 'detached' });
  report.verified.push('folder rename stays focused under Only New');
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack ?? error);
  if (page) report.outline = await page.locator('#outline .ol-outcome a[data-topic-id]').evaluateAll(rows =>
    rows.map(row => ({ id: row.dataset.topicId, text: row.textContent, visible: !!row.getClientRects().length }))).catch(() => []);
  if (page) report.nameBoxes = await page.locator('.one-line, .ol-folder-rename').evaluateAll(lines =>
    lines.map(line => ({ focused: line.contains(document.activeElement), text: line.querySelector('input')?.value,
      status: line.textContent, active: document.activeElement?.outerHTML.slice(0, 180) }))).catch(() => []);
  throw error;
} finally {
  try { if (browser) await browser.close(); }
  finally {
    fixture.stdin.end();
    report.fixture = await exit;
    report.fixtureErrors = errors();
    await writeFile(out + '/native.json', JSON.stringify(report, null, 2) + '\n');
  }
}
