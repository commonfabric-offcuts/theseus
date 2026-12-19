import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const browsers = [];
const live = new WeakMap();
const historyRequests = [];

const viewRequest = url => url.pathname === '/api/view';
async function waitForWriting(field, words, allowClosed = false) {
  const deadline = Date.now() + 8000;
  do {
    if (allowClosed) {
      if (await field.page().evaluate(value => {
        const reader = document.querySelector('#reader[open]');
        return !reader || reader.querySelector('#writing-body')?.value === value;
      }, words)) return;
    } else if (await field.inputValue() === words) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.equal(await field.inputValue(), words);
}

function followLive(page) {
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/api/live') return;
    const feed = { socket, seq: 0 };
    live.set(page, feed);
    socket.on('framereceived', ({ payload }) => {
      const { seq } = JSON.parse(payload);
      if (Number.isSafeInteger(seq)) feed.seq = seq;
    });
  });
}

async function hearSend(page, receipt) {
  const seq = receipt.result.reply_commit_seq, feed = live.get(page);
  assert.ok(feed && Number.isSafeInteger(seq));
  if (feed.seq < seq) await feed.socket.waitForEvent('framereceived', {
    predicate: ({ payload }) => JSON.parse(payload).seq >= seq, timeout: 7000,
  });
}

function writeReceipt(page, kind, words) {
  return page.waitForResponse(response => {
    try {
      const request = response.request().postDataJSON();
      return request?.kind === kind && (words === undefined || (request.args?.visible_reply?.body ?? request.args?.writing?.body ?? request.args?.body) === words);
    } catch {
      return false;
    }
  }).then(response => response.json());
}

try {
  const facts = await control({ method: 'ready' });
  const core = (name, args) => control({ method: 'agent_view', actor: facts.actor, name, args });
  const source = async label => {
    const result = await control({ method: 'agent_message', sender: 'person', whole_topic: true,
      body: label, operation_id: label });
    assert.equal(result.status, 'committed');
    return result.result.message_id;
  };
  const first = await source('Phone wins after a save conflict');
  const second = await source('Desktop wins before autosave');
  const separate = await source('A separate reply');
  const readerSource = await source('An open Reader reply');
  const sentFirst = await source('Mac sends before the phone catches up');
  const reopened = await source('Reopen the earlier saved phone draft');
  const desktopBrowser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  browsers.push(desktopBrowser);
  const phoneBrowser = await webkit.launch({ executablePath: process.env.AIM_WEBKIT });
  browsers.push(phoneBrowser);

  const open = async (browser, width) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 760 });
    const page = await context.newPage();
    followLive(page);
    page.on('request', request => {
      if (request.method() === 'POST' && /reply_draft_history|keep_discarded_reply/.test(request.postData() ?? ''))
        historyRequests.push(request.url());
    });
    page.setDefaultTimeout(15000);
    await page.goto(facts.origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    return page;
  };
  const desktop = await open(desktopBrowser, 1280), phone = await open(phoneBrowser, 390);
  const field = (page, id) => page.locator(`#reply-${id}-writing-body`);
  const openReply = async (page, id) => {
    const button = page.locator(`#messages .reply-stack[data-dossier="${id}"] [data-tool=reply]:visible`).first();
    if (page.viewportSize().width < 760) await button.tap();
    else await button.click();
    await field(page, id).waitFor();
  };
  const save = async (page, id, words, status, code) => {
    const receipt = writeReceipt(page, 'draft.save', words);
    await field(page, id).fill(words);
    const result = await receipt;
    assert.equal(result.status, status, JSON.stringify(result));
    if (code) assert.equal(result.error?.code, code);
  };
  const viewArgs = id => ({ source_ref: { kind: 'message', id }, topic_id: 't1' });
  const checkCleared = async id => {
    const state = await core('editor_state', viewArgs(id));
    assert.equal(state.draft.body, '');
    assert.equal(Object.hasOwn(state.submissions, 'discarded_reply'), false);
    assert.deepEqual(historyRequests, []);
  };
  const send = async (page, id, words) => {
    const receipt = writeReceipt(page, 'message.send');
    await page.locator(`#reply-${id}-send`).click();
    const result = await receipt;
    assert.equal(result.status, 'committed', JSON.stringify(result));
    const answer = await core('source', { kind: 'message', id: result.result.message_id });
    assert.equal(answer.body, words);
    assert.equal(answer.reply_to, id);
    return result;
  };

  const savedWords = 'The phone saved these words before the Mac sent';
  await Promise.all([openReply(desktop, reopened), openReply(phone, reopened)]);
  await save(phone, reopened, savedWords, 'committed');
  await phone.locator(`#reply-${reopened}-save-state[data-save="saved"]`).waitFor();
  await phone.goto(facts.origin + '/?topic=t1&message=' + reopened);
  const savedPhoneField = phone.locator('#reader[open] #writing-body');
  await waitForWriting(savedPhoneField, savedWords);
  const heldReopenReads = [];
  let holdReopenReads = true;
  const reopenedPhoneRead = async route => {
    const request = route.request().postDataJSON();
    if (holdReopenReads && request?.name === 'editor_state' && request.args?.source_ref?.id === reopened) {
      await new Promise(resolve => heldReopenReads.push(resolve));
    }
    try { await route.continue(); }
    catch (error) {
      if (!error.message.includes('Route is already handled!')) throw error;
    }
  };
  await phone.route(viewRequest, reopenedPhoneRead);
  try {
    await field(desktop, reopened).fill('The Mac sent different words.');
    const sent = await send(desktop, reopened, 'The Mac sent different words.');
    await hearSend(phone, sent);
    const punctuated = savedWords + '.';
    await savedPhoneField.fill(punctuated);
    const prepare = writeReceipt(phone, 'submission.prepare', punctuated);
    await phone.locator('#reader[open] #send-reply').click();
    const result = await prepare;
    assert.equal(result.status, 'rejected', JSON.stringify(result));
    assert.equal(result.error?.code, 'REPLY_ALREADY_PREPARED');
    const page = await core('submissions', viewArgs(reopened));
    assert.deepEqual(page.items.map(item => item.send_status), ['committed']);
  } finally {
    holdReopenReads = false;
    for (const resume of heldReopenReads) resume();
    await phone.unrouteAll({ behavior: 'wait' });
  }
  await waitForWriting(savedPhoneField, '', true);
  await checkCleared(reopened);
  console.log('An earlier saved phone draft was reopened and edited after the Live notice. One reply published and the phone draft cleared.');
  await phone.goto(facts.origin + '/?topic=t1');

  await openReply(desktop, separate);
  await save(desktop, separate, 'This writing belongs to another reply.', 'committed');
  await Promise.all([openReply(desktop, first), openReply(phone, first)]);
  await save(desktop, first, 'These desktop words are kept.', 'committed');
  await save(phone, first, 'Send the words shown on the phone.', 'rejected', 'REVISION_CONFLICT');
  await send(phone, first, 'Send the words shown on the phone.');
  await field(desktop, first).waitFor({ state: 'hidden' });
  await checkCleared(first);
  assert.equal((await core('editor_state', viewArgs(separate))).draft.body, 'This writing belongs to another reply.');
  console.log('Phone sent its conflicted writing. Desktop cleared and the other reply stayed intact.');

  await Promise.all([openReply(desktop, second), openReply(phone, second)]);
  await save(phone, second, 'This was saved on the phone.', 'committed');
  const phoneWords = 'These words were only on the phone.';
  await phone.route('**/*', route => {
    const request = route.request();
    if (request.method() === 'POST' && request.postData()?.includes(phoneWords) && request.postData()?.includes('"draft.save"')) {
      return route.abort();
    }
    return route.fallback();
  });
  await field(phone, second).fill(phoneWords);
  const desktopWords = 'Send straight from the desktop field.';
  const seenSaves = [];
  desktop.on('request', request => {
    if (request.method() === 'POST' && request.postData()?.includes(desktopWords) && request.postData()?.includes('"draft.save"')) seenSaves.push(request);
  });
  await field(desktop, second).fill(desktopWords);
  await send(desktop, second, desktopWords);
  assert.equal(seenSaves.length, 0, 'The desktop did not need to autosave first');
  await field(phone, second).waitFor({ state: 'hidden' });
  await checkCleared(second);
  for (const id of [first, second]) {
    const page = await core('submissions', viewArgs(id));
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].send_status, 'committed');
  }
  console.log('Desktop sent before autosave. Phone cleared without uploading displaced writing.');

  await Promise.all([openReply(desktop, sentFirst), openReply(phone, sentFirst)]);
  const heldPhoneReads = [];
  let holdPhoneReads = true;
  const phoneEditorRead = async route => {
    const request = route.request().postDataJSON();
    if (holdPhoneReads && request?.name === 'editor_state' && request.args?.source_ref?.id === sentFirst) {
      await new Promise(resolve => heldPhoneReads.push(resolve));
    }
    await route.continue();
  };
  await phone.route(viewRequest, phoneEditorRead);
  try {
    await field(desktop, sentFirst).fill('Mac sent this first.');
    const macSent = await send(desktop, sentFirst, 'Mac sent this first.');
    await hearSend(phone, macSent);
    const macThrough = (await core('submissions', viewArgs(sentFirst))).reply_through;
    await desktop.goto(facts.origin + '/?topic=t1&message=' + sentFirst);
    const macDraft = desktop.locator('#reader[open] #writing-body');
    const savedMac = writeReceipt(desktop, 'draft.save', 'This later Mac draft is kept.');
    await macDraft.fill('This later Mac draft is kept.');
    assert.equal((await savedMac).status, 'committed');
    const phoneReply = 'Send these visible phone words after the Mac reply.';
    await field(phone, sentFirst).fill(phoneReply);
    await send(phone, sentFirst, phoneReply);
    await waitForWriting(macDraft, '', true);
    await checkCleared(sentFirst);
    const page = await core('submissions', viewArgs(sentFirst));
    assert.deepEqual(page.items.map(item => item.send_status), ['committed', 'committed']);
    assert.equal(page.items[1].reply_through, macThrough);
  } finally {
    holdPhoneReads = false;
    for (const resume of heldPhoneReads) resume();
    await phone.unroute(viewRequest, phoneEditorRead);
  }
  console.log('After Mac sent first, one phone Send posted the visible words and cleared the Mac draft.');

  await Promise.all([desktop.goto(facts.origin + '/?topic=t1'), phone.goto(facts.origin + '/?topic=t1&message=' + readerSource)]);
  const readerField = phone.locator('#reader[open] #writing-body');
  await readerField.waitFor();
  await openReply(desktop, readerSource);
  const keptReader = writeReceipt(phone, 'draft.save', 'Words from the open Reader');
  await readerField.fill('Words from the open Reader');
  assert.equal((await keptReader).status, 'committed');
  await field(desktop, readerSource).fill('The desktop sends while Reader is open.');
  await send(desktop, readerSource, 'The desktop sends while Reader is open.');
  await waitForWriting(readerField, '');
  await checkCleared(readerSource);

  const previews = process.env.AIM_PREVIEWS;
  if (previews) await mkdir(previews, { recursive: true });
  for (const [page, width] of [[desktop, 1280], [phone, 390]]) {
    for (const id of [separate, second]) {
      await page.goto(facts.origin + '/?topic=t1&message=' + id);
      await page.locator('#reader[open] #reader-menu').click();
      const menu = page.locator('#reader .reader-palette');
      await menu.waitFor();
      assert.equal(await menu.getByText('Discarded reply drafts').count(), 0);
    }
    if (previews) {
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: join(previews, `${width}-${colorScheme}.png`), animations: 'disabled' });
      }
    }
  }
  assert.deepEqual(historyRequests, []);
  console.log('Both Reader menus omit discarded drafts.');
} finally {
  await Promise.allSettled(browsers.map(browser => browser.close()));
  assert.ok(browsers.every(browser => !browser.isConnected()));
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
