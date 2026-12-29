import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';
import { routeHref } from '../web/topic-navigation.mjs';

const [output, engine = 'chromium', viewport] = process.argv.slice(2);
const widths = viewport ? [Number(viewport)] : [1280, 390];
assert.ok(widths.every(width => width === 1280 || width === 390));
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const report = { revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine, cells: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person',
  '--teardown-observations', output + '/teardown.jsonl'], { stdio: ['pipe', 'pipe', 'pipe'] });
const channel = fixtureControl(fixture);
const { control } = channel;
let browser;
try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (url, options) => fetch(new URL(url, facts.origin),
    { ...options, headers: { ...options?.headers, Origin: facts.origin } }));
  const boot = await api.bootstrap();
  const { authority_id, authority_epoch } = boot.authority;
  const authority = { authority_id, authority_epoch };
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const committed = receipt => {
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  for (const width of widths) {
    const phone = width === 390;
    const topic = 'dossier-mark-done-' + width, other = 'fixture-other-person';
    const title = ('Review the finished workshop schedule and preparations for Thursday morning. ').repeat(5).trim();
    const cell = { width, phase: 'seed', requests: [], errors: [] };
    report.cells.push(cell);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Dossier menu' }] });
    await control({ method: 'topic_participation', topic_id: topic, operation_id: topic + '-other',
      member: other, present: true }).then(committed);
    const say = (key, body, post_args = {}) => control({ method: 'agent_message', topic_id: topic,
      operation_id: topic + '-' + key, body, whole_topic: true, join: true, post_args: {
        divergence_reason: 'Separate fixture dossier for ' + key, ...post_args,
      } }).then(committed).then(result => result.message_id);
    const detachedReader = await say('detached-reader', 'A dossier older than this page of the feed.');
    for (let index = 0; index < 32; index++) await say('history-' + index, 'Message above the old Reader dossier.');
    const ask = await say('ask', title, { intent: 'ask', addressees: [facts.actor],
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: 'Review the schedule?',
        options: ['Ready', 'Wait'], default: 'Ready', reason: null }] } });
    const starred = await say('starred', 'The starred dossier stays in the Dock.');
    const rail = await say('rail', 'Mark this dossier done from the rail.');
    const key = await say('key', 'A focused card can be marked done.');
    const next = await say('next', 'Another dossier remains in the feed.');
    const kept = await say('kept', 'A closed dossier in the Dock.');
    // Give both Dock targets a reply so they remain individual dossiers
    // instead of being grouped with one-message agent notices.
    for (const root of [rail, kept]) {
      await control({ method: 'agent_message', topic_id: topic, operation_id: 'reply-' + root,
        sender: 'person', body: 'Checking the schedule.', reply_to: root,
        reply_without_quote: 'Responding to the whole dossier.' }).then(committed);
    }
    const reader = await say('reader', 'Mark done while reading a dossier.');
    const view = (name, args = {}, actor = facts.actor) => control({ method: 'agent_view', name, args, actor });
    await api.command({ v: 1, instance_id: facts.instance_id, operation_id: topic + '-star',
      kind: 'message.star', target: { message_id: starred }, args: { starred: true },
      expected: { authority, star_revision: 0 } }).then(committed);
    const position = id => view('stack_positions', { topic_id: topic, message_ids: [id] })
      .then(page => page.items[0].stack_position);
    const otherSnapshot = async () => ({
      feed: (await view('topic_dossiers', { topic_id: topic }, other)).dossiers.map(row => row.root_id),
      archive: (await view('dossier_archive', { topic_id: topic }, other)).items,
    });
    const otherBefore = await otherSnapshot();
    const before = await position(ask);
    const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 930 },
      deviceScaleFactor: 1, hasTouch: phone, reducedMotion: 'reduce' });
    const newPage = async () => {
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => cell.errors.push(error.stack));
      page.on('request', request => {
        if (!request.url().endsWith('/api/command')) return;
        const command = request.postDataJSON();
        if (command.kind === 'stack.aside' || command.kind === 'message.choose') cell.requests.push(command);
      });
      return page;
    };
    let page = await newPage();
    const asideReceipt = (id, accepts) => {
      const received = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/command')) return false;
        const request = response.request().postDataJSON();
        return request.kind === 'stack.aside' && request.target.message_id === id && accepts(request.args);
      }).then(response => response.json()).then(committed);
      received.catch(() => {}); // The action and receipt have independent waits.
      return received;
    };
    const press = locator => phone ? locator.tap() : locator.click();
    const stack = id => page.locator(`#messages .reply-stack[data-dossier="${id}"]`);
    const card = id => stack(id).locator('.message-card').first();
    const shelf = id => page.locator(`#archive-shelf .shelf-dossier[data-id="${id}"]`);
    const more = id => stack(id).locator('.stack-tools button[aria-haspopup="menu"], button.stack-more').first();
    const menu = () => page.locator('.message-menu-list:visible');
    const option = name => menu().getByRole('menuitem', { name, exact: typeof name === 'string' });
    const markedNotice = () => page.locator('.kept-dossier-toast:visible').filter({ hasText: /Marked done/ });
    const notice = markedNotice();
    const undo = () => press(notice.getByRole('button', { name: /Undo/ }));
    const shot = name => page.screenshot({ path: output + '/' + width + '-' + name + '.png' });
    const seeShelf = async icon => {
      const observer = page.locator('#things-open');
      if (phone && await observer.getAttribute('aria-expanded') !== 'true') await press(observer);
      const toggle = page.locator('#archive-shelf .shelf-' + icon + '-toggle');
      await toggle.waitFor();
      if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle);
    };
    const chooseDone = async () => {
      try { await press(option(/^Mark done/)); }
      catch (error) { await shot('menu-' + cell.phase.replaceAll(' ', '-')); throw error; }
    };
    // Moving a menu anchor while its menu is open dismisses the menu.
    // Settle the scroll and focus on the actual target before sending input.
    const settleAnchor = async (trigger, focus) => {
      await trigger.scrollIntoViewIfNeeded();
      if (focus) await trigger.focus();
      else await trigger.hover();
      await trigger.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const cardMenu = async id => {
      const header = stack(id).locator('.stack-head:visible').first();
      const trigger = phone ? more(id) : header;
      await settleAnchor(trigger, phone);
      if (phone) await press(trigger);
      else await header.click({ button: 'right' });
    };
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    cell.phase = 'main menu';
    if (phone) {
      await stack(ask).locator('[data-tool="reply"][aria-label="Reply"]').waitFor({ state: 'attached' });
    }
    await cardMenu(ask);
    await option(/^Mark done/).waitFor().catch(async error => {
      await shot('menu-not-open');
      throw error;
    });
    const labels = await menu().getByRole('menuitem').evaluateAll(rows => rows.map(row => row.dataset.menuKey ?? row.textContent.trim()));
    const doneAt = labels.findIndex(label => label === 'mark-done' || label.includes('Mark done'));
    const archiveAt = labels.findIndex(label => label === 'aside' || label === 'Archive');
    assert.ok(doneAt >= 0 && archiveAt === doneAt + 1, labels.join(' | '));
    await shot('menu');
    const askMarked = asideReceipt(ask, args => args.done === true);
    await chooseDone();
    await askMarked;
    await notice.waitFor();
    assert.match(await notice.locator('.dossier-notice-title').textContent(), /…$/);
    assert.equal((await position(ask)).aside_done.manual, true);
    assert.equal((await view('dossier_cover', { message_id: ask })).cover.waiting[0].ask_id, ask);
    assert.deepEqual(await otherSnapshot(), otherBefore);
    assert.equal(cell.requests.filter(row => row.kind === 'message.choose').length, 0);
    await seeShelf('topics-done');
    await shelf(ask).and(page.locator('#done-panel .shelf-dossier')).waitFor();
    await shot('shelf');
    const askRestored = asideReceipt(ask, args => Boolean(args.undo_done));
    await undo();
    await askRestored;
    await stack(ask).waitFor();
    const restored = await position(ask);
    assert.equal(restored.through, null);
    assert.equal(restored.order_key, before.order_key);
    await card(ask).and(page.locator(':focus')).waitFor();

    if (!phone) {
      cell.phase = 'cover shortcut';
      const cover = stack(ask).locator('.dossier-cover:visible').first();
      await cover.focus();
      const coverMarked = asideReceipt(ask, args => args.done === true);
      await page.keyboard.press('Shift+Meta+ArrowRight');
      await coverMarked;
      await notice.waitFor();
      assert.equal((await position(ask)).aside_done.manual, true);
      await undo();
      await cover.and(page.locator(':focus')).waitFor();
      assert.equal((await position(ask)).through, null);
    }

    cell.phase = 'hand-archived';
    await page.waitForLoadState('networkidle');
    await cardMenu(next);
    const archived = asideReceipt(next, args => args.through !== null && !args.done);
    await press(option('Archive dossier'));
    const prior = await archived;
    await page.locator('.kept-dossier-toast:visible').filter({ hasText: /Archived .*Another dossier/ }).waitFor();
    await seeShelf('archive');
    await shelf(next).waitFor();
    const shelfButton = shelf(next).locator('..').locator('.shelf-menu');
    if (phone) await press(shelfButton);
    else {
      await shelf(next).scrollIntoViewIfNeeded();
      await shelf(next).press('Shift+F10');
    }
    const shelfDone = option(/^Mark done/);
    await shelfDone.waitFor();
    const marked = asideReceipt(next, args => args.done === true);
    if (phone) await press(shelfDone);
    else await shelfDone.press('Enter');
    assert.equal((await marked).through, prior.through);
    await shelf(next).and(page.locator('#done-panel .shelf-dossier')).waitFor();
    await notice.waitFor();
    const unmarked = asideReceipt(next, args => Boolean(args.undo_done));
    if (phone) await undo();
    else if (engine === 'webkit') await notice.getByRole('button', { name: /Undo/ }).press('Space');
    else {
      const undoButton = notice.getByRole('button', { name: /Undo/ });
      await undoButton.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await undoButton.and(page.locator(':focus')).waitFor();
      await page.keyboard.press('Enter');
    }
    await unmarked;
    await shelf(next).and(page.locator('#archive-panel .shelf-dossier')).waitFor();
    await shelf(next).and(page.locator(':focus')).waitFor();
    // Focus can return before the new counts have repainted the rail.
    // Finish Undo before scrolling the next menu anchor into view.
    await page.locator('#archive-shelf .shelf-topics-done-toggle').waitFor({ state: 'hidden' });
    await page.locator('#archive-shelf .shelf-archive-toggle .ol-footer-count').filter({ hasText: /^1$/ }).waitFor();
    const hand = await position(next);
    assert.equal(hand.through, prior.through);
    assert.equal(hand.aside_done, undefined);

    if (phone && await page.locator('#things-open').getAttribute('aria-expanded') === 'true') {
      await page.keyboard.press('Escape');
    }

    cell.phase = 'starred';
    await cardMenu(starred);
    const starMarked = asideReceipt(starred, args => args.done === true);
    await chooseDone();
    await starMarked;
    await notice.waitFor();
    assert.equal((await position(starred)).aside_done.manual, true);
    assert.equal((await view('dossier_archive', { topic_id: topic })).items.some(x => x.message_id === starred), false);
    await press(page.locator('#open-dossiers-count'));
    const dock = page.locator('#open-dossiers-popup[open]');
    await dock.locator(`[data-open-dossier="${starred}"] .shelf-done`).waitFor();
    await shot('dock');
    await dock.locator(`[data-open-dossier="${rail}"]`).click({ button: 'right' });
    await option(/^Mark done/).waitFor();
    const railMarked = asideReceipt(rail, args => args.done === true);
    await chooseDone();
    await railMarked;
    await stack(rail).waitFor({ state: "hidden" });
    assert.equal((await position(rail)).aside_done.manual, true);
    await page.keyboard.press('Escape');
    assert.deepEqual(cell.errors, []);

    if (!phone) {
      cell.phase = 'closed Dock menu';
      await cardMenu(kept);
      const closed = asideReceipt(kept, args => args.keep === true);
      await press(menu().locator('[data-menu-key=keep-dossier]'));
      await closed;
      await press(page.locator('#open-dossiers-count'));
      const keptRow = dock.locator(`[data-open-dossier="${kept}"][data-kept]`);
      await settleAnchor(keptRow, true);
      await keptRow.press('Shift+F10');
      const keptMarked = asideReceipt(kept, args => args.done === true);
      await chooseDone();
      await keptMarked;
      const keptNotice = notice.filter({ hasText: 'A closed dossier' });
      await keptNotice.waitFor();
      assert.equal((await position(kept)).aside_done.manual, true);
      const keptRestored = asideReceipt(kept, args => Boolean(args.undo_done));
      await press(keptNotice.getByRole('button', { name: /Undo/ }));
      await keptRestored;
      await keptRow.waitFor();
      assert.equal((await position(kept)).aside_keep, true);
      await page.keyboard.press('Escape');

      cell.phase = 'writing';
      await card(key).focus();
      await stack(key).locator(':scope > .stack-tools [data-tool=reply]').click();
      const field = page.locator('#messages textarea:visible, dialog[open] textarea:visible').first();
      await field.fill('Wrote something before checking the shortcut.');
      const acts = cell.requests.length;
      await page.keyboard.press('Shift+Meta+ArrowRight');
      assert.equal(await field.inputValue(), 'Wrote something before checking the shortcut.');
      assert.equal(cell.requests.length, acts);
      assert.equal((await position(key)).aside_done, undefined);
      await field.fill('');
      await page.keyboard.press('Escape');

      cell.phase = 'keyboard';
      const target = card(key);
      await target.focus();
      const keyMarked = asideReceipt(key, args => args.done === true);
      await page.keyboard.press('Shift+Meta+ArrowRight');
      await keyMarked;
      const keyboardNotice = notice.filter({ hasText: 'A focused card' });
      await keyboardNotice.waitFor();
      assert.equal((await position(key)).aside_done.manual, true);
      await press(keyboardNotice.getByRole('button', { name: /Undo/ }));
      await target.waitFor();
      await target.and(page.locator(':focus')).waitFor();
    }
    for (const id of [reader, detachedReader]) {
      cell.phase = id === reader ? 'Reader' : 'Reader outside the feed';
      page = await newPage();
      await page.goto(facts.origin + routeHref({ kind: 'topic', id: topic, message: id }));
      const readerMore = page.locator('#reader[open] #reader-menu');
      await readerMore.waitFor();
      if (id === detachedReader) assert.equal(await stack(id).count(), 0);
      await press(readerMore);
      await menu().locator('[data-menu-key="reply"]').waitFor();
      assert.equal(await option(/^Mark done/).count(), 0);
      await press(menu().locator('[data-menu-key="reader-close"]'));
      await page.locator('#reader[open]').waitFor({ state: 'detached' });
      // Explicitly land an older opening that wasn't in the initial feed.
      if (id === detachedReader) await page.goto(facts.origin + routeHref({ kind: 'topic', id: topic, message: id, land: 'dossier' }));
      await stack(id).waitFor();
      await cardMenu(id);
      const readerMarked = asideReceipt(id, args => args.done === true);
      await chooseDone();
      assert.ok((await readerMarked).through > 0);
      const readerNotice = markedNotice();
      await readerNotice.waitFor();
      const readerRestored = asideReceipt(id, args => Boolean(args.undo_done));
      await press(readerNotice.getByRole('button', { name: /Undo/ }));
      await readerRestored;
      await stack(id).waitFor();
      assert.equal((await position(id)).through, null);
    }
    assert.deepEqual(cell.errors, []);
    cell.phase = 'passed';
    await ctx.close();
  }
} finally {
  await writeFile(output + '/observations.json', JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  await channel.exit;
}
