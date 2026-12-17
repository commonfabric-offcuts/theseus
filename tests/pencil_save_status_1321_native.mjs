import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const build = pencilBuild(['inline-composer.mjs', 'sheet-dense.css', 'one-dossier-workflow.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const errors = [];
const longName = 'Bartholomew Alexander Montclair';
const full = 'Saved on this device — saving to Theseus…';
const short = 'Saved on this device';
let browser;
try {
  const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set',
    target: {}, args: { enabled: true }, expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed', JSON.stringify(order.error));
  await control({ method: 'actor_name', actor_id: agent, name: longName });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) {
    const topic_id = 'save-' + look;
    const [topic] = await control({ method: 'navigation_topics',
      topics: [{ id: topic_id, title: 'Station notes', participants: [agent] }] });
    assert.equal(topic.status, 'committed');
    const root = topic.result.message_id;
    const arrival = await control({ method: 'agent_message', operation_id: randomUUID(), topic_id,
      whole_topic: true, body: 'The station is open.', post_args: {
        intent: 'tell', addressees: [actor], reply_to: root, reply_without_quote: 'A new station report.',
      } });
    assert.equal(arrival.status, 'committed');
    const restored = 'The morning report is ready.';
    const draft = await control({ method: 'private_writing', operation_id: randomUUID(),
      topic_id, message_id: root, kind: 'reply', body: restored });
    assert.equal(draft.status, 'committed');
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('[data-single-dossier-view] [data-center-dossier][data-dossier="' + root + '"]').waitFor();
    await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const sheet = page.locator('#new-message-sheet');
    const reply = sheet.locator('#inline-center-dossier-reply .card-reply-composer');
    const field = reply.locator('textarea[id$="-writing-body"]');
    const who = reply.locator('.who-chip');
    const status = reply.locator('.save-status > [role=status]');
    await page.locator('#new-message').click();
    await field.waitFor();
    assert.equal(await field.inputValue(), restored);
    async function toggleRecipient() {
      await who.click();
      await reply.locator('[id$="-recipient-chips"] button[data-name="' + agent + '"]').click();
      await reply.locator('[id$="-who-done"]').click();
    }
    if (!(await who.textContent()).includes(longName)) await toggleRecipient();
    assert.ok((await who.textContent()).includes(longName));
    async function whileSaving(words, inspect) {
      await reply.locator('.save-status > [data-save=saved]').waitFor();
      // Let the real local save finish, then hold only the remote write.
      const held = Promise.withResolvers();
      await page.route('**/api/command', async route => {
        if (route.request().postDataJSON()?.kind === 'draft.save') await held.promise;
        await route.continue();
      });
      try {
        const saving = page.waitForRequest(req => req.url().endsWith('/api/command') && req.postDataJSON()?.kind === 'draft.save');
        await field.fill(words);
        await saving;
        await status.evaluate(node => node.getAnimations().find(a => a.animationName === 'sheet-say-saving')?.finish());
        assert.equal(await status.textContent(), full);
        await inspect();
        assert.equal(await reply.getByRole('status', { name: full, exact: true }).count(), 1);
      } finally {
        held.resolve();
        await page.unrouteAll({ behavior: 'wait' });
      }
      await reply.locator('.save-status > [data-save=saved]').waitFor();
      assert.equal(await status.getAttribute('aria-label'), 'Saved to Theseus');
    }
    await whileSaving(restored + ' Please check the figures.', async () => {
      // Drag through the desktop width range and back without changing
      // the draft, so only the available row width selects the wording.
      const edge = sheet.locator('.composer-edge[data-edge=right]');
      const initial = await edge.boundingBox();
      const seen = new Set();
      await page.mouse.move(initial.x + initial.width / 2, initial.y + initial.height / 2);
      await page.mouse.down();
      try {
        for (const delta of [0, -32, -64, -96, -128, -160, -196, 0]) {
          await page.mouse.move(initial.x + initial.width / 2 + delta, initial.y + initial.height / 2);
          const line = await checkStatus(status, look + ' drag ' + delta);
          if (!seen.has(line)) {
            const mode = line === full ? 'full' : line === short ? 'short' : 'glyph';
            await sheet.screenshot({ path: out + '/' + engine + '-' + look + '-' + mode + '.png', animations: 'disabled' });
            seen.add(line);
          }
        }
      } finally {
        await page.mouse.up();
      }
      assert.deepEqual(seen, new Set([full, short, '']));
      await narrow(status, 'reply');
      for (const [width, open] of [[1440, true], [1024, true], [1024, false], [1440, false]]) {
        await page.setViewportSize({ width, height: 900 });
        if (!open && width === 1024) await sheet.locator('#new-message-close').press('Enter');
        if (!open) await sheet.scrollIntoViewIfNeeded();
        const label = [engine, look, width, open ? 'sheet' : 'feed'].join('-');
        await sheet.screenshot({ path: out + '/' + label + '.png', animations: 'disabled' });
        await checkStatus(status, label);
        await status.hover();
        await checkStatus(status, label + ' hover');
        await page.mouse.move(0, 0);
      }
    });
    await status.hover();
    await checkStatus(status, look + ' saved hover', 'Saved to Theseus');
    await sheet.screenshot({ path: out + '/' + engine + '-' + look + '-saved-hover.png', animations: 'disabled' });
    await toggleRecipient();
    assert.equal(await reply.locator('.compose-head .send-word').textContent(), 'Send');
    await whileSaving(restored + ' Updated figures attached.', async () => {
      await sheet.scrollIntoViewIfNeeded();
      await checkStatus(status, look + ' Send');
      await sheet.screenshot({ path: out + '/' + engine + '-' + look + '-send.png', animations: 'disabled' });
    });
    await page.locator('#new-message').click();
    await page.locator('#inline-kind-message').click();
    await sheet.locator('#inline-who-chip').click();
    await sheet.locator('#inline-recipient-chips button[data-name="' + agent + '"]').click();
    await sheet.locator('#inline-who-done').click();
    const saved = sheet.locator('#inline-save-state[data-save=saved]');
    await saved.waitFor();
    await narrow(saved, 'dossier');

    // The desktop grip stops at 760. Reproduce the space available beside
    // a docked Notebook without changing the recipient or the draft.
    async function narrow(target, kind) {
      for (const width of [610, 586]) {
        await sheet.evaluate((el, width) => {
          el.style.minWidth = '0';
          el.style.maxWidth = width + 'px';
        }, width);
        assert.ok(Math.abs((await sheet.boundingBox()).width - width) < 1);
        await target.hover();
        await checkStatus(target, kind + ' ' + width, kind === 'reply' ? full : 'Saved to Theseus');
        const chip = await target.evaluate(node => {
          const button = node.closest('.compose-head').querySelector('.who-chip');
          const arrow = getComputedStyle(button, '::before'), style = getComputedStyle(button);
          const room = parseFloat(style.paddingInlineEnd) - parseFloat(arrow.insetInlineEnd);
          return button.clientWidth >= 60 && button.scrollWidth > button.clientWidth &&
            style.display === 'block' && style.textOverflow === 'ellipsis' && arrow.position === 'absolute' &&
            parseFloat(arrow.width) > 0 && room >= parseFloat(arrow.width);
        });
        assert.ok(chip, kind + ' keeps the recipient arrow and truncates the name inside the button at ' + width);
        await sheet.screenshot({ path: out + '/' + [engine, look, kind, width].join('-') + '.png', animations: 'disabled' });
      }
      await sheet.evaluate(el => { el.style.removeProperty('min-width'); el.style.removeProperty('max-width'); });
      await page.mouse.move(0, 0);
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}

// Read the painted line, including any partially clipped word, independently
// of the DOM structure used to expose the complete announcement.
async function checkStatus(status, label, expected = full) {
  const measured = await status.evaluate(node => {
    const head = node.closest('.compose-head');
    const box = el => {
      const { left, right, top, bottom, width } = el.getBoundingClientRect();
      return { left, right, top, bottom, width };
    };
    const dialog = node.closest('#new-message-sheet');
    const edge = box(dialog), close = box(dialog.querySelector('#new-message-close'));
    const status = box(node), host = box(node.parentElement);
    const who = box(head.querySelector('.who-chip')), to = box(head.querySelector('.to-note'));
    const send = head.querySelector('.compose-send'), action = box(send);
    const intersects = other => other.bottom > status.top && other.top < status.bottom;
    const words = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let line = '', clipped = false;
    while (words.nextNode()) {
      const text = words.currentNode;
      range.selectNodeContents(text);
      const rect = range.getBoundingClientRect();
      if (!intersects(rect)) continue;
      if (rect.left < status.left - 1 || rect.right > status.right + 1) clipped = true;
      line += text.data;
    }
    const glyph = getComputedStyle(node, '::before');
    return {
      inside: host.left >= edge.left && host.right <= edge.right && action.right <= edge.right &&
        (!close.width || (close.right <= edge.right && (!intersects(close) || host.right < close.left))),
      line, clipped, name: node.getAttribute('aria-label'), glyph: parseFloat(glyph.width),
      left: status.left, right: status.right, width: status.width,
      bounded: status.left >= Math.max(who.right, to.right, host.left) - 1 &&
        status.right <= host.right + 1 && (!intersects(action) || host.right < action.left),
      hittable: send.contains(document.elementFromPoint(action.left + action.width / 2, (action.top + action.bottom) / 2)),
    };
  });
  console.log(label, JSON.stringify(measured));
  assert.ok(measured.inside, label + ' keeps status, action and Close inside the sheet');
  assert.ok(measured.bounded && measured.hittable, label + ' keeps the save inside its slot and Send clear');
  assert.ok(measured.glyph > 0 && measured.width >= measured.glyph && !measured.clipped, label + ' fits whole clauses');
  assert.ok(measured.line === '' || measured.line === expected || (expected === full && measured.line === short));
  assert.equal(measured.name, expected);
  return measured.line;
}
