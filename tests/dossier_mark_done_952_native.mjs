import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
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
  for (const width of [1280, 390]) {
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
    const ask = await say('ask', title, { intent: 'ask', addressees: [facts.actor],
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: 'Review the schedule?',
        options: ['Ready', 'Wait'], default: 'Ready', reason: null }] } });
    const starred = await say('starred', 'The starred dossier stays in the Dock.');
    const rail = await say('rail', 'Mark this dossier done from the rail.');
    const key = await say('key', 'A focused card can be marked done.');
    const next = await say('next', 'Another dossier remains in the feed.');
    const kept = await say('kept', 'A closed dossier in the Dock.');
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
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => cell.errors.push(error.stack));
    page.on('request', request => {
      if (!request.url().endsWith('/api/command')) return;
      const command = request.postDataJSON();
      if (command.kind === 'stack.aside' || command.kind === 'message.choose') cell.requests.push(command);
    });
    const press = locator => phone ? locator.tap() : locator.click();
    const stack = id => page.locator(`#messages .reply-stack[data-dossier="${id}"]`);
    const card = id => stack(id).locator('.message-card').first();
    const shelf = id => page.locator(`#archive-shelf .shelf-dossier[data-id="${id}"]`);
    const more = id => stack(id).locator('.stack-tools button[aria-haspopup="menu"], button.stack-more').first();
    const menu = () => page.locator('.message-menu-list:visible');
    const option = name => menu().getByRole('menuitem', { name, exact: typeof name === 'string' });
    const notice = page.locator('.kept-dossier-toast:visible').filter({ hasText: /Marked done/ });
    const undo = () => press(notice.getByRole('button', { name: /Undo/ }));
    const shot = name => page.screenshot({ path: output + '/' + width + '-' + name + '.png' });
    const seeShelf = async () => {
      const observer = page.locator('#things-open');
      if (phone && await observer.getAttribute('aria-expanded') !== 'true') await press(observer);
    };
    const chooseDone = () => press(option(/^Mark done/));
    const cardMenu = async id => {
      const header = stack(id).locator('.stack-head:visible').first();
      if (!phone) return header.click({ button: 'right' });
      const trigger = more(id);
      await trigger.focus();
      await press(trigger);
    };
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    cell.phase = 'main menu';
    await cardMenu(ask);
    await option(/^Mark done/).waitFor();
    const labels = await menu().getByRole('menuitem').evaluateAll(rows => rows.map(row => row.dataset.menuKey ?? row.textContent.trim()));
    const doneAt = labels.findIndex(label => label === 'mark-done' || label.includes('Mark done'));
    const archiveAt = labels.findIndex(label => label === 'aside' || label === 'Archive');
    assert.ok(doneAt >= 0 && archiveAt === doneAt + 1, labels.join(' | '));
    await shot('menu');
    await chooseDone();
    await notice.waitFor();
    assert.match(await notice.locator('.dossier-notice-title').textContent(), /…$/);
    assert.equal((await position(ask)).aside_done.manual, true);
    assert.equal((await view('dossier_cover', { message_id: ask })).cover.waiting[0].ask_id, ask);
    assert.deepEqual(await otherSnapshot(), otherBefore);
    assert.equal(cell.requests.filter(row => row.kind === 'message.choose').length, 0);
    await seeShelf();
    await shelf(ask).locator('.shelf-done').waitFor();
    await shot('shelf');
    await undo();
    await stack(ask).waitFor();
    const restored = await position(ask);
    assert.equal(restored.through, null);
    assert.equal(restored.order_key, before.order_key);
    await card(ask).and(page.locator(':focus')).waitFor();

    if (!phone) {
      cell.phase = 'cover shortcut';
      const cover = stack(ask).locator('.dossier-cover:visible').first();
      await cover.focus();
      await page.keyboard.press('Shift+Meta+ArrowRight');
      await notice.waitFor();
      assert.equal((await position(ask)).aside_done.manual, true);
      await undo();
      await cover.and(page.locator(':focus')).waitFor();
      assert.equal((await position(ask)).through, null);
    }

    cell.phase = 'hand-archived';
    await cardMenu(next);
    await press(option('Archive'));
    await seeShelf();
    await shelf(next).waitFor();
    const prior = await position(next);
    const shelfButton = shelf(next).locator('..').locator('.shelf-menu');
    if (phone) await press(shelfButton);
    else await shelf(next).click({ button: "right" });
    const shelfDone = option(/^Mark done/);
    await shelfDone.waitFor();
    if (phone) await shelfDone.press('Enter');
    else await chooseDone();
    await shelf(next).locator('.shelf-done').waitFor();
    assert.equal((await position(next)).through, prior.through);
    await undo();
    await shelf(next).locator(".shelf-done").waitFor({ state: "hidden" });
    const hand = await position(next);
    assert.equal(hand.through, prior.through);
    assert.equal(hand.aside_done, undefined);

    if (phone && await page.locator('#things-open').getAttribute('aria-expanded') === 'true') {
      await page.keyboard.press('Escape');
    }

    cell.phase = 'starred';
    await cardMenu(starred);
    await chooseDone();
    await notice.waitFor();
    assert.equal((await position(starred)).aside_done.manual, true);
    assert.equal((await view('dossier_archive', { topic_id: topic })).items.some(x => x.message_id === starred), false);
    await press(page.locator('#open-dossiers-count'));
    const dock = page.locator('#open-dossiers-popup[open]');
    await dock.locator(`[data-open-dossier="${starred}"] .shelf-done`).waitFor();
    await shot('dock');
    await dock.locator(`[data-open-dossier="${rail}"]`).click({ button: 'right' });
    await option(/^Mark done/).waitFor();
    await chooseDone();
    await stack(rail).waitFor({ state: "hidden" });
    assert.equal((await position(rail)).aside_done.manual, true);
    await page.keyboard.press('Escape');
    assert.deepEqual(cell.errors, []);

    if (!phone) {
      cell.phase = 'closed Dock menu';
      await cardMenu(kept);
      await press(option('Close'));
      await press(page.locator('#open-dossiers-count'));
      const keptRow = dock.locator(`[data-open-dossier="${kept}"][data-kept]`);
      await keptRow.focus();
      await page.keyboard.press('Shift+F10');
      await chooseDone();
      const keptNotice = notice.filter({ hasText: 'A closed dossier' });
      await keptNotice.waitFor();
      assert.equal((await position(kept)).aside_done.manual, true);
      await press(keptNotice.getByRole('button', { name: /Undo/ }));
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
      await page.keyboard.press('Shift+Meta+ArrowRight');
      const keyboardNotice = notice.filter({ hasText: 'A focused card' });
      await keyboardNotice.waitFor();
      assert.equal((await position(key)).aside_done.manual, true);
      await press(keyboardNotice.getByRole('button', { name: /Undo/ }));
      await target.waitFor();
      await target.and(page.locator(':focus')).waitFor();
    }
    cell.phase = 'passed';
    await ctx.close();
  }
} finally {
  await writeFile(output + '/observations.json', JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  await channel.exit;
}
