import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { watchPencilLanding } from './fixtures/pencil_landing.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, side = 'src'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['control', 'src'].includes(side));
const build = pencilBuild(['inline-composer.mjs', 'pencil-conversation.mjs', 'pencil-keys.mjs', 'sheet-dense.css']);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

// Run the same isolated fixture from the base and candidate checkouts.
// The # picker is in the sheet. Putting it back keeps the addressed draft in the feed.
const target = 'harbor-reports', destination = 'Isolated wiring › Harbor reports';
const message = 'Please inspect the east quay.';
const variants = [390, 1280].flatMap(width => ['black', 'paper'].flatMap(look =>
  ['feed', 'sheet'].map(place => ({ width, look, place, id: [place, look, width].join('-') }))));

if (side === 'src') variants.push({ width: 1280, look: 'black', place: 'sheet', id: 'sheet-notebook', narrow: true });

async function seed() {
  const { origin, instance_id, token, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const workspace = { workspace_id: 'w1' };
  let version = (await api.view('workspace', workspace)).workspace.version;
  for (const kind of ['workspace.member_set', 'workspace.coordinator_set']) {
    const answer = await api.command({ v: 1, instance_id, kind, operation_id: 'route-' + kind, target: workspace,
      expected: { authority: { authority_id, authority_epoch }, workspace_revision: version },
      args: { actor_id: agent, ...(kind === 'workspace.member_set' && { present: true }) } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    version = answer.result.version;
  }
  const topics = [{ id: target, title: 'Harbor reports' }, ...variants.map(({ id, narrow }) =>
    ({ id, title: 'Station notes', ...(narrow && { participants: [agent] }) }))];
  for (const response of await control({ method: 'navigation_topics', topics })) assert.equal(response.status, 'committed');
  if (side === 'src') {
    const note = await control({ method: 'agent_page', topic_id: 'sheet-notebook', operation_id: 'routed-note',
      item_id: 'inspection-note', title: 'Inspection notes', body: 'Check the quay.' });
    assert.equal(note.status, 'committed');
  }
  return { origin, api };
}

async function check({ width, look, place, id, narrow }, { origin, api }) {
  const touch = width === 390;
  const page = await browser.newPage({ viewport: { width, height: touch ? 844 : 900 }, reducedMotion: 'reduce',
    hasTouch: touch, isMobile: touch, colorScheme: look === 'paper' ? 'light' : 'dark' });
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  page.setDefaultTimeout(8000);
  const root = page.locator('#inline-composer'), get = name => root.locator('#inline-' + name);
  const field = get('writing-body'), chip = get('post-destination'), send = get('send');
  const sheet = page.locator('#new-message-sheet[open]');
  const link = get('post-destination-open'), status = get('save-state');
  const activate = node => touch ? node.tap() : node.click();
  const shot = stage => page.screenshot({ path: join(output, id + '-' + stage + '.png'), animations: 'disabled' });
  const errors = [], posts = [];
  let leaving = false;
  page.on('pageerror', error => {
    // WebKit cancels reads in the departing document when the receipt link navigates.
    if (leaving && engine === 'webkit' && /\/api\/(?:view|bootstrap) due to access control checks\.$/.test(error.message))
      console.log(id, 'read cancelled during navigation', error.message);
    else errors.push(error.message);
  });
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/command') return;
    const command = request.postDataJSON();
    if (command.kind === 'message.post') posts.push(command.target.topic_id);
  });
  const address = async words => {
    if (!await sheet.count()) await page.keyboard.press('Alt+KeyD');
    await sheet.waitFor();
    await field.fill(words + ' #Harbor');
    await activate(page.getByRole('listbox', { name: 'Topics and outcomes' }).getByRole('option').first());
    await chip.waitFor();
    assert.equal(await chip.getAttribute('aria-label'), 'Clear destination ' + destination);
    if (place === 'feed') {
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
    }
    await get('writing-body').and(page.locator(':not([readonly])')).waitFor();
  };
  const ready = async () => {
    await root.locator('#inline-writing-body:focus:not([readonly])').waitFor();
    assert.equal(await field.inputValue(), '');
    assert.equal(await sheet.count(), Number(place === 'sheet'));
    assert.equal(await root.getAttribute('data-conversation-sent'), null);
    assert.equal(await chip.isVisible(), false);
    assert.equal(await get('review-versions').isVisible(), false);
    assert.ok(await get('plus-button').isVisible() && await get('plus-button').isEnabled() && await send.isVisible());
    assert.match(await get('who-chip').textContent(), /Everyone here/);
    assert.equal(await status.textContent(), 'Sent to ' + destination + ' · Open dossier');
    assert.ok(await status.locator('a').isVisible());
    const box = await link.boundingBox(), card = await root.boundingBox();
    assert.ok(box.x >= card.x && box.x + box.width <= card.x + card.width && box.y + box.height <= card.y + card.height);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
  };
  const verifyPost = async words => {
    await link.waitFor();
    const url = new URL(await link.getAttribute('href'), origin);
    assert.equal(url.searchParams.get('topic'), target);
    assert.equal(url.searchParams.get('land'), 'dossier');
    const { items } = await api.view('topic_messages', { topic_id: target, limit: 30 });
    const posted = items.find(item => item.id === url.searchParams.get('message'));
    assert.equal(posted?.body, words + ' ');
    return posted.id;
  };
  try {
    await page.goto(origin + '/?topic=' + id + (narrow ? '&page=inspection-note' : ''));
    if (narrow) {
      const notebook = page.locator('#notebook-sheet-dialog[open]');
      await notebook.waitFor();
      if (!await notebook.evaluate(node => node.classList.contains('notebook-docked')))
        await notebook.getByRole('button', { name: 'Side by side', exact: true }).click();
      await page.getByRole('tab', { name: 'Feed', exact: true }).click();
      await field.waitFor();
    }
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await address(message);
    await activate(chip);
    await chip.waitFor({ state: 'hidden' });
    await root.locator('#inline-writing-body:not([readonly])').waitFor();
    assert.equal(await field.inputValue(), message + ' ');
    assert.deepEqual(posts, []);
    await address(message);
    await root.locator('#inline-send:enabled').waitFor();
    await root.locator('#inline-save-state[data-save="saved"]').waitFor({ state: 'attached' });
    if (!touch) await page.mouse.move(5, 5);
    await shot('before');
    // On the old mobile feed, the destination can push Send off-screen.
    if (side === 'control') await field.press('Meta+Enter');
    else await activate(send);
    const first = await verifyPost(message);
    const state = { id, first, posts, errors, field: await field.isVisible(), send: await send.isVisible(),
      review: await get('review-versions').isVisible(), chip: await chip.isVisible(), active: await page.evaluate(() => document.activeElement.id) };
    results.push(state);
    await shot('after');
    if (side === 'control') {
      assert.equal(await root.getAttribute('data-conversation-sent'), '');
      assert.ok(!state.field && !state.send && state.chip && await chip.isDisabled());
      return;
    }
    await ready();
    if (narrow) {
      const row = await status.evaluate(node => node.parentElement.clientWidth);
      const card = await root.evaluate(node => node.clientWidth);
      assert.ok(card < 584 && row > card - 40, JSON.stringify({ card, row }));
      assert.equal(await status.locator('span').evaluate(node => node.scrollWidth > node.clientWidth), false);
      state.receiptRow = { card, row };
    }
    await page.keyboard.type('Next message');
    await link.waitFor({ state: 'hidden' });
    assert.equal(await field.inputValue(), 'Next message');
    assert.ok(await send.isEnabled());
    const second = 'The east quay is clear.';
    await address(second);
    await root.locator('#inline-send:enabled').waitFor();
    await root.locator('#inline-save-state[data-save="saved"]').waitFor({ state: 'attached' });
    await field.press('Meta+Enter');
    state.second = await verifyPost(second);
    assert.notEqual(first, state.second);
    await ready();
    assert.deepEqual(posts, [target, target]);
    if (!narrow && width === 1280 && look === 'black' && place === 'sheet') {
      const start = Date.now();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'inline-post-destination-open');
      await link.waitFor({ state: 'hidden', timeout: 13_000 });
      state.expired = Date.now() - start;
      assert.ok(state.expired > 9000);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'inline-writing-body');
      assert.equal(await field.inputValue(), '');
      await activate(get('kind-conversation'));
      await field.fill('Where is the next inspection?');
      const landed = watchPencilLanding(page);
      await activate(send);
      const { route, root: question } = await landed();
      assert.equal(route.searchParams.get('topic'), posts[2]);
      assert.match(await question.innerText(), /Where is the next inspection/);
      assert.equal(posts.length, 3);
      assert.notEqual(posts[2], target);
    } else if (look === 'paper') {
      if (!touch) {
        for (const key of ['Shift', 'Meta', 'Control', 'Alt', 'ArrowLeft']) await page.keyboard.press(key);
        assert.ok(await link.isVisible());
        // At the empty field's left edge ArrowLeft can move to the plus button.
        await field.focus();
        await page.keyboard.press(place === 'feed' ? 'Tab' : 'Shift+Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'inline-post-destination-open');
      }
      leaving = true;
      const landed = page.waitForURL(url => url.searchParams.get('topic') === target &&
        url.searchParams.get('message') === state.second);
      if (touch) await activate(link);
      else await page.keyboard.press('Enter');
      await landed;
      leaving = false;
      await page.locator('body[data-ready=true]').waitFor();
    } else {
      await field.fill('Back in Station notes');
      const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON().kind === 'message.send');
      await activate(send);
      assert.equal((await (await saved).json()).status, 'committed');
      await page.locator('#messages .message-card').filter({ hasText: 'Back in Station notes' }).first().waitFor();
      const { items } = await api.view('topic_messages', { topic_id: id, limit: 30 });
      assert.equal(items.filter(item => item.body === 'Back in Station notes').length, 1);
      assert.deepEqual(posts, [target, target]);
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    await shot('error');
    console.error(id, posts, errors, await status.textContent({ timeout: 500 }).catch(() => 'left composer'));
    throw error;
  } finally { await page.close(); }
}

try {
  const facts = await seed();
  browser = await driver[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const variant of variants) {
    await check(variant, facts);
    console.log(engine, side, variant.id, 'passed');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
