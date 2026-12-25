import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [out, selected = '.*'] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const observations = [];
let browser;

async function committed(request) {
  const answer = await control(request);
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
}

async function check({ origin, actor, agent }, width, look) {
  const key = `${width}-${look}`, topic = `edit-placement-${key}`;
  const context = await browser.newContext({
    viewport: { width, height: 930 }, hasTouch: width === 390, isMobile: width === 390,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce',
  });
  await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const press = element => width === 390 ? element.tap() : element.click();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const post = async (label, body, sender, parent) => (await committed({
    method: 'agent_message', sender, operation_id: `${topic}-${label}`, topic_id: topic, body,
    ...(parent ? { reply_to: parent, reply_without_quote: 'Keep the full fixture source in view.' } :
      { join: true, whole_topic: true, post_args: { divergence_reason: 'A separate planning dossier for this fixture.' } }),
  })).message_id;
  const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
  const before = (a, b) => page.waitForFunction(([a, b]) => {
    const first = document.querySelector(a), second = document.querySelector(b);
    return first && second && Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, [a, b]);
  try {
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Placement after editing' }] });
    const root = await post('root', 'Where should we meet?', agent);
    const revision = await post('first', 'The room is Maple.', actor, root);
    const later = await post('later', 'The door will be unlocked.', agent, revision);
    const selector = id => `#messages .message-card[data-id="${id}"]`;
    const markerSelector = `#messages [data-edit-marker="${revision}"]`;
    const marker = page.locator(markerSelector), dossier = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
    const edited = card(revision), field = edited.locator('.message-edit-in-card .message-edit-field');
    const edit = async text => {
      const words = edited.locator(':scope > .message-preview, .folded-words').filter({ visible: true }).first();
      await words.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await field.waitFor();
      await field.fill(text);
    };
    const save = async text => {
      await field.press('Meta+Enter');
      await field.waitFor({ state: 'detached' });
      await edited.getByText(text, { exact: true }).waitFor();
    };
    const open = async () => {
      const toggle = dossier.locator(':scope > .stack-toggle');
      if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
    };

    await page.goto(origin + '/?topic=' + topic);
    await page.waitForFunction(() => document.body.dataset.ready === 'true' && !document.querySelector('#messages').inert);
    await dossier.waitFor();
    await open();
    await before(selector(revision), selector(later));
    await edit('the room is Maple.');
    await save('the room is Maple.');
    await before(selector(revision), selector(later));
    assert.equal(await marker.count(), 0, 'a mechanical correction leaves no marker');
    await edit('The room is Birch.');
    await before(selector(revision), selector(later));
    assert.equal(await marker.count(), 0, 'the field and draft leave the original position alone');
    await save('The room is Birch.');
    await before(selector(later), selector(revision));
    await before(markerSelector, selector(later));
    await marker.waitFor();
    assert.equal(await marker.count(), 1);
    assert.equal(await edited.evaluate(node => document.activeElement === node), true);
    if (width === 390) {
      assert.equal(await marker.locator('.stack-edit-marker-sent').isVisible(), false);
      assert.ok((await marker.boundingBox()).height >= 44);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    }
    await page.screenshot({ path: join(out, key + '-moved.png') });

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await marker.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(id => document.activeElement?.dataset.id === id, revision);
    assert.deepEqual(await edited.evaluate(node => [
      node.classList.contains('waiting-landing'), getComputedStyle(node).outlineWidth,
      getComputedStyle(node).animationName, getComputedStyle(node).animationDelay,
    ]), [true, '2px', 'waiting-landing-fade', '1.5s']);
    await edited.screenshot({ path: join(out, key + '-landing-outline.png'), animations: 'allow' });
    assert.equal(await page.locator('#new-message-sheet').evaluate(sheet => sheet.open), false);
    if (width === 390) {
      await marker.tap();
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, revision);
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await press(marker);
    await page.waitForFunction(id => document.activeElement?.dataset.id === id, revision);
    assert.deepEqual(await edited.evaluate(node => [
      node.classList.contains('waiting-landing'), getComputedStyle(node).outlineWidth,
      getComputedStyle(node).animationName,
    ]), [true, '2px', 'none']);
    await press(dossier.getByRole('button', { name: /Go to your message from/ }));
    await page.waitForFunction(id => document.activeElement?.dataset.id === id, revision);
    const echo = dossier.locator(`#dossier-changes-${revision}`);
    const changes = edited.getByRole('button', { name: /Show changes to message.*revision 3/ });
    await press(changes);
    await echo.locator('ins').getByText('Birch', { exact: false }).waitFor();
    await press(echo.getByRole('button', { name: 'Earlier revisions', exact: true }));
    await echo.getByText(/Revision 2/).waitFor();
    await press(changes);

    const firstMarker = await marker.getAttribute('aria-label');
    await edit('The room is Cedar.');
    await save('The room is Cedar.');
    await before(markerSelector, selector(later));
    assert.equal(await marker.getAttribute('aria-label'), firstMarker, 'an edit at the end leaves the previous marker alone');
    assert.equal(await marker.count(), 1);

    const latest = await post('next', 'Coffee will be ready.', agent, root);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.ready === 'true' && !document.querySelector('#messages').inert);
    await dossier.waitFor();
    assert.equal(await edited.count(), 0, 'before the next edit the older reply is outside the loaded window');
    await committed({ method: 'agent_edit', sender: actor, operation_id: `${topic}-move-again`,
      message_id: revision, revision: 4, body: 'The room is Pine.' });
    // The placement notice admits the older reply without a page reload.
    await edited.getByText('The room is Pine.', { exact: true }).filter({ visible: true }).waitFor();
    await open();
    await before(selector(later), markerSelector);
    await before(markerSelector, selector(latest));
    await before(selector(latest), selector(revision));
    assert.equal(await marker.count(), 1);
    await page.screenshot({ path: join(out, key + '-previous-position.png') });

    await committed({ method: 'agent_edit', sender: agent, operation_id: `${topic}-edit-root`,
      message_id: root, revision: 1, body: 'Where should we meet this afternoon?' });
    await card(root).locator('.stack-name').getByText('Where should we meet this afternoon?', { exact: true }).waitFor();
    await before(selector(root), selector(later));
    assert.equal(await page.locator(`[data-edit-marker="${root}"]`).count(), 0);
    assert.deepEqual(errors, []);
    observations.push({ key, typoStays: true, openEditStays: true, firstMove: true,
      keyboardLanding: true, outlinedLanding: true, reducedMotionOutline: true, earlierReplyLands: true,
      diff: true, lastEditStays: true, secondMove: true,
      foldedLatest: true, olderReplyAdmitted: true, firstMessageStays: true });
  } catch (error) {
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  } finally { await context.close(); }
}

try {
  await mkdir(out, { recursive: true });
  const facts = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const look of ['paper', 'bookends']) {
    if (new RegExp(selected).test(`${width}-${look}`)) await check(facts, width, look);
  }
  assert.ok(observations.length);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'observations.json'), JSON.stringify({ observations, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
