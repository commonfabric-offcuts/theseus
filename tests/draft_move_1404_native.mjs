import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const build = pencilBuild(['inline-composer.mjs', 'draft-move.mjs', 'wiki-new-wiki.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--media']);
const { control, exit } = fixtureControl(fixture);
const errors = [];
let browser;
try {
  const { origin, token, instance_id, agent, actor, media } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const commit = async (kind, target, expected, args) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...expected } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result;
  };
  const source = 'trail-1404', destination = 'stations-1404', quiet = 'quiet-1404';
  for (const item of await control({ method: 'navigation_topics', topics: [
    { id: source, title: 'Trail plans', participants: [agent] }, { id: quiet, title: 'Field notes' },
    { id: destination, title: 'Stations' }, { id: 'camp-1404', title: 'Camp', participants: [agent] },
  ] })) assert.equal(item.status, 'committed', JSON.stringify(item.error));
  const binding = id => ({ topic_id: id, source_ref: { kind: 'topic', id } });
  const file = media[0];
  for (const id of [source, quiet]) await commit('draft.save', { draft_id: 'draft-' + id }, { draft_revision: 0 },
    { ...binding(id), body: 'Carry my note', generation: 'g-' + id, attachments: [{ id: file.id }],
      ...(id === source ? { addressees: [agent], whisper: true } : {}) });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  browser.activePage = page;
  let leaving = false;
  page.on('pageerror', e => {
    if (engine === 'webkit' && leaving && /\/api\/(?:bootstrap|view) due to access control checks\.$/.test(e.message))
      console.log('Cancelled during navigation', e.message);
    else errors.push(e.message);
  });
  const open = async id => {
    leaving = true;
    try {
      await page.goto(origin + '/?topic=' + id);
      await page.locator('body[data-ready=true]').waitFor();
    } finally { leaving = false; }
    const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
    const toggle = outcome.locator('.ol-disclosure');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await outcome.locator('a[data-topic-id="' + destination + '"]').click({ modifiers: ['Meta', 'Shift'] });
  };
  const sheet = page.locator('#new-message-sheet[open]');
  const field = sheet.locator('#inline-writing-body');
  const chip = sheet.locator('#inline-post-destination');
  const undo = sheet.locator('.release-toast').filter({ hasText: 'Whisper' });
  const shot = name => page.screenshot({ path: out + '/' + name + '.png', animations: 'disabled' });
  const saved = async id => {
    await page.waitForFunction(() => document.querySelector('#inline-save-state')?.textContent === 'Saved to Theseus');
    return (await api.view('editor_state', binding(id))).draft;
  };
  await open(source);
  await verifyPencilBuild(page, build);
  await chip.waitFor();
  await undo.waitFor();
  assert.equal(await field.inputValue(), 'Carry my note');
  assert.equal(await undo.count(), 1);
  assert.match(await undo.innerText(), /To:/);
  await shot('removed');
  await page.setViewportSize({ width: 390, height: 844 });
  const undoButton = undo.getByRole('button', { name: 'Undo', exact: true });
  await undoButton.waitFor();
  const clearOf = async (notice, selector) => {
    await notice.evaluate(line => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const overlaps = await notice.evaluate((line, selector) => {
      const a = line.getBoundingClientRect();
      const b = document.querySelector(selector).getBoundingClientRect();
      return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
    }, selector);
    assert.equal(overlaps, false, 'Undo leaves ' + selector + ' visible');
  };
  await clearOf(undo, '#inline-writing-body');
  const hit = await undoButton.evaluate(button => {
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  assert.ok(hit, 'Undo can be tapped on a phone');
  assert.equal(await undo.evaluate(line => line.scrollWidth > line.clientWidth), false);
  await shot('phone');
  await page.setViewportSize({ width: 1360, height: 900 });
  await field.fill('Carry my note and this edit');
  await undo.getByRole('button', { name: 'Undo', exact: true }).click();
  await chip.waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), 'Carry my note and this edit');
  const restored = await saved(source);
  assert.equal(restored.whisper, true);
  assert.deepEqual(restored.addressees, [agent]);
  assert.equal(restored.attachments[0].id, file.id);
  assert.equal(restored.pencil_destination, undefined);
  await shot('restored');
  // Keep the recipient on the first move. The next destination needs
  // another people read, during which Undo must still restore privacy.
  await field.fill('Carry my note #Camp');
  await sheet.getByRole('option', { name: /Camp in/ }).click();
  await undo.waitFor();
  const camp = await saved(source);
  assert.equal(camp.pencil_destination.topicId, 'camp-1404');
  assert.deepEqual(camp.addressees, [agent]);
  const pending = Promise.withResolvers(), release = Promise.withResolvers(), finished = Promise.withResolvers();
  const delayPeople = async route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'topic' || args.topic_id !== destination) return route.continue();
    pending.resolve();
    await release.promise;
    await route.abort('failed');
    finished.resolve();
  };
  await page.route('**/api/view', delayPeople);
  try {
    await field.fill('Carry my note #Stat');
    await sheet.getByRole('option', { name: /Stations in/ }).click();
    await Promise.race([pending.promise, undo.waitFor({ state: 'hidden' }).then(() => assert.fail('Undo disappeared'))]);
    await undoButton.click();
    await chip.waitFor({ state: 'hidden' });
    await shot('cancelled-lookup');
  } finally { release.resolve(); }
  await finished.promise;
  await page.unroute('**/api/view', delayPeople);
  const privateAgain = await saved(source);
  assert.equal(privateAgain.whisper, true);
  assert.equal(privateAgain.pencil_destination, undefined);
  assert.equal(privateAgain.attachments[0].id, file.id);
  assert.deepEqual(privateAgain.addressees, [agent]);
  console.log(engine, 'Undo cancelled a delayed second lookup and restored the saved Whisper');
  // Repeat through the in-field picker, then replace the notice with a quiet move.
  await field.fill('Carry my note #Stat');
  await sheet.getByRole('option', { name: /Stations in/ }).click();
  await undo.waitFor();
  assert.equal(await field.inputValue(), 'Carry my note ');
  const moved = await saved(source);
  assert.equal(moved.pencil_destination.topicId, destination);
  assert.equal(moved.attachments[0].id, file.id);
  assert.ok(!moved.whisper);
  assert.deepEqual(moved.addressees, []);
  await field.fill('Carry my note #Field');
  await sheet.getByRole('option', { name: /Field notes in/ }).click();
  await sheet.getByRole('button', { name: /Clear destination .*Field notes/ }).waitFor();
  assert.equal(await undo.count(), 0);
  await saved(source);
  await open(quiet);
  await chip.waitFor();
  assert.equal(await field.inputValue(), 'Carry my note');
  assert.equal(await sheet.locator('.release-toast').count(), 0);
  const carried = await saved(quiet);
  assert.equal(carried.attachments[0].id, file.id);
  assert.equal(carried.pencil_destination.topicId, destination);
  await shot('quiet');
  const answer = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === 'message.post');
  await sheet.locator('#inline-send').click();
  assert.equal((await (await answer).json()).status, 'committed');
  await sheet.waitFor({ state: 'hidden' });
  const { items } = await api.view('topic_messages', { topic_id: destination, limit: 20 });
  const published = items.filter(item => item.body === 'Carry my note');
  assert.equal(published.length, 1);
  assert.equal(published[0].attachments[0].id, file.id);
  console.log(engine, 'Whisper, missing name, later typing, repeated move, silent file move and one post passed');

  // Use the served sheet and its actual journal with two suggestion identities.
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.locator('#topic-knowledge .topic-knowledge-home').waitFor();
  await page.evaluate(async ({ instance_id, actor, source }) => {
    const app = document.querySelector('script[type=module][src$="/app.mjs"]').src;
    const { NewWikiSheet, loadNewWikiStyle } = await import(new URL('wiki-new-wiki.mjs', app));
    await loadNewWikiStyle(document);
    window.openSuggestion = async id => {
      const box = new NewWikiSheet({ host: document.querySelector('#topic-knowledge'), opener: document.body, topic: { id: source },
        bootstrap: { instance_id, actor }, read: async () => ({ can_create: true, topic_id: source, keepers: [] }),
        suggestion: { wikiId: 'wiki-trail', id, name: 'Trail records' }, current: () => true, closed() {} });
      await box.show();
      window.box = box;
    };
    await openSuggestion('first');
  }, { instance_id, actor, source: quiet });
  const dialog = page.locator('dialog.new-wiki[open]');
  const keeps = dialog.getByLabel('Keeps', { exact: true });
  await keeps.fill('Trail maps');
  await page.evaluate(async () => {
    await box.save();
    box.dispose();
    await box.store.close();
    await openSuggestion('second');
  });
  assert.equal(await keeps.inputValue(), 'Trail maps');
  assert.equal(await page.evaluate(() => box.row.fromSuggestion.suggestion_id), 'second');
  assert.notEqual(await dialog.evaluate(form => getComputedStyle(form).backgroundColor), 'rgba(0, 0, 0, 0)');
  const wikiUndo = dialog.locator('.draft-move-notice');
  await clearOf(wikiUndo, '.new-wiki-actions');
  await shot('wiki-suggestion');
  await page.setViewportSize({ width: 390, height: 844 });
  await clearOf(wikiUndo, '.new-wiki-actions');
  await shot('wiki-phone');
  await page.setViewportSize({ width: 1360, height: 900 });
  await keeps.fill('Trail maps and distances');
  await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
  assert.equal(await keeps.inputValue(), 'Trail maps and distances');
  assert.equal(await page.evaluate(() => box.row.fromSuggestion.suggestion_id), 'first');
  console.log(engine, 'New Wiki move and Undo kept edits');
  await page.evaluate(() => box.dispose());

  await commit('dossier_order.set', {}, { order_revision: 0 }, { enabled: true });
  const topic_id = 'reply-1404';
  const [workspace] = await control({ method: 'navigation_workspaces', workspaces: [
    { id: 'walkers', title: 'Walkers', team: [agent], purpose: '' },
  ] });
  assert.equal(workspace.status, 'committed');
  const [created] = await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Reply here', workspace_id: 'walkers', sender: agent, participants: [actor] },
  ] });
  const root = created.result.message_id;
  const arrival = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id,
    body: 'The trail map is ready.', sender: agent, whole_topic: true,
    post_args: { intent: 'tell', addressees: [actor], reply_to: root, reply_without_quote: 'Trail update.' } });
  assert.equal(arrival.status, 'committed');
  const scope = { topic_id, source_ref: { kind: 'message', id: root } };
  await commit('draft.save', { draft_id: 'reply-source-1404' }, { draft_revision: 0 }, {
    ...scope, body: 'Keep our map', attachments: [{ id: file.id }], addressees: [agent], whisper: true,
    generation: 'reply-cycle-1404',
  });
  leaving = true;
  try {
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('[data-single-dossier-view] [data-center-dossier][data-dossier="' + root + '"]').waitFor();
  } finally { leaving = false; }
  await page.locator('#new-message').click();
  await sheet.getByRole('tab', { name: 'Reply', exact: true }).click();
  const reply = sheet.locator('#inline-center-dossier-reply .card-reply-composer');
  const writing = reply.locator('textarea[id$="-writing-body"]');
  await writing.waitFor();
  assert.equal(await writing.inputValue(), 'Keep our map');
  await writing.fill('Keep our map #Stat');
  await reply.getByRole('option', { name: /Stations in/ }).click();
  await undo.waitFor();
  assert.equal(await field.inputValue(), 'Keep our map ');
  await shot('reply');
  await field.fill('Keep our map too');
  await undo.getByRole('button', { name: 'Undo', exact: true }).click();
  await writing.waitFor();
  assert.equal(await writing.inputValue(), 'Keep our map too');
  await page.waitForFunction(() => document.querySelector(
    '#inline-center-dossier-reply .card-reply-composer [id$="-save-state"]').textContent === 'Saved to Theseus');
  const returned = (await api.view('editor_state', scope)).draft;
  assert.equal(returned.whisper, true);
  assert.equal(returned.attachments[0].id, file.id);
  assert.equal(returned.body, 'Keep our map too');
  assert.deepEqual(returned.addressees, [agent]);
  assert.equal((await api.view('editor_state', binding(topic_id))).draft?.body ?? '', '');
  console.log(engine, 'Reply Undo restored its private audience, attachment and newer typing');
  assert.deepEqual(errors, []);
} catch (error) {
  await browser?.activePage?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
