import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { readingSeed } from './topic_reading_native.mjs';

const output = process.argv[2];
assert.ok(output, 'Provide a directory for browser evidence');
await mkdir(output, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = [];
const reducedMotion = process.argv.includes('--motion') ? 'no-preference' : 'reduce';
const dockMatrix = process.argv.includes('--dock-matrix');
const useWebKit = process.argv.includes('--webkit');
const matrix = dockMatrix
  ? ['bookends', 'paper', 'black'].flatMap(look => ['light', 'dark'].map(colorScheme =>
    [useWebKit ? 390 : 1280, look, colorScheme]))
  : [1280, 390].flatMap(width => ['bookends', 'paper'].map(look => [width, look, 'light']));
let browser;

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const dossier = body => ({ sender: agent, body, join: true, addressees: [actor], read: true,
    divergence_reason: 'A separate field observation.' });
  browser = useWebKit ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [width, look, colorScheme] of matrix) {
    const phone = width === 390;
    const cell = `${width}-${look}-${colorScheme}`;
    const topic = `hide-quiet-${cell}`;
    const { kept, shown, starred, waiting, unread } = await readingSeed(control)(topic, [
      ['waiting', dossier('Which trail should we take?')],
      ['kept', dossier('Past trail survey')],
      ['starred', dossier('Starred route notes')],
      ['shown', dossier('Current bridge inspection')],
      ['unread', dossier('New observations from the bridge')],
    ]);
    const source = await control({ method: 'agent_view', actor, name: 'source',
      args: { source_ref: { kind: 'message', id: kept } } });
    const receipt = await control({ method: 'stack_act', sender: actor, kind: 'stack.aside',
      message_id: kept, args: { through: source.seq, keep: true }, operation_id: topic + '-seed-kept' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const star = await control({ method: 'stack_act', sender: actor, kind: 'message.star',
      message_id: starred, args: { starred: true }, operation_id: topic + '-star' });
    assert.equal(star.status, 'committed', JSON.stringify(star));
    const secondStar = await control({ method: 'stack_act', sender: actor, kind: 'message.star',
      message_id: shown, args: { starred: true }, operation_id: topic + '-second-star' });
    assert.equal(secondStar.status, 'committed', JSON.stringify(secondStar));
    const wait = await control({ method: 'stack_act', sender: actor, kind: 'stack.cover',
      message_id: waiting, args: { nature: 'Decision', waiting: [{ text: 'Choose a trail', default: 'Upper trail' }] },
      operation_id: topic + '-wait' });
    assert.equal(wait.status, 'committed', JSON.stringify(wait));
    const context = await browser.newContext({
      viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion, colorScheme,
    });
    try {
      if (look !== 'bookends') await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await context.addInitScript(() => {
        const animate = Element.prototype.animate;
        window.quietFrames = [];
        Element.prototype.animate = function (frames, timing) {
          const animation = animate.call(this, frames, timing);
          if (!this.matches('.reply-stack') || ![140, 260].includes(timing?.duration)) return animation;
          const record = { root: this.dataset.dossier, frames, timing, samples: [] };
          quietFrames.push(record);
          const sample = () => {
            const { opacity, transform } = getComputedStyle(this);
            record.samples.push({ time: animation.currentTime, opacity, transform });
            if (animation.playState === 'running' && record.samples.length < 36) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
          return animation;
        };
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [], reads = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON().name);
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look === 'bookends' ? null : look);
      await page.locator(`#messages [data-stack="${shown}"]`).waitFor();
      assert.equal(await page.locator(`#messages [data-stack="${kept}"]`).count(), 0);
      const end = page.getByRole('button', { name: '1 closed · in the Dock →', exact: true });
      await end.waitFor();
      assert.equal(await end.evaluate(button => button.closest('nav').nextElementSibling?.id), 'new-message-sheet');
      if (dockMatrix) {
        await end.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(output, `feed-${cell}.png`) });
      }
      const count = page.locator('#open-dossiers-count');
      assert.match(await count.getAttribute('aria-label'), /^Dock, \d+ dossiers$/);
      assert.equal(await count.getAttribute('title'), await count.getAttribute('aria-label'));
      const assertDockHeading = async heading => {
        assert.equal(await heading.textContent(), 'Dock');
        const folder = heading.locator(':scope > svg[data-glyph=dossier]');
        assert.equal(await folder.evaluate(icon => icon.parentElement.firstElementChild === icon), true);
        assert.equal(await folder.getAttribute('aria-hidden'), 'true');
        const size = await folder.boundingBox();
        assert.deepEqual([size.width, size.height], [13, 13]);
        assert.equal(await folder.locator('path').getAttribute('stroke-width'), '1.8');
      };
      const initialReads = [...reads];
      if (phone) {
        await end.tap();
        const popup = page.getByRole('dialog', { name: 'Dock', exact: true });
        await popup.waitFor();
        assert.equal(await popup.evaluate(dialog => dialog.matches(':modal')), true);
        await assertDockHeading(popup.getByRole('heading', { name: 'Dock', exact: true }));
        await popup.locator(`[data-open-dossier="${kept}"][data-kept]`).waitFor();
        await page.screenshot({ path: join(output, `end-${cell}.png`) });
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
        assert.equal(await end.evaluate(button => document.activeElement === button), true);
      } else {
        await end.click();
        const row = page.locator(`#things [data-open-dossier="${kept}"][data-kept]`);
        await row.waitFor();
        await page.waitForFunction(() => document.activeElement?.matches('#things [data-open-dossier][data-kept]'));
        assert.equal(await row.evaluate(button => document.activeElement === button), true);
        await page.screenshot({ path: join(output, `end-${cell}.png`) });
      }
      if (dockMatrix) {
        if (phone) await page.locator('#things-open').tap();
        const rail = page.locator('#things details[data-key=dossiers]');
        await assertDockHeading(rail.locator(':scope > summary .things-section-name'));
        const fold = rail.getByRole('button', { name: 'Fold Dock', exact: true });
        if (phone) await fold.tap(); else await fold.click();
        const expand = rail.getByRole('button', { name: 'Open Dock', exact: true });
        if (phone) await expand.tap(); else await expand.click();
        await fold.waitFor();
        await rail.locator(`[data-open-dossier="${kept}"][data-kept]`).waitFor();
        await page.screenshot({ path: join(output, `rail-${cell}.png`) });
        if (look === 'paper' && colorScheme === 'light') {
          const railRow = id => rail.locator(`[data-open-dossier="${id}"]`);
          const select = id => railRow(id).click({ modifiers: ['Meta'] });
          await railRow(shown).click({ modifiers: ['Shift'] });
          await select(starred);
          await railRow(starred).press('Shift+F10');
          const closed = page.getByRole('menu', { name: '2 dossiers selected', exact: true });
          await closed.getByRole('menuitem', { name: 'Close 2', exact: true })
            .locator('svg[data-glyph=close]').waitFor();
          await page.screenshot({ path: join(output, `batch-close-${cell}.png`) });
          await page.keyboard.press('Escape');
          await closed.waitFor({ state: 'hidden' });

          await select(starred);
          await select(waiting);
          await select(unread);
          await railRow(unread).press('Shift+F10');
          const mixed = page.getByRole('menu', { name: '3 dossiers selected', exact: true });
          await mixed.getByRole('menuitem', { name: 'Archive 2, close 1', exact: true })
            .locator('svg[data-glyph=archive]').waitFor();
          await page.screenshot({ path: join(output, `batch-mixed-${cell}.png`) });
        }
        assert.deepEqual(errors, []);
        report.push({ width, look, colorScheme, dock: true, feedLink: true, disclosure: true });
        console.log(`${cell}: Dock rail, count name, and feed link passed`);
        continue;
      }
      const press = locator => phone ? locator.tap() : locator.click();
      const popup = page.locator('#open-dossiers-popup');
      const roster = phone ? popup : page.locator('#things .things-sec[data-key=dossiers]');
      const row = id => roster.locator(`[data-open-dossier="${id}"]`);
      const section = id => page.locator(`#messages [data-stack="${id}"]`);
      const openRoster = async () => {
        if (phone && !await popup.isVisible()) await page.locator('#open-dossiers-count').tap();
        await row(shown).waitFor();
      };
      await openRoster();
      const beforePersistedReturn = await page.evaluate(() => quietFrames.length);
      await press(row(kept));
      await section(kept).waitFor();
      await page.waitForFunction(id => document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, kept);
      await section(kept).and(page.locator('[data-open-dossier-focus]')).waitFor();
      const persistedFrames = await page.evaluate(from => quietFrames.slice(from), beforePersistedReturn);
      if (reducedMotion === 'no-preference') {
        assert.equal(persistedFrames.filter(({ root, timing, frames }) =>
          root === kept && timing.duration === 260 && frames[0].opacity === 0).length, 1,
        'the dossier hidden before opening the topic fades once when it lands');
      }
      await openRoster();
      await row(kept).and(roster.locator(':not([data-kept])')).waitFor();
      await press(row(kept));
      await row(kept).and(roster.locator('[data-kept]')).waitFor();
      await section(kept).waitFor({ state: 'hidden' });
      assert.match(await row(shown).getAttribute('aria-label'), /, in the feed$/);
      const anchor = section(unread);
      await anchor.evaluate(node => {
        const rect = node.getBoundingClientRect();
        window.scrollBy({ top: rect.bottom - 54, behavior: 'instant' });
      });
      const before = await anchor.evaluate(node => {
        const { top, bottom } = node.getBoundingClientRect();
        return { top, bottom };
      });
      const framesBefore = await page.evaluate(() => quietFrames.length);
      await press(row(shown));
      await row(shown).and(roster.locator('[data-kept]')).waitFor();
      assert.match(await row(shown).getAttribute('aria-label'), /not in the feed$/);
      await section(shown).waitFor({ state: 'hidden' });
      const after = await anchor.evaluate(node => {
        const { top, bottom } = node.getBoundingClientRect();
        return { top, bottom };
      });
      assert.ok(before.top < 0 && before.bottom > 0, `the first surviving dossier is partly visible: ${JSON.stringify(before)}`);
      assert.ok(Math.abs(before.top - after.top) <= 1, `the surviving dossier holds its place: ${JSON.stringify({ before, after })}`);
      const namedFrames = await page.evaluate(from => quietFrames.slice(from), framesBefore);
      if (reducedMotion === 'no-preference') {
        assert.ok(namedFrames.some(({ root, timing }) => root === shown && timing.duration === 140), 'the visible departure fades for 140 ms');
        assert.ok(namedFrames.some(({ timing, frames }) => timing.delay === 140 && timing.duration === 260 &&
          frames[0].transform?.startsWith('translateY(')), 'a visible survivor waits 140 ms and slides for 260 ms');
      }
      const beforeNamedReturn = await page.evaluate(() => quietFrames.length);
      await press(row(shown));
      await section(shown).waitFor();
      await page.waitForFunction(id => document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, shown);
      const namedReturnFrames = await page.evaluate(from => quietFrames.slice(from), beforeNamedReturn);
      if (reducedMotion === 'no-preference') {
        assert.equal(namedReturnFrames.filter(({ root, timing, frames }) =>
          root === shown && timing.duration === 260 && frames[0].opacity === 0).length, 1,
        'the dossier hidden during this visit fades once when it lands');
      }
      await openRoster();
      await row(shown).and(roster.locator(':not([data-kept])')).waitFor();

      const marks = await control({ method: 'mark', message_ids: [unread], marked: true, operation_id: topic + '-mark' });
      assert.equal(marks[0].marked, true);
      const unreadAction = row(unread).locator('..').locator('button.open-dossier-unread-action');
      await unreadAction.waitFor();
      const unreadTitle = await row(unread).locator('.open-dossier-title').textContent();
      assert.equal(await unreadAction.getAttribute('aria-label'), `Go to first unread in ${unreadTitle}`);
      await unreadAction.focus();
      await control({ method: 'mark', message_ids: [unread], marked: false, operation_id: topic + '-read-in-another-view' });
      await unreadAction.waitFor({ state: 'hidden' });
      await page.waitForFunction(id => document.activeElement?.dataset.openDossier === id, unread);
      await control({ method: 'mark', message_ids: [unread], marked: true, operation_id: topic + '-mark-again' });
      await unreadAction.waitFor();
      const hide = roster.getByRole('button', { name: 'Hide quiet', exact: true });
      const feedback = hide.locator('.open-dossiers-hide-answer');
      const expectedSize = phone ? 44 : 26;
      assert.deepEqual(await hide.evaluate(button => [button.offsetWidth, button.offsetHeight]), [expectedSize, expectedSize]);
      const quietReceipt = page.waitForResponse(response => {
        const request = response.request();
        if (new URL(request.url()).pathname !== '/api/command') return false;
        const envelope = request.postDataJSON();
        return envelope.kind === 'stack.hide' && envelope.args.quiet === true;
      });
      await press(hide);
      const hidden = await (await quietReceipt).json();
      assert.equal(hidden.result?.hidden, 3, JSON.stringify(hidden));
      const roots = hidden.result.changes.map(change => change.message_id);
      assert.ok(roots.includes(shown) && roots.includes(starred));
      assert.ok(!roots.includes(waiting) && !roots.includes(unread));
      await feedback.filter({ hasText: /^3 hidden$/ }).waitFor({ state: 'attached' });
      assert.equal(await feedback.textContent(), '3 hidden');
      assert.equal(await hide.getAttribute('data-answered'), '');
      await row(shown).and(roster.locator('[data-kept]')).waitFor();
      await section(shown).waitFor({ state: 'hidden' });
      await press(hide);
      await feedback.filter({ hasText: /^Nothing quiet$/ }).waitFor({ state: 'attached' });
      assert.equal(await page.locator('.dossier-set-notice, .kept-dossier-toast').count(), 0);
      await hide.focus();
      if (phone) {
        await page.keyboard.press('Tab');
        assert.equal(await popup.evaluate(dialog =>
          dialog.contains(document.activeElement) && document.activeElement.matches('button[data-open-dossier]')), true);
      }
      await page.keyboard.press('Meta+z');
      for (const id of roots) {
        await section(id).waitFor();
        await row(id).and(roster.locator(':not([data-kept])')).waitFor();
      }
      await page.screenshot({ path: join(output, `undo-${width}-${look}.png`) });
      if (phone) {
        await row(shown).focus();
        await page.keyboard.press('Space');
        await row(shown).and(roster.locator('[data-kept]')).waitFor();
        await section(shown).waitFor({ state: 'hidden' });
        assert.equal(await row(shown).evaluate(button => document.activeElement === button), true);
        await unreadAction.focus();
        await page.keyboard.press('Meta+z');
        await section(shown).waitFor();
        await row(shown).and(roster.locator(':not([data-kept])')).waitFor();
      }

      await row(unread).focus();
      await page.keyboard.press('Enter');
      await row(unread).and(roster.locator('[data-kept]')).waitFor();
      await section(unread).waitFor({ state: 'hidden' });
      await unreadAction.waitFor();
      await row(unread).focus();
      await page.keyboard.press(phone ? 'Tab' : 'ArrowDown');
      assert.equal(await unreadAction.evaluate(button => document.activeElement === button), true,
        await unreadAction.evaluate(button => JSON.stringify({ button: button.outerHTML, focused: document.activeElement.outerHTML.slice(0, 400) })));
      await page.keyboard.press('Enter');
      await section(unread).waitFor();
      await page.waitForFunction(id => document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, unread);
      await openRoster();

      if (!phone) {
        for (const id of [starred, shown]) {
          await press(row(id));
          await row(id).and(roster.locator('[data-kept]')).waitFor();
        }
        await row(shown).click({ modifiers: ['Shift'] });
        await row(starred).click({ modifiers: ['Meta'] });
        assert.equal(await roster.locator('[aria-selected=true]').count(), 2);
        await row(starred).press('Shift+F10');
        const selected = page.getByRole('menu', { name: '2 dossiers selected', exact: true });
        await selected.getByRole('menuitem', { name: 'Unstar 2', exact: true }).click();
        const notice = page.locator('.dossier-set-notice');
        await notice.getByRole('status', { name: 'Unstarred 2 dossiers', exact: true }).waitFor();
        for (const id of [starred, shown]) {
          await row(id).and(roster.locator('[data-kept]:not([data-title-star])')).waitFor();
          await section(id).waitFor({ state: 'hidden' });
        }
        await page.keyboard.press('Escape');
        await press(row(shown));
        await row(shown).and(roster.locator(':not([data-kept])')).waitFor();
      }

      await press(row(shown).locator('.open-dossier-title'));
      await row(shown).and(roster.locator('[data-kept]')).waitFor();
      const arrived = await control({ method: 'agent_message', sender: agent, topic_id: topic, source: 'topic',
        body: 'The bridge is open again.', read: false, addressees: [actor], reply_to: shown,
        reply_without_quote: 'A newer observation.', operation_id: topic + '-visible-reply' });
      assert.equal(arrived.status, 'committed', JSON.stringify(arrived));
      await section(shown).waitFor();
      await row(shown).and(roster.locator(':not([data-kept])')).waitFor();
      const frames = await page.evaluate(() => quietFrames);
      if (reducedMotion === 'reduce') assert.deepEqual(frames, []);
      else {
        assert.ok(frames.some(({ timing, frames }) => timing.duration === 140 && frames.at(-1).opacity === 0), 'a departing dossier fades');
        assert.ok(frames.some(({ timing, frames }) => timing.duration === 260 && frames[0].opacity === 0), 'a returning dossier fades');
      }
      const automaticTopic = topic + '-automatic';
      const { neighbor, automatic } = await readingSeed(control)(automaticTopic, [
        ['neighbor', dossier('Water level at the footbridge')],
        ['automatic', dossier('Bridge repair schedule')],
      ]);
      const prior = await control({ method: 'agent_view', actor, name: 'source',
        args: { source_ref: { kind: 'message', id: automatic } } });
      const hiddenBeforeOpen = await control({ method: 'stack_act', sender: actor, kind: 'stack.aside',
        message_id: automatic, args: { through: prior.seq, keep: true }, operation_id: automaticTopic + '-hide' });
      assert.equal(hiddenBeforeOpen.status, 'committed', JSON.stringify(hiddenBeforeOpen));
      await page.goto(origin + '/?topic=' + automaticTopic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await section(neighbor).waitFor();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      assert.equal(await section(automatic).count(), 0);
      const automaticReply = await control({ method: 'agent_message', sender: agent, topic_id: automaticTopic,
        source: 'topic', body: 'The bridge repair starts tomorrow.', read: false, addressees: [actor],
        reply_to: automatic, reply_without_quote: 'A new schedule.', operation_id: automaticTopic + '-reply' });
      assert.equal(automaticReply.status, 'committed', JSON.stringify(automaticReply));
      await section(automatic).waitFor();
      if (reducedMotion === 'no-preference') {
        assert.equal(await section(automatic).evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.bottom > 0 && box.top < window.innerHeight;
        }), true, 'the automatic return is visible in the feed');
      }
      const automaticFrames = await page.evaluate(root => quietFrames.filter(frame => frame.root === root), automatic);
      assert.equal(automaticFrames.filter(({ timing, frames }) => timing.duration === 260 && frames[0].opacity === 0).length,
        reducedMotion === 'reduce' ? 0 : 1, 'an unread reply fades in its previously hidden dossier once when visible');
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await section(automatic).waitFor();
      assert.equal(await page.evaluate(root => quietFrames.filter(frame => frame.root === root).length, automatic), 0,
        'a dossier that already returned stays steady on reload');
      assert.deepEqual(errors, []);
      report.push({ width, look, reducedMotion, anchor: { before, after }, namedFrames, persistedFrames, namedReturnFrames, automaticFrames, frames, initialReads,
        openDossierReads: reads.filter(name => name === 'topic_open_dossiers').length });
    } finally {
      await context.close();
    }
  }
  console.log(JSON.stringify({ browser: browser.version(), cases: report }));
} finally {
  await writeFile(join(output, 'end-row-results.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
