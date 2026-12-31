import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', onlyWidth, onlyLook] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    if (onlyWidth && width !== Number(onlyWidth) || onlyLook && look !== onlyLook) continue;
    const phone = width === 390, cell = `${engine}-${width}-${look}`, topic = `lift-${width}-${look}`;
    const readerGuest = 'fixture-outside-agent', person = 'fixture-other-person';
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const pageErrors = [];
    // WebKit reports cancelled fetches as page errors too, including a
    // response deliberately dropped below and view reads retired on navigation.
    const expectedNetworkErrors = new Set(['view', 'command'].map(endpoint =>
      `Fetch API cannot load ${origin}/api/${endpoint} due to access control checks.`));
    page.on('pageerror', error => {
      const firstLine = error.stack?.split('\n', 1)[0] ?? error.message;
      if (engine !== 'webkit' || !expectedNetworkErrors.has(firstLine)) pageErrors.push(error.stack);
    });
    const lazyModule = [];
    page.on('request', req => {
      if (modulePattern('dossier-lift.mjs').test(new URL(req.url()).pathname)) lazyModule.push(req.url());
    });
    page.setDefaultTimeout(6000);
    const commit = async (method, data) => {
      const receipt = await control({ method, topic_id: topic, ...data });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    let serial = 0;
    const act = (method, data) => commit(method, { operation_id: `${topic}-${++serial}`, ...data });
    const post = (body, data = {}) => act('agent_message', { sender: 'person', body, source: 'topic',
      divergence_reason: 'An independent synthetic dossier.', ...data });
    const view = (name, args) => control({ method: 'agent_view', actor, name, args });
    const sourceRef = id => ({ kind: 'message', id });
    const open = async (id, extra = '') => {
      await page.goto(`${origin}/?topic=${id}${extra}`);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const press = loc => phone ? loc.tap() : loc.click();
    const card = id => page.locator(`#messages [data-id="${id}"]`);
    const dossierMenu = async id => {
      const frame = page.locator(`#messages > .reply-stack[data-dossier="${id}"]:visible`).first();
      const more = frame.locator(':scope > .stack-tools [data-tool=menu]');
      await (phone ? frame.locator('.dossier-cover:visible, .message-card:visible').first() : more).focus();
      await press(more);
      await page.getByRole('menu', { name: 'This dossier', exact: true }).waitFor();
    };
    const feedMenu = async id => {
      if (phone) {
        await card(id).locator('.message-author').tap();
        await page.locator('.message-bar [data-act=more]').tap();
      } else await card(id).locator('.message-preview').click({ button: 'right' });
      await page.locator('.menu-palette').waitFor();
    };
    const openReader = async (id, prefix) => {
      await open(topic, `&message=${id}`);
      await page.locator('#reader[open] #source-body').filter({ hasText: prefix }).waitFor();
      await page.locator('#reader[open] #reader-menu:enabled').waitFor();
    };
    const palette = page.locator('.menu-palette');
    const moveGroup = palette.getByRole('group', { name: 'Move dossier to' });
    const lift = moveGroup.getByRole('menuitem', { name: 'New topic…', exact: true });
    const sheet = page.getByRole('dialog', { name: 'Move dossier to a new topic' });
    const title = sheet.getByRole('textbox', { name: 'Topic title' });
    const move = sheet.getByRole('button', { name: 'Move', exact: true });
    const proof = `Unsent text in ${cell}`;
    try {
      const created = await control({ method: 'navigation_topics', topics: [
        { id: topic, title: 'Planning notes', participants: [readerGuest] },
      ] });
      assert.equal(created[0].status, 'committed', JSON.stringify(created[0]));
      await post('Team member context', { sender: person, member: true, join: true });
      await post('Agent context', { sender: agent, member: true, join: true });
      const blank = (await post('A dossier without a title')).message_id;
      const root = (await post('Cycle planning', {
        addressees: [agent], intent: 'tell', attachments: [{ name: 'plan.txt', text: 'Fixture plan' }],
      })).message_id;
      const reply = (await post('Draft reply target', { reply_to: root })).message_id;
      await act('stack_act', { sender: actor, kind: 'stack.name', message_id: root, args: { name: 'Cycle notes' } });
      const whisper = (await post('Private planning note', { addressees: [agent], whisper: true })).message_id;

      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await open(topic);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(lazyModule.length, 0, 'opening a topic does not fetch the lift sheet');
      await dossierMenu(whisper);
      assert.equal(await lift.count(), 0);
      await moveGroup.getByRole('menuitem', { name: 'Another…' }).waitFor();
      await page.screenshot({ path: join(out, cell + '-whisper.png') });
      await page.keyboard.press('Escape');

      await dossierMenu(blank);
      await palette.getByRole('group', { name: 'Quote in' }).getByRole('menuitem', { name: 'This topic' }).waitFor();
      await page.screenshot({ path: join(out, cell + '-menu.png') });
      await press(lift);
      await title.waitFor();
      assert.equal(lazyModule.length, 1, 'choosing New topic fetches the sheet on demand');
      assert.equal(await title.inputValue(), '');
      await sheet.getByText('No agent has written or been addressed yet', { exact: false }).waitFor();
      assert.deepEqual(await sheet.locator('input[type=checkbox]').evaluateAll(inputs => inputs.map(input => input.checked)), [true]);
      assert.equal(await move.isDisabled(), true);
      await page.screenshot({ path: join(out, cell + '-everyone.png') });
      const optional = sheet.getByRole('checkbox').filter({ visible: true }).first();
      assert.equal(await optional.isEnabled(), true);
      await optional.uncheck();
      await title.fill(`From first message ${cell}`);
      assert.equal(await move.isEnabled(), true);
      const firstWrite = page.waitForResponse(response => response.request().postDataJSON()?.args?.new_topic && new URL(response.url()).pathname === '/api/command');
      await press(move);
      const first = await (await firstWrite).json();
      assert.equal(first.status, 'committed', JSON.stringify(first));
      assert.equal(first.result.root_id, blank);
      assert.deepEqual((await firstWrite).request().postDataJSON().args.new_topic.followers.sort(),
        [person, readerGuest].sort(), 'an unchecked agent stays in the old topic');
      await page.waitForURL(url => url.searchParams.get('topic') === first.result.topic_id);
      await card(blank).waitFor();
      await press(page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true }));
      await page.waitForURL(url => url.searchParams.get('topic') === topic);
      await page.locator('body[data-ready=true]').waitFor();

      await openReader(reply, 'Draft reply target');
      const writing = page.locator('#writing-body');
      await writing.fill(proof);
      await press(page.locator('#reader-menu'));
      await palette.waitFor();
      assert.equal(await moveGroup.count(), 0);
      await press(palette.locator('[data-menu-key="reader-close"]'));
      await page.locator('#reader[open]').waitFor({ state: 'detached' });
      await dossierMenu(root);
      const oldLink = `&message=${reply}`;
      await press(lift);
      await title.waitFor();
      await sheet.getByText('was told', { exact: true }).waitFor();
      await sheet.getByText('always comes', { exact: true }).waitFor();
      await sheet.getByText('comes to keep reading it', { exact: true }).waitFor();
      assert.equal(await title.inputValue(), 'Cycle notes');
      assert.match(await sheet.locator('.dossier-lift-summary').first().textContent(), /2 messages, the cover, and 1 file move/);
      for (const reason of ['always comes', 'comes to keep reading it']) {
        assert.equal(await sheet.locator('.dossier-lift-follower').filter({ hasText: reason }).locator('input').count(), 0);
      }
      assert.equal(await move.locator('kbd').isVisible(), !phone);
      if (phone) {
        for (const row of await sheet.locator('.dossier-lift-follower, input[type=text], .dossier-lift-actions button').all())
          assert.ok((await row.boundingBox()).height >= 44, 'phone row is at least 44 CSS pixels tall');
      }
      await page.screenshot({ path: join(out, cell + '-sheet.png') });

      const writes = [];
      let committed;
      const dropOnce = async route => {
        const body = route.request().postDataJSON();
        if (body?.kind !== 'stack.move' || !body.args.new_topic) return route.fallback();
        writes.push(body);
        if (writes.length !== 1) return route.continue();
        committed = await (await route.fetch()).json();
        await route.abort('failed');
      };
      await page.route('**/api/command', dropOnce);
      await press(move);
      await sheet.getByText('The move was not confirmed.', { exact: false }).waitFor();
      assert.equal(committed?.status, 'committed');
      assert.equal(writes[0].target.message_id, root);
      await press(sheet.getByRole('button', { name: 'Retry', exact: true }));
      const destination = committed.result.topic_id;
      await page.waitForURL(url => url.searchParams.get('topic') === destination);
      await card(reply).waitFor();
      assert.deepEqual(writes, [writes[0], writes[0]], 'Retry sends the exact same operation');
      await page.unroute('**/api/command', dropOnce);
      const kept = await view('editor_state', { source_ref: sourceRef(reply), topic_id: destination });
      assert.equal(kept.draft?.body, proof, 'the new topic opens the same saved reply draft');
      const original = await view('editor_state', { source_ref: sourceRef(reply), topic_id: topic });
      assert.equal(original.draft, null, 'the draft has one destination');
      // An old URL from before the move resolves to the exact reply in the new topic.
      const old = await page.context().newPage();
      try {
        await old.goto(`${origin}/?topic=${topic}${oldLink}`);
        await old.waitForURL(url => url.searchParams.get('topic') === destination);
        await old.locator('#source-body').filter({ hasText: 'Draft reply target' }).waitFor();
        await old.locator('#reader[open] #reader-menu:enabled').waitFor();
        assert.equal(await old.locator('#writing-body').inputValue(), proof);
      } finally { await old.close(); }
      const later = (await post('A new reply after moving', { topic_id: destination, reply_to: reply, sender: agent,
        addressees: [actor], intent: 'tell', reply_without_quote: 'This reply checks Undo after a new participant message.',
      })).message_id;
      const destinationWriting = card(reply).locator('.card-reply-composer textarea[id$="-writing-body"]');
      if (!await destinationWriting.isVisible()) {
        await feedMenu(reply);
        await press(palette.getByRole('menuitem', { name: 'Reply', exact: true }));
      }
      const revised = proof + ' with one more line';
      await destinationWriting.fill(revised);
      await press(page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true }));
      await page.waitForURL(url => url.searchParams.get('topic') === topic);
      const back = await view('source', { source_ref: sourceRef(later) });
      assert.equal(back.topic_id, topic);
      assert.equal((await view('topic', { topic_id: destination })).topic.archived, true);
      await page.locator('body[data-ready=true]').waitFor();
      await openReader(reply, 'Draft reply target');
      assert.equal(await writing.inputValue(), revised, 'Undo carries the latest saved reply back');
      assert.deepEqual(pageErrors, []);
      console.log(cell, 'passed');
    } catch (error) {
      await page.screenshot({ path: join(out, cell + '-failure.png') }).catch(() => {});
      console.error(cell, ...pageErrors);
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const clean = await exit;
  assert.equal(clean.code, 0, errors());
}
