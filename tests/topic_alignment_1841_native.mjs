// From either checkout: node /path/to/this/test OUTPUT [control|verify] [WIDTH] [feed|one] [paper|black] [--nested|--manual] [--editorial] [--wrap].
// Delay real responses so each panel paints alone, in both orders. Keep one fixture open at a time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const here = file => import(pathToFileURL(resolve(file)));
const { fixtureControl } = await here('tests/fixture_control.mjs');
const { Api } = await here('web/api.mjs');
const { pencilBuild, verifyPencilBuild } = await here('tests/pencil_browser_build.mjs');
const build = pencilBuild(['topic-preview.mjs', 'outline-rail.mjs', 'rail-dense.css', 'look.css', 'team-page.css']);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const manual = process.argv.includes('--manual');
const nested = manual || process.argv.includes('--nested');
const editorial = process.argv.includes('--editorial'), wrap = process.argv.includes('--wrap');
const [out, mode = 'verify', onlyWidth, onlyView, onlyLook] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME,
  args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] });
const session = await browser.newBrowserCDPSession();

async function exercise(width, view, look) {
  const single = view === 'one', phone = width === 390, label = [width, view, look].join('-');
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
    '--teardown-observations', join(out, label + '-cleanup.jsonl')]);
  const { control, exit, errors } = fixtureControl(fixture);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: 'dark', serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  let gates;
  const visits = [], faults = [];
  page.on('pageerror', e => faults.push(e.message));
  const shot = phase => page.screenshot({ path: join(out, label + '-' + phase + '.png') });
  const release = () => { for (const gate of Object.values(gates ?? {})) gate.resolve(); gates = null; };
  try {
    const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const commit = async promise => {
      const receipt = await promise;
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      return receipt.result;
    };
    const command = (kind, target, args, expected = {}, operation_id = crypto.randomUUID()) => commit(api.command({
      v: 1, instance_id, operation_id, kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } },
    }));
    const longTitle = phone ? 'Garden shifts for this weekend' :
      'Garden shifts for the coming weekend and neighbourhood cleanup';
    const [home, other] = ['Town projects', wrap ? longTitle : 'Garden shifts'].map((title, i) =>
      ({ id: 't-' + String(i + 1).repeat(32), title, participants: [agent] }));
    // navigation_topics embeds a raw ID in the opening. Use ordinary prose
    // so a late id_links substitution cannot rewrap the older card.
    for (const { id: topic_id, title, participants } of [home, other]) {
      const draft_id = crypto.randomUUID(), submission_id = crypto.randomUUID(), send_operation_id = crypto.randomUUID();
      await command('draft.save', { draft_id }, {
        source_ref: { kind: 'new_topic', id: crypto.randomUUID(), workspace_id: 'w1' },
        topic_id, generation: crypto.randomUUID(), body: 'Plan the next garden shift.',
        opening: { workspace_id: 'w1', title, participants },
      }, { draft_revision: 0 });
      await command('submission.prepare', { topic_id }, { draft_id, submission_id, send_operation_id }, { draft_revision: 1 });
      await command('topic.create_and_send', { topic_id }, { submission_id }, {}, send_operation_id);
    }
    if (nested && !single) await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
    const post = async t => (await commit(control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      topic_id: t.id, source: 'topic', sender: agent, read: true,
      body: nested && t === other ? 'Water the garden. Check the soil and bring a spade. '.repeat(9) : 'Water the garden.',
      divergence_reason: 'A new shift.' }))).message_id;
    await post(home);
    const root = await post(other);
    if (nested && !single) {
      // Schedule a note, leaving the pinned card's own cover unchanged.
      const at = new Date(Date.now() + 3600000).toISOString().slice(11, 13) + ':15';
      await command('wiki.create', { topic_id: other.id }, { name: 'Garden routes', keeper_id: agent,
        purpose: 'keeps', cadence: 'daily', schedule: { at, timezone: 'UTC', aim: 'start' } });
    }
    await command('topic_pin.set', { topic_id: other.id, message_id: root }, { kind: 'message', pinned: true });
    if (single) await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
    const key = JSON.stringify(['theseus.topicPlace', instance_id, actor, other.id]);
    await page.addInitScript(({ look, editorial, actor, instance_id }) => {
      localStorage.setItem('theseus-type', editorial ? 'editorial' : '');
      localStorage.setItem('theseus-look', look);
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
    }, { look, editorial, actor, instance_id });
    if (nested) await page.addInitScript(key => localStorage.setItem(key, 'open'),
      'aim-next-pin-open:' + JSON.stringify([instance_id, actor, other.id, 'message', root]));
    const ready = t => page.locator('body[data-ready=true] #topic-title').filter({ hasText: t.title }).waitFor();
    const press = node => phone ? node.tap() : node.click();
    const visit = async t => {
      if (phone) await press(page.locator('#rail-open'));
      await press(page.locator('#outline a[data-topic-id="' + t.id + '"]:visible').first());
    };
    await page.goto(origin + '/?topic=' + home.id);
    await ready(home);
    await page.waitForLoadState('networkidle');
    await verifyPencilBuild(page, build);
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      const schedule = name === 'coming_up' && args?.scope?.kind === 'topic' && args.scope.id === other.id;
      const pinBody = name === 'topic_messages' && args?.window_snapshot && args.message_ids?.includes(root);
      if (gates?.[name] && (schedule || name === 'workspace' ||
          args?.topic_id === other.id && (name !== 'topic_messages' || pinBody))) {
        visits.at(-1).held.push(name);
        await gates[name].promise;
      }
      await route.continue().catch(() => {});
    });
    // Leave once with the read pending, once with just the fade pending,
    // then once folded. Each following visit checks the previous departure.
    for (let pass = 0; pass < (manual ? 5 : 3); pass++) {
      if (pass) {
        await visit(home);
        await ready(home);
        release(); // A manual reopen belongs to the retired page.
        if (manual && pass === 3) await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForLoadState('networkidle');
        assert.equal(await page.locator('.topic-pins-space').count(), 0);
      }
      // A read dossier needs a selection to open instead of the caught-up message.
      if (single && !pass) await page.evaluate(({ key, root }) =>
        sessionStorage.setItem(key, JSON.stringify({ single: true, root })), { key, root });
      const result = { pass, held: [] };
      visits.push(result);
      // Hold notification of a completed, read-only recovery scan. No
      // database transaction is left open while we inspect the field.
      const holdCheck = !single && pass === 1;
      if (holdCheck) await page.evaluate(id => {
        const getAll = IDBIndex.prototype.getAll;
        const gate = Promise.withResolvers();
        window.releaseScan = () => { IDBIndex.prototype.getAll = getAll; gate.resolve(); };
        IDBIndex.prototype.getAll = function (...args) {
          const request = getAll.apply(this, args), tx = this.objectStore.transaction;
          if (this.name === 'scopedActive' && tx.mode === 'readonly' && args[0]?.lower?.[1]?.includes(id)) {
            const complete = tx.oncomplete;
            tx.oncomplete = event => gate.promise.then(() => complete.call(tx, event));
          }
          return request;
        };
      }, other.id);
      gates = Object.fromEntries(['topic_opening', 'topic_pins', 'topic_pulse', 'workspace']
        .map(name => [name, Promise.withResolvers()]));
      if (nested) {
        gates.topic_messages = Promise.withResolvers();
        if (!single) gates.coming_up = Promise.withResolvers();
      }
      await visit(other);
      await page.locator('.topic-preview .preview-title').filter({ hasText: other.title }).waitFor();
      result.preview = await page.evaluate(({ title, root }) => {
        const find = selector => document.querySelector(selector);
        const top = selector => find(selector)?.getBoundingClientRect().top;
        // Equal touch-target tops can hide a shift within the title row.
        const titleLines = selector => {
          const range = document.createRange();
          range.selectNodeContents(find(selector));
          return Array.from(range.getClientRects(), ({ top, bottom }) => [top, bottom]);
        };
        const type = selector => {
          const { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing } = getComputedStyle(find(selector));
          return { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing };
        };
        const frames = window.arrival = [];
        function sample() {
          if (window.arrival !== frames) return;
          requestAnimationFrame(sample);
          const stack = find('#messages > .reply-stack[data-stack="' + root + '"]');
          if (find('#topic-title')?.textContent !== title || !stack?.offsetHeight || find('.topic-preview')) return;
          const entry = stack.querySelector('.message-card[data-id="' + root + '"]');
          const composer = find('#inline-composer');
          const box = [...composer.querySelectorAll('textarea')].find(n => n.offsetHeight);
          const rect = composer.getBoundingClientRect(), card = stack.getBoundingClientRect().top;
          const frame = { title: top('#topic-title'), lines: titleLines('#topic-title'), type: type('#topic-title'),
            tabs: top('.topic-header-bar .topic-header-tabs'),
            outcome: find('#workspace-name').textContent, scroll: scrollY, ready: document.body.dataset.ready,
            card, entry: entry?.getBoundingClientRect().top, field: box?.getBoundingClientRect().top,
            fieldOffset: box ? box.getBoundingClientRect().top - card : null,
            composerOffset: rect.height ? rect.top - card : null,
            rows: getComputedStyle(composer).gridTemplateRows, status: find('#inline-save-state')?.textContent,
            composer: rect.height ? rect.top : null, height: rect.height, save: find('#inline-save-state')?.offsetHeight,
            pins: find('#topic-pins').getBoundingClientRect().height,
            summary: find('#feed-wheelhouse .wheelhouse')?.getBoundingClientRect().height ?? 0,
            openingPin: Boolean(find('#topic-pins .topic-pin-panel > p.muted')),
            schedulePending: Boolean(find('#feed-wheelhouse .wh-upcoming[hidden]')),
            pinReserve: find('.topic-pins-space')?.getBoundingClientRect().height ?? 0,
            summaryReserve: find('.feed-summary-space')?.getBoundingClientRect().height ?? 0 };
          if (JSON.stringify(frame) !== JSON.stringify(frames.at(-1))) frames.push(frame);
        }
        requestAnimationFrame(sample);
        return { title: top('.preview-title'), lines: titleLines('.preview-title'), type: type('.preview-title'),
          tabs: top('.topic-preview .topic-header-tabs'),
          outcome: find('.topic-preview .eyebrow').textContent };
      }, { title: other.title, root });
      if (pass === 1) await shot('preview');
      gates.topic_opening.resolve();
      await page.waitForFunction(() => window.arrival?.some(f => f.field != null));
      const stack = page.locator('#messages > .reply-stack[data-stack="' + root + '"]');
      assert.equal(await stack.evaluate(node => node.hasAttribute('data-center-dossier')), single);
      assert.ok(await page.locator('#inline-composer textarea:visible').first().isEditable());
      if (holdCheck) {
        const status = page.locator('#inline-save-state');
        const check = 'Checking for interrupted sends and files.';
        if (mode === 'verify') {
          assert.equal(await status.getAttribute('title'), check);
          assert.equal(await status.locator('.sr-only').textContent(), check);
          assert.equal(await status.locator('[aria-hidden=true]').innerText(), 'Checking…');
          assert.ok(await status.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
        }
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await page.evaluate(() => window.releaseScan());
        await page.waitForFunction(() => document.querySelector('#inline-save-state').dataset.save === 'saved');
        assert.equal(await status.getAttribute('title'), null);
        assert.equal(await status.getAttribute('data-opening-check'), null);
      }
      if (pass === 1) await shot('held');
      gates.workspace.resolve();
      const pins = async () => { gates.topic_pins.resolve(); await page.locator('#topic-pins:not([hidden])').waitFor(); };
      const summary = async () => {
        gates.topic_pulse.resolve();
        if (!single) await page.locator('#feed-wheelhouse .wheelhouse').waitFor();
      };
      const measure = () => page.evaluate(() => window.arrival.at(-1));
      result.panels = [];
      for (const add of pass === 2 ? [summary, pins] : [pins, summary]) {
        if (single && add === summary) continue;
        const before = await measure();
        await add();
        if (nested && !(add === pins && pass === 4)) {
          const pin = add === pins;
          const pending = pin ? '#topic-pins .topic-pin-panel > p.muted' : '#feed-wheelhouse .wh-upcoming[hidden]';
          await page.locator(pending).first().waitFor({ state: 'attached' });
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
          const held = await measure();
          assert.ok(pin ? held.openingPin : held.schedulePending);
          const read = pin ? 'topic_messages' : 'coming_up';
          gates[read].resolve();
          await page.locator(pin ? '#topic-pins .topic-pin-panel > .message-card' : '#feed-wheelhouse .wh-upcoming-row')
            .first().waitFor();
          assert.ok(result.held.includes(read), read);
        }
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const after = await measure(), pin = add === pins;
        result.panels.push({ panel: pin ? 'pins' : 'summary', reserved: pin ? before.pinReserve : before.summaryReserve,
          actual: pin ? after.pins : after.summary, movement: after.card - before.card });
      }
      release();
      await ready(other);
      await page.waitForLoadState('networkidle');
      // A late replacement can leave the same coordinates but a different
      // card. Confirm the selected dossier at quiet and after late paints.
      const selected = async () => page.locator('#messages > .reply-stack:visible')
        .evaluateAll(nodes => nodes.map(node => node.dataset.stack));
      result.selection = await selected();
      assert.equal(result.selection[0], root);
      if (single) assert.deepEqual(result.selection, [root]);
      if (width === 1280 && look === 'paper' && pass === 2) {
        await page.waitForTimeout(2000);
        assert.deepEqual(await selected(), result.selection);
      }
      if (pass === 1) await shot('settled');
      result.frames = await page.evaluate(() => { const frames = window.arrival; window.arrival = null; return frames; });
      const movement = key => {
        const ys = result.frames.map(f => f[key]).filter(Number.isFinite);
        assert.ok(ys.length, key);
        return Math.max(...ys) - Math.min(...ys);
      };
      result.delta = { card: movement('card'), entry: movement('entry'), composer: movement('composer'),
        field: movement('field'), composerOffset: movement('composerOffset'), fieldOffset: movement('fieldOffset') };
      console.log(label, pass, result.panels, result.delta);
      assert.ok(result.held.includes('topic_pins'));
      assert.equal(result.held.includes('topic_pulse'), !single);
      assert.equal(await page.locator('#feed-wheelhouse .wheelhouse').count(), single ? 0 : 1);
      assert.equal(result.frames[0].pins, 0);
      assert.ok(!result.frames[0].summary);
      if (manual && pass >= 1 && pass <= 3) {
        const height = () => page.locator('#topic-pins').evaluate(node => node.getBoundingClientRect().height);
        const painted = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const action = result.manual = { expanded: await height() };
        // Use the real buttons without scrolling them into view.
        await page.locator('#topic-pins .topic-pin-fold').evaluate(button => button.click());
        const tile = page.locator('#topic-pins .topic-pin-line > button[aria-expanded=false]');
        await tile.waitFor();
        await painted();
        action.folded = await height();
        assert.ok(action.folded < action.expanded);
        if (pass === 1) {
          const prior = result.held.length;
          gates = { topic_messages: Promise.withResolvers() };
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          await tile.evaluate(button => button.click());
          await page.locator('#topic-pins .topic-pin-line[hidden]').waitFor({ state: 'attached' });
          await page.locator('#topic-pins .topic-pin-panel > p.muted').waitFor();
          await painted();
          action.opening = await height();
          assert.ok(action.opening < action.expanded);
          assert.ok(result.held.slice(prior).includes('topic_messages'));
          await page.emulateMedia({ reducedMotion: 'reduce' });
        } else if (pass === 2) {
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          // Pause this tile's real animation at creation so even a slow
          // fixture can deliver the body before the old tile disappears.
          await tile.evaluate(button => {
            const line = button.parentElement;
            line.animate = function (...args) {
              delete this.animate;
              const fade = this.animate(...args);
              fade.pause();
              return fade;
            };
            button.click();
          });
          await page.locator('#topic-pins .topic-pin-panel > .message-card').waitFor();
          await painted();
          const line = page.locator('#topic-pins .topic-pin-line[inert]:not([hidden])');
          assert.ok(await line.evaluate(node => node.getAnimations().some(a => a.playState === 'paused')));
          action.fading = await height();
          assert.ok(action.fading > action.expanded);
        }
        action.scroll = await page.evaluate(() => scrollY);
        assert.equal(action.scroll, 0);
        await shot(pass === 1 ? 'leaving-open' : pass === 2 ? 'leaving-fade' : 'leaving-folded');
      }
      if (manual && pass >= 2 && mode === 'verify') {
        const prior = visits[pass - 1].manual;
        const expected = pass === 4 ? prior.folded : prior.expanded;
        assert.equal(result.frames[0].pinReserve, expected);
        assert.equal(result.frames.at(-1).pins, expected);
      }
    }
    if (!single) {
      // A refused save still needs a readable warning after the check.
      await page.route('**/api/command', route => route.request().postDataJSON().kind === 'draft.save'
        ? route.fulfill({ status: 400, json: { recorded: false,
          error: { code: 'INVALID_ARGUMENT', retryable: false, message: 'The save was refused.' } } })
        : route.continue());
      const field = page.locator('#inline-writing-body'), status = page.locator('#inline-save-state');
      await field.fill('The garden gate is open.');
      await status.filter({ hasText: /not yet saved to Theseus/ }).waitFor();
      assert.equal(await status.getAttribute('data-opening-check'), null);
      assert.equal(await status.getAttribute('data-save'), 'device');
      assert.ok(await status.evaluate(n => n.scrollWidth <= n.clientWidth + 1 && n.scrollHeight <= n.clientHeight + 1));
      assert.equal(await field.inputValue(), 'The garden gate is open.');
      await status.scrollIntoViewIfNeeded();
      await shot('device');
    }
    assert.deepEqual(faults, []);
    if (mode === 'verify') for (const { pass, frames, delta, preview, panels } of visits) {
      assert.ok(preview.outcome && preview.outcome !== 'w1');
      assert.equal(preview.lines.length, wrap ? 2 : 1);
      assert.ok(preview.lines.every(([top, bottom]) => bottom > top));
      assert.equal(preview.type.fontFamily.includes('Newsreader'), editorial);
      assert.equal(preview.type.fontSize, editorial && !phone ? '26px' : '24px');
      assert.equal(preview.type.fontWeight, phone ? '800' : editorial ? '500' : '680');
      for (const frame of frames) {
        assert.deepEqual(frame.type, preview.type);
        assert.equal(frame.title, preview.title);
        assert.deepEqual(frame.lines, preview.lines, 'title text moved within the header');
        assert.equal(frame.tabs, preview.tabs);
        if (phone) assert.equal(frame.outcome, preview.outcome);
        assert.equal(frame.scroll, 0);
      }
      if (pass) {
        assert.equal(delta.card, 0);
        assert.equal(delta.entry, 0);
        assert.equal(delta.composer, 0);
        assert.equal(delta.field, 0);
        for (const p of panels) assert.equal(p.reserved, p.actual);
      }
      // On a first visit, the writing controls may follow the card only
      // by the difference between the reserved and actual panel sizes.
      assert.equal(delta.composerOffset, 0);
      assert.equal(delta.fieldOffset, 0);
    }
  } catch (error) {
    console.error(label, faults, visits.at(-1)?.held);
    await shot('error').catch(() => {});
    throw error;
  } finally {
    release();
    await writeFile(join(out, label + '.json'), JSON.stringify({ visits, faults }, null, 2));
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

try {
  for (const width of onlyWidth ? [Number(onlyWidth)] : [390, 1280])
    for (const view of onlyView ? [onlyView] : ['feed', 'one'])
      for (const look of onlyLook ? [onlyLook] : ['paper', 'black']) await exercise(width, view, look);
} finally {
  await session.send('Browser.close').catch(() => {});
  if (browser.isConnected()) await new Promise(done => browser.once('disconnected', done));
}
