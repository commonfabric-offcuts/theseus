import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
assert.ok(out);
const hidden = flags.includes('--hidden');
const quick = flags.includes('--quick');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
await mkdir(out, { recursive: true });
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cells = quick ? [[1440, 'black', 'dark'], [390, 'paper', 'light']] :
    [390, 1024, 1440].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['light', 'dark'].map(theme => [width, look, theme])));
  for (const [width, look, colorScheme] of cells) {
    const key = `one-${width}-${look}-${colorScheme}`;
    const topic = key + '-main', otherTopic = key + '-other';
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 890 }, colorScheme,
      reducedMotion: width === 1024 ? 'no-preference' : 'reduce', hasTouch: phone, isMobile: phone });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let id = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: `${key}-${++id}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, options = {}) => commit({
      method: 'agent_message', topic_id: topic, sender: agent, source: 'topic', read: true,
      divergence_reason: 'Independent native test dossier.', body, ...options,
    });
    await control({ method: 'navigation_topics',
      topics: [{ id: topic, title: 'Field work' }, { id: otherTopic, title: 'Other field work' }] });
    const nextAtDepth = await post('Baseline ticket', { join: true });
    let ask;
    if (!hidden) {
      ask = await post('Which trail opens first?', {
        join: true, whole_topic: true,
        post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'One waiting fixture dossier.',
          ask_wait: { root_id: null, cover_revision: 0,
            questions: [{ actor_id: actor, text: 'Which trail opens first?', options: ['North trail', 'South trail'],
              default: 'North trail', reason: null }] } },
      });
    }
    let late, folded;
    if (ask) {
      folded = await post('Folded note on the trail case', { reply_to: ask.message_id,
        addressees: [actor], reply_without_quote: 'Another observation in the same test dossier.' });
      await commit({ method: 'stack_act', kind: 'message.fold', sender: actor,
        message_id: folded.message_id, args: { folded: true } });
    }
    for (let n = 0; n < (hidden ? 2 : 59); ++n) await post(`Quiet dossier ${n + 1}`);
    if (ask) await control({ method: 'mark', operation_id: `${key}-new-on-old`,
      message_ids: [nextAtDepth.message_id, folded.message_id], marked: true });
    const section = root => page.locator(`#messages .reply-stack[data-dossier="${root}"]:visible`);
    const center = page.locator('#messages .reply-stack:visible');
    const put = () => page.getByRole('button', { name: 'Put this dossier away' });
    const dockRow = root => page.locator(`button[data-open-dossier="${root}"]:visible`);
    const off = page.getByRole('button', { name: 'Every dossier in the feed' });
    const on = page.getByRole('button', { name: 'One dossier at a time' });
    const press = locator => phone ? locator.tap() : locator.click();
    const swipeBand = page.locator('.one-dossier-swipe-band');
    const cdp = phone && engine === 'chromium' ? await context.newCDPSession(page) : null;
    async function swipeRight(surface, { archive = false } = {}) {
      if (phone) {
        await surface.scrollIntoViewIfNeeded();
        const box = await surface.boundingBox();
        const x = Math.round(box.x + 10), y = Math.round(box.y + box.height / 2);
        const send = async (type, dx) => {
          const point = { x: x + dx, y };
          if (cdp) {
            await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [point] });
          } else {
            // WebKit exposes taps through Playwright. Dispatch touch events for its drag.
            await surface.evaluate((target, { type, x, y }) => {
              const touch = { identifier: 1, target, clientX: x, clientY: y };
              const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
              Object.defineProperties(event, { touches: { value: type === 'touchEnd' ? [] : [touch] },
                changedTouches: { value: [touch] } });
              target.dispatchEvent(event);
            }, { type, ...point });
          }
        };
        await send('touchStart', 0);
        await send('touchMove', 40);
        assert.match(await swipeBand.textContent(), /Dock/);
        await send('touchMove', 91);
        await send('touchEnd', 91);
        return;
      }
      await surface.hover();
      await page.mouse.wheel(-45, 0);
      assert.match(await swipeBand.textContent(), /Dock/);
      if (archive) {
        await page.keyboard.down('Meta');
        assert.match(await swipeBand.textContent(), /Archive/);
        await page.keyboard.up('Meta');
        assert.match(await swipeBand.textContent(), /Dock/);
        await page.keyboard.down('Meta');
      }
      await page.mouse.wheel(-46, 0);
    }
    const exposeDock = async control => {
      if (await control.isVisible()) return;
      const button = page.locator('#things-open');
      if (await button.isVisible()) await press(button);
      await control.waitFor();
    };
    const open = async target => {
      await page.goto(`${origin}/?topic=${target}`);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const moveInPage = async (target, back = false) => {
      const marker = await page.evaluate(() => (window.dossierFixtureMarker ??= Math.random()));
      if (back) await page.evaluate(() => history.back());
      else await page.locator(`#rail a[href$="topic=${target}"]`).first().evaluate(node => node.click());
      await page.waitForURL(url => url.searchParams.get('topic') === target);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.evaluate(() => window.dossierFixtureMarker), marker, 'the topic changes within the page');
    };
    await open(topic);
    if (hidden) {
      assert.equal(await on.count(), 0, 'one Web slice must leave the switch hidden');
      assert.ok(await center.count() > 1, 'the ordinary feed still shows several dossiers');
      assert.equal(await page.locator('#inline-kind-dossier-reply').isVisible(), false);
      assert.deepEqual(errors, []);
      results.push({ key, hidden: true });
      await context.close();
      continue;
    }
    await exposeDock(on);
    await press(on);
    if (phone && await on.isVisible()) await page.keyboard.press('Escape');
    await section(ask.message_id).waitFor();
    assert.equal(await center.count(), 1);
    const reply = page.locator('#inline-center-dossier-reply textarea:visible');
    await reply.waitFor();
    assert.equal(await page.locator('#inline-kind-dossier-reply').getAttribute('aria-selected'), 'true');
    assert.match(await reply.getAttribute('placeholder'), /Which trail opens first/);
    await reply.fill('A draft that stays with the first dossier.');
    const receipt = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'stack.clear_new').then(response => response.json());
    const started = performance.now();
    await press(put());
    const cleared = await receipt;
    assert.equal(cleared.status, 'committed', JSON.stringify(cleared));
    await section(nextAtDepth.message_id).waitFor();
    const nextMs = performance.now() - started;
    assert.equal(cleared.result.message_id, ask.message_id);
    assert.ok(cleared.result.cleared_new.through > 0);
    const anchor = await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: topic, message_ids: [folded.message_id, ask.message_id] } });
    assert.ok(anchor.items.some(row => row.id === folded.message_id && row.unread === false));
    if (!await dockRow(ask.message_id).count()) {
      const dockButton = page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first();
      if (await dockButton.isVisible()) await press(dockButton);
      else await exposeDock(off);
    }
    await dockRow(ask.message_id).locator('.open-dossier-reply-draft').first().waitFor();
    assert.match(await dockRow(ask.message_id).first().getAttribute('aria-label'), /unsent reply/);
    if (await page.locator('#open-dossiers-popup').isVisible()) await page.keyboard.press('Escape');
    const caught = page.locator('.one-dossier-caught-up');
    await swipeRight(section(nextAtDepth.message_id).locator('.message-preview').first());
    await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    assert.equal(await page.locator('#inline-kind-dossier-reply').isVisible(), false);
    await page.keyboard.press('Meta+z');
    await section(nextAtDepth.message_id).waitFor();
    await press(put());
    await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    if (!phone) {
      await moveInPage(otherTopic);
      await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
      await moveInPage(topic, true);
      await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    }
    await page.reload();
    await page.locator('body[data-ready=true]').waitFor();
    await section(ask.message_id).waitFor();
    await press(put());
    await caught.getByRole('heading', { name: 'Nothing else is new' }).waitFor();
    await page.route('**/api/command', async route => {
      const envelope = route.request().postDataJSON();
      if (!late && envelope?.kind === 'stack.clear_new' && envelope.target.message_id === ask.message_id) {
        late = await post('Later than the loaded boundary', { reply_to: ask.message_id, read: false,
          addressees: [actor], reply_without_quote: 'A reply after the observed browser boundary.' });
      }
      await route.continue();
    });
    const seen = await post('Something newly arrived', { read: false, addressees: [actor] });
    await caught.getByRole('button', { name: 'Something newly arrived' }).waitFor();
    assert.equal(await section(seen.message_id).count(), 0, 'arrival stays a choice on the caught-up page');
    await press(caught.getByRole('button', { name: /Which trail opens first/ }));
    await section(ask.message_id).waitFor();
    assert.equal(await reply.inputValue(), 'A draft that stays with the first dossier.');
    await page.screenshot({ path: join(out, `${key}-reply.png`), animations: 'disabled' });
    const lateClear = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'stack.clear_new').then(response => response.json());
    await press(put());
    const lateCleared = await lateClear;
    assert.equal(lateCleared.status, 'committed', JSON.stringify(lateCleared));
    assert.ok(late);
    const arrival = await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: topic, message_ids: [late.message_id] } });
    assert.ok(arrival.items[0].seq > lateCleared.result.cleared_new.through, 'the clear stops before the late arrival');
    assert.equal(arrival.items[0].unread, true, 'the later reply in the same dossier remains new');
    if (!phone) {
      const waiting = dockRow(ask.message_id).first();
      if (!await waiting.count()) await exposeDock(off);
      await press(waiting);
      await section(ask.message_id).waitFor();
      const retired = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'stack.aside').then(response => response.json());
      retired.catch(() => {});
      try {
        await swipeRight(section(ask.message_id).locator('.dossier-cover'), { archive: true });
        const archived = await retired;
        assert.equal(archived.status, 'committed', JSON.stringify(archived));
        assert.equal(archived.result.message_id, ask.message_id);
        const notice = page.locator('.kept-dossier-toast').filter({ hasText: 'Archived' });
        await notice.getByRole('button', { name: 'Undo' }).waitFor();
      } finally { await page.keyboard.up('Meta'); }
    }
    await exposeDock(off);
    await press(off);
    if (phone && await off.isVisible()) await page.keyboard.press('Escape');
    await page.waitForFunction(() => [...document.querySelectorAll('#messages .reply-stack')].filter(row => row.getClientRects().length).length > 1);
    assert.equal(await page.locator('#inline-kind-dossier-reply').isVisible(), false);
    assert.deepEqual(errors, []);
    results.push({ key, nextMs, cleared: cleared.result.cleared_new });
    await context.close();
  }
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, browser: browser.version(), results }, null, 2));
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
