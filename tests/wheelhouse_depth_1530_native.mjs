// Run this file from each checkout, with an isolated HTTP fixture per case.
// Core limits headlines to 140 characters. Stretch only the returned headline
// to exercise a 300-character layout without changing any Ask or write.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse.css', 'fold-motion.mjs', 'topic-pins.mjs']);
await mkdir(out, { recursive: true });
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const result = { engine, version: browser.version(), before, build, cases: [] };

async function contrast(page, button) {
  const ratios = [];
  for (const hover of [false, true]) {
    if (hover) await button.hover();
    else await page.mouse.move(0, 0);
    // Sample just above the glyphs, including the actual page gradient.
    const png = await page.screenshot();
    const reading = await button.evaluate(async (el, png) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d'), box = el.getBoundingClientRect();
      ctx.drawImage(image, Math.floor(box.x + box.width / 2), Math.floor(box.y + 3), 1, 1, 0, 0, 1, 1);
      const bg = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      ctx.fillStyle = getComputedStyle(el).color;
      ctx.fillRect(0, 0, 1, 1);
      const fg = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      const luminance = rgb => rgb.reduce((sum, byte, i) => {
        const c = byte / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
      }, 0);
      const a = luminance(bg), b = luminance(fg);
      return { bg, fg, hover: el.matches(':hover'), ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
    }, png.toString('base64'));
    assert.equal(reading.hover, hover);
    assert.ok(reading.ratio >= 4.5, JSON.stringify(reading));
    ratios.push(reading);
  }
  await page.mouse.move(0, 0);
  return ratios;
}

async function scene(width, look) {
  const phone = width === 390, key = engine + '-' + width + '-' + look;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
  const { control, exit, errors } = fixtureControl(fixture);
  const log = { width, look, failures: [], navigationCancellations: [], states: [], transitions: [], writes: [] };
  result.cases.push(log);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1000 }, hasTouch: phone, isMobile: phone,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'no-preference' });
  page.setDefaultTimeout(12000);
  let navigating = false;
  const navigate = async action => {
    navigating = true;
    try { await action(); } finally { navigating = false; }
  };
  const shot = phase => page.screenshot({ path: join(out, key + '-' + phase + '.png') });
  const press = el => phone ? el.tap() : el.click();
  try {
    const { origin, agent, actor, token, instance_id } = await control({ method: 'ready' });
    // WebKit reports outstanding view reads cancelled by a document change.
    // Retain them separately, only for this fixture during goto or reload.
    const cancelled = ['Fetch API cannot load ' + origin, '/' + new URL(origin).host]
      .map(prefix => prefix + '/api/view due to access control checks.');
    page.on('pageerror', error => {
      if (engine === 'webkit' && navigating && cancelled.includes(error.message)) log.navigationCancellations.push(error.message);
      else log.failures.push(error.message);
    });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'dossier_order.set', target: {}, args: { enabled: false },
      expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
    assert.equal(order.status, 'committed');
    const conversation = await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
    const topic = 'ridge', title = 'North ridge trail conditions, repairs and access along the eastern riverbank past the footbridge';
    const topics = [{ id: topic, title }, { id: 'storm', title: 'Weather outlook' }, { id: 'new', title: 'Visitor center' }];
    for (const seed of await control({ method: 'navigation_topics', topics: topics.map(t => ({ ...t, participants: [agent] })) }))
      assert.equal(seed.status, 'committed');
    const commit = async args => {
      const answer = await control({ operation_id: crypto.randomUUID(), ...args });
      assert.equal(answer.status, 'committed', JSON.stringify(answer));
      return answer.result;
    };
    const pinned = await commit({ method: 'agent_message', sender: 'person', source: 'topic',
      topic_id: conversation.topic_id, body: 'Meet beside the trail map.' });
    const pin = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'topic_pin.set',
      target: { topic_id: conversation.topic_id, message_id: pinned.message_id }, args: { kind: 'message', pinned: true },
      expected: { authority: { authority_id, authority_epoch } } });
    assert.equal(pin.status, 'committed', JSON.stringify(pin.error));
    const worker = 'fixture-planning-agent';
    const post = (topic_id, body, post_args = {}, sender = agent) => commit({ method: 'agent_message', sender, member: sender === worker, topic_id, body,
      whole_topic: true, read: true, post_args: { divergence_reason: 'Separate trail report.', ...post_args } });
    const ask = async (id, text, sender) => (await post(id, text, { intent: 'ask', addressees: [actor],
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text, options: ['North', 'South'],
        default: 'North', reason: null }] } }, sender)).message_id;
    const { message_id } = await post(topic, 'The bridge is open again.');
    const act = (kind, args) => commit({ method: 'stack_act', sender: agent, message_id, kind, args });
    await act('stack.name', { name: 'Footbridge' });
    await act('stack.cover', { nature: 'Build', sections: {
      how: '| Slot | Work |\n| --- | --- |\n| Now | Inspect the bridge. |\n| Next | Print the new map. |' } });
    const topicAsk = await ask(topic, 'Which trail should we mark first?');
    const outcomeAsk = await ask('storm', 'Which lookout should get a weather station?', worker);
    const moves = [{ root_id: message_id, words: 'Rangers reopened the bridge.' }];
    await commit({ method: 'agent_pulse', sender: agent, topic_id: topic, args: { headline: 'The ridge is open.', moves } });
    await commit({ method: 'agent_outcome_pulse', sender: agent, args: { headline: 'The parks team has reopened the ridge.', moves } });
    await page.addInitScript(theme => {
      localStorage.setItem('theseus-look', theme);
      window.moves = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, timing) {
        const animation = animate.call(this, frames, timing);
        if (this.matches('.wheelhouse, #messages')) window.moves.push({ target: this.id || this.className, frames, timing });
        return animation;
      };
    }, look);
    let team;
    await page.route('**/api/view*', async route => {
      const { name } = route.request().postDataJSON();
      if (name === 'workspace_members' && team) await team;
      if (!['topic_pulse', 'outcome_pulse'].includes(name)) return route.continue();
      const response = await route.fetch(), body = await response.json();
      if (body.pulse) body.pulse.headline = 'The ridge is open. Rangers cleared the west approach, checked the new trail signs and inspected the north footbridge. ' +
        'The crew will post a weather update before the visitor center opens and confirm the weekend walking routes with staff at the trailhead. ' +
        'A paper map is available at the park entrance.';
      await route.fulfill({ response, json: body });
    });
    page.on('response', async response => {
      if (!response.url().includes('/api/command')) return;
      const request = response.request().postDataJSON();
      if (request.kind !== 'message.choose') return;
      const receipt = await response.json();
      log.writes.push({ kind: request.kind, id: receipt.result?.message_id, status: receipt.status, reply: receipt.result?.choice?.reply_id });
    });
    const host = page.locator('#feed-wheelhouse'), card = host.locator('article.wheelhouse');
    const depth = card.locator('button.wh-depth');
    const visit = async id => {
      await navigate(() => page.goto(origin + '/?topic=' + id));
      await page.locator('body[data-ready=true]').waitFor();
      await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    const settle = async () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const check = async (name, rich, empty = false) => {
      await card.locator(rich ? '.wh-top' : empty ? '.wh-first' : '.wh-summary').waitFor();
      await settle();
      assert.equal(await card.count(), 1);
      assert.equal(await depth.getAttribute('aria-expanded'), String(rich));
      if (!rich) assert.equal(await depth.getAttribute('aria-label'), 'Dive deeper: open the full Wheelhouse here');
      const state = await card.evaluate(el => {
        const rect = selector => el.querySelector(selector)?.getBoundingClientRect().toJSON();
        const h = el.querySelector('.wh-headline');
        return { width: el.clientWidth, overflow: el.scrollWidth - el.clientWidth, height: rect('.wh-depth').height,
          header: rect('.wh-top'), depth: rect('.wh-depth'), schedule: rect('.wh-heartbeat'),
          refresh: rect('.wh-update'), heading: h && [h.textContent.length, h.clientHeight, h.scrollHeight,
            parseFloat(getComputedStyle(h).lineHeight), getComputedStyle(h).webkitLineClamp],
          top: el.getBoundingClientRect().top, viewport: innerWidth, text: el.innerText.slice(0, 90) };
      });
      log.states.push({ name, rich, ...state });
      assert.ok(state.overflow <= 1, JSON.stringify(state));
      if (rich) {
        assert.equal(await card.locator('.wh-mark, .wh-title').count(), 0);
        assert.equal(await card.getAttribute('aria-label'), 'Wheelhouse');
        assert.ok(Math.abs(state.depth.right - state.header.right) <= 1, 'Controls meet the right edge');
        assert.ok(state.schedule.right <= state.refresh.left && state.refresh.right <= state.depth.left);
        if (phone) for (const control of [state.schedule, state.refresh, state.depth])
          assert.ok(control.width >= 44 && control.height >= 44, 'Phone controls keep 44 px targets');
      }
      assert.ok(state.height >= (phone ? 44 : rich ? 36 : 28));
      for (const button of [state.depth, state.refresh, state.schedule]) assert.ok(button.x >= 0 && button.right <= width);
      if (!empty) {
        assert.equal(state.heading[0], 300);
        if (rich) {
          assert.ok(state.heading[2] <= state.heading[1] + 1);
          assert.equal(await card.locator('.wh-chart .wh-box').count(), 3);
        } else {
          assert.equal(state.heading[4], '2');
          // WebKit rounds each line to a whole CSS pixel.
          assert.ok(Math.abs(state.heading[1] - 2 * state.heading[3]) < 2);
        }
        if (!rich) assert.ok(Math.abs(state.depth.y - state.schedule.y) < 2, JSON.stringify(state));
      }
      if (name.endsWith('-default') || name.endsWith('-changed')) log.states.at(-1).contrast = await contrast(page, depth);
      await shot(name);
    };
    const toggle = async (rich, reduced = false) => {
      // Reload can restore the reader at a dossier. Measure the gesture from
      // a visible control, after returning to it as the reader would.
      // A schedule receipt can replace the whole card while scrolling.
      await depth.evaluate(el => {
        const rect = el.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > innerHeight)
          el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      });
      await settle();
      const top = await host.evaluate(el => {
        window.moves = [];
        el.addEventListener('click', () => { window.clickTop = el.getBoundingClientRect().top; }, { capture: true, once: true });
        return el.getBoundingClientRect().top;
      });
      if (reduced && !phone) await depth.press('Enter');
      else await press(depth);
      await card.locator('.wh-depth[aria-expanded="' + rich + '"]').waitFor();
      assert.ok(await depth.evaluate(el => document.activeElement === el),
        await page.evaluate(() => document.activeElement.outerHTML.slice(0, 180)));
      const moved = await host.evaluate(el => ({ top: el.getBoundingClientRect().top, clickTop: window.clickTop, moves: window.moves }));
      log.transitions.push({ rich, reduced, delta: moved.top - top, ...moved });
      assert.ok(Math.abs(moved.top - moved.clickTop) < 2, JSON.stringify({ top, moved }));
      assert.ok(Math.abs(moved.top - top) < 2, JSON.stringify({ top, moved }));
      const animation = moved.moves.find(a => a.target.includes(rich ? 'wheelhouse' : 'fold-ghost'));
      if (reduced) assert.deepEqual(moved.moves, []);
      else {
        assert.equal(animation?.timing.duration, rich ? 300 : 260);
        assert.equal(animation.timing.easing, 'cubic-bezier(.3,.7,.2,1)');
        assert.equal(moved.moves.find(a => a.target === 'messages')?.timing.duration, animation.timing.duration);
        if (rich) assert.equal(animation.frames[0].clipPath, 'inset(0 0 100% 0)');
      }
      await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(() => {}))));
      assert.equal(await page.locator('.wheelhouse.fold-ghost').count(), 0);
      assert.ok(Math.abs(await host.evaluate(el => el.getBoundingClientRect().top) - top) < 2);
    };
    const checkSchedule = async () => {
      const chip = card.locator('.wh-heartbeat'), menu = card.getByRole('menu');
      await press(chip);
      await menu.waitFor();
      assert.equal(await menu.getByRole('menuitemradio').count(), 3);
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      assert.ok(await chip.evaluate(el => document.activeElement === el));
    };
    log.schedules = [];
    const saveSchedule = async scope => {
      const chip = card.locator('.wh-heartbeat');
      const [value, label] = (await chip.getAttribute('aria-label')).endsWith('Every morning')
        ? ['hand', 'By hand'] : ['morning', 'Every morning'];
      await press(chip);
      const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
        r.request().postDataJSON().kind === scope + '.pulse_cadence');
      await press(card.getByRole('menuitemradio').filter({ hasText: label }));
      const receipt = await (await response).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.cadence, value);
      await card.locator('.wh-heartbeat[aria-busy=false][aria-label$="' + label + '"]').waitFor();
      log.schedules.push({ scope, value, rich: await depth.getAttribute('aria-expanded') });
      return label;
    };
    const checkPin = async () => {
      const strip = page.locator('#topic-pins'), panel = strip.locator('.topic-pin-panel');
      await press(strip.locator('.topic-pin[data-kind=message] .topic-pin-open'));
      await panel.locator('[data-pin-message]').waitFor();
      assert.match(await panel.innerText(), /Meet beside the trail map/);
      if (before) {
        assert.equal(await card.count(), 0);
        await shot('pin-control');
        return;
      }
      // The outcome answer leaves the light card showing. Keep this very
      // panel mounted while the Wheelhouse grows and shrinks twice.
      const opened = await panel.elementHandle();
      log.pinSwitches = [];
      for (const rich of [true, false, true, false]) {
        await toggle(rich);
        await checkSchedule();
        assert.equal(await card.count(), 1);
        assert.ok(await opened.isVisible());
        const gap = await opened.evaluate(el => el.getBoundingClientRect().top -
          document.querySelector('#feed-wheelhouse .wheelhouse').getBoundingClientRect().bottom);
        assert.ok(gap >= -1, 'Wheelhouse must stay above the open pin');
        log.pinSwitches.push({ rich, gap });
        await shot('pin-' + log.pinSwitches.length);
      }
    };
    for (const [scope, id, askId] of [['topic', topic, topicAsk], ['outcome', conversation.topic_id, outcomeAsk]]) {
      const outcome = scope === 'outcome';
      // The worker belongs to another topic. Deliver the team after the
      // first card so its participant badges cannot rely on a lucky race.
      let release;
      if (!before && outcome) team = new Promise(resolve => { release = resolve; });
      await visit(id);
      if (before) {
        if (!outcome) await card.locator('.wh-summary').waitFor();
        else await page.locator('body[data-outcome-conversation]').waitFor();
        await settle();
        assert.equal(await card.count(), Number(!outcome));
        assert.equal(await depth.count(), 0);
        if (outcome) await checkPin();
        await shot(scope + '-default');
        continue;
      }
      const waiting = card.locator('[data-ask="' + askId + '"]');
      if (outcome) {
        await waiting.waitFor();
        const person = card.locator('.wh-person').filter({ hasText: worker });
        assert.equal(await person.count(), 0);
        release();
        await person.locator('.wh-face.agent-pill').waitFor();
        await waiting.locator('.wh-face.agent-pill').waitFor();
        log.lateWorker = worker;
      }
      await check(scope + '-default', outcome);
      await checkSchedule();
      const initial = await saveSchedule(scope);
      await waiting.waitFor();
      if (outcome) assert.ok((await card.locator('.wh-tile').count()) > 0);
      else assert.equal(await card.locator('.wh-wait').count(), 1);
      await toggle(!outcome);
      await check(scope + '-changed', !outcome);
      assert.equal(await card.locator('.wh-heartbeat-label').textContent(), initial);
      await checkSchedule();
      const saved = await saveSchedule(scope);
      if (!outcome) {
        assert.equal(await card.locator('.wh-map').count(), 0);
        assert.match(await card.locator('.wh-open-count').innerText(), /open dossiers/);
        assert.match(await card.locator('.wh-step').first().getAttribute('href'), /topic=ridge/);
        assert.match(await card.locator('.wh-move').getAttribute('href'), /topic=ridge/);
        assert.ok(!(await waiting.innerText()).includes(title));
      }
      await navigate(() => page.reload());
      await check(scope + '-remembered', !outcome);
      assert.equal(await card.locator('.wh-heartbeat-label').textContent(), saved);
      await toggle(outcome);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await toggle(!outcome, true);
      await toggle(outcome, true);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await toggle(!outcome);
      await press(waiting.locator('button[data-option]').first());
      await waiting.waitFor({ state: 'detached' });
      await navigate(() => page.reload());
      await card.locator('.wh-headline').waitFor();
      assert.equal(await waiting.count(), 0);
      await shot(scope + '-answered');
      if (outcome) await checkPin();
    }
    await visit('new');
    if (before) await card.locator('.wh-first').waitFor();
    else {
      await check('empty-light', false, true);
      assert.equal(await card.locator('.wh-clear').count(), 1);
      await toggle(true);
      await check('empty-rich', true, true);
      assert.match(await card.locator('.wh-empty').innerText(), /first summary/i);
      await toggle(false);
      assert.deepEqual(log.writes.map(w => w.id), [topicAsk, outcomeAsk]);
      assert.ok(log.writes.every(w => w.status === 'committed' && w.reply));

      await commit({ method: 'targets', kind: 'outcome.kind_set', args: { kind: 'reach' } });
      await commit({ method: 'targets', kind: 'outcome.reach',
        args: { words: 'The new trail map is ready.', unmet_confirmed: true } });
      const light = await api.view('outcome_light', { workspace_id: 'w1' });
      assert.equal(light.lead.kind, 'reached');
      await visit(conversation.topic_id);
      const compact = card.locator('.wh-depth[aria-expanded="false"]');
      await compact.waitFor();
      await card.locator('.wh-heartbeat, .wh-update').first().waitFor({ state: 'detached' });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const header = card.locator('.wh-top');
      for (const attempt of [1, 2]) {
        await compact.waitFor();
        await press(depth);
        const lighter = header.locator('.wh-depth[aria-expanded="true"]');
        await lighter.waitFor();
        assert.deepEqual(await header.locator(':scope > *').evaluateAll(nodes => nodes.map(node => node.className)),
          ['wh-depth']);
        const controls = await lighter.evaluate(button => {
          const bounds = button.getBoundingClientRect();
          return { rightGap: button.parentElement.getBoundingClientRect().right - bounds.right, height: bounds.height };
        });
        log.states.push({ name: 'outcome-reached-rich', attempt, ...controls });
        assert.ok(Math.abs(controls.rightGap) <= 1, 'Reached Conversation Depth must touch the right header edge');
        if (phone) assert.ok(controls.height >= 44);
        if (attempt === 1) await shot('outcome-reached-rich');
        await press(lighter);
      }
      await compact.waitFor();
    }
    assert.deepEqual(log.failures, []);
    console.log('PASS', key, before ? 'control' : 'candidate');
  } catch (error) {
    await shot('failure');
    console.log(await page.locator('#feed-wheelhouse').innerText().catch(() => 'unavailable'), log.failures);
    throw error;
  } finally {
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) await scene(width, look);
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n');
}
