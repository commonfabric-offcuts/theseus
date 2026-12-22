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
const build = pencilBuild(['aim.css', 'look.css', 'stack-look.css', 'message-menu.mjs', 'topic-pins.mjs', 'message-windows.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

async function widen(page, panel) {
  const drag = async (selector, dx, dy) => {
    const { x, y } = await panel.locator(selector).boundingBox();
    await page.mouse.move(x + 5, y + 8);
    await page.mouse.down();
    await page.mouse.move(x + 5 + dx, y + 8 + dy, { steps: 7 });
    await page.mouse.up();
  };
  await drag('.message-window-header', -300, -100);
  await drag('.message-window-resize', 240, 0);
}

async function checkWindow(panel, card, actions, size) {
  // Wait for the same feed control to move, even when hidden. An empty
  // selection would give a false pass on a newly rendered, icon-only card.
  const pill = card.locator('[data-reply-pill]');
  await pill.waitFor({ state: 'attached' });
  await card.locator(':scope > .message-preview').hover();
  const shown = await pill.isVisible();
  assert.equal(shown, before, 'only the window footer should offer Reply');
  assert.equal(await panel.locator('[data-reply-pill]:visible').count() > 0, before);
  const circles = await actions.locator('.reaction-first[data-thumb-chip],.message-window-reply')
    .evaluateAll(buttons => buttons.map(b => {
      const { width, height } = b.getBoundingClientRect();
      return { width, height, radius: getComputedStyle(b).borderRadius };
    }));
  const circle = { width: size, height: size, radius: '50%' };
  assert.deepEqual(circles, [circle, circle]);
  assert.ok(await actions.locator('.emoji-add').isVisible());
  await actions.locator('.message-window-reply').scrollIntoViewIfNeeded();
  return { shown, circles, windowWidth: (await panel.boundingBox()).width };
}

async function checkFeed(card, touch) {
  const pill = card.locator('[data-reply-pill]');
  if (touch) await card.locator(':scope > .message-reactions').tap();
  else await card.locator(':scope > .message-preview').hover();
  await pill.waitFor();
  assert.equal(await pill.locator('.message-reply-label').textContent(), 'Reply');
  assert.equal(await pill.locator('kbd').isVisible(), !touch);
  const { width, height } = await pill.boundingBox();
  if (touch) {
    assert.ok(width >= 44 && height >= 44);
    assert.equal(await card.locator('[data-card-tool=pop]').isVisible(), false);
  } else {
    assert.equal(await pill.locator('kbd').textContent(), 'R');
    assert.ok(await pill.evaluate(node => {
      const box = node.getBoundingClientRect();
      return [...node.children].every(part => {
        const r = part.getBoundingClientRect();
        return r.width && r.left > box.left && r.right < box.right && r.top < box.y + box.height / 2 && r.bottom > box.y + box.height / 2;
      });
    }));
  }
  return { width, height };
}

try {
  const { origin, token, instance_id, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic_id = 't1';
  const post = async (operation_id, sender, body, parent) => committed(await control({
    method: 'agent_message', operation_id, topic_id, sender, join: true, read: true, whole_topic: true, body,
    post_args: parent ? { reply_to: parent, reply_without_quote: 'About the ferry.' }
      : sender === agent ? { divergence_reason: 'A separate walk.' } : {},
  })).message_id;
  const roots = {};
  for (const kind of ['cover', 'dossier']) {
    const root = await post(kind, kind === 'cover' ? agent : 'person', 'The next ferry is at ten.');
    const reply = await post(kind + '-child', agent, 'Meet by the gate.', root);
    roots[kind] = { root, reply };
  }
  committed(await control({ method: 'stack_act', sender: agent, kind: 'stack.cover',
    message_id: roots.cover.root, operation_id: 'cover-walk', args: { nature: 'Build', stands: 'The ferry is ready.' } }));
  // A cover takes previously unread replies into its window.
  await control({ method: 'mark', operation_id: 'mark-cover', message_ids: [roots.cover.reply], marked: true });
  const message_id = await post('pier', agent, 'The west pier opens at nine. Meet by the ferry gate.');
  committed(await api.command({ v: 1, instance_id, operation_id: 'pin-pier', kind: 'topic_pin.set',
    target: { topic_id, message_id }, args: { kind: 'message', pinned: true },
    expected: { authority: { authority_id, authority_epoch } } }));

  for (const width of [390, 600, 1440]) for (const look of ['black', 'paper']) for (const input of ['mouse', 'touch', 'hybrid']) {
    const touch = input === 'touch', hybrid = input === 'hybrid';
    if (touch && width === 1440 || hybrid && width !== 1440) continue;
    const label = [engine, width, look, input].join('-');
    if (!new RegExp(filter).test(label)) continue;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: touch || hybrid, isMobile: touch,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    const path = name => join(out, label + '-' + name);
    const facts = { label, before, browser: browser.version(), errors: [], cycles: [] };
    page.on('pageerror', error => facts.errors.push(error.message));
    try {
      await page.addInitScript(({ look, width, touch, hybrid }) => {
        localStorage.setItem('theseus-look', look);
        // Relax just the JS launch gate for narrow desktop windows and
        // simulate a secondary mouse on a coarse device. CSS stays native.
        if (hybrid || !touch && width < 761) {
          const media = window.matchMedia.bind(window);
          const gate = hybrid ? '(min-width: 761px)' : '(any-pointer: fine)';
          window.matchMedia = query => media(query === '(min-width: 761px) and (any-pointer: fine)' ? gate : query);
        }
      }, { look, width, touch, hybrid });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      facts.assets = await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(await page.evaluate(() => matchMedia('(pointer:coarse)').matches), touch || hybrid);
      const card = (scope, id) => scope.locator('.message-card[data-id="' + id + '"]');
      const feed = page.locator('#messages');
      const original = card(feed, message_id);
      await original.waitFor();
      if (touch) {
        facts.touch = await checkFeed(original, true);
        await original.screenshot({ path: path('feed.png') });
      } else {
        const panel = page.locator('[data-window-message="' + message_id + '"]');
        const actions = panel.locator('.message-window-footer-actions');
        await page.locator('.topic-pin-open').click();
        for (const cycle of [1, 2]) {
          await launchPinnedWindow(page);
          await panel.waitFor();
          const wide = width === 1440 && cycle === 2;
          if (wide) await widen(page, panel);
          const result = await checkWindow(panel, card(panel, message_id), actions, hybrid ? 44 : 32);
          facts.cycles.push(result);
          if (wide) assert.ok(result.windowWidth >= 600);
          else if (width <= 760) assert.ok(Math.abs(width - result.windowWidth) <= 1);
          await page.mouse.move(1, 1);
          if (cycle === 1 || wide) await panel.screenshot({ path: path(wide ? 'wide.png' : 'popout.png') });
          await actions.locator('.message-window-reply').click();
          const field = panel.locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true });
          await field.waitFor();
          await page.keyboard.press('Escape');
          await field.waitFor({ state: 'hidden' });
          await panel.locator('.message-window-close').click();
          await original.waitFor();
          if (!hybrid) facts.returned = await checkFeed(original, false);
        }
        if (!hybrid) await original.screenshot({ path: path('feed.png') });
        if (!hybrid && width !== 600) for (const [kind, { root, reply }] of Object.entries(roots)) {
          const stack = feed.locator('.reply-stack[data-stack="' + root + '"]');
          const more = stack.locator(':scope > .stack-tools').getByRole('button', { name: 'More for this dossier' });
          await more.focus();
          await more.click();
          await page.getByRole('menuitem', { name: 'Floating window', exact: true }).click();
          const sub = page.locator('[data-window-' + kind + '="' + root + '"]');
          await sub.waitFor();
          if (kind === 'dossier') await sub.locator('.cover-window-record-toggle').click();
          const moved = card(sub, reply);
          facts[kind] = await checkWindow(sub, moved, moved.locator('.message-window-footer-actions'), 32);
          await page.mouse.move(1, 1);
          await sub.screenshot({ path: path(kind + '.png') });
          await sub.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
          await sub.waitFor({ state: 'detached' });
          facts[kind].returned = await checkFeed(card(feed, reply), false);
        }
      }
      assert.deepEqual(facts.errors, []);
      console.log(label, facts.cycles.map(c => [c.windowWidth, c.shown]), Object.keys(facts).filter(k => k in roots));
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
