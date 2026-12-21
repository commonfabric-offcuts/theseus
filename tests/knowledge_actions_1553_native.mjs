// Run against a disposable local fixture. The source file and picture belong to another person.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium', pick = 'all'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const beforeDiscuss = process.argv.includes('--before-discuss');
const center = process.argv.includes('--center');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild([...(before ? [] : ['knowledge-draft.mjs', 'editor.mjs']), 'knowledge-shelf.mjs', 'aim.css', 'stack-look.css', 'inline-composer.mjs', 'uploads.mjs']);
await mkdir(output, { recursive: true });
const browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
const url = 'https://example.invalid/pier#@fixture-other-person';
const selectors = { page: '[data-page-id="knowledge-resource-t1-0"]', link: '[data-outcome-link="' + url + '"]',
  picture: '[data-rail-image]', file: '[data-rail-file]' };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};
async function setup(control) {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch }, steady_dossier_order: order } = await api.bootstrap();
  if (!before && order.enabled !== center)
    committed(await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'dossier_order.set',
      target: {}, args: { enabled: center }, expected: { authority: { authority_id, authority_epoch }, order_revision: order.revision } }));
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic: 't1', count: 1 });
  committed(await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'workspace.link_set',
    target: { workspace_id: 'w1' }, args: { url, title: 'Pier guide', removed: false },
    expected: { authority: { authority_id, authority_epoch }, link_revision: 0 } }));
  const source = committed(await control({ method: 'agent_message', sender: 'fixture-other-person', join: true,
    source: 'topic', topic_id: 't1', operation_id: crypto.randomUUID(), body: 'Check the north pier',
    attachments: [{ name: 'Harbor.png', png: [640, 340] }, { name: 'Inspection.txt', text: 'Harbor inspection' }] }));
  const { attachments } = await api.view('source', { kind: 'message', id: source.message_id });
  return { origin, api, ids: { picture: attachments[0].id, file: attachments[1].id } };
}

async function check(page, phone, setup, frame, result) {
  const { origin, api, ids } = setup;
  const field = page.locator('#inline-writing-body'), send = page.locator('#inline-send:enabled');
  const chip = page.locator('#inline-attachments .image-choice'), sheet = page.locator('#new-message-sheet[open]');
  const grid = page.locator('.knowledge-grid'), knowledge = page.getByRole('tab', { name: /^Knowledge/ });
  const press = el => phone ? el.tap() : el.click();
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  const tileFor = async kind => {
    if (!await grid.isVisible()) await press(knowledge);
    const tile = grid.locator(selectors[kind]).first();
    await tile.waitFor();
    return tile;
  };
  const feed = origin + '/?topic=t1';
  let leaving = false, phase = 'open Feed';
  const navigate = async action => {
    leaving = true;
    try { await action(); } finally { leaving = false; }
  };
  page.on('pageerror', error => {
    const line = error.stack?.split('\n')[0] || error.message;
    if (leaving && engine === 'webkit' && ['view', 'bootstrap', 'command'].some(endpoint =>
      line === 'Fetch API cannot load ' + origin + '/api/' + endpoint + ' due to access control checks.'))
      result.cancelledOnNavigation.push(line);
    else if (engine === 'webkit' && line === 'ResizeObserver loop completed with undelivered notifications.')
      result.resizeNotices.push(phase);
    else result.errors.push(line);
  });
  await page.goto(feed);
  await ready();
  result.assets = await verifyPencilBuild(page, build);
  if (!before) assert.equal(await page.locator('#messages[data-single-dossier-view]').count(), Number(center));
  for (const kind of beforeDiscuss || center ? [] : ['link', 'file', 'picture', 'page']) {
    phase = 'preview ' + kind;
    const tile = await tileFor(kind);
    // Exercise the real click sequence. Stop only the external URL and download.
    await tile.evaluate((el, kind) => {
      const launch = el.openResource;
      el.launches = 0;
      el.openResource = () => {
        el.launches++;
        if (kind === 'page' || kind === 'picture') launch();
      };
      const toggle = el.togglePanel;
      el.toggles = [];
      el.togglePanel = () => { toggle(); el.toggles.push(el.getAttribute('aria-expanded')); };
    }, kind);
    if (phone) { await tile.tap(); await tile.tap(); } else await tile.dblclick();
    const action = await tile.evaluate(el => ({ launches: el.launches, toggles: el.toggles }));
    result.gestures[kind] = action;
    assert.deepEqual(action, phone || before ? { launches: 0, toggles: ['true', 'false'] } : { launches: 1, toggles: ['true'] });
    if (!phone && ['page', 'picture'].includes(kind)) {
      phase = 'window ' + kind;
      if (before) {
        await tile.click();
        const name = await tile.getAttribute('aria-label');
        await page.locator('.knowledge-panels .topic-pin-head:visible').filter({ hasText: name }).locator('.topic-pin-launch').click();
      }
      await page.locator(kind === 'page' ? '.notebook-sheet-page:visible' : '.image-window img').first().waitFor();
      await frame(kind + '-window');
      await page.locator(kind === 'page' ? '.notebook-sheet-close:visible' : '.floating-window button[aria-label^="Close"]').first().click();
      await navigate(() => page.goto(feed));
      await ready();
    }
  }
  if (before) {
    await tileFor('page');
    assert.equal(await grid.locator('.topic-pin-discuss').count(), 0);
    // Use the existing pencil while leaving Knowledge on the control.
    const openPencil = async kind => {
      await tileFor(kind);
      await press(page.getByRole('tab', { name: /^Feed/ }));
      if (await page.locator('#new-message').isVisible()) await press(page.locator('#new-message'));
      else await page.keyboard.press('Alt+d');
      await field.waitFor();
    };
    for (const kind of Object.keys(selectors)) {
      phase = 'draft ' + kind;
      await openPencil(kind);
      await field.fill('A note about ' + kind);
      await page.locator('#inline-save-state').filter({ hasText: 'Saved to Theseus' }).waitFor();
      phase = 'reload ' + kind;
      await navigate(() => page.reload());
      await ready();
      await page.keyboard.press('Alt+d');
      await field.waitFor();
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
      phase = 'send ' + kind;
      await openPencil(kind);
      await press(send);
      await sheet.waitFor({ state: 'detached' });
      await page.locator('#messages').getByText('A note about ' + kind, { exact: false }).first().waitFor({ state: 'attached' });
    }
    assert.deepEqual(result.errors, []);
    return;
  }
  async function discuss(kind, words, capture, panel = phone) {
    const tile = await tileFor(kind), name = await tile.getAttribute('aria-label');
    const balloon = tile.locator('..').locator('.topic-pin-discuss');
    const label = 'Discuss ' + name + (beforeDiscuss ? ' in the Feed' : '');
    assert.equal(await balloon.getAttribute('aria-label'), label);
    assert.equal(await balloon.getAttribute('title'), beforeDiscuss ? label : 'Discuss');
    if (panel) {
      if (phone) assert.equal(await balloon.isVisible(), false);
      if (await tile.getAttribute('aria-expanded') !== 'true') await press(tile);
      const head = page.locator('.knowledge-panels .topic-pin-head:visible').filter({ hasText: name }).first();
      const button = head.getByRole('button', { name: label, exact: true });
      await button.waitFor();
      await head.evaluate(el => el.scrollIntoView({ block: 'center' }));
      assert.equal(await button.getAttribute('title'), beforeDiscuss ? label : 'Discuss');
      if (phone) assert.deepEqual(await button.evaluate(el => [el.offsetWidth, el.offsetHeight, el.nextElementSibling.className]),
        [44, 44, 'topic-pin-launch']);
      if (capture) await frame(kind + '-preview');
      await press(button);
    } else {
      await tile.focus();
      assert.equal(await balloon.evaluate(el => getComputedStyle(el).opacity), '1');
      await tile.hover();
      assert.equal((await balloon.locator('svg').boundingBox()).width, 12);
      if (capture) await frame(kind + '-hover');
      await press(balloon);
    }
    await sheet.waitFor();
    await chip.first().waitFor();
    await send.waitFor();
    assert.equal(await grid.isVisible(), !beforeDiscuss);
    assert.equal(await tile.isVisible(), !beforeDiscuss);
    assert.equal(await page.locator('body[data-topic-knowledge]').count(), beforeDiscuss ? 0 : 1);
    assert.equal(await field.inputValue(), words);
    assert.ok(await field.evaluate(el => el === document.activeElement));
    assert.equal(await chip.count(), 1);
    if (kind === 'picture') await chip.locator('img.image-thumb').waitFor();
    else if (kind === 'file') await chip.locator('.file-chip-words').waitFor();
    else assert.equal(await chip.locator('.image-open').getAttribute('title'), name + (kind === 'link' ? ' · Link' : ' · Page'));
    if (capture) await frame(kind + '-chip');
  }
  if (beforeDiscuss) {
    await discuss('page', '', true);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await grid.isVisible(), false);
    result.earlyFeed = true;
    await frame('early-feed');
    return;
  }

  const command = url => url.pathname === '/api/command';
  const saved = (words, refs) => page.waitForResponse(response => {
    if (!command(new URL(response.url()))) return false;
    const c = response.request().postDataJSON();
    return c.kind === 'draft.save' && c.args.body === words && JSON.stringify(c.args.attachments) === JSON.stringify(refs);
  }).then(async response => committed(await response.json()));
  for (const kind of Object.keys(selectors)) {
    phase = 'draft ' + kind;
    const words = 'A note about ' + kind;
    const label = kind === 'link' ? 'Pier guide' : 'Resource page 01';
    const target = kind === 'link' ? url : feed + '&page=knowledge-resource-t1-0';
    const body = ids[kind] ? words : words + '\n\n[' + label + '](' + target.replace('@', '\\@') + ')';
    const refs = ids[kind] ? [{ id: ids[kind] }] : [];
    await discuss(kind, '', true);
    await Promise.all([saved(body, refs), field.fill(words)]);
    phase = 'reload ' + kind;
    await navigate(() => page.reload());
    await ready();
    if (!await sheet.isVisible()) await page.keyboard.press('Alt+d');
    await field.waitFor();
    await chip.first().waitFor();
    await send.waitFor();
    assert.equal(await field.inputValue(), words);
    if (kind === 'picture') await chip.locator('img.image-thumb').waitFor();
    if (await sheet.getByText('Check recovery', { exact: true }).isVisible()) result.recoveryOnReload.push(kind);
    await frame(kind + '-reload');
    await Promise.all([saved(words, []), press(chip.locator('button[data-method=remove]'))]);
    await chip.waitFor({ state: 'detached' });
    assert.equal(await field.inputValue(), words);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    phase = 'send ' + kind;
    await discuss(kind, words, false, true);
    if (kind === 'page' || kind === 'file') await press(page.locator('#new-message-close'));
    else await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert.ok(await grid.isVisible());
    await discuss(kind, words, false);
    phase = 'failed ' + kind;
    const refuse = ['page', 'file'].includes(kind) ? 'submission.prepare' : 'message.send';
    let rejected = false;
    const failOnce = async route => {
      const call = route.request().postDataJSON();
      if (call.kind !== refuse || rejected) return route.continue();
      rejected = true;
      if (refuse === 'message.send') {
        // Let Core settle this missing send before the delayed POST arrives.
        // A synthetic rejection here would leave the real reservation open.
        committed(await api.command({ ...call, operation_id: crypto.randomUUID(), kind: 'submission.resolve',
          args: { submission_id: call.args.submission_id, send_operation_id: call.operation_id } }));
        return route.continue();
      }
      return route.fulfill({ json: { instance_id: call.instance_id, operation_id: call.operation_id,
        kind: call.kind, status: 'rejected', recorded: true, error: { code: 'FIXTURE_REFUSAL', message: 'Try sending again.' } } });
    };
    await page.route(command, failOnce);
    const failure = page.waitForResponse(r => command(new URL(r.url())) && r.request().postDataJSON().kind === refuse);
    await press(send);
    assert.equal((await (await failure).json()).status, 'rejected');
    await page.unroute(command, failOnce);
    await chip.first().waitFor();
    await send.waitFor();
    assert.ok(await grid.isVisible());
    assert.ok(await sheet.isVisible());
    assert.equal(await field.inputValue(), words);
    assert.equal(await chip.count(), 1);
    await frame(kind + '-refused');
    phase = 'retry ' + kind;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const isSend = request => command(new URL(request.url())) && request.postDataJSON().kind === 'message.send';
    const delaySend = async route => {
      if (isSend(route.request())) await held;
      return route.continue();
    };
    await page.route(command, delaySend);
    const retry = async () => {
      try {
        await Promise.all([page.waitForRequest(isSend), press(send)]);
        assert.ok(await grid.isVisible());
        assert.ok(await sheet.isVisible());
      } finally { release(); }
    };
    const [receipt] = await Promise.all([page.waitForResponse(r => isSend(r.request())), retry()]);
    const { message_id: id } = committed(await receipt.json());
    await page.unroute(command, delaySend);
    await sheet.waitFor({ state: 'detached' });
    const lit = page.locator('#messages .message-card.waiting-landing[data-id="' + id + '"]');
    await lit.waitFor();
    assert.equal(await grid.isVisible(), false);
    const rect = await lit.boundingBox();
    assert.ok(rect.y >= 0 && rect.y < page.viewportSize().height, JSON.stringify(rect));
    await frame(kind + '-landing');
    const card = page.locator('#messages .message-card[data-id="' + id + '"]');
    await card.getByText(words, { exact: false }).first().waitFor();
    // A pending card can be visible before the transaction commits.
    let sent;
    for (let n = 0; n < 30; n++) {
      const messages = await api.view('topic_messages', { topic_id: 't1', audience: 'all', direction: 'before', limit: 30 });
      sent = messages.items.filter(item => item.body === body);
      if (sent.length) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.equal(sent.length, 1, body);
    assert.deepEqual(sent[0].attachments.map(ref => ({ id: ref.id })), refs);
    assert.deepEqual(sent[0].addressees, []);
    assert.equal(sent[0].id, id);
    const post = { kind, id, rect, refuse, body, refs, addressees: sent[0].addressees };
    if (!ids[kind]) {
      const named = card.getByRole('link', { name: label, exact: true }).first();
      await named.waitFor();
      post.link = await named.evaluate(a => ({ label: a.textContent, target: a.href }));
      assert.deepEqual(post.link, { label, target });
    }
    result.posts.push(post);
    await frame(kind + '-sent');
    // A posted URL adds a tile and can shift the next target while the
    // pointer is down. Start the next gesture against the committed Feed.
    phase = 'confirm ' + kind;
    await navigate(() => page.goto(feed));
    await ready();
    if (!center) await page.locator('#messages').getByText(words, { exact: false }).first().waitFor({ state: 'attached' });
  }
  assert.equal(result.uploads, 0);
  assert.deepEqual(result.errors, []);
}

try {
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    if (pick !== 'all' && pick !== width + '-' + look) continue;
    const phone = width === 390, key = [engine, width, look].join('-');
    const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
    const { control, exit, errors } = fixtureControl(fixture);
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 935 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const frame = name => page.screenshot({ path: join(output, key + '-' + name + '.png'), animations: 'disabled' });
    const result = { key, center, browser: browser.version(), phone, look, gestures: {}, errors: [], resizeNotices: [], cancelledOnNavigation: [], recoveryOnReload: [], uploads: 0, posts: [] };
    page.on('request', req => { if (req.url().includes('/api/media/upload')) result.uploads++; });
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await check(page, phone, await setup(control), frame, result);
      console.log(key, before ? 'Control, no balloon or launch' : beforeDiscuss ? 'Reproduced early Feed' : 'Passed', result.posts.length);
    } catch (error) {
      result.failure = String(error);
      await frame('failure');
      console.error(key, result.errors, (await page.locator('body').innerText()).slice(-230));
      throw error;
    } finally {
      await writeFile(join(output, key + '.json'), JSON.stringify(result, null, 2));
      await page.close();
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally { await browser.close(); }
