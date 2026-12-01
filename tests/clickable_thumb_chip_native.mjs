import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_BROWSER ?? 'chromium';
const browsers = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);
const cases = [];
let browser;

async function waitForPress(chip, value) {
  await chip.and(chip.page().locator(`[aria-pressed="${value}"]:not([aria-busy])`)).waitFor({ state: 'attached' });
}

const thumbFilter = button => button.evaluate(node => getComputedStyle(node.firstElementChild?.textContent === '👍'
  ? node.firstElementChild : node).filter);

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) for (const look of ['paper', 'bookends']) {
    if (engine === 'webkit' && look !== (theme === 'light' ? 'paper' : 'bookends')) continue;
    const phone = width === 390;
    const key = `${width}-${theme}-${look}`;
    const coherentLook = look === (theme === 'light' ? 'paper' : 'bookends');
    const topic = 'thumb-chip-' + key;
    const other = 'aim-ux';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden notes' }] });
    const post = async (name, sender, body) => {
      const receipt = await control({ method: 'agent_message', operation_id: topic + '-' + name,
        topic_id: topic, sender, join: sender !== 'person', source: 'topic',
        divergence_reason: body, addressees: sender === 'person' ? [] : [actor], body });
      assert.equal(receipt.status, 'committed');
      return receipt.result.message_id;
    };
    const thumb = async (sender, id, name) => {
      const receipt = await control({ method: 'agent_thumb', sender, message_id: id, operation_id: topic + '-' + name });
      assert.equal(receipt.status, 'committed');
    };
    const ownPlain = await post('own-plain', 'person', 'Water the small pots tomorrow.');
    const own = await post('own', 'person', 'I’ll bring the garden keys.');
    const stale = await post('stale', agent, 'The garden opens at nine.');
    await thumb(actor, stale, 'old-thumb');
    const edited = await control({ method: 'agent_edit', sender: agent, message_id: stale, operation_id: topic + '-edit',
      body: 'The garden opens at ten.' });
    assert.equal(edited.status, 'committed');
    await post('join', other, 'I can bring the new seedlings.');
    await thumb(other, own, 'thumb-own');
    const first = await post('empty', agent, 'The seedlings are ready to move outside.');
    const others = await post('others', agent, 'Meet by the north gate at ten.');
    await thumb(other, others, 'thumb-other');
    const folded = await post('folded', agent, 'The shed key is on the top shelf.');
    const fold = await control({ method: 'stack_act', sender: actor, kind: 'message.fold', message_id: folded,
      operation_id: topic + '-fold', args: { folded: true } });
    assert.equal(fold.status, 'committed');
    const context = await browser.newContext({ viewport: { width, height: 880 }, isMobile: phone, hasTouch: phone,
      colorScheme: theme, reducedMotion: 'reduce' });
    let page, release = () => {}, releaseFolded = () => {};
    try {
      if (look === 'paper') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [], writes = [];
      page.on('pageerror', error => errors.push(error.message));
      const gate = new Promise(resolve => { release = resolve; });
      const foldedGate = new Promise(resolve => { releaseFolded = resolve; });
      await page.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (command?.kind === 'message.thumb') {
          writes.push(command);
          if (command.target.message_id === first && command.args.thumbed) await gate;
          if (command.target.message_id === folded && command.args.thumbed) await foldedGate;
        }
        await route.continue();
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = id => page.locator(`.message-card[data-id="${id}"]`);
      const count = id => card(id).locator('button.reaction-count[data-react="thumb"]');
      const ghost = card(first).locator('button.reaction-first');
      const press = (locator, options) => phone ? locator.tap(options) : locator.click(options);
      const hoverThumb = page.locator('.message-bar:not([hidden]) button[data-act=thumb]');
      const staleChip = card(stale).locator('.reaction-stale');
      await card(others).waitFor();
      assert.equal(await ghost.isVisible(), false, key);
      assert.equal(await card(ownPlain).locator('.reaction-first').count(), 0);
      assert.match(await card(own).locator('span.reaction-count').getAttribute('aria-label'), /aim-ux/);
      assert.equal(await card(own).locator('span.reaction-count').getAttribute('title'), 'Thumbs-up: aim-ux.');
      assert.equal(await count(own).count(), 0);
      assert.equal(await staleChip.getAttribute('aria-pressed'), 'false');
      assert.match(await staleChip.getAttribute('aria-label'), /before the latest edit/);

      // The first thumb uses the same write and keeps its pressed state truthful while held.
      await card(first).focus();
      await ghost.waitFor();
      const expectedFilter = theme === 'light' ? 'grayscale(1) brightness(0.6)' : 'grayscale(1)';
      assert.equal(await thumbFilter(ghost), expectedFilter, 'an ungiven invitation grays just its emoji');
      assert.equal(await ghost.evaluate(node => getComputedStyle(node).filter), 'none');
      assert.equal(await thumbFilter(hoverThumb), 'none', 'the message bar keeps its original thumb');
      if (coherentLook && engine === 'chromium') {
        await card(first).screenshot({ path: join(output, `${width}-${theme}-invitation.png`), animations: 'disabled' });
      }
      assert.equal(await ghost.getAttribute('title'), 'Thumbs-up: none yet. Press to mark it read and understood.');
      assert.equal(await ghost.getAttribute('aria-label'), await ghost.getAttribute('title'));
      if (phone) {
        const bounds = await ghost.boundingBox();
        assert.ok(bounds.width >= 44 && bounds.height >= 44);
      }
      await press(ghost);
      await ghost.and(page.locator('[aria-busy="true"]')).waitFor();
      assert.equal(await ghost.getAttribute('aria-pressed'), 'false');
      assert.equal(await hoverThumb.getAttribute('aria-busy'), 'true');
      await card(first).getByRole('status').filter({ hasText: 'Saving…' }).waitFor();
      await press(ghost, { force: true });
      assert.equal(writes.filter(write => write.target.message_id === first).length, 1);
      release();
      await waitForPress(count(first), true);
      assert.equal(await thumbFilter(count(first)), 'none', 'a given thumb keeps its color');
      assert.equal(await hoverThumb.getAttribute('aria-pressed'), 'true');
      await page.locator('#stack-said').filter({ hasText: 'Thumbs-up added.' }).waitFor({ state: 'attached' });
      await press(hoverThumb);
      await ghost.waitFor({ state: 'attached' });
      await waitForPress(hoverThumb, false);

      // Adding yours to someone else's count, via keyboard on laptop and a tap on phone.
      const chip = count(others);
      await waitForPress(chip, false);
      assert.equal(await chip.getAttribute('title'), 'Thumbs-up: aim-ux. Press to add yours.');
      assert.match(await chip.getAttribute('aria-label'), /Press to add yours/);
      if (phone) await chip.tap();
      else if (coherentLook) await chip.click();
      else { await chip.focus(); await page.keyboard.press('Enter'); }
      await waitForPress(chip, true);
      if (!phone && !coherentLook) assert.equal(await chip.evaluate(node => node === document.activeElement), true);
      assert.equal(await chip.locator('.reaction-number').textContent(), '2');
      assert.match(await chip.getAttribute('title'), /aim-ux, you\. Press to take yours off\.$/);
      assert.match(await chip.getAttribute('aria-label'), /you.*Press to take yours off/);
      assert.equal(await hoverThumb.getAttribute('aria-pressed'), 'true');
      if (coherentLook && engine === 'chromium') {
        await page.screenshot({ path: join(output, `${width}-${theme}-tap.png`), animations: 'disabled' });
      }

      if (engine === 'chromium') {
        // Use native touch input at both viewport widths.
        const touch = await context.newCDPSession(page);
        if (!phone) await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await chip.scrollIntoViewIfNeeded();
        const box = await chip.boundingBox();
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const before = writes.length;
        const popover = page.locator('.reaction-names-popover');
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        try {
          await popover.waitFor();
          assert.match(await popover.textContent(), /aim-ux/);
          assert.match(await popover.textContent(), /you/);
          assert.equal(writes.length, before);
          assert.equal(await page.locator('.message-menu-list').count(), 0);
          if (coherentLook) await page.screenshot({ path: join(output, `${width}-${theme}-hold.png`), animations: 'disabled' });
        } finally {
          await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(writes.length, before);
        assert.equal(await chip.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#reader[open], .message-menu-list').count(), 0);
        if (!phone) await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await touch.detach();
      }

      // The Reader sees the same thumb and can take it back while remaining open.
      const body = card(others).locator('.message-preview');
      await press(body);
      await card(others).locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true }).waitFor();
      await press(body);
      const reader = page.locator('#reader[open] #thumb-source');
      await waitForPress(reader, true);
      assert.equal(await thumbFilter(reader), 'none', 'the Reader keeps its original thumb');
      await press(reader);
      await waitForPress(reader, false);
      await waitForPress(chip, false);
      assert.equal(await chip.locator('.reaction-number').textContent(), '1');
      assert.deepEqual(writes.map(write => [write.target.message_id, write.args.thumbed]),
        [[first, true], [first, false], [others, true], [others, false]]);

      await page.keyboard.press('Escape');
      await page.locator('#reader[open]').waitFor({ state: 'hidden' });
      const foldedThumb = card(folded).locator('.folded-thumb');
      await foldedThumb.waitFor();
      assert.equal(await foldedThumb.getAttribute('data-count'), '0');
      assert.equal(await thumbFilter(foldedThumb), expectedFilter, 'a folded row with zero thumbs uses the same gray');
      if (coherentLook && engine === 'chromium') {
        await card(folded).screenshot({ path: join(output, `${width}-${theme}-folded.png`), animations: 'disabled' });
      }
      await press(foldedThumb);
      await foldedThumb.and(page.locator('[aria-busy="true"]')).waitFor();
      assert.equal(await foldedThumb.getAttribute('aria-pressed'), 'false');
      assert.equal(await foldedThumb.getAttribute('data-count'), '0');
      assert.equal(await foldedThumb.getAttribute('aria-label'), 'Saving thumbs-up…');
      assert.equal(await foldedThumb.textContent(), '👍 …');
      assert.equal(await thumbFilter(foldedThumb), expectedFilter, 'a pending first thumb stays gray until confirmed');
      if (coherentLook && engine === 'chromium') {
        await card(folded).screenshot({ path: join(output, `${width}-${theme}-folded-pending.png`), animations: 'disabled' });
      }
      releaseFolded();
      await waitForPress(foldedThumb, true);
      assert.equal(await foldedThumb.textContent(), '👍 1');
      assert.equal(await thumbFilter(foldedThumb), 'none');
      assert.equal(await card(folded).getAttribute('data-folded'), 'true');
      await press(foldedThumb);
      await waitForPress(foldedThumb, false);
      assert.equal(await thumbFilter(foldedThumb), expectedFilter, 'taking it back restores the gray');
      assert.deepEqual(errors, []);
      cases.push({ key, engine, width, theme, look, first, others, filter: expectedFilter, writes: writes.length });
    } finally {
      release();
      releaseFolded();
      await page?.unrouteAll({ behavior: 'wait' });
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'observations.json'), JSON.stringify({ cases, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
