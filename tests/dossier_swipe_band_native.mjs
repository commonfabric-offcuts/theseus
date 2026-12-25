import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const topic_id = 'swipe-band-check';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
  const posted = await control({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
    operation_id: 'swipe-band-check-post', body: 'Weather log', join: true, read: true,
    divergence_reason: 'An independent fixture dossier.' });
  assert.equal(posted.status, 'committed', JSON.stringify(posted));
  const cover = await control({ method: 'stack_act', topic_id, sender: agent, kind: 'stack.cover',
    operation_id: 'swipe-band-check-cover', message_id: posted.result.message_id, args: { nature: 'Tracking', stands: 'Weather log is ready.' } });
  assert.equal(cover.status, 'committed', JSON.stringify(cover));
  const reply = await control({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
    operation_id: 'swipe-band-check-reply', body: 'The 8 a.m. reading is in the log.', read: true,
    reply_to: posted.result.message_id, join: true, reply_without_quote: 'Fixture reply.' });
  assert.equal(reply.status, 'committed', JSON.stringify(reply));
  const folded = await control({ method: 'stack_act', topic_id, sender: actor,
    kind: 'stack.level', operation_id: 'swipe-band-check-folded', message_id: posted.result.message_id, args: { level: 'folded' } });
  assert.equal(folded.status, 'committed', JSON.stringify(folded));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme, hasTouch: phone,
      isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    const dossier = page.locator(`#messages > .reply-stack[data-dossier="${posted.result.message_id}"]`);
    if (phone) {
      await dossier.locator(':scope > .dossier-cover').waitFor();
      await dossier.locator('.stack-record-toggle').waitFor();
      const reduced = await dossier.evaluate(async section => {
        const { feedDossierSwipe } = await import('/feed-dossier-swipe.mjs');
        const cover = section.querySelector(':scope > .dossier-cover');
        const record = section.querySelector('.stack-record-toggle');
        const positions = () => [section, cover, record].map(node => {
          const { x, y } = node.getBoundingClientRect();
          return [x, y];
        });
        const before = positions();
        const first = feedDossierSwipe(section, false, () => true);
        first.move(64, false);
        first.end();
        const cleared = section.querySelector('.feed-dossier-swipe-band') === null;
        const next = feedDossierSwipe(section, false, () => true);
        next.modifier(true, false);
        next.move(80, true);
        const after = positions();
        const caught = section.querySelector('.feed-dossier-swipe-band')?.hasAttribute('data-ready');
        const flight = next.release();
        return { cleared, caught, before, after, flight: Boolean(flight),
          remaining: section.querySelectorAll('.feed-dossier-swipe-band').length };
      });
      const { before, after, ...state } = reduced;
      assert.deepEqual(after, before, 'the folder, Cover and Record hold still');
      assert.deepEqual(state, { cleared: true, caught: true, flight: false, remaining: 0 },
        'reduced motion clears a short drag, shows the next well, and archives without a flight');
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const handoff = await dossier.evaluate(async section => {
      const { feedDossierSwipe } = await import('/feed-dossier-swipe.mjs');
      const box = node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      };
      const draw = node => ({
        tab: box(node.querySelector('.stack-head-card > .stack-head')),
        cover: box(node.querySelector(':scope > .dossier-cover')),
        record: box(node.querySelector('.stack-record-toggle')),
      });
      const rest = draw(section);
      const drag = feedDossierSwipe(section, false, () => true);
      drag.modifier(true, false);
      drag.move(80, true);
      const before = draw(section);
      const well = box(section.querySelector('.feed-dossier-swipe-band'));
      const departure = drag.release();
      const cleanup = departure.start(() => {});
      try {
        const layer = document.querySelector('.feed-dossier-swipe-flight');
        const ghost = layer.querySelector(':scope > .reply-stack');
        const [motion] = ghost.getAnimations();
        motion.pause();
        motion.currentTime = 0;
        const first = draw(ghost);
        const flightWell = box(layer.querySelector('.feed-dossier-swipe-band'));
        motion.currentTime = departure.duration / 2;
        const middle = draw(ghost);
        motion.currentTime = departure.duration;
        const end = draw(ghost);
        return { rest, before, first, middle, end, well, flightWell };
      } finally {
        cleanup();
      }
    });
    assert.deepEqual(handoff.first, handoff.before, 'the tab, cover and Record keep their positions in the first flight frame');
    assert.deepEqual(handoff.flightWell, handoff.well, 'the well keeps its footprint in the first flight frame');
    assert.ok(handoff.middle.cover.x > handoff.first.cover.x, 'the cover slides with the dossier');
    const tabOffset = frame => frame.tab.x - frame.cover.x;
    assert.ok(tabOffset(handoff.middle) < tabOffset(handoff.first), 'the tab offset closes during departure');
    assert.equal(tabOffset(handoff.end), tabOffset(handoff.rest), 'the tab and cover finish together');
    if (phone) await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#open-dossiers-count').click();
    const popup = page.locator('#open-dossiers-popup');
    const row = popup.locator(`[data-open-dossier="${posted.result.message_id}"]`);
    await row.waitFor();
    // Preview the real band and row fold while the archive command belongs
    // to the following slice. The fixture makes no archive write.
    await row.evaluate(async node => {
      const ui = await import('/dossier-swipe-band.mjs');
      const box = node.closest('.open-dossiers-list');
      const { wheelSwipe, finishRailWheel } = await import('/message-fold-swipe.mjs');
      node.addEventListener('wheel', event => {
        event.stopPropagation();
        wheelSwipe(box, event, () => {
          const archive = () => { box.restoreAfterRefusal = ui.foldDossierRow(node); };
          archive.drag = ui.dossierSwipeBand(node);
          return archive;
        }, across => across < 0, { release: true });
      }, { passive: false });
      box.release = () => finishRailWheel(box);
      box.foldAgain = () => { box.restoreAfterRefusal = ui.foldDossierRow(node); };
    });
    const band = popup.locator('.dossier-swipe-band');
    const wheel = deltaX => row.dispatchEvent('wheel', { deltaX, bubbles: true, cancelable: true });
    await row.focus();
    await wheel(-104);
    await band.waitFor();
    assert.equal(await band.getAttribute('data-ready'), '');
    await page.keyboard.press('Escape');
    await band.waitFor({ state: 'detached' });
    assert.equal(await popup.isVisible(), true, 'Escape cancels the caught swipe without closing the list');
    assert.equal(await row.isVisible(), true, 'a canceled swipe does not fold the row');
    assert.equal(await row.evaluate(node => node.style.translate), '', 'the canceled preview returns to rest');
    await setTimeout(260);
    await wheel(-64);
    await band.waitFor();
    assert.equal(await band.getAttribute('data-ready'), null);
    assert.equal(await row.evaluate(node => node.style.translate), '64px');
    await wheel(-40);
    assert.equal(await band.getAttribute('data-ready'), '');
    assert.equal(await band.textContent(), 'Archive');
    assert.equal(await row.evaluate(node => node.style.translate), '104px');
    await page.screenshot({ path: join(out, `321-${engine}-${width}-${colorScheme}.png`) });
    await popup.locator('.open-dossiers-list').evaluate(box => box.release());
    await row.waitFor({ state: 'hidden' });
    assert.equal(await band.count(), 0, 'plain fold has no slide-out');
    await popup.locator('.open-dossiers-list').evaluate(box => box.restoreAfterRefusal());
    await row.waitFor();
    assert.equal(await row.evaluate(node => node.ownerDocument.activeElement === node), true);
    await popup.locator('.open-dossiers-list').evaluate(box => box.foldAgain());
    const heading = popup.getByRole('heading', { name: 'Dossiers' });
    await heading.focus();
    await popup.locator('.open-dossiers-list').evaluate(box => box.restoreAfterRefusal());
    await row.waitFor();
    assert.equal(await heading.evaluate(node => node.ownerDocument.activeElement === node), true,
      'refusal leaves new focus alone');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const lateReturn = await row.evaluate(async node => {
      const { dossierSwipeBand } = await import('/dossier-swipe-band.mjs');
      const browserAnimate = node.animate;
      let finishReturn, cancelled = false;
      const finished = new Promise(resolve => { finishReturn = resolve; });
      node.animate = () => ({ finished, cancel() { cancelled = true; } });
      try {
        const oldBand = dossierSwipeBand(node);
        oldBand.move(64, false);
        oldBand.end(false);
        const nextBand = dossierSwipeBand(node);
        nextBand.move(104, true);
        finishReturn();
        await new Promise(resolve => requestAnimationFrame(resolve));
        const bands = node.parentElement.querySelectorAll('.dossier-swipe-band');
        const state = { cancelled, count: bands.length, ready: bands[0]?.hasAttribute('data-ready'),
          translate: node.style.translate };
        nextBand.end(true);
        return state;
      } finally {
        node.animate = browserAnimate;
      }
    });
    assert.deepEqual(lateReturn, { cancelled: true, count: 1, ready: true, translate: '104px' },
      'a superseded return completing late cannot clear the new band');
    assert.equal(await band.count(), 0);

    await setTimeout(260);
    const lateTouch = await row.evaluate(async node => {
      const { dossierSwipeBand } = await import('/dossier-swipe-band.mjs');
      const { touchSwipe } = await import('/message-fold-swipe.mjs');
      const box = node.closest('.open-dossiers-list');
      let touchActions = 0;
      touchSwipe(box, () => Object.assign(() => { touchActions++; }, { drag: dossierSwipeBand(node) }));
      const touch = (type, clientX, clientY) => {
        const event = new Event(type, { bubbles: true });
        Object.defineProperty(event, 'touches', { value: [{ identifier: 1, clientX, clientY }] });
        node.dispatchEvent(event);
      };
      const state = () => ({ bands: node.parentElement.querySelectorAll('.dossier-swipe-band[data-ready]').length,
        marker: node.parentElement.hasAttribute('data-swipe-band'), translate: node.style.translate });
      touch('touchstart', 20, 50);
      touch('touchmove', 84, 50);
      touch('touchmove', 84, 100);
      node.dispatchEvent(new WheelEvent('wheel', { deltaX: -104, bubbles: true, cancelable: true }));
      const caught = state();
      touch('touchcancel', 84, 100);
      const afterCancel = state();
      box.release();
      return { caught, afterCancel, touchActions };
    });
    const caught = { bands: 1, marker: true, translate: '104px' };
    assert.deepEqual(lateTouch, { caught, afterCancel: caught, touchActions: 0 },
      'the old touch terminal cannot clear a caught wheel preview');
    await row.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Archive band threshold, overlapping cancellation, late return, plain fold, and refusal focus passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
