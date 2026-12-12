import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', filter = '.', mode = 'visible'] = process.argv.slice(2);
assert.ok(output, 'provide an evidence directory');
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, errors, exit } = fixtureControl(fixture);
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const results = [];
  for (const width of [1280, 390]) for (const look of ['paper', 'bookends', 'black']) for (const scheme of ['light', 'dark']) {
    const variant = [width, look, scheme].join('-');
    if (!new RegExp(filter).test(variant)) continue;
    const phone = width === 390, topic = 'dock-flight-' + variant + '-' + mode;
    const context = await browser.newContext({ viewport: { width, height: 860 },
      colorScheme: scheme, hasTouch: phone, isMobile: phone, reducedMotion: 'no-preference' });
    try {
      await context.addInitScript(value => { localStorage.setItem('theseus-look', value); }, look);
      const page = await context.newPage(), faults = [];
      page.on('pageerror', error => faults.push(error.message));
      page.setDefaultTimeout(7500);
      const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
      assert.equal(opening.status, 'committed', JSON.stringify(opening));
      const onlyDossier = phone && mode !== 'out-of-view';
      if (onlyDossier) {
        const carrier = await control({ method: 'agent_view', actor, name: 'source',
          args: { source_ref: { kind: 'message', id: opening.result.message_id } } });
        const hidden = await control({ method: 'stack_act', sender: actor, message_id: opening.result.message_id,
          operation_id: topic + '-hide-seed', kind: 'stack.aside', args: { through: carrier.seq } });
        assert.equal(hidden.status, 'committed', JSON.stringify(hidden));
      }
      const post = async (key, body, fields) => {
        const receipt = await control({ method: 'agent_message', sender: agent, topic_id: topic,
          operation_id: topic + '-' + key, body, read: true, divergence_reason: 'A separate fixture dossier.', ...fields });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      const neighbor = onlyDossier ? null : await post('neighbor', 'The north trail is marked.', { join: true });
      const root = await post('dossier', 'Check the creek crossing.', { join: onlyDossier });
      await post('reply', 'The footbridge is clear.', { reply_to: root, reply_without_quote: 'An update on the creek.' });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const railRow = page.locator(`#things button[data-open-dossier="${root}"]`);
      const destination = phone ? page.locator('#things-open') : railRow;
      await destination.waitFor();
      await section.waitFor();
      await page.evaluate(() => {
        const animate = Element.prototype.animate;
        window.closeMotion = [];
        Element.prototype.animate = function (frames, options) {
          const animation = animate.call(this, frames, options);
          if (this.matches('.reply-stack, [data-open-dossier], #things-open')) {
            const rect = this.getBoundingClientRect();
            window.closeMotion.push({ frames, duration: options?.duration, easing: options?.easing,
              ghost: this.inert, id: this.id || this.dataset.openDossier || this.dataset.dossier,
              shelf: this.classList.contains('shelf-ghost'), position: this.style.position,
              hidden: this.getAttribute('aria-hidden'), animation, rect: rect.toJSON() });
          }
          return animation;
        };
      });
      const readMotion = () => page.evaluate(() => window.closeMotion.map(({ animation, ...entry }) =>
        ({ ...entry, name: animation.id, state: animation.playState })));
      const native = locator => phone ? locator.tap() : locator.click();
      const closeAction = async () => {
        if (phone) {
          await section.locator('.stack-who').first().tap();
          await section.locator('.stack-tools [data-tool=menu]').tap();
          await native(page.getByRole('menu', { name: 'This message', exact: true }).locator('[data-menu-key=keep-dossier]'));
        } else {
          const button = section.locator('[data-tool=keep]');
          await button.focus();
          await native(button);
        }
      };
      const isClose = request => {
        if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return false;
        const command = request.postDataJSON();
        return command.kind === 'stack.aside' && command.target.message_id === root && command.args.keep === true;
      };
      const close = async () => {
        const changed = page.waitForResponse(response => isClose(response.request()))
          .then(response => response.json(), error => ({ error }));
        await closeAction();
        const receipt = await changed;
        if (receipt.error) throw receipt.error;
        assert.equal(receipt.status, 'committed');
        await section.waitFor({ state: 'hidden' });
      };
      const ghost = page.locator('.shelf-ghost');
      if (['covered', 'left-covered', 'inert', 'restored'].includes(mode)) {
        let release;
        if (mode !== 'covered') {
          const held = new Promise(resolve => { release = resolve; });
          await page.route('**/api/command', async route => {
            if (!isClose(route.request())) return route.continue();
            await held;
            return mode === 'restored' ? route.abort('connectionreset') : route.continue();
          });
        }
        try {
          await closeAction();
          await ghost.waitFor();
          if (mode === 'covered') {
            await destination.tap();
            await page.locator('html[data-things-open]').waitFor();
          } else if (mode === 'left-covered') {
            await page.locator('#rail-open').tap();
            await page.locator('#main[inert]').waitFor({ state: 'attached' });
          } else if (mode === 'inert') {
            // Isolate coverage from the drawer's other layout events.
            await page.locator('#main').evaluate(main => { main.inert = true; });
          } else {
            release();
            await section.waitFor();
          }
          await ghost.waitFor({ state: 'hidden' });
          const motion = await readMotion();
          assert.equal(motion.find(entry => entry.shelf)?.state, 'idle', JSON.stringify(motion));
          assert.equal(motion.some(entry => entry.duration === 220), false, 'a cancelled flight does not pop');
          assert.deepEqual(faults, []);
          results.push({ variant, interruption: mode, motion });
          continue;
        } finally {
          release?.();
        }
      }
      await close();
      if (mode === 'out-of-view') {
        assert.equal(await destination.evaluate(node => node.getBoundingClientRect().bottom <= 0), true);
        assert.equal((await readMotion()).some(entry => entry.shelf || entry.id === 'things-open'), false);
        assert.deepEqual(faults, []);
        results.push({ variant, offscreen: true, motion: await readMotion() });
        continue;
      }
      const motion = await readMotion();
      const departure = motion.find(entry => entry.ghost && entry.id === root);
      assert.ok(departure?.shelf && departure.duration === 440, JSON.stringify(motion));
      assert.equal(departure.position, 'fixed');
      assert.equal(departure.hidden, 'true');
      assert.equal(departure.frames[0].borderRadius, '10px');
      assert.equal(departure.frames.at(-1).opacity, .35);
      assert.equal(departure.frames.at(-1).borderRadius, '24px');
      assert.equal(departure.easing, 'cubic-bezier(.45,0,.25,1)');
      if (variant === '1280-paper-light' || variant === '390-black-dark')
        await page.screenshot({ path: join(output, variant + '-departure.png') });
      const endpointId = phone ? 'things-open' : root;
      try {
        await page.waitForFunction(id => window.closeMotion.some(entry => entry.id === id && entry.duration === 220), endpointId);
      } catch (error) {
        const current = await destination.evaluate(node => ({ rect: node.getBoundingClientRect().toJSON(),
          visible: getComputedStyle(node).visibility, y: scrollY, innerHeight }));
        throw Error(JSON.stringify({ current, motion: await readMotion(), faults }), { cause: error });
      }
      const finished = await readMotion();
      assert.equal(finished.filter(entry => entry.ghost && entry.id === root).length, 1);
      const landing = finished.find(entry => entry.id === endpointId && entry.duration === 220);
      assert.deepEqual(landing.frames.map(frame => frame.transform), ['scale(.6)', 'scale(1.08)', 'scale(1)']);
      await page.waitForFunction(id => window.closeMotion.some(entry =>
        entry.id === id && entry.duration === 220 && entry.animation.playState === 'finished'), endpointId);
      const endpoint = await destination.boundingBox();
      const shift = departure.frames.at(-1).transform.match(/translate\(([-.\d]+)px,([-.\d]+)px\)/);
      assert.ok(shift, 'the flight has a measured endpoint');
      assert.ok(Math.abs(departure.rect.left + Number(shift[1]) - endpoint.x) <= 2, JSON.stringify({ departure, endpoint }));
      assert.ok(Math.abs(departure.rect.top + Number(shift[2]) - endpoint.y) <= 2, JSON.stringify({ departure, endpoint }));
      await ghost.waitFor({ state: 'hidden' });
      if (!phone) {
        assert.equal(await page.evaluate(() => document.activeElement?.closest('.reply-stack')?.dataset.dossier), neighbor);
      }
      await page.screenshot({ path: join(output, variant + '-landed.png') });

      await page.keyboard.press('Meta+z');
      await section.waitFor();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => { window.closeMotion.length = 0; });
      await close();
      const reduced = await readMotion();
      assert.ok(reduced.some(entry => entry.name === 'kept-row' && entry.id === endpointId), JSON.stringify(reduced));
      assert.equal(reduced.some(entry => entry.ghost), false);
      await page.screenshot({ path: join(output, variant + '-reduced.png') });
      assert.deepEqual(faults, []);
      results.push({ variant, departure, landing, reduced });
    } finally { await context.close(); }
  }
  assert.notEqual(results.length, 0);
  await writeFile(join(output, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
