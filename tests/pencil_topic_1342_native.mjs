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
const build = pencilBuild(['inline-composer.mjs', 'outcome-pencil.mjs', 'topic-navigation.mjs', 'rail-dimming.mjs', 'outline-rail.mjs', 'outcome-topic-cards.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit } = fixtureControl(fixture);
const errors = [];
let browser;
try {
  const { origin, token, instance_id, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  const commit = async (kind, target, expected, args) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind, target, args,
      expected: { authority, ...expected } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result;
  };
  const workspace = { workspace_id: 'w1' };
  const version = (await api.view('workspace', workspace)).workspace.version;
  const member = await commit('workspace.member_set', workspace, { workspace_revision: version }, { actor_id: agent, present: true });
  await commit('workspace.coordinator_set', workspace, { workspace_revision: member.version }, { actor_id: agent });
  const conversation = (await api.view('conversation', workspace)).conversation.topic_id;
  const [other] = await control({ method: 'navigation_workspaces', workspaces: [
    { id: 'harbor-1342', title: 'Harbor', team: [], purpose: '' },
  ] });
  assert.equal(other.status, 'committed', JSON.stringify(other.error));
  const source = 'station-1342', root = 'route-1342', filed = 'filed-1342';
  const created = await control({ method: 'navigation_topics', topics: [
    { id: source, title: 'Station notes' }, { id: root, title: 'Timetable' }, { id: filed, title: 'Repairs' },
    { id: 'ferry-1342', title: 'Timetable', workspace_id: 'harbor-1342' },
  ] });
  for (const item of created) assert.equal(item.status, 'committed', JSON.stringify(item.error));
  const folder = await control({ method: 'folder', kind: 'folder.create', operation_id: randomUUID(),
    target: workspace, args: { name: 'Maintenance', topic_ids: [filed] } });
  assert.equal(folder.status, 'committed', JSON.stringify(folder.error));

  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const downloads = [], posts = [], dimWrites = [];
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(9000);
  // WebKit reports reads cancelled by our explicit document changes as
  // access-control errors. Keep them visible and fail on any in-page error.
  let changingDocument = false;
  page.on('pageerror', error => {
    if (engine === 'webkit' && changingDocument && /\/api\/(?:bootstrap|view) due to access control checks\.$/.test(error.message))
      console.log('Cancelled during navigation', error.message);
    else errors.push(error.message);
  });
  const popups = [];
  page.context().on('page', popup => popups.push(popup.url()));
  page.on('download', download => downloads.push(download.suggestedFilename()));
  const post = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.kind === 'message.post';
  page.on('request', request => {
    if (post(request)) posts.push(request.postDataJSON());
    if (new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.kind === 'rail.dimming_set')
      dimWrites.push(request.postDataJSON());
  });
  const scope = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
  const row = id => scope.locator('a[data-topic-id="' + id + '"]');
  const sheet = page.locator('#new-message-sheet[open]');
  const field = sheet.locator('#inline-writing-body');
  const chip = sheet.locator('#inline-post-destination');
  const send = sheet.locator('#inline-send');
  const goto = async query => {
    changingDocument = true;
    try {
      await page.goto(origin + '/?' + query);
      await page.locator('body[data-ready=true]').waitFor();
    } finally { changingDocument = false; }
    const disclosure = scope.locator('.ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await row(root).waitFor();
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
  };
  const address = async (link, title, expectedBody = '', outcome = 'Isolated wiring') => {
    const before = page.url();
    await page.evaluate(() => {
      window.pencilClick = null;
      window.addEventListener('click', event => { window.pencilClick = event; }, { capture: true, once: true });
    });
    await link.click({ modifiers: ['Meta', 'Shift'] });
    assert.equal(await page.evaluate(() => window.pencilClick?.defaultPrevented), true, 'Shift-Command-click cancels the browser’s new tab');
    assert.deepEqual(dimWrites, []);
    assert.deepEqual(popups, []);
    assert.notEqual(await link.getAttribute('aria-selected'), 'true');
    await sheet.waitFor();
    await sheet.locator('#inline-kind-message[aria-selected=true]').waitFor();
    await sheet.locator('#inline-writing-body:focus:not([readonly])').waitFor();
    assert.equal(await field.inputValue(), expectedBody);
    if (title) {
      await chip.waitFor();
      assert.equal(await chip.getAttribute('aria-label'), 'Clear destination ' + outcome + ' › ' + title);
    } else assert.equal(await chip.isVisible(), false);
    assert.equal(page.url(), before);
    assert.deepEqual(downloads, []);
    console.log(engine, 'addressed', title ?? 'current topic', before);
  };
  const publish = async (topic_id, words) => {
    const before = page.url(), index = posts.length;
    await field.fill(words);
    const saved = page.waitForResponse(response => post(response.request()));
    await send.click();
    const answer = await (await saved).json();
    assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(posts.slice(index).map(item => item.target.topic_id), [topic_id]);
    const { items } = await api.view('topic_messages', { topic_id, limit: 30 });
    assert.deepEqual(items.filter(item => item.body === words && !item.reply_to).map(item => item.id), [answer.result.message_id]);
    assert.equal(page.url(), before);
    console.log(engine, 'confirmed one dossier in', topic_id);
  };
  const shot = name => page.screenshot({ path: out + '/' + name + '.png', animations: 'disabled' });
  await goto('topic=' + source);
  await verifyPencilBuild(page, build);
  // The existing folder-selection gestures still own Cmd and Shift.
  await row(root).click({ modifiers: ['Meta'] });
  assert.equal(await row(root).getAttribute('aria-selected'), 'true');
  await row(source).click({ modifiers: ['Shift'] });
  assert.equal(await row(source).getAttribute('aria-selected'), 'true');
  assert.equal(await sheet.count(), 0);
  await page.keyboard.press('Escape');
  await address(row(root), 'Timetable');
  await field.fill('Keep these words');
  await shot('root');
  await close();
  const name = scope.locator('.ol-folder-name').filter({ hasText: 'Maintenance' });
  if (!await row(filed).isVisible()) await name.click();
  await address(row(filed), 'Repairs', 'Keep these words');
  await shot('folder');
  // With a modal already open the browser sends this gesture to its backdrop.
  const bounds = await row(root).boundingBox();
  await page.keyboard.down('Meta');
  await page.keyboard.down('Shift');
  try { await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); }
  finally { await page.keyboard.up('Shift'); await page.keyboard.up('Meta'); }
  await sheet.getByRole('button', { name: 'Clear destination Isolated wiring › Timetable' }).waitFor();
  assert.equal(await field.inputValue(), 'Keep these words');
  assert.equal(await field.evaluate(node => node === document.activeElement), true);
  await chip.click();
  await chip.waitFor({ state: 'hidden' });
  await sheet.locator('#inline-writing-body:not([readonly])').waitFor();
  assert.equal(await field.inputValue(), 'Keep these words');
  await close();
  await address(row(root), 'Timetable', 'Keep these words');
  await publish(root, 'Check the morning schedule.');
  await address(row(filed), 'Repairs');
  await publish(filed, 'Check the platform.');
  await address(row(source), null);
  await close();
  await address(scope.locator('.ol-conversation-control'), 'Conversation');
  await publish(conversation, 'Check the departure time.');
  const harbor = page.locator('#outline .ol-outcome[data-workspace-id="harbor-1342"]');
  const reveal = harbor.locator('.ol-disclosure');
  if (await reveal.getAttribute('aria-expanded') === 'false') await reveal.click();
  await address(harbor.locator('a[data-topic-id="ferry-1342"]'), 'Timetable', '', 'Harbor');
  await publish('ferry-1342', 'Same title in another outcome.');
  await goto('topic=' + conversation);
  await address(row(root), 'Timetable');
  await publish(root, 'From the Conversation.');
  await goto('workspace=w1');
  const card = page.locator('.outcome-topic-card[data-topic-id="' + root + '"]');
  await address(card, 'Timetable');
  await shot('outcome');
  await publish(root, 'From an Outcome card.');
  await address(row(source), 'Station notes');
  await chip.click();
  await sheet.locator('#inline-kind-conversation[aria-selected=true]').waitFor();
  assert.equal(await sheet.locator('#inline-kind-message').isVisible(), false);
  await close();
  await row(root).click();
  await page.waitForURL(url => url.searchParams.get('topic') === root);
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(await sheet.count(), 0);
  assert.deepEqual(dimWrites, []);
  // Both existing Option gestures must still save a Dim view without composing.
  for (const modifiers of [['Alt'], ['Shift', 'Alt']]) {
    const before = page.url();
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON()?.kind === 'rail.dimming_set');
    const inverse = modifiers.includes('Shift');
    await row(inverse ? root : source).click({ modifiers });
    const receipt = await (await saved).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    const { value } = await api.view('rail_dimming', {});
    const set = value.sets[value.selected - 1];
    if (inverse) assert.deepEqual(set.focus, ['w1', root]);
    else assert.ok(set.topics.some(([workspace, id, dim]) => workspace === 'w1' && id === source && dim));
    assert.equal(await sheet.count(), 0);
    assert.equal(page.url(), before);
  }
  assert.equal(dimWrites.length, 2);
  assert.deepEqual(downloads, []);
  assert.deepEqual(popups, []);
  assert.deepEqual(errors, []);
  console.log(engine, 'no popups or downloads, plain click navigated, both Option gestures saved Dim');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
