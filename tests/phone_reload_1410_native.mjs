import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['release-toasts.mjs', 'toast-tray.mjs', 'aim.css', 'app.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  const topic = 'trail-plans';
  const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail plans', participants: [agent] }] });
  assert.equal(seed.status, 'committed');
  const wheelhouse = process.argv.includes('--wheelhouse');
  if (wheelhouse) {
    const pulse = await control({ method: 'agent_pulse', operation_id: crypto.randomUUID(), topic_id: topic,
      sender: agent, revision: 0, args: { headline: 'The footbridge has reopened for the weekend.', moves: [] } });
    assert.equal(pulse.status, 'committed');
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [look, phone] of [['black', true], ['paper', true], ['black', false], ['paper', false]]) {
    const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: 844 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(9000);
    const errors = [];
    let phase = 'opening';
    page.on('pageerror', error => {
      console.log(engine, look, phase, error.message);
      errors.push(error.message);
    });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    if (!phone && look === 'black') {
      const text = 'Which trail should we mark first?';
      const ask = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
        topic_id: topic, sender: agent, body: text, whole_topic: true, read: false, at_ms: Date.now(),
        post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'Separate trail decision.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null },
          ] } } });
      assert.equal(ask.status, 'committed');
    }
    await page.goto(origin + '/?topic=' + topic);
    const last = page.locator(!phone ? '.for-you-window' : wheelhouse ? '#messages .wh-next' : '#messages .wh-more');
    await last.waitFor();
    await verifyPencilBuild(page, build);
    const notice = page.locator('.connection-toast');
    const sheet = page.locator('#new-message-sheet');
    const settle = () => page.evaluate(async () => {
      for (let i = 0; i < 5; ++i) await new Promise(requestAnimationFrame);
    });
    const offer = () => page.evaluate(async ({ instance_id, actor }) => {
      const entry = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
      const { releaseToastsFor } = await import(new URL('release-toasts.mjs', entry).href);
      releaseToastsFor(document, instance_id, actor, () => {}).offerReload(() => { window.reloaded = true; });
    }, { instance_id, actor });
    const shot = phase => page.screenshot({ path: join(out, [engine, look, phase].join('-') + '.png'), animations: 'disabled' });
    const measure = async (name, reload, width = 390) => {
      phase = name;
      await settle();
      const writing = await sheet.boundingBox(), card = await last.boundingBox(), row = await notice.isVisible() ? await notice.boundingBox() : null;
      console.log(look, phase, width, JSON.stringify({ writing, card, row }));
      assert.equal(!!row, reload);
      if (reload) {
        assert.equal(await notice.getAttribute('data-reload'), '');
        assert.equal(await notice.locator('a').count(), 0);
        const copy = notice.locator('.connection-copy');
        assert.ok(await copy.isVisible());
        assert.equal((await copy.innerText()).trim(), width <= 760 ? 'Updated.' : 'Theseus is updated.');
        assert.ok(row.height < 70, 'compact single row');
        const controls = await notice.locator('button').evaluateAll(elements => elements.map(el => {
          const { left, right, width, height, top } = el.getBoundingClientRect();
          return { left, right, width, height, mid: top + height / 2 };
        }));
        assert.equal(controls.length, 2);
        if (width <= 760) {
          const gap = await notice.evaluate(el => parseFloat(getComputedStyle(el).columnGap));
          assert.ok(Math.abs(controls[1].left - controls[0].right - gap) < 1, 'Reload stays next to Dismiss');
        }
        const label = await copy.boundingBox();
        assert.ok(label.x >= row.x);
        let previous = label.x + label.width;
        for (const box of controls) {
          assert.ok(box.width >= 44 && box.height >= 44 && Math.abs(box.mid - row.y - row.height / 2) < 1, JSON.stringify(box));
          assert.ok(box.left >= previous && box.right <= row.x + row.width + 1, JSON.stringify(box));
          previous = box.right;
        }
        assert.ok(row.x >= 0 && row.x + row.width <= width + 1 && row.y >= 0);
        if (width <= 760) assert.ok(Math.abs(writing.y - row.y - row.height - 8) < 1, '8 px clear of the whole sheet');
      }
      if (width <= 760) {
        assert.ok(card.y + card.height <= (row ?? writing).y, 'last card clears writing and notice');
        assert.ok(card.y + card.height > 0 && (!wheelhouse || card.y >= 0), 'footer remains on screen');
      }
      if (width === 390) await shot(phase);
    };
    const bottom = async () => {
      await settle();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await settle();
    };
    if (!phone) {
      await page.locator('.for-you-window .floating-window-title').waitFor();
      await offer();
      await measure('desktop', true, 1440);
      await shot('desktop');
      await page.setViewportSize({ width: 820, height: 844 });
      await settle();
      await last.evaluate(el => {
        el.style.transform = 'translate(12px, 12px)';
        el.style.width = '344px';
      });
      await measure('beside', true, 820);
      const panel = await last.boundingBox(), toast = await notice.boundingBox();
      assert.ok(panel.x < 20 && panel.y < 20 && toast.x >= panel.x + panel.width + 8, 'the row fits beside the panel');
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    await bottom();
    await measure('rest', false);
    await offer();
    await bottom();
    await measure('updated', true);
    for (const width of [320, 375, 419, 420, 760, 1024, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await bottom();
      await measure('resize', true, width);
      if (width === 320) await shot('narrow');
    }
    await page.locator('#things-open').tap();
    await page.locator('html[data-things-open] #things #new-message').tap();
    await page.locator('#new-message-sheet[open] .connection-toast').waitFor();
    await bottom();
    await measure('open', true);
    const draft = 'The footbridge is open.\nBring the map.\nMeet by the gate.';
    await sheet.locator('#inline-writing-body').fill(draft);
    await bottom();
    await measure('taller', true);
    // Pan twice at the bottom of the feed. The shorter scroll range can
    // move the page while WebKit is placing the fixed sheet and notice.
    const pan = [[512, 0, 'resize'], [512, 34, 'scroll']];
    for (const [height, offsetTop, event] of [...pan, ...pan, [320, 0, 'resize'], [220, 0, 'resize'], [320, 0, 'resize'], [220, 0, 'resize'], [512, 0, 'resize'], [844, 0, 'resize']]) {
      await page.evaluate(({ height, offsetTop, event }) => {
        Object.defineProperties(visualViewport, {
          height: { configurable: true, value: height }, offsetTop: { configurable: true, value: offsetTop },
        });
        visualViewport.dispatchEvent(new Event(event));
      }, { height, offsetTop, event });
      const clear = await page.evaluate(async () => {
        for (let i = 0; i < 60; i++) {
          await new Promise(requestAnimationFrame);
          const box = document.querySelector('#new-message-sheet').getBoundingClientRect();
          const offer = document.querySelector('.connection-toast');
          const toast = offer.getBoundingClientRect();
          if (Math.abs(box.bottom - visualViewport.offsetTop - visualViewport.height) >= 1) continue;
          const deferred = getComputedStyle(offer).visibility === 'hidden';
          if (visualViewport.height === 220 ? deferred && box.height >= 144 :
              !deferred && Math.abs(box.top - toast.bottom - 8) < 1 && toast.top >= visualViewport.offsetTop) return true;
        }
        return false;
      });
      assert.ok(clear, 'notice follows the keyboard before any page scroll');
      await bottom();
      if (wheelhouse) {
        const top = await page.evaluate(() => Math.max(visualViewport.offsetTop,
          document.querySelector('.topic-header-bar[data-pinned]')?.getBoundingClientRect().bottom ?? 0));
        // On a short screen the very end of the feed may be past the footer.
        await last.evaluate((el, top) => window.scrollBy(0, Math.min(0, el.getBoundingClientRect().top - top - 2)), top);
        await settle();
        assert.ok((await last.boundingBox()).y >= top, 'footer clears the pinned header');
      }
      await measure('keyboard-' + height + '-' + offsetTop, height !== 220);
      assert.equal(await sheet.locator('#inline-writing-body').inputValue(), draft);
      if (height === 220) {
        assert.ok(await notice.isHidden(), 'the update waits while writing needs the space');
        assert.equal(await sheet.getByRole('button', { name: 'Reload', exact: true }).count(), 0);
        assert.ok(await sheet.evaluate(el => {
          const box = el.getBoundingClientRect();
          return ['#inline-send', '#inline-writing-body'].every(selector => {
            const control = el.querySelector(selector), r = control.getBoundingClientRect();
            return r.top >= box.top && r.bottom <= box.bottom &&
              control.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
          });
        }), 'Send and the draft are in reach together without scrolling the composer');
        // A deferred update must not push a timed Undo out of the tray.
        await page.evaluate(async () => {
          const entry = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
          const { offerMove } = await import(new URL('draft-move.mjs', entry).href);
          window.undone = false;
          offerMove({ doc: document }, ['Quote'], () => (window.undone = true));
        });
        await settle();
        const undo = sheet.locator('.draft-move-notice button');
        assert.ok(await undo.evaluate(el => {
          const r = el.getBoundingClientRect();
          return [r.top + 1, r.bottom - 1].every(y =>
            el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
        }), 'Undo is immediately reachable beside a pending update');
        await undo.tap();
        assert.ok(await page.evaluate(() => window.undone));
      } else {
        assert.ok(await notice.evaluate(el => [...el.querySelectorAll('button')].every(control => {
          const r = control.getBoundingClientRect();
          return [r.top + 1, r.bottom - 1].every(y =>
            control.contains(document.elementFromPoint(r.left + r.width / 2, y)));
        })), 'the full height of every reload action is reachable');
      }
    }
    await notice.getByRole('button', { name: 'Dismiss update notice' }).tap();
    await bottom();
    await measure('dismissed', false);
    await offer();
    await bottom();
    await measure('offered-again', true);
    await notice.getByRole('button', { name: 'Reload' }).tap();
    assert.ok(await page.evaluate(() => window.reloaded));
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
