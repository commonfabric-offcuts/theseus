// Run in the checkout under test with OUTPUT, chromium|webkit and optionally "control".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode, filter = ''] = process.argv.slice(2);
const boundary = mode === 'boundary', base = mode === 'control', chain = boundary || mode === 'chain';
const queued = chain || mode === 'queued' || mode === 'held';
await mkdir(out, { recursive: true });
const build = pencilBuild(['one-dossier-swipe.mjs', 'one-dossier-workflow.mjs', 'stack-feed.mjs']);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, actor, agent, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: randomUUID(), target: {},
    kind: 'dossier_order.set', args: { enabled: true }, expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  async function run(width, look, action, scenario) {
    const topic = [action, width, look, scenario].join('-').toLowerCase();
    if (!topic.includes(filter)) return;
    const phone = width === 390, reduced = scenario === 'reduce', refused = scenario === 'refuse';
    const kind = { Dock: 'stack.clear_new', Archive: 'stack.aside', Trash: 'stack.trash' }[action];
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 940 }, hasTouch: phone,
      isMobile: phone, reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const gate = Promise.withResolvers(), faults = [], writes = [];
    const result = { topic, faults, writes };
    results.push(result);
    const shot = state => page.screenshot({ path: join(out, topic + '-' + state + '.png') });
    page.setDefaultTimeout(7500);
    page.on('pageerror', e => faults.push(e.message));
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    try {
      const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail reports' }] });
      assert.equal(seed.status, 'committed');
      const roots = [];
      let starred;
      const reports = ['West trail', 'North gate', 'River crossing'];
      if (chain) reports.unshift('Lake bridge');
      if (boundary) reports.unshift('Viewpoint');
      for (const body of reports) {
        const post = await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(),
          sender: agent, join: true, whole_topic: true, body, read: true, post_args: {
            divergence_reason: 'Separate trail report.', intent: 'ask', addressees: [actor],
            ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: body + ' ready to open?',
              options: ['Open · Mark done', 'Keep closed'], default: 'Keep closed', reason: null, closes: 0 }] },
          } });
        assert.equal(post.status, 'committed', JSON.stringify(post.error));
        roots.push(post.result.message_id);
        if (scenario === 'starred' && body === 'River crossing') {
          starred = post.result.message_id;
          const star = await api.command({ v: 1, instance_id, operation_id: randomUUID(),
            kind: 'message.star', target: { message_id: starred }, args: { starred: true },
            expected: { star_revision: 0, authority: { authority_id, authority_epoch } } });
          assert.equal(star.status, 'committed');
        }
      }
      await page.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (boundary && command.kind === 'stack.aside')
          result.archive = { args: command.args, root: command.target.message_id, revision: command.expected.aside_revision };
        if (chain && [kind, 'stack.clear_new', 'stack.aside'].includes(command.kind))
          (result.commands ??= []).push([command.kind, command.target.message_id]);
        if (queued && !result.docked && command.kind === 'stack.clear_new') {
          result.docked = command.target.message_id;
          await gate.promise;
          if (scenario === 'cancel') {
            // Core rejects a message boundary from a different dossier.
            command.args.through_message_id = roots.find(id => id !== result.docked);
            return route.continue({ postData: JSON.stringify(command) });
          }
        }
        if (command.kind !== kind) return route.continue();
        writes.push(command.target.message_id);
        if (writes.length === 1) {
          await gate.promise;
          if (refused) {
            const field = action === 'Trash' ? 'trash_revision' : 'aside_revision';
            assert.ok(Number.isInteger(command.expected[field]));
            command.expected[field]++;
            return route.continue({ postData: JSON.stringify(command) });
          }
        }
        return route.continue();
      });
      const response = () => page.waitForResponse(r => r.url().endsWith('/api/command') &&
        r.request().postDataJSON()?.kind === kind).then(r => r.json());
      await page.goto(origin + '/?topic=' + topic);
      await verifyPencilBuild(page, build);
      const center = page.locator('#messages > [data-center-dossier]');
      const prepared = page.locator('#messages > [data-prepared-dossier]');
      await center.waitFor();
      await prepared.waitFor({ state: 'attached' });
      let root = await center.getAttribute('data-dossier'), next = await prepared.getAttribute('data-dossier');
      const visible = id => page.locator('#messages > [data-center-dossier][data-dossier="' + id + '"]').waitFor();
      assert.ok(next && root && next !== root);
      if (starred) assert.equal(root, starred);
      if (queued) {
        const first = await center.locator('.stack-head').first().boundingBox();
        await page.mouse.move(first.x + 124, first.y + 10);
        await page.mouse.wheel(-96, 0);
        await visible(next);
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        assert.equal(result.docked, root);
        [root, next] = [next, chain ? roots.at(-3) : roots.find(id => id !== root && id !== next)];
      }
      const bar = center.locator('.stack-head').first();
      await bar.scrollIntoViewIfNeeded();
      const box = await bar.boundingBox();
      // Keep both desktop wheel events inside the tab after the 64 px pull.
      const x = Math.round(box.x + (phone ? 55 : 124)), y = Math.round(box.y + 10);
      const metaKey = action !== 'Dock', shiftKey = action === 'Trash';
      if (!phone) await page.mouse.move(x, y);
      await page.evaluate(() => {
        const source = document.querySelector('#messages > [data-center-dossier]');
        const origin = source.getBoundingClientRect().left;
        const trace = window.trace = { origin, flights: [], fades: [], samples: [] };
        trace.wheel = [];
        document.addEventListener('wheel', e => trace.wheel.push([e.deltaX, e.deltaY, e.metaKey, e.shiftKey, e.timeStamp, e.target.tagName]), true);
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (keys, options) {
          if (this.matches('.shelf-ghost') && options.duration === 440)
            trace.flights.push({ x: this.getBoundingClientRect().left, keys });
          if (this.matches('[data-center-dossier]') && options.duration === 220)
            trace.fades.push({ root: this.dataset.dossier, keys });
          return animate.call(this, keys, options);
        };
        const measure = () => {
          const ghost = document.querySelector('.shelf-ghost');
          const current = document.querySelector('#messages > [data-center-dossier]');
          if (source.dataset.oneDossierSwipe != null) trace.shifted = source.getBoundingClientRect().left;
          else if (trace.shifted != null && !trace.released) {
            trace.released = true;
            trace.first = ghost?.getBoundingClientRect().left ?? null;
            trace.center = current?.dataset.dossier;
          }
        };
        new MutationObserver(measure).observe(source, { attributes: true, attributeFilter: ['data-one-dossier-swipe', 'style'] });
        const sample = () => {
          const ghost = document.querySelector('.shelf-ghost');
          if (ghost) trace.samples.push([ghost.getBoundingClientRect().left, +getComputedStyle(ghost).opacity]);
          if (!trace.released || ghost) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      const observed = key => page.evaluate(key => new Promise((resolve, reject) => {
        const until = performance.now() + 3000;
        const check = () => {
          if (window.trace[key] != null) resolve();
          else if (performance.now() > until) reject(new Error('Missing swipe state ' + key));
          else requestAnimationFrame(check);
        };
        check();
      }), key);
      if (scenario === 'save' || starred) await shot('rest');
      const receipt = response();
      receipt.catch(() => {});
      if (phone) {
        // WebKit exposes no native drag driver. Preserve the initial hit target through touchend.
        const cdp = engine === 'chromium' && await page.context().newCDPSession(page);
        const start = !cdp && await page.evaluateHandle(({ x, y }) => document.elementFromPoint(x, y), { x, y });
        for (const [type, dx] of [['touchStart', 0], ['touchMove', 50], ['touchMove', 94], ['touchEnd', 94]]) {
          if (cdp) await cdp.send('Input.dispatchTouchEvent', { type,
            touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }], modifiers: (metaKey ? 4 : 0) | (shiftKey ? 8 : 0) });
          else await start.evaluate((target, { type, x, y, metaKey, shiftKey }) => {
            const touch = { target, identifier: 1, clientX: x, clientY: y };
            const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
            target.dispatchEvent(Object.assign(event, { touches: type === 'touchEnd' ? [] : [touch],
              changedTouches: [touch], metaKey, shiftKey }));
          }, { type, x: x + dx, y, metaKey, shiftKey });
        }
        if (start) await start.dispose();
      } else {
        if (metaKey) await page.keyboard.down('Meta');
        if (shiftKey) await page.keyboard.down('Shift');
        await page.mouse.wheel(-64, 0);
        await observed('shifted');
        await page.mouse.wheel(-32, 0);
        if (shiftKey) await page.keyboard.up('Shift');
        if (metaKey) await page.keyboard.up('Meta');
      }
      await observed('released');
      if (queued) {
        // Keep the preceding Dock clear gated through a paint of the next release.
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        result.beforeClear = await page.evaluate(() => ({
          first: window.trace.first,
          center: document.querySelector('#messages > [data-center-dossier]')?.dataset.dossier,
          flights: window.trace.flights.length,
        }));
        assert.deepEqual(writes, []);
      }
      if (scenario === 'save' || starred) {
        await page.waitForTimeout(120);
        await shot('moving');
      }
      await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
      const trace = await page.evaluate(() => window.trace);
      Object.assign(result, { root, next, trace });
      console.log(topic, trace.origin, trace.shifted, trace.first, trace.flights.length, trace.fades.length, trace.center === next);
      assert.ok(trace.shifted > trace.origin + 30);
      if (reduced) {
        assert.deepEqual(trace.flights, []);
        assert.deepEqual(trace.fades, []);
      } else if (mode === 'held') {
        assert.equal(trace.first, null);
        assert.equal(trace.center, root);
        assert.equal(trace.flights.length, 0);
      } else if (!base || action === 'Dock') {
        assert.equal(trace.flights.length, 1);
        assert.ok(Math.abs(trace.first - trace.shifted) <= 1);
        assert.ok(Math.abs(trace.flights[0].x - trace.shifted) <= 1);
        assert.equal(trace.center, next);
        if (queued) assert.equal(result.beforeClear.center, next);
        assert.equal(trace.fades.length, 1);
        assert.equal(trace.fades[0].root, next);
        assert.deepEqual(trace.fades[0].keys, [{ opacity: .55 }, { opacity: 1 }]);
        assert.ok(trace.samples.length > 2 && trace.samples.some(([, opacity]) => opacity < .9));
      } else if (action === 'Trash') assert.equal(trace.flights.length, 0);
      if (chain) {
        await visible(next);
        // Wait for the new name bar to settle and receive pointer events.
        await bar.hover({ position: { x: 124, y: 10 } });
        if (boundary) await page.keyboard.down('Meta');
        await page.mouse.wheel(-96, 0);
        if (boundary) await page.keyboard.up('Meta');
        await visible(roots.at(-4));
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        assert.deepEqual(result.commands, [['stack.clear_new', result.docked]]);
        result.beforeSave = await page.evaluate(() => window.trace.flights.length);
        assert.equal(result.beforeSave, 2);
        if (boundary) {
          // A has not written yet. Change C after its flight, with D centered.
          const joined = scenario === 'join';
          const see = async ids => (await control({ method: 'agent_view', actor, name: 'topic_messages',
            args: { topic_id: topic, message_ids: ids } })).items;
          const [before] = await see([next]);
          result.before = before.stack_position;
          const change = joined ? await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind: 'stack.join',
            target: { message_id: next }, args: { into: roots[0] },
            expected: { join_revision: before.stack_position.join_revision, authority: { authority_id, authority_epoch } } }) :
            await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(), sender: agent,
              whole_topic: true, body: 'The rocks are slippery.', post_args: { reply_to: next, addressees: [actor],
                intent: 'tell', reply_without_quote: 'A change in the trail conditions.' } });
          assert.equal(change.status, 'committed', JSON.stringify(change.error));
          const changed = joined ? next : change.result.message_id;
          const [pending] = await see([changed]);
          assert.equal(pending.stack_position.root_id, joined ? roots[0] : next);
          if (!joined) assert.equal(pending.unread, true);
          result.changed = { id: changed, seq: pending.seq, root: pending.stack_position.root_id };
          const archived = page.waitForResponse(r => r.url().endsWith('/api/command') &&
            r.request().postDataJSON()?.kind === 'stack.aside').then(r => r.json());
          archived.catch(() => {});
          gate.resolve();
          assert.equal((await receipt).status, 'committed');
          if (joined) {
            const notice = page.locator('.kept-dossier-toast [role=status]').filter({ hasText: 'Later actions were cancelled.' });
            await notice.waitFor();
            result.notice = await notice.innerText();
            const expected = [['stack.clear_new', result.docked], [kind, root]];
            // If the join reached Core first, only the original root may
            // be attempted and its refusal must produce the same notice.
            if (result.archive) {
              expected.push(['stack.aside', next]);
              const answer = await archived;
              assert.equal(answer.status, 'rejected');
              result.rejection = answer.error.code;
              assert.equal(result.rejection, 'STACK_CHANGED');
            }
            assert.deepEqual(result.commands, expected);
          } else {
            const saved = await archived;
            assert.equal(saved.status, 'committed', JSON.stringify(saved.error));
            assert.deepEqual(result.commands, [['stack.clear_new', result.docked], [kind, root], ['stack.aside', next]]);
            assert.equal(result.archive.revision, result.before.aside_revision);
            assert.ok(result.archive.args.through < pending.seq);
            assert.equal(result.archive.args.clear_new, true);
          }
          const [after] = await see([changed]);
          result.after = { root: after.stack_position.root_id, below: after.stack_position.below, unread: after.unread };
          assert.equal(after.stack_position.below, false);
          if (!joined) assert.equal(after.unread, true);
          await visible(roots.at(-4));
          assert.deepEqual(faults, []);
          await shot('result');
          return;
        }
        const cancel = scenario === 'cancel';
        const last = page.waitForResponse(r => r.url().endsWith('/api/command') &&
          r.request().postDataJSON()?.kind === 'stack.clear_new' &&
          r.request().postDataJSON().target.message_id === (cancel ? result.docked : next));
        gate.resolve();
        const answer = await (await last).json();
        assert.equal(answer.status, cancel ? 'rejected' : 'committed');
        if (cancel) {
          assert.equal(answer.error.code, 'STACK_CHANGED');
          await visible(result.docked);
          const notice = page.locator('.kept-dossier-toast [role=status]').filter({ hasText: 'Later actions were cancelled.' });
          await notice.waitFor();
          result.notice = await notice.innerText();
          assert.ok(await notice.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight));
          assert.deepEqual(result.commands, [['stack.clear_new', result.docked]]);
        } else {
          assert.equal((await receipt).status, 'committed');
          await visible(roots[0]);
          assert.deepEqual(result.commands, [['stack.clear_new', result.docked], [kind, root], ['stack.clear_new', next]]);
        }
        result.afterClear = await page.evaluate(() => window.trace.flights.length);
        result.center = await center.getAttribute('data-dossier');
        assert.equal(result.afterClear, 2);
        assert.deepEqual(faults, []);
        await shot('result');
        return;
      }
      gate.resolve();
      const answer = await receipt;
      assert.equal(answer.status, refused ? 'rejected' : 'committed', JSON.stringify(answer.error));
      if (queued) {
        await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
        result.afterClear = await page.evaluate(() => window.trace.flights.length);
        assert.equal(result.afterClear, 1);
      }
      if (!refused) {
        await visible(next);
        if (scenario === 'save' || starred) await shot('next');
        if (action === 'Dock') await page.keyboard.press('Meta+z');
        else {
          const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo' });
          const [back] = await Promise.all([response(), phone ? undo.tap() : undo.click()]);
          assert.equal(back.status, 'committed');
          assert.equal(back.result.message_id, root);
          if (action === 'Trash') assert.equal(back.result.trashed, false);
          else assert.equal(back.result.through, null);
        }
      }
      if (!(base && action === 'Trash' && !refused)) await visible(root);
      result.restored = await center.getAttribute('data-dossier') === root;
      if (scenario === 'save' || starred) await shot('undo');
      assert.deepEqual(writes, !refused && action !== 'Dock' ? [root, root] : [root]);
      assert.deepEqual(faults, []);
    } catch (error) {
      console.error(topic, error.message, await page.evaluate(() => window.trace && JSON.stringify(window.trace).slice(0, 380)));
      await shot('error');
      throw error;
    } finally { gate.resolve(); await page.close(); }
  }
  if (boundary) {
    await run(1280, 'black', 'Trash', 'reply');
    await run(1280, 'paper', 'Trash', 'join');
  } else if (chain) {
    for (const action of ['Archive', 'Trash']) {
      await run(1280, 'black', action, 'save');
      await run(1280, 'paper', action, 'cancel');
    }
  } else if (queued) {
    for (const look of ['black', 'paper']) for (const action of ['Archive', 'Trash']) {
      await run(1280, look, action, 'save');
      if (mode !== 'held') await run(1280, look, action, 'refuse');
    }
  } else for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    for (const action of ['Dock', 'Archive', 'Trash']) {
      await run(width, look, action, 'save');
      if (action === 'Archive') await run(width, look, action, 'starred');
      if (base) continue;
      if (action !== 'Dock') await run(width, look, action, 'refuse');
      await run(width, look, action, 'reduce');
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  assert.equal((await exit).code, 0, errors());
}
