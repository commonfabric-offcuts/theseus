// Run from either checkout with OUT chromium|webkit [label regex] [--before].
import { launchPinnedWindow } from './pin_action_controls.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['aim.css', 'look.css', 'stack-look.css', 'topic-pins.mjs', 'message-windows.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

// A pinned message currently renders as a plain article without data-read.
// Exercise the selector on each card type alongside the actual rendered card.
function colors(card) {
  // A 100% color-mix and its source may serialize differently.
  const context = document.createElement('canvas').getContext('2d');
  const rgb = color => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].join(',');
  };
  const resolve = (node, value) => {
    const sample = document.createElement('span');
    sample.style.backgroundColor = value;
    node.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return rgb(color);
  };
  const inspect = node => {
    const expected = node.matches('.own-message') ? '#000' :
      node.matches('.agent-card,.person-card') ? 'var(--agent-card)' : 'var(--panel)';
    return { fill: rgb(getComputedStyle(node).backgroundColor), full: resolve(node, expected) };
  };
  const actual = { ...inspect(card), classes: card.className, read: card.hasAttribute('data-read'),
    marked: !!card.querySelector('.unread-mark'), hover: card.matches(':hover') };
  const probes = {};
  for (const kind of ['', 'agent-card agent-green', 'person-card agent-blue', 'own-message']) {
    const copy = document.createElement('article');
    copy.className = 'message-card ' + kind;
    card.after(copy);
    const unread = inspect(copy);
    copy.dataset.read = '';
    probes[kind || 'ordinary'] = { unread, read: inspect(copy) };
    copy.remove();
  }
  return { actual, probes, readFill: resolve(card, 'var(--read-card)') };
}

try {
  const { origin, token, instance_id, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic_id = 't1';
  const { message_id } = committed(await control({ method: 'agent_message', operation_id: 'pier',
    sender: agent, join: true, source: 'topic', topic_id, read: true, divergence_reason: 'Field notes.',
    body: 'The west pier opens at nine. Meet by the ferry gate.' }));
  committed(await api.command({ v: 1, instance_id, operation_id: 'pin-pier', kind: 'topic_pin.set',
    target: { topic_id, message_id }, args: { kind: 'message', pinned: true },
    expected: { authority: { authority_id, authority_epoch } } }));
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const scheme of ['light', 'dark']) {
    const label = [engine, width, look, scheme].join('-');
    if (!new RegExp(filter).test(label)) continue;
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: scheme, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const facts = { label, before, browser: browser.version(), errors: [], states: [] };
    const path = name => join(out, label + '-' + name);
    page.on('pageerror', error => facts.errors.push(error.message));
    try {
      await page.addInitScript(({ look, width }) => {
        localStorage.setItem('theseus-look', look);
        // As in message_window_fit_759_native, allow a fine pointer pop-out
        // at 390px. The viewport and every CSS media query stay unmodified.
        if (width === 390) {
          const media = window.matchMedia.bind(window);
          window.matchMedia = query => media(query === '(min-width: 761px) and (any-pointer: fine)'
            ? '(any-pointer: fine)' : query);
        }
      }, { look, width });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      facts.assets = await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const feed = page.locator('#messages .message-card[data-id="' + message_id + '"]');
      const pin = page.locator('.topic-pin-panel [data-pin-message="' + message_id + '"]');
      const popout = page.locator('[data-window-message="' + message_id + '"]');
      const floating = popout.locator('.message-card[data-id="' + message_id + '"]');
      await feed.waitFor();
      await page.mouse.move(1, 1);
      facts.feed = await feed.evaluate(colors);
      await page.locator('.topic-pin-open').click();
      await pin.waitFor();
      await page.mouse.move(1, 1);
      await page.locator('.topic-pin-panel').screenshot({ path: path('pin.png') });
      await launchPinnedWindow(page);
      await floating.waitFor();
      await page.mouse.move(1, 1);
      for (const state of ['read', 'marked', 'cleared']) {
        const marked = state === 'marked';
        if (state !== 'read') await control({ method: 'mark', operation_id: label + '-' + state,
          message_ids: [message_id], marked });
        await floating.locator('.unread-mark').waitFor({ state: marked ? 'visible' : 'hidden' });
        const badge = popout.locator('.cover-window-new-label');
        await badge.waitFor({ state: marked ? 'visible' : 'hidden' });
        const newPill = await badge.isVisible();
        assert.equal(newPill, marked);
        for (const grey of [false, true]) {
          await page.evaluate(grey => {
            if (grey) document.documentElement.dataset.agentCards = 'grey';
            else delete document.documentElement.dataset.agentCards;
          }, grey);
          const windowCard = await floating.evaluate(colors), pinCard = await pin.evaluate(colors);
          facts.states.push({ state, grey, newPill, windowCard, pinCard });
          assert.equal(windowCard.actual.read, !marked);
          assert.equal(windowCard.actual.marked, marked);
          if (state !== 'cleared') await popout.screenshot({ path: path(state + (grey ? '-grey' : '') + '.png') });
        }
      }
      await popout.locator('.message-window-close').click();
      await popout.waitFor({ state: 'hidden' });
      await page.mouse.move(1, 1);
      await page.evaluate(() => delete document.documentElement.dataset.agentCards);
      await feed.waitFor();
      facts.returned = await feed.evaluate(colors);
      assert.deepEqual(facts.returned.actual, facts.feed.actual, 'returned card regains its feed appearance');
      const ordinary = facts.feed.probes.ordinary;
      assert.equal(ordinary.read.fill, facts.feed.readFill, 'ordinary feed keeps its read fill');
      const agentCard = facts.feed.probes['agent-card agent-green'];
      assert.notEqual(agentCard.read.fill, agentCard.unread.fill, 'feed still tints a read agent card');
      const failures = [];
      for (const { state, grey, windowCard, pinCard } of facts.states) {
        for (const [where, { actual, probes }] of Object.entries({ windowCard, pinCard })) {
          if (actual.fill !== actual.full) failures.push({ state, grey, where, actual });
          for (const [kind, { read, unread }] of Object.entries(probes)) {
            assert.equal(unread.fill, unread.full, kind);
            if (read.fill !== read.full) failures.push({ state, grey, where, kind, read });
          }
        }
      }
      facts.failures = failures;
      assert.notEqual(facts.states[0].windowCard.actual.full, facts.states[1].windowCard.actual.full);
      assert.deepEqual(facts.errors, []);
      if (before) assert.ok(failures.some(f => f.actual && !f.grey), 'control dims the actual pop-out');
      else assert.deepEqual(failures, []);
      console.log(label, 'unexpected fills', failures.length);
    } catch (error) {
      await page.screenshot({ path: path('error.png') }).catch(() => {});
      throw error;
    } finally {
      await writeFile(path('result.json'), JSON.stringify(facts, null, 2));
      await page.close();
    }
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
