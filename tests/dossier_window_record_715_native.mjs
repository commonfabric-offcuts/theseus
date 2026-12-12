import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, chosen = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, errors, exit } = fixtureControl(fixture);
const commit = async args => {
  const receipt = await control(args);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [theme, motion, gesture] of [
    ['light', 'no-preference'], ['dark', 'no-preference'], ['dark', 'reduce'],
    ['dark', 'no-preference', 'wheel'], ['dark', 'reduce', 'draft'],
  ]) {
    const label = theme + '-' + motion + (gesture ? '-' + gesture : '');
    const wheel = gesture === 'wheel', openDraft = gesture === 'draft';
    if (!new RegExp(chosen).test(label)) continue;
    const topic = 'window-record-' + label;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop windows' }] });
    let serial = 0;
    const joined = new Set();
    const post = async (body, { parent, exchange, sender = agent } = {}) => {
      const { message_id } = await commit({
        method: 'agent_message', topic_id: topic, operation_id: topic + '-post-' + ++serial,
        sender, join: !joined.has(sender), whole_topic: true, body, post_args: parent ? {
          reply_to: parent, reply_without_quote: 'Following the workshop plan.',
          addressees: [actor], intent: 'tell', ...(exchange && { exchange }),
        } : { divergence_reason: 'A separate workshop dossier for the window fixture.' },
      });
      joined.add(sender);
      return message_id;
    };
    const root = await post('Workshop reading.');
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Tracking', stands: 'Workshop notices.' } });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 }, colorScheme: theme, reducedMotion: motion,
    });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), failures = [], commands = [];
      page.setDefaultTimeout(9000);
      page.on('pageerror', error => failures.push(error.message));
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/api/command')) {
          commands.push(request.postDataJSON().kind);
        }
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const cover = page.locator(`#messages [data-dossier="${root}"] > .dossier-cover`);
      await cover.getByRole('button', { name: 'Pop out cover' }).press('Enter');
      const panel = page.locator(`.message-window[data-window-cover="${root}"]`);
      const body = panel.locator('.message-window-body');
      const stream = panel.locator('.cover-window-messages');
      const record = panel.locator('.cover-window-record');
      const row = (id, within = panel) => within.locator(`[data-floating-entry][data-id="${id}"]`);
      await panel.waitFor();
      assert.equal(await panel.locator('.message-window-close').getAttribute('title'), 'Close (Esc)');
      assert.equal(await panel.getByRole('button', { name: 'More for this cover' }).getAttribute('title'), 'More for this cover');
      const refresh = panel.locator('.message-window-actions .cover-refresh-glyph');
      await refresh.waitFor();
      assert.ok(await refresh.getAttribute('title'), 'the cover refresh glyph has a tooltip');

      let release;
      const seed = new Promise(resolve => { release = resolve; });
      await page.route('**/api/command', async route => {
        if (route.request().postDataJSON()?.kind === 'topic.read_through') await seed;
        await route.continue();
      });
      const detail = heading => heading + '\n\n' + [
        'A printed schedule is on the desk beside the workshop door.',
        'The workshop brief names the rooms and the materials we need.',
        'Check the attendance sheet when you arrive.',
      ].join('\n\n');
      const reads = [];
      let parent = root;
      for (let i = 0; i < 12; i++) {
        const id = await post(detail(`Workshop detail ${i + 1}.`), {
          parent, ...(!openDraft && i === 0 && { exchange: 'Room plan' }), ...(!openDraft && i === 6 && { exchange: 'Signs' }),
          sender: openDraft && (i === 0 || i === 9) ? 'fixture-other-person' : i === 11 ? 'fixture-outside-agent' : agent,
        });
        await row(id).waitFor();
        reads.push(id);
        if (i < 8) parent = id;
      }
      const later = [];
      for (let i = 0; i < 2; i++) {
        const id = await post(detail(`Unread notice ${i + 1}.`), { parent: root });
        await row(id).waitFor();
        later.push(id);
      }
      const newest = panel.locator('.cover-window-excerpt').filter({ hasText: 'Unread notice 2' });
      await newest.waitFor();
      assert.equal(await newest.getAttribute('title'), null);
      assert.equal(await panel.locator('.cover-window-author').getAttribute('title'), null);
      const receiptFor = id => page.waitForResponse(response => {
        const request = response.request();
        if (request.method() !== 'POST' || !request.url().endsWith('/api/command')) return false;
        const { kind, args } = request.postDataJSON();
        return kind === 'topic.read_through' && args.seen_revisions?.[id] === 1;
      });
      const receipts = reads.map(receiptFor);
      release();
      for (const [i, id] of reads.entries()) {
        await row(id).scrollIntoViewIfNeeded();
        assert.equal((await (await receipts[i]).json()).status, 'committed');
      }
      await panel.getByText('New since you looked · 2', { exact: true }).waitFor();

      if (openDraft) {
        await row(reads.at(-1)).evaluate(node => {
          const body = node.closest('.message-window-body');
          body.scrollTop += node.getBoundingClientRect().top - body.getBoundingClientRect().bottom + 45;
        });
        const first = await post(detail('A new room is available.'), { parent: root });
        await row(first, stream).waitFor();
        await panel.getByRole('button', { name: 'Record · 9', exact: true }).press('Enter');
        const older = row(reads[0], record);
        await older.getByRole('button', { name: 'Reply', exact: true }).click();
        const draft = older.locator(`#reply-${reads[0]}-writing-body`);
        await draft.fill('I can bring the printed room plans.');
        await draft.evaluate(node => {
          node.setSelectionRange(2, 5);
          window.recordDraft = node;
          window.recordDraftEntry = node.closest('[data-floating-entry]');
          window.recordDraftParent = window.recordDraftEntry.parentElement;
        });
        const named = await post(detail('The room plan is ready.'), { parent: reads[0], exchange: 'Room plan' });
        await row(named, stream).waitFor();
        const active = await draft.evaluate(node => ({
          focus: document.activeElement === node, same: node === window.recordDraft,
          parent: node.closest('[data-floating-entry]').parentElement === window.recordDraftParent,
          selection: [node.selectionStart, node.selectionEnd],
        }));
        await writeFile(join(output, label + '-draft.json'), JSON.stringify(active));
        assert.deepEqual(active, { focus: true, same: true, parent: true, selection: [2, 5] });
        await page.keyboard.type('will');
        assert.equal(await draft.inputValue(), 'I will bring the printed room plans.');
        const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const focusToggle = () => panel.locator('.cover-window-record-toggle').evaluate(button => button.focus({ preventScroll: true }));
        await focusToggle();
        await nextPaint();
        assert.ok(await older.evaluate(node => node.parentElement === window.recordDraftParent), 'blur keeps the open draft in place');
        await older.getByRole('button', { name: 'Close reply, keeping the writing' }).click();
        await draft.waitFor({ state: 'hidden' });
        await older.evaluate(node => {
          node.closest('.message-window-body').querySelector('.cover-window-record-toggle').focus({ preventScroll: true });
          const selection = document.getSelection(), range = document.createRange();
          range.selectNodeContents(node.querySelector('.message-preview .md-block'));
          selection.removeAllRanges();
          selection.addRange(range);
        });
        await nextPaint();
        assert.ok(await older.evaluate(node => node.parentElement === window.recordDraftParent &&
          document.getSelection().toString().length > 0), 'a text selection keeps the card in place after the draft closes');
        await page.evaluate(() => document.getSelection().removeAllRanges());
        await record.locator('.cover-window-record-exchange').getByRole('heading', { level: 4, name: 'Room plan' }).waitFor();
        await row(reads[0], record.locator('.cover-window-record-exchange')).waitFor({ state: 'attached' });
        assert.ok(await older.evaluate(node => node === window.recordDraftEntry), 'the canonical card moves after writing ends');
        assert.deepEqual(failures, []);
        console.log(label, 'passed (first exchange leaves the focused draft in place until writing ends)');
        continue;
      }

      const draftId = reads[1], survivor = reads.at(-1);
      await row(draftId).getByRole('button', { name: 'Reply', exact: true }).click();
      const draft = row(draftId).locator(`#reply-${draftId}-writing-body`);
      const words = 'I can bring the printed room plans.';
      await draft.fill(words);
      await draft.evaluate(node => {
        window.originalWorkshopDraft = node;
        node.setSelectionRange(2, 8);
      });
      const position = await row(survivor).evaluate(node => {
        const body = node.closest('.message-window-body');
        body.scrollTop += node.getBoundingClientRect().top - (body.getBoundingClientRect().bottom - 45);
        const top = node.getBoundingClientRect().top;
        const samples = [];
        const sample = () => {
          const slot = body.querySelector('.record-fold-space');
          samples.push({ top: node.getBoundingClientRect().top, height: slot?.getBoundingClientRect().height ?? 0,
            outerY: scrollY, focused: document.activeElement === window.originalWorkshopDraft });
          if (!window.stopRecordSampling) requestAnimationFrame(sample);
        };
        window.recordSamples = samples;
        requestAnimationFrame(sample);
        return { top, outerY: scrollY };
      });

      if (wheel) {
        const box = await body.boundingBox();
        await page.mouse.move(box.x + 10, box.y + box.height / 2);
      }
      const arrival = await post(detail('A new room is available.'), { parent: root });
      await row(arrival, stream).waitFor();
      const toggle = panel.getByRole('button', { name: 'Record · 9', exact: true });
      try {
        await toggle.waitFor();
      } catch (error) {
        const state = await body.evaluate(node => ({
          heading: node.querySelector('.cover-window-since')?.textContent,
          toggle: node.querySelector('.cover-window-record-toggle')?.outerHTML,
          rows: [...node.querySelectorAll('[data-floating-entry]')].map(row => ({
            id: row.dataset.id, fresh: row.hasAttribute('data-cover-window-new'), folded: !!row.closest('.cover-window-record'),
          })),
        }));
        await writeFile(join(output, label + '-failure.json'), JSON.stringify({ state, reads, draftId, later, arrival, failures }, null, 2));
        await page.screenshot({ path: join(output, label + '-failure.png') });
        throw error;
      }
      if (wheel) {
        const slot = stream.locator('.record-fold-space').first();
        await slot.waitFor();
        assert.ok((await slot.boundingBox()).height > 40, 'a wheel gesture starts during the fold');
        await page.mouse.wheel(0, -90);
        await slot.waitFor({ state: 'detached' });
        await page.waitForFunction(({ root, survivor, top }) => {
          const panel = document.querySelector(`.message-window[data-window-cover="${root}"]`);
          return panel.querySelector(`[data-floating-entry][data-id="${survivor}"]`).getBoundingClientRect().top >= top + 85;
        }, { root, survivor, top: position.top });
        assert.equal(await page.evaluate(() => scrollY), position.outerY);
        assert.deepEqual(failures, []);
        console.log(label, 'passed (wheel finished the fold inside the window)');
        continue;
      }
      await page.waitForFunction(id => !document.querySelector(`.message-window[data-window-cover="${id}"] .record-fold-space`), root);
      const samples = await page.evaluate(() => {
        window.stopRecordSampling = true;
        return window.recordSamples;
      });
      await writeFile(join(output, label + '-frames.json'), JSON.stringify({ position, samples }, null, 2));
      const active = samples.filter(sample => sample.height > 0);
      if (motion === 'reduce') assert.equal(active.length, 0);
      else assert.ok(active.length > 2 && active[0].height > active.at(-1).height, 'the old read cards close up');
      for (const sample of samples) {
        assert.ok(Math.abs(sample.top - position.top) <= 1, JSON.stringify({ sample, position }));
        assert.equal(sample.outerY, position.outerY);
        assert.equal(sample.focused, true);
      }
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await record.isVisible(), false);
      assert.equal(await record.locator('[data-floating-entry]').count(), 9);
      for (const id of [draftId, ...reads.slice(-2), ...later, arrival]) assert.equal(await row(id, stream).count(), 1);
      await page.screenshot({ path: join(output, label + '-folded.png') });

      await toggle.evaluate(button => button.focus({ preventScroll: true }));
      await page.keyboard.press('Enter');
      await record.waitFor({ state: 'visible' });
      const headings = await record.getByRole('heading', { level: 4 }).allTextContents();
      if (!headings.includes('Room plan')) {
        const read = await control({
          method: 'agent_view', actor, name: 'topic_messages', args: { topic_id: topic, dossier_id: root, exchange_layout: true },
        });
        const layout = read.items?.map(item => ({ id: item.id, label: item.exchange, summary: item.dossier_exchange }));
        await writeFile(join(output, label + '-groups.json'), JSON.stringify({ headings, layout, reads }, null, 2));
      }
      assert.ok(headings.includes('Room plan'), JSON.stringify(headings));
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      const afterOpen = await row(survivor).evaluate(node => node.getBoundingClientRect().top);
      assert.ok(Math.abs(afterOpen - position.top) <= 1, JSON.stringify({ afterOpen, position }));
      assert.deepEqual(await draft.evaluate(node => ({
        same: node === window.originalWorkshopDraft, text: node.value, start: node.selectionStart, end: node.selectionEnd,
      })), { same: true, text: words, start: 2, end: 8 });
      await body.evaluate(node => { node.scrollTop = 0; });
      await toggle.blur();
      await page.screenshot({ path: join(output, label + '-open.png') });
      await toggle.press('Enter');
      await record.waitFor({ state: 'hidden' });
      await toggle.blur();
      assert.deepEqual(await toggle.evaluate(button => {
        const heading = button.parentElement.querySelector('.cover-window-since');
        const style = getComputedStyle(button);
        return { beforeUnread: Boolean(button.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING),
          border: style.borderTopWidth, outline: style.outlineStyle };
      }), { beforeUnread: true, border: '0px', outline: 'none' });
      await page.screenshot({ path: join(output, label + '-closed.png') });
      const arrivalRead = receiptFor(arrival);
      await row(arrival, stream).scrollIntoViewIfNeeded();
      assert.equal((await (await arrivalRead).json()).status, 'committed');
      await page.waitForFunction(id =>
        !document.querySelector(`[data-floating-entry][data-id="${id}"][data-cover-window-new]`), arrival);
      const second = await post(detail('Another room is available.'), { parent: root });
      await row(second, stream).waitFor();
      await row(reads.at(-2), record).waitFor({ state: 'attached' });
      assert.ok(await record.locator('[data-floating-entry]').count() > 9);
      assert.equal(await draft.inputValue(), words);
      assert.deepEqual(commands.filter(kind => kind.startsWith('stack.')), []);
      assert.deepEqual(failures, []);
      console.log(label, 'passed', { folded: 9, motionFrames: active.length, movement: Math.abs(afterOpen - position.top) });
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
