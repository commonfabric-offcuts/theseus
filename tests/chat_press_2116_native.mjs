// From the checkout under test, run with OUT chromium|webkit [--before] [--smoke] [--reader-shortcut].
// Real pointer input and Core receipts in a disposable Chat dossier.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), shortcut = flags.includes('--reader-shortcut');
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-menu.mjs', 'reply-stacks.mjs', 'dossier-chat.mjs', 'stack-feed.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

async function seed({ origin, actor, agent }, topic_id) {
  const helper = 'fixture-planning-agent', peer = 'fixture-other-person';
  await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Morning report', participants: [peer, agent, helper] },
  ] });
  const commit = async args => {
    const r = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(r.status, 'committed', JSON.stringify(r.error));
    return r.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', topic_id, sender, body,
    read: true, whole_topic: true, post_args });
  const root = await post(agent, 'What changed overnight?', { divergence_reason: 'Morning report.' });
  const parent = await post(peer, 'Can you share the timetable?', { reply_to: root });
  const paragraph = shortcut ? '\n\n' : '\n';
  const own = await post(actor, 'I checked the train times.' + paragraph + 'I will check again at noon.', { reply_to: root });
  const weekend = shortcut
    ? 'The whole group leaves on Saturday morning. We can meet at the station before the train arrives.'
    : 'We leave on Saturday.';
  const other = await post(peer, 'Our tickets arrived.' + paragraph + weekend, { reply_to: root });
  const linked = await post(actor, 'Here is the [timetable](https://example.org/times).', { reply_to: parent });
  const starred = await post(peer, 'Remember to pack a lunch.\nThe cafe is closed.', { reply_to: root });
  const note = await post(helper, 'The bridge is open.\nThe buses are running.', {
    reply_to: root, reply_without_quote: 'About the journey.', intent: 'tell', addressees: [agent] });
  await commit({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: starred, args: { starred: true } });
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  return { url: origin + '/?topic=' + topic_id, root, parent, own, other, linked, starred, note };
}

async function scene(facts, width, look, colorScheme, motion = 'reduce') {
  const key = [engine, width, look, colorScheme, motion].join('-'), phone = width === 390;
  const data = await seed(facts, key);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: motion, colorScheme });
  const report = { key, errors: [], writes: [], pins: [], paddingHits: [], steps: [] };
  reports.push(report);
  const { writes, steps } = report;
  const sourceReads = [], sends = [];
  const origin = new URL(data.url).origin;
  const postsTo = (request, path) => {
    const url = new URL(request.url());
    return request.method() === 'POST' && url.origin === origin && url.pathname === path;
  };
  page.on('pageerror', e => report.errors.push(e.message));
  let phase = 'loading';
  page.on('request', request => {
    if (postsTo(request, '/api/view')) {
      const view = request.postDataJSON();
      const ref = view?.args?.source_ref ?? view?.args;
      if (view?.name === 'source' && ref?.kind === 'message') sourceReads.push(ref.id);
    }
    if (!postsTo(request, '/api/command')) return;
    const cmd = request.postDataJSON();
    if (cmd.kind === 'message.post') sends.push(cmd.target);
    if (cmd.kind === 'topic_pin.set') report.pins.push({ phase, id: cmd.target.message_id });
    if (['message.fold', 'message.star', 'message.fold_through'].includes(cmd.kind))
      writes.push([cmd.kind, cmd.target.message_id]);
  });
  page.setDefaultTimeout(5000);
  const press = target => phone ? target.tap() : target.click();
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  const center = target => target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const stack = page.locator('.reply-stack[data-view=chat][data-stack="' + data.root + '"]');
  const card = id => stack.locator('.message-card[data-id="' + id + '"][data-chat-bubble]');
  const words = id => card(id).locator(':scope > .message-preview');
  const line = id => card(id).locator('.message-folded');
  const reader = page.locator('#reader[open]');
  async function receipt(kind, id, action) {
    const count = writes.length;
    const [response] = await Promise.all([page.waitForResponse(response => {
      const request = response.request();
      if (!postsTo(request, '/api/command')) return false;
      const command = request.postDataJSON();
      return command.kind === kind && command.target.message_id === id;
    }), action()]);
    const r = await response.json();
    assert.equal(r.status, 'committed');
    assert.equal(r.result.message_id, id);
    assert.deepEqual(writes.slice(count), [[kind, id]]);
    return r.result;
  }
  async function select(id, action) {
    const count = writes.length;
    assert.equal(await card(id).evaluate(c => c.classList.contains('lit')), false, 'start unselected');
    await action();
    await card(id).and(page.locator('.lit')).waitFor();
    assert.equal(await words(id).isVisible(), true);
    assert.equal(await reader.count(), 0);
    assert.equal(await card(id).locator('.card-reply-composer:visible, .message-edit-in-card:visible').count(), 0);
    assert.equal(writes.length, count);
    steps.push('select');
  }
  try {
    await page.addInitScript(({ origin, look }) => {
      if (location.origin === origin) localStorage.setItem('theseus-look', look);
    }, { origin, look });
    await page.addInitScript(isShortcut => {
      window.actions = [];
      if (isShortcut) {
        window.chatClicks = [];
        window.chatUpdates = [];
        window.doublePresses = [];
        document.addEventListener('pointerdown', event => {
          const target = window.doubleTarget;
          if (!target?.isConnected) return;
          const hit = document.elementFromPoint(event.clientX, event.clientY);
          window.doublePresses.push({ id: target.dataset.id, hit: hit?.closest('.message-card')?.dataset.id,
            x: event.clientX, y: event.clientY, scroll: window.scrollY,
            bubble: target.getBoundingClientRect().toJSON(),
            line: target.querySelector('.folded-words')?.getBoundingClientRect().toJSON() });
        }, true);
        document.addEventListener('click', event => {
          const card = event.target.closest('.message-card[data-chat-bubble]');
          if (card) window.chatClicks.push({ id: card.dataset.id, detail: event.detail,
            time: event.timeStamp, heard: performance.now(), scroll: window.scrollY,
            type: event.pointerType, folded: card.dataset.folded === 'true', top: card.getBoundingClientRect().top });
        }, true);
        new MutationObserver(records => {
          for (const { target, attributeName, oldValue } of records) {
            if (target.id === 'reader' && attributeName === 'open')
              window.chatUpdates.push({ reader: oldValue == null });
            else if (attributeName === 'data-folded' && target.dataset.chatBubble)
              window.chatUpdates.push({ id: target.dataset.id, folded: target.dataset.folded === 'true', time: performance.now() });
          }
        }).observe(document, { subtree: true, attributes: true, attributeOldValue: true,
          attributeFilter: ['data-folded', 'open'] });
      }
      for (const kind of ['pointerdown', 'mousedown', 'mouseup', 'click']) document.addEventListener(kind, e => {
        const c = e.target.closest('.message-card');
        const b = c?.querySelector('.chat-surface')?.getBoundingClientRect();
        window.actions.push([kind, e.target.className, c?.dataset.id, e.clientX, e.clientY, b?.y, b?.bottom, document.elementFromPoint(e.clientX,e.clientY)?.className, e.target.closest('[data-act]')?.dataset.act]);
      }, true);
    }, shortcut);
    await page.goto(data.url);
    await page.locator('body[data-ready=true]').waitFor();
    report.served = await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    await stack.waitFor();
    if (await page.locator('#agent-coordination-show button[aria-pressed=false]').isVisible())
      await press(page.locator('#agent-coordination-show button'));
    const { own, other, note, linked, starred } = data;
    await center(words(own));
    await shot('open');
    const open = async (id, action) => {
      await center(card(id));
      if (phone) await card(id).focus();
      else await words(id).hover();
      await card(id).and(page.locator('.lit')).waitFor();
      phase = action + ' open';
      if (action === 'More') {
        await press(page.locator('.message-bar [data-act=more]:visible'));
        await press(page.locator('.message-menu-list button[data-menu-key=open-reader]:visible'));
      } else await page.keyboard.press(action);
      await reader.waitFor();
      const text = await words(id).textContent();
      assert.ok((await reader.locator('#source-body').innerText()).includes(text.split('.')[0]));
      assert.deepEqual(report.pins, []);
      phase = action + ' close';
      await press(reader.locator('#reader-close'));
      await reader.waitFor({ state: 'hidden' });
      assert.deepEqual(report.pins, []);
      steps.push(action + ' opened Reader');
    };
    // Padding is part of the painted bubble, unlike the empty opposite gutter.
    const padding = async id => {
      // After Reader closes the previous toolbar may still cover this
      // point. Check the hit and let Playwright follow the moving card.
      phase = 'padding';
      const target = card(id);
      // Chrome 159 blocks waitForFunction's eval under the page CSP.
      const { position, start } = await target.evaluate(async el => {
        const until = performance.now() + 5000;
        do {
          const box = el.querySelector('.chat-surface').getBoundingClientRect();
          const x = box.left + 6, y = box.top + box.height / 2;
          if (document.elementFromPoint(x, y) === el) {
            const row = el.getBoundingClientRect();
            return { position: { x: x - row.left - el.clientLeft, y: y - row.top - el.clientTop },
              start: window.actions.length };
          }
          await new Promise(resolve => requestAnimationFrame(resolve));
        } while (performance.now() < until);
        throw new Error('Bubble padding remained covered');
      });
      if (phone) await target.tap({ position });
      else await target.click({ position });
      const clicks = await page.evaluate(index => window.actions.slice(index).filter(event => event[0] === 'click'), start);
      assert.equal(clicks.length, 1, 'one new click per padding press');
      const [hit] = clicks;
      report.paddingHits.push(hit);
      assert.equal(hit[2], id, 'padding press reached the intended reply');
      assert.match(hit[1], /\bmessage-card\b/, 'padding press hit the card itself');
      assert.deepEqual(report.pins, []);
      steps.push('padding hit ' + id);
    };
    if (shortcut) {
      const resetTrace = () => page.evaluate(() => {
        window.chatClicks.length = 0;
        window.chatUpdates.length = 0;
        window.doubleTarget = null;
      });
      const trace = () => page.evaluate(() => ({ clicks: window.chatClicks, updates: window.chatUpdates }));
      const point = async (id, surface, line = 0) => {
        const target = surface === 'line' ? card(id).locator('.folded-words') : words(id);
        return target.evaluate(async (el, { surface, line }) => {
          const bubble = el.closest('.message-card');
          const hit = (x, y) => document.elementFromPoint(x, y);
          const find = () => {
            if (surface === 'padding') {
              const box = bubble.querySelector('.chat-surface').getBoundingClientRect();
              const y = box.top + box.height / 2;
              for (const x of [box.left + 6, box.right - 6]) if (hit(x, y) === bubble) return { x, y };
              return null;
            }
            const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            const tops = [];
            let current;
            while ((current = text.nextNode())) {
              for (const word of current.textContent.matchAll(/[A-Za-z]{3,}/g)) {
                const range = document.createRange();
                range.setStart(current, word.index + 1);
                range.setEnd(current, word.index + 2);
                const box = range.getBoundingClientRect();
                if (!box.width || tops.some(top => Math.abs(top - box.top) < 2)) continue;
                tops.push(box.top);
                if (tops.length !== line + 1) continue;
                const x = box.x + box.width / 2, y = box.y + box.height / 2;
                return el.contains(hit(x, y)) ? { x, y } : null;
              }
            }
            return null;
          };
          // A preceding fold's anchor or motion can still move the row.
          // Wait for a real hit on the same point across two frames.
          const until = performance.now() + 2500;
          let previous;
          do {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const next = find();
            if (previous && next && Math.hypot(previous.x - next.x, previous.y - next.y) < .25) {
              const box = bubble.getBoundingClientRect();
              const surfaceBox = (surface === 'padding' ? bubble.querySelector('.chat-surface') : el).getBoundingClientRect();
              return { ...next, bubbleTop: box.top, bubbleBottom: box.bottom,
                surfaceLeft: surfaceBox.left, surfaceTop: surfaceBox.top, surfaceBottom: surfaceBox.bottom,
                scroll: window.scrollY };
            }
            previous = next;
          } while (performance.now() < until);
          throw Error('No stable ' + surface + ' hit in ' + bubble.dataset.id +
            ' at ' + JSON.stringify(el.getBoundingClientRect().toJSON()));
        }, { surface, line });
      };
      const close = async () => {
        await press(reader.locator('#reader-close'));
        await reader.waitFor({ state: 'hidden' });
      };
      // Observe beyond the fold deadline to catch a write made after click 2.
      const pastDeadline = () => page.evaluate(() => new Promise(resolve => {
        const until = performance.now() + 275;
        const frame = () => performance.now() >= until ? resolve() : requestAnimationFrame(frame);
        requestAnimationFrame(frame);
      }));
      const noComposer = () => stack.locator('.card-reply-composer:visible, .message-edit-in-card:visible').count();
      if (phone) {
        const target = card(own);
        await center(target);
        const x = await point(own, 'padding');
        await select(own, () => page.touchscreen.tap(x.x, x.y));
        await receipt('message.fold', own, () => page.touchscreen.tap(x.x, x.y));
        await line(own).waitFor();
        assert.equal(await reader.count(), 0, 'the second tap folds');
        const folded = await point(own, 'line');
        await receipt('message.fold', own, () => page.touchscreen.tap(folded.x, folded.y));
        await words(own).waitFor();
        await pastDeadline();
        assert.equal(await reader.count(), 0, 'touch never opens Reader');
        // Start the rapid tap on an unselected reply with the previous
        // toolbar dismissed by a real tap in the edge of the page.
        await page.touchscreen.tap(1, 420);
        await target.and(page.locator('.lit')).waitFor({ state: 'hidden' });
        await card(other).and(page.locator('.lit')).waitFor({ state: 'hidden' });
        await center(card(other));
        const tap = await point(other, 'padding');
        await resetTrace();
        await receipt('message.fold', other, async () => {
          await page.touchscreen.tap(tap.x, tap.y);
          await page.touchscreen.tap(tap.x, tap.y);
        });
        const taps = (await trace()).clicks;
        assert.deepEqual(taps.map(click => click.id), [other, other], 'both rapid taps hit the peer reply');
        assert.ok(taps[1].time - taps[0].time <= 250, 'the touch pair was rapid');
        await line(other).waitFor();
        assert.equal(await reader.count(), 0, 'rapid double-tap folds');
        steps.push('touch selected, folded and unfolded');
      } else {
        const single = async (id, surface, expected) => {
          await resetTrace();
          const { x, y } = await point(id, surface);
          const result = await receipt('message.fold', id, () => page.mouse.click(x, y));
          assert.equal(result.folded, expected);
          const detail = await trace();
          report.singleClicks ??= [];
          const change = detail.updates.find(update => update.id === id && update.folded === expected);
          assert.ok(change, 'the bubble paints the fold');
          const { time, heard } = detail.clicks[0];
          const elapsed = change.time - time;
          report.singleClicks.push({ id, surface, elapsed, dispatch: heard - time });
        };
        const doubleOpens = async (id, surface, folded, draft, held = false) => {
          await center(card(id));
          await resetTrace();
          const count = writes.length, commands = sends.length, reads = sourceReads.length;
          const location = await point(id, surface);
          const { x, y } = location;
          report.doubleTargets ??= [];
          report.doubleTargets.push({ id, surface, ...location });
          await card(id).evaluate(el => { window.doubleTarget = el; });
          if (held) {
            await page.mouse.click(x, y);
            await page.mouse.down({ clickCount: 2 });
            await pastDeadline();
            assert.equal(await card(id).getAttribute('data-folded') === 'true', folded, 'a held second press keeps the same row');
            await page.mouse.up({ clickCount: 2 });
          } else if (surface === 'line') {
            // Follow this folded line if a receipt settles after sampling.
            // The locator still delivers both native clicks to the browser.
            await card(id).locator('.folded-words').dblclick({
              position: { x: x - location.surfaceLeft, y: y - location.surfaceTop }, delay: 35,
            });
          } else await page.mouse.dblclick(x, y, { delay: 35 });
          await page.evaluate(() => { window.doubleTarget = null; });
          const detail = await trace();
          assert.deepEqual(detail.clicks.map(click => [click.id, click.detail, click.folded]),
            [[id, 1, folded], [id, 2, folded]], 'both native clicks hit the original bubble before a fold can move it');
          const [{ scroll, top }, second] = detail.clicks;
          const start = { scroll, top };
          assert.ok(Math.abs(top - second.top) <= 1 && Math.abs(scroll - second.scroll) <= 1,
            'the bubble and scroll hold their place between clicks');
          await reader.waitFor();
          const expected = id === own ? 'I checked the train times.' : 'Our tickets arrived.';
          assert.ok((await reader.locator('#source-body').innerText()).includes(expected), 'Reader shows the original words');
          assert.ok(sourceReads.slice(reads).includes(id), 'Reader read the exact source');
          assert.equal(await noComposer(), 0);
          if (draft) {
            const field = reader.locator('#writing-body:not([readonly])');
            await field.waitFor();
            if (draft.write) await field.fill(draft.text);
            else assert.equal(await field.inputValue(), draft.text, 'Reader restores its own draft');
          }
          await pastDeadline();
          const updated = await trace();
          assert.deepEqual(updated.updates.filter(update => update.reader), [{ reader: true }], 'Reader opens once');
          assert.deepEqual(updated.updates.filter(update => update.id === id && update.folded !== folded), [], 'no partial fold frame');
          assert.deepEqual(writes.slice(count), [], 'double-click writes no fold');
          assert.equal(sends.length, commands, 'double-click sends no reply');
          await close();
          const actual = await card(id).evaluate(el => ({ folded: el.dataset.folded === 'true',
            scroll: scrollY, top: el.getBoundingClientRect().top }));
          report.readerReturns ??= [];
          report.readerReturns.push({ id, surface, start, actual });
          assert.equal(actual.folded, folded);
          assert.ok(Math.abs(actual.scroll - start.scroll) <= 1 && Math.abs(actual.top - start.top) <= 1,
            'Reader close restores the scroll position and bubble');
          steps.push(surface + ' opened ' + id);
        };
        await doubleOpens(own, 'padding', false);
        await doubleOpens(other, 'padding', false);
        await doubleOpens(other, 'padding', false, null, true);
        for (const id of [own, other]) {
          await center(words(id));
          await single(id, 'padding', true);
          await doubleOpens(id, 'line', true);
          await single(id, 'line', false);
          await words(id).waitFor();
        }
        // A selected word in one reply must not trap another reply's fold.
        await center(card(own));
        await single(own, 'padding', true);
        for (const word of [0, 1]) {
          await center(words(other));
          await resetTrace();
          const { x, y } = await point(other, 'words', word);
          const count = writes.length;
          await page.mouse.dblclick(x, y, { delay: 35 });
          assert.match(await page.evaluate(() => getSelection().toString()), /^[A-Za-z]+$/, 'native word selection stays in Chat');
          assert.equal(await words(other).evaluate(el => el.contains(getSelection().anchorNode)), true);
          await pastDeadline();
          assert.equal(await reader.count(), 0);
          assert.equal(await noComposer(), 0);
          assert.deepEqual(writes.slice(count), [], 'word selection writes no fold');
          assert.deepEqual((await trace()).clicks.map(click => [click.id, click.detail]), [[other, 1], [other, 2]]);
        }
        // Leave the selection live when the next click lands.
        await single(own, 'line', false);
        await words(own).waitFor();
        await center(words(other));
        await words(other).hover();
        await page.locator('.message-bar [data-act=reply]:visible').click();
        await stack.locator('.card-reply-composer:visible').waitFor();
        assert.equal(await reader.count(), 0, 'the Reply toolbar opens the Chat composer');
        await page.keyboard.press('Escape');
        await stack.locator('.card-reply-composer:visible').waitFor({ state: 'hidden' });
        steps.push('Reply toolbar returned to Chat');
        const older = await point(own, 'padding'), newer = await point(other, 'words');
        await receipt('message.fold', own, async () => {
          await page.mouse.click(older.x, older.y);
          await page.mouse.move(newer.x, newer.y);
        });
        assert.equal(await card(other).evaluate(el => el.classList.contains('lit') && document.activeElement === el),
          true, 'the delayed fold does not take the hovered neighbor’s focus');
        await single(own, 'line', false);
        await words(own).waitFor();
        const starts = await Promise.all([point(own, 'padding'), point(other, 'padding')]);
        const count = writes.length;
        const both = [own, other].map(id => page.waitForResponse(response => {
          const request = response.request();
          if (!postsTo(request, '/api/command')) return false;
          const command = request.postDataJSON();
          return command.kind === 'message.fold' && command.target.message_id === id;
        }));
        for (const { x, y } of starts) await page.mouse.click(x, y);
        for (const response of await Promise.all(both)) assert.equal((await response.json()).status, 'committed');
        assert.deepEqual(writes.slice(count), [['message.fold', own], ['message.fold', other]]);
        assert.equal(await reader.count(), 0, 'separate clicks do not open Reader');
        steps.push('native word selection, neighboring fold, and separate clicks');
        // Saving in Reader can restore a draft underneath its own Chat
        // bubble. Exercise that process after the other position checks.
        await line(own).waitFor();
        await center(card(own));
        await single(own, 'line', false);
        await words(own).waitFor();
        await doubleOpens(own, 'padding', false, { text: 'Keep this unsent draft.', write: true });
        await doubleOpens(own, 'padding', false, { text: 'Keep this unsent draft.' });
      }
    } else if (before) {
      await select(own, () => press(words(own)));
      await press(words(own));
      await reader.waitFor();
      assert.equal(writes.length, 0);
      steps.push('old second press opens Reader');
      await press(reader.locator('#reader-close'));
      await reader.waitFor({ state: 'hidden' });
      // Repeat the same transition on the old build, where padding
      // selected the bubble without writing a fold.
      await open(other, 'More');
      await center(card(own));
      if (phone) await select(own, () => padding(own));
      await padding(own);
      assert.ok(await words(own).isVisible());
      assert.equal(writes.length, 0);
      assert.equal(await reader.count(), 0);
    } else {
      for (const [id, side] of [[own, 'own'], [other, 'peer'], [note, 'outline']]) {
        await center(words(id));
        assert.equal(await card(id).getAttribute('data-chat-bubble'), side);
        if (phone) await select(id, () => press(words(id)));
        assert.equal((await receipt('message.fold', id, () => press(words(id)))).folded, true);
        await line(id).waitFor();
        assert.equal(await card(id).evaluate(c => c.classList.contains('lit')), true);
        assert.equal(await reader.count(), 0);
        assert.ok(await card(id).evaluate(el => {
          const bubble = el.querySelector('.chat-surface').getBoundingClientRect();
          return el.getBoundingClientRect().bottom - bubble.bottom < 2;
        }), 'a one-line bubble leaves no empty toolbar space');
        if (id === own) await shot('folded');
        assert.equal((await receipt('message.fold', id, () => press(line(id)))).folded, false);
        await words(id).waitFor();
        steps.push(side + ' folded and opened');
      }
      const initial = writes.length;
      // Native drag selection, including a release back at the start after
      // the selection has collapsed. A following click may dismiss a selection.
      const drag = async (id, back) => {
        await center(words(id));
        const { x, y } = await words(id).evaluate(el => {
          const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
          const range = document.createRange();
          range.selectNodeContents(text);
          const { x, y, height } = range.getClientRects()[0];
          return { x: x + 3, y: y + height / 2 };
        });
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 77, y, { steps: 8 });
        if (back) await page.mouse.move(x, y, { steps: 8 });
        await page.mouse.up();
        if (!back) {
          const selection = await page.evaluate(() => getSelection().toString());
          assert.ok(selection.trim().length >= 3, 'drag selected words');
          await shot('selection');
          await page.mouse.click(x, y);
        }
        await page.evaluate(() => getSelection().removeAllRanges());
        assert.ok(await words(id).isVisible());
        assert.equal(await reader.count(), 0);
      };
      for (const id of [own, other]) {
        await drag(id, false);
        await drag(id, true);
      }
      steps.push('drag and return');
      // Keep navigation isolated while letting the browser follow the link.
      await page.context().route('https://example.org/**', route => route.fulfill({ body: 'Train timetable' }));
      await center(words(linked));
      const [popup] = await Promise.all([page.waitForEvent('popup'), press(words(linked).locator('a'))]);
      await popup.waitForLoadState();
      assert.equal(popup.url(), 'https://example.org/times');
      await popup.close();
      const pointer = stack.locator('.reply-echo[data-chat-side]').filter({ has: page.locator('[data-words="Can you share the timetable?"]') });
      await press(pointer);
      await card(data.parent).and(page.locator('.lit')).waitFor();
      steps.push('link and parent');
      assert.equal(writes.length, initial);
      for (const id of [own, other]) for (const action of ['Space', 'Enter', 'More']) await open(id, action);
      assert.equal(writes.length, initial);
      await center(card(own));
      if (phone) await select(own, () => padding(own));
      assert.equal((await receipt('message.fold', own, () => padding(own))).folded, true);
      await line(own).waitFor();
      assert.equal((await receipt('message.fold', own, () => press(line(own)))).folded, false);
      await words(own).waitFor();
      steps.push('padding folded and opened');
      const afterPadding = writes.length;
      await center(words(starred));
      if (phone) await select(starred, () => press(words(starred)));
      await press(words(starred));
      const feedback = card(starred).locator('.starred-fold-feedback');
      await feedback.waitFor();
      await page.locator('#stack-said').filter({ hasText: 'Starred messages stay in view; unstar it to fold.' }).waitFor({ state: 'attached' });
      await shot('star');
      assert.ok(await feedback.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.width >= el.scrollWidth - 1 && rect.left >= 0 && rect.right <= innerWidth + 1 &&
          rect.top >= el.parentElement.querySelector('.chat-surface').getBoundingClientRect().bottom;
      }), 'the star explanation fits below the bubble');
      assert.equal(writes.length, afterPadding);
      assert.ok(await words(starred).isVisible());
      assert.equal((await receipt('message.star', starred, () => press(feedback.getByRole('button', { name: 'Unstar' })))).starred, false);
      await feedback.waitFor({ state: 'detached' });
      assert.equal((await receipt('message.fold', starred, () => press(words(starred)))).folded, true);
      await line(starred).waitFor();
      steps.push('star refused, unstar and fold');
    }
    assert.deepEqual(report.pins, []);
    assert.equal(await page.locator('#topic-pins .topic-pin').count(), 0);
    assert.deepEqual(report.errors, []);
    const late = report.singleClicks?.filter(click => click.elapsed < 0 || click.elapsed > 250 + 1000 / 60) ?? [];
    assert.deepEqual(late.map(click => [click.surface, click.elapsed]), [], 'single click painted within 250 ms plus one frame');
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    report.trace = await page.evaluate(() => window.actions);
    await shot('failure').catch(() => {});
    console.error(key, error.stack.slice(0, 585));
  } finally {
    if (shortcut) {
      report.sourceReads = sourceReads;
      report.chatTrace = await page.evaluate(() => ({ clicks: window.chatClicks, updates: window.chatUpdates,
        doublePresses: window.doublePresses })).catch(() => null);
    }
    await page.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) {
      if (flags.includes('--smoke') && (look !== 'paper' || scheme !== 'light')) continue;
      await scene(facts, width, look, scheme);
      if (shortcut && width === 1280 && look === 'paper' && scheme === 'light')
        await scene(facts, width, look, scheme, 'no-preference');
    }
  console.log(engine, browser.version(), reports.filter(r => r.passed).length, 'of', reports.length, 'passed');
  if (!reports.length || reports.some(r => !r.passed)) process.exitCode = 1;
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
