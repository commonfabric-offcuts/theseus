// Exercise real cover acts over the live fixture, with both scroll ports free
// to move. Also exercise both natural edges without the corresponding margin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], failures = [];
let browser;

try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const topic = 'live-cover-1335';
  let serial = 0;
  async function commit(request) {
    const receipt = await control({ ...request, operation_id: 'live-cover-' + ++serial });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  }
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station register', participants: [agent] }] });
  const post = (body, root) => commit({ method: 'agent_message', topic_id: topic, sender: agent,
    body, source: 'topic', addressees: [actor], intent: 'tell',
    ...(root ? { reply_to: root, reply_without_quote: 'A reply in this register.' }
      : { divergence_reason: 'A separate register dossier.' }) });
  const { message_id: root } = await post('Check the station register.');
  const { message_id: reply } = await post('Reading the evening totals for the station.', root);
  const update = count => commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
    args: { nature: 'Tracking', waiting: [], stands: ['Station totals.', '## Register entries',
      ...Array.from({ length: count }, (_, i) => 'Entry ' + (i + 1) + '. Check the evening count against the signed register.')].join('\n\n') } });
  await update(1);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  async function openPage(mode, land) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(9500);
    page.on('pageerror', error => failures.push(error.message));
    await page.goto(origin + '/?topic=' + topic + (land ? '&message=' + root + '&land=dossier' : ''));
    await page.locator('body[data-ready=true]').waitFor();
    const stack = page.locator('#messages > .reply-stack[data-stack="' + root + '"]');
    const cover = stack.locator(':scope > .dossier-cover');
    const card = stack.locator('.message-card[data-id="' + reply + '"]:visible');
    await cover.getByText('Register entries', { exact: true }).waitFor();
    assert.equal(await stack.evaluate(node => node.hasAttribute('data-center-dossier')), mode === 'single');
    await page.addStyleTag({ content: land ? '#messages { padding-block: 100vh 140vh }' : '#messages { padding-bottom: 140vh }' });
    if (!await card.count()) await stack.locator(':scope > .stack-toggle').click();
    await card.waitFor();
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const successor = stack.locator('.message-card[data-id="' + root + '"]:visible');
    const top = () => successor.evaluate(node => node.getBoundingClientRect().top);
    return { page, stack, cover, card, settle, top };
  }
  for (const mode of ['feed', 'single']) {
    if (mode === 'single') {
      const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
      const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
        await (await fetch(origin + '/api/bootstrap', { headers })).json();
      const receipt = await (await fetch(origin + '/api/command', { method: 'POST', headers,
        body: JSON.stringify({ v: 1, instance_id, operation_id: 'enable-single', kind: 'dossier_order.set',
          target: {}, expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
          args: { enabled: true } }) })).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      await update(1);
    }
    const { page, stack, cover, card, settle, top } = await openPage(mode, true);
    const position = async (target, top) => {
      await page.mouse.move(4, 5);
      await target.evaluate((node, y) => {
        document.activeElement.blur();
        window.scrollBy({ top: node.getBoundingClientRect().top - y, behavior: 'instant' });
      }, top);
      await settle();
    };
    const original = await cover.elementHandle();
    const replyNode = await card.elementHandle();
    const measure = () => cover.evaluate((node, [old, reply]) => ({
      same: node === old && reply.isConnected, y: scrollY, top: node.getBoundingClientRect().top,
      height: node.getBoundingClientRect().height, inner: node.scrollTop,
      active: node.classList.contains('scroll-in-place'), tab: node.tabIndex,
      focused: node === document.activeElement, refresh: document.activeElement.matches('.cover-refresh-glyph'),
      reply: reply.getBoundingClientRect().top,
    }), [original, replyNode]);
    async function change(label, count, reading = 'top') {
      const before = await measure();
      const { cover_revision } = await update(count);
      await stack.locator('.dossier-cover[data-cover-quote-revision="' + cover_revision + '"]').waitFor();
      await settle();
      const after = await measure();
      const result = { mode, label, before, after };
      results.push(result);
      console.log(JSON.stringify(result));
      if (!after.same || before.tab !== after.tab || before.inner !== after.inner ||
          before.active !== after.active || before.focused !== after.focused || before.refresh !== after.refresh ||
          Math.abs(before[reading] - after[reading]) > .51 ||
          reading === 'top' && before.y !== after.y ||
          reading === 'reply' && Math.abs((after.y - before.y) - (after.height - before.height)) > .51 ||
          !before.active && Math.abs(after.height - before.height) < 200) failures.push(mode + ' ' + label);
      await page.screenshot({ path: join(output, mode + '-' + label + '.png') });
    }
    await position(cover, 170);
    await change('visible-grow', 12);
    await change('visible-shrink', 1);
    const refresh = cover.locator('.cover-refresh-glyph');
    await refresh.focus();
    assert.ok((await measure()).refresh);
    await change('focused-grow', 12);
    await change('focused-shrink', 1);
    await position(cover, -65);
    await change('crossing-grow', 12);
    await change('crossing-shrink', 1);
    await position(card, -8);
    await change('reply-grow', 12, 'reply');
    await change('reply-shrink', 1, 'reply');
    // A reply being read can be in the middle of the screen with part of
    // the cover still visible. A rested pointer selects that reply.
    await position(card, 430);
    await card.hover();
    await page.waitForTimeout(550);
    await change('pointed-grow', 12, 'reply');
    await change('pointed-shrink', 1, 'reply');
    await position(cover, 125);
    await change('tall', 45);
    await cover.evaluate(node => { node.tabIndex = 0; node.focus({ preventScroll: true }); node.scrollTop = 145; });
    await settle();
    assert.equal((await measure()).inner, 145);
    assert.ok((await measure()).active);
    await change('inside-grow', 55);
    await change('inside-shrink', 35);
    await cover.evaluate(node => { node.scrollTop = 0; });
    await position(cover, 165);
    await change('short', 1);
    if (mode === 'single') {
      // The last dossier has no following feed to absorb a shorter cover.
      await change('last-grow', 12);
      await page.locator('#messages').evaluate(list => {
        list.style.paddingBottom = '0px';
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      });
      await settle();
      const end = await measure();
      assert.ok(end.top < 900 && end.top + end.height > 0);
      await change('last-shrink', 1);
      // Giving up the extra space must not turn a small scroll into a jump
      // all the way back to the shorter document's natural end.
      await page.evaluate(() => window.scrollBy({ top: -24, behavior: 'instant' }));
      await settle();
      const step = end.y - (await measure()).y;
      await page.evaluate(() => window.scrollBy({ top: -400, behavior: 'instant' }));
      await settle();
      const padding = await page.locator('#messages').evaluate(list => list.style.paddingBottom);
      results.push({ mode, label: 'leave-end', step, padding });
      if (step !== 24 || padding !== '0px') failures.push(mode + ' leave-end');
      // Repeat at the real end and clear immediately, while the previous
      // adjustment is still in effect. The next card stays in its own slot.
      await change('repeat-grow', 12);
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
      await settle();
      await change('repeat-shrink', 1);
    }
    // Clearing all the words removes this cover. Its first message must
    // remain at its own old top, even though the sheet no longer exists.
    const before = await top();
    await page.screenshot({ path: join(output, mode + '-before-clear.png') });
    await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root, args: { stands: null } });
    await cover.waitFor({ state: 'detached' });
    await settle();
    const after = await top();
    results.push({ mode, label: 'clear', before, after });
    if (Math.abs(after - before) > .51) failures.push(mode + ' clear');
    await page.screenshot({ path: join(output, mode + '-after-clear.png') });
    await page.close();
    if (mode !== 'feed') continue;
    for (const y of [0, 40]) {
      // A fresh Feed starts at its natural top. A reaction on a reply
      // triggers another live repaint without changing the first message.
      await update(1);
      const { page, cover, card, settle, top } = await openPage(mode, false);
      await page.mouse.move(4, 5);
      await page.evaluate(y => { document.activeElement.blur(); window.scrollTo({ top: y, behavior: 'instant' }); }, y);
      await settle();
      const padding = () => page.locator('#messages').evaluate(list => list.style.paddingTop);
      assert.equal(await padding(), '');
      assert.equal(await page.evaluate(() => scrollY), y);
      const start = await top();
      await page.screenshot({ path: join(output, 'top-' + y + '-before.png') });
      await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root, args: { stands: null } });
      await cover.waitFor({ state: 'detached' });
      await settle();
      const cleared = await top();
      const thumbed = y === 0;
      await commit({ method: 'agent_thumb', sender: actor, message_id: reply, thumbed });
      await card.locator('.reaction-count[data-react=thumb]').waitFor({ state: thumbed ? 'visible' : 'hidden' });
      await settle();
      const painted = await top();
      await page.screenshot({ path: join(output, 'top-' + y + '-repaint.png') });
      await page.evaluate(() => window.scrollBy({ top: 24, behavior: 'instant' }));
      await settle();
      const scrolled = await top();
      await page.evaluate(() => window.scrollBy({ top: 300, behavior: 'instant' }));
      await settle();
      const released = await top(), remaining = await padding();
      const label = 'top-' + y;
      results.push({ mode, label, start, cleared, painted, scrolled, released, remaining });
      if ([cleared, painted, scrolled + 24, released + 324].some(at => Math.abs(at - start) > .51) || remaining)
        failures.push(mode + ' ' + label);
      await page.close();
    }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, results, failures }, null, 2) + '\n');
}
