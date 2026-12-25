// Run from the checkout under test with OUTPUT ENGINE [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-menu.mjs', 'topic-pins.mjs', 'aim.css', 'glyphs.mjs', 'look.css']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const report = { engine, version: browser.version(), before, cases: [] };

async function run(width, look) {
  const key = width + '-' + look, phone = width === 390;
  const log = { key, errors: [], writes: [] };
  report.cases.push(log);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
    hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'no-preference' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => log.errors.push(error.message));
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png') });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { actor, agent, origin } = await control({ method: 'ready' });
    const topic_id = 'field-notes';
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes', participants: [agent] }] });
    async function post(body, reply_to) {
      const result = await control({ method: 'agent_message', operation_id: reply_to ? 'walk-reply' : 'walk-start',
        topic_id, sender: 'person', body, read: true, source: 'topic', ...(reply_to && { reply_to }) });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result.message_id;
    }
    const root = await post('Let’s meet by the lighthouse on Saturday. The west gate is open again.');
    const reply = await post('I’ll bring the map and binoculars. The gate opens at nine.', root);
    await page.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-highlight', look === 'black' ? '4' : '3');
      // Read the effect produced by the real gesture, including reduced motion.
      const animate = Element.prototype.animate;
      window.pinDrops = [];
      Element.prototype.animate = function (...args) {
        const animation = animate.apply(this, args);
        if (this.matches('.message-bar [data-act=pin] svg')) window.pinDrops.push({
          duration: animation.effect.getTiming().duration,
          transforms: animation.effect.getKeyframes().map(frame => frame.transform),
        });
        return animation;
      };
    }, look);
    await page.goto(origin + '/?topic=' + topic_id, { timeout: 30000 });
    await page.locator('body[data-ready=true]').waitFor();
    log.served = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);

    const press = target => phone ? target.tap() : target.click();
    const pin = page.locator('.message-bar:visible [data-act=pin]');
    const pinned = page.locator('#topic-pins .topic-pin[data-kind=message]');
    const notice = words => page.locator('.kept-dossier-toast').filter({ hasText: words });
    const success = notice('Pinned to the top of the Feed.');
    const motion = () => page.evaluate(() => window.pinDrops);
    async function light(id, on) {
      const card = page.locator('#messages .message-card[data-id="' + id + '"]:visible');
      const folded = card.locator('.message-folded:visible');
      if (await folded.count()) await press(folded);
      const author = card.locator('.message-author');
      await author.scrollIntoViewIfNeeded();
      if (!phone) await author.hover();
      else if (!await card.evaluate(el => el.classList.contains('lit')) || !await pin.isVisible()) await author.tap();
      await card.and(page.locator('.lit')).waitFor();
      await page.locator('.message-bar:visible [data-act=pin][aria-pressed="' + on + '"]').waitFor();
      assert.equal(await pin.getAttribute('aria-label'), on ? 'Unpin' : 'Pin to top');
    }
    async function style() {
      return pin.evaluate(button => {
        const path = getComputedStyle(button.querySelector('path')), css = getComputedStyle(button);
        const probe = button.ownerDocument.createElement('span');
        button.append(probe);
        const color = name => { probe.style.color = 'var(--' + name + ')'; return getComputedStyle(probe).color; };
        const palette = ['highlight', 'highlight-text', 'highlight-soft'].map(color);
        probe.remove();
        return { fill: path.fill, stroke: path.stroke, background: css.backgroundColor, shadow: css.boxShadow,
          highlight: document.documentElement.dataset.highlight, palette };
      });
    }
    async function write(id, on, action) {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'topic_pin.set'),
        action(),
      ]);
      const request = response.request().postDataJSON(), result = await response.json();
      assert.equal(result.status, 'committed');
      assert.equal(result.result.changed, true);
      assert.equal(request.target.message_id, id);
      assert.deepEqual(request.args, { kind: 'message', pinned: on });
      await pinned.waitFor({ state: on ? 'visible' : 'detached' });
      const summary = await control({ method: 'agent_view', actor, name: 'topic_pins', args: { topic_id } });
      assert.deepEqual(summary.pins.map(pin => [pin.id, pin.kind]), on ? [[id, 'message']] : []);
      log.writes.push([id, on]);
    }
    await light(reply, false);
    log.initial = await style();
    assert.equal(log.initial.fill, 'none');
    await shot('initial');
    for (const [id, reduced] of [[reply, false], [reply, true], [root, false]]) {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await light(id, false);
      const count = (await motion()).length;
      if (id === root) {
        await press(pin);
        await page.locator('[data-menu-key=pin-message]').waitFor();
        assert.equal((await motion()).length, count, 'opening the picker must not dip');
      }
      await write(id, true, () => press(id === root ? page.locator('[data-menu-key=pin-message]') : pin));
      if (!before) {
        await success.waitFor();
        // A different card can still have its own Undo in the tray.
        if (id === reply) assert.equal(await notice('Unpinned.').count(), 0);
      }
      await light(id, true);
      log.pressed = await style();
      assert.equal(log.pressed.highlight, look === 'black' ? 'blue' : 'green');
      if (before) {
        assert.equal(log.pressed.fill, 'none');
        assert.equal(await success.count(), 0);
      } else {
        const { fill, stroke, background, shadow, palette } = log.pressed;
        assert.deepEqual([fill, stroke, background], palette);
        assert.equal(shadow, 'none');
        assert.notEqual(fill, log.initial.fill);
      }
      log.effects = await motion();
      assert.equal(log.effects.length, count + (reduced || before ? 0 : 1));
      if (!before && !reduced) {
        const effect = log.effects.at(-1);
        assert.equal(effect.duration, 200);
        assert.match(effect.transforms[1], /3px/);
      }
      await pin.locator('svg').evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)).then(() => null));
      await shot(id === root ? 'opening' : reduced ? 'reduced' : 'pinned');
      if (before) {
        if (id === root) await press(pin);
        await write(id, false, () => press(id === root ? page.locator('[data-menu-key=pin-message]') : pin));
      } else {
        await write(id, false, () => press(success.getByRole('button', { name: 'Undo', exact: true })));
        await success.waitFor({ state: 'detached' });
      }
      await notice('Unpinned.').first().waitFor();
      await light(id, false);
      assert.equal((await style()).fill, 'none');
      assert.equal((await motion()).length, log.effects.length, 'no animation on removal or repaint');
      if (id === reply && !reduced) await shot('removed');
    }
    assert.deepEqual(log.errors, []);
    console.log(engine, key, log.pressed.highlight, log.writes.length, 'writes', log.effects.length, 'dips');
  } catch (error) {
    log.failure = error.stack;
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) await run(width, look);
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
