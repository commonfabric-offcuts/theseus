// Run the same live arrivals against a control checkout by launching this file from that checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, only] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css']);
const rows = [];
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (only && only !== label) continue;
    const row = { label, version: browser.version(), errors: [], states: [], requests: [] };
    rows.push(row);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const phone = width === 390;
    let page;
    try {
      const { origin, token, instance_id, agent } = await control({ method: 'ready' });
      const api = new Api(token, (path, init) => fetch(new URL(path, origin),
        { ...init, headers: { ...init.headers, Origin: origin } }));
      const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
      const topic_id = 't1';
      const post = async (body, options = {}) => {
        const result = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
          sender: 'person', topic_id, body, ...options });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      };
      const pin = async (message_id, kind = 'message') => {
        const result = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
          kind: 'topic_pin.set', target: { topic_id, message_id }, args: { kind, pinned: true },
          expected: { authority: { authority_id, authority_epoch } } });
        assert.equal(result.status, 'committed', JSON.stringify(result));
      };
      const long = last => 'Waterfront trail\n\n' + 'Shore birds gather by the café near the 桟橋. '.repeat(85) + '\n\n' + last;
      const original = long('Finish by the red gate.');
      const changed = 'Continue to the blue gate.';
      const message = await post(original, { sender: agent, whole_topic: true, join: true,
        post_args: { divergence_reason: 'Separate trail in this fixture.' } });
      const root = await post('Plan the crossings', { whole_topic: true });
      const reply = await post(long('The last ferry leaves at nine.'), { reply_to: root });
      const short = await post('Bring water.', { whole_topic: true });
      // Keep these cards out of the feed so it cannot fetch their bodies for us.
      const other = await post('Another destination', { whole_topic: true, read: true });
      const preference = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
        kind: 'dossier_order.set', target: {}, args: { enabled: true },
        expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
      assert.equal(preference.status, 'committed');
      await pin(message);
      await pin(root, 'dossier');
      await pin(short);
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
        hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => row.errors.push(error.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/view')) return;
        const { name, args } = request.postDataJSON();
        if (name === 'source') row.requests.push((args.source_ref ?? args).id);
      });
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=' + topic_id + '&message=' + other + '&land=dossier');
      await page.locator('#messages [data-center-dossier][data-dossier="' + other + '"]').waitFor();
      const strip = page.locator('#topic-pins');
      const single = strip.locator('.topic-pin[data-kind=message]').filter({ hasText: 'Waterfront trail' });
      const dossier = strip.locator('.topic-pin[data-kind=dossier]');
      const note = strip.locator('.topic-pin[data-kind=message]').filter({ hasText: 'Bring water' });
      await single.locator('.topic-pin-open').waitFor();
      row.assets = await verifyPencilBuild(page, build);
      const press = async target => {
        await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        if (!phone) return target.click();
        // Wait through the initial phone landing before sending one native tap.
        let position, since;
        const deadline = Date.now() + 10000;
        while (true) {
          const point = await target.evaluate(el => {
            const box = el.getBoundingClientRect();
            const center = [box.left + box.width / 2, box.top + box.height / 2];
            if (el.contains(document.elementFromPoint(...center))) return center.join();
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
            return null;
          });
          if (position !== point) { position = point; since = Date.now(); }
          if (point && Date.now() - since >= 350) break;
          assert.ok(Date.now() < deadline, 'tap target did not settle');
          await page.waitForTimeout(50);
        }
        await target.tap();
      };
      const open = row => press(row.locator('.topic-pin-open'));
      const fold = row => press(row.locator('.topic-pin-fold'));
      const inspect = async (pin, id, ending, name) => {
        row.phase = name;
        const card = pin.locator('[data-pin-message="' + id + '"]');
        const words = card.locator(':scope > .message-preview').filter({ hasText: ending });
        await words.waitFor();
        assert.equal(await card.locator('.message-preview-cue').count(), 0);
        const measure = await words.evaluate((el, ending) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let last;
          while (walker.nextNode()) if (walker.currentNode.data.includes(ending)) last = walker.currentNode;
          if (!last) throw Error('Missing final line');
          const range = document.createRange();
          range.selectNodeContents(last);
          const edge = range.getBoundingClientRect();
          const card = el.parentElement;
          const clipped = [];
          for (let node = last.parentElement; node && node !== card.parentElement; node = node.parentElement) {
            const box = node.getBoundingClientRect();
            if (getComputedStyle(node).overflowY !== 'visible' && node.scrollHeight > node.clientHeight + 1 ||
                node === card && edge.bottom > box.bottom + 1) clipped.push(node.className);
          }
          window.scrollBy({ top: edge.bottom - innerHeight * .6, behavior: 'instant' });
          return { crossings: el.textContent.split('café near the 桟橋').length - 1, height: edge.height,
            clipped, width: document.documentElement.scrollWidth };
        }, ending);
        row.states.push({ name, ...measure });
        assert.ok(measure.height > 0 && measure.width <= width + 1, JSON.stringify(measure));
        assert.deepEqual(measure.clipped, []);
        assert.equal(measure.crossings, id === short ? 0 : 85);
        await page.screenshot({ path: out + '/' + label + '-' + name + '.png' });
      };
      for (let pass = 1; pass <= 2; pass++) {
        await open(note);
        await inspect(note, short, 'Bring water.', 'short-' + pass);
        await fold(note);
        assert.equal(row.requests.includes(short), false, 'short message needs no source read');
        const before = row.requests.length;
        await open(single);
        await inspect(single, message, pass === 1 ? 'Finish by the red gate.' : changed, 'message-' + pass);
        assert.ok(row.requests.slice(before).includes(message));
        if (pass === 1) {
          const edit = await control({ method: 'agent_edit', sender: agent, message_id: message,
            operation_id: crypto.randomUUID(), body: original + '\n\n' + changed, revision: 1 });
          assert.equal(edit.status, 'committed', JSON.stringify(edit.error));
          await inspect(single, message, changed, 'edited');
        }
        await fold(single);
        const prior = row.requests.length;
        await open(dossier);
        await inspect(dossier, reply, 'The last ferry leaves at nine.', 'dossier-' + pass);
        assert.ok(row.requests.slice(prior).includes(reply));
        await fold(dossier);
      }
      assert.equal(row.requests.includes(short), false);
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (error) {
      row.failure = error.stack;
      console.error(label, error.message);
      await page?.screenshot({ path: out + '/' + label + '-failure.png' }).catch(() => {});
      process.exitCode = 1;
    } finally {
      await page?.close();
      fixture.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null });
      assert.equal(errors(), '');
      await writeFile(out + '/results.json', JSON.stringify(rows, null, 2));
    }
  }
  assert.ok(rows.length);
} finally {
  await browser.close();
}
