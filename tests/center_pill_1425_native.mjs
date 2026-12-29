// A real send, followed by the very first card action. No synthetic clicks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', only = ''] = process.argv.slice(2);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-menu.mjs', 'reply-pill.mjs', 'one-dossier-workflow.css', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } = await api.bootstrap();
  const setting = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } } });
  assert.equal(setting.status, 'committed');
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const width of [1280, 390, 1440]) for (const look of ['black', 'paper']) {
    const key = width + '-' + look, phone = width === 390, reduced = look === 'paper';
    if (!key.match(only)) continue;
    const topic = 'foot-' + key, other = topic + '-other';
    await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Workshop' }, { id: other, title: 'Travel plans', participants: [agent] },
    ] });
    const note = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      topic_id: other, sender: agent, body: 'The ferry leaves at noon. We can meet on the pier.', whole_topic: true,
      post_args: { intent: 'tell', addressees: [actor], divergence_reason: 'Plan the crossing.' } });
    assert.equal(note.status, 'committed');
    const errors = [];
    let page, center, pill, edit, replyField;
    async function visit(address) {
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 870 },
        hasTouch: phone, isMobile: phone, colorScheme: 'light', reducedMotion: reduced ? 'reduce' : 'no-preference' });
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(8000);
      await page.addInitScript(look => {
        localStorage.setItem('theseus-look', look);
        const send = window.fetch.bind(window);
        const gate = new Promise(resolve => { window.releaseDock = resolve; });
        window.fetch = async (url, init) => {
          if (window.holdDock && new URL(url, location.href).pathname === '/api/view') {
            const { name, args } = JSON.parse(init.body);
            if (name === 'editor_state' && args.source_ref?.kind === 'message') {
              window.heldDock = args.source_ref.id;
              await gate;
            }
          }
          return send(url, init);
        };
        window.morphs = [];
        new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes) {
            if (node.classList?.contains('reply-pill-transition'))
              window.morphs.push(node.getAnimations()[0]?.effect.getTiming().duration);
          }
        }).observe(document, { subtree: true, childList: true });
      }, look);
      center = page.locator('#messages [data-center-dossier] .message-card:visible').first();
      pill = center.locator(':scope > .message-reactions [data-reply-pill]:not([data-edit-pill])');
      edit = center.locator(':scope > .message-reactions [data-edit-pill]');
      replyField = page.locator('#inline-center-dossier-reply textarea[id$="-writing-body"]:visible');
      await page.goto(origin + '/?topic=' + address);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      return verifyPencilBuild(page, build);
    }
    const press = locator => phone ? locator.tap() : locator.click();
    const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png') });
    const light = async () => {
      if (!phone) await center.hover();
      else if (!await pill.isVisible()) await center.tap({ position: { x: 8, y: 21 } });
      await pill.waitFor();
    };
    const pills = [];
    const measurePill = async action => {
      const control = action === 'edit' ? edit : pill;
      if (!phone) await center.hover({ position: { x: 8, y: 21 } });
      await control.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      for (const hover of phone ? [false] : [false, true]) {
        if (hover) await control.hover();
        const metrics = await control.evaluate(button => {
          const label = button.querySelector('.message-reply-label');
          const after = getComputedStyle(label, '::after');
          const icon = button.querySelector('[data-glyph]').getBoundingClientRect();
          const box = button.getBoundingClientRect(), text = label.getBoundingClientRect();
          const shortcut = button.querySelector('kbd')?.getBoundingClientRect();
          return {
            x: box.x, y: box.y, width: box.width, height: box.height,
            hovered: button.matches(':hover'),
            caret: after.content !== 'none' && after.display !== 'none',
            gap: (text.left - icon.right) / parseFloat(getComputedStyle(document.documentElement).fontSize),
            offset: (icon.top + icon.bottom - box.top - box.bottom) / 2,
            center: (icon.left + (shortcut?.width ? shortcut.right : text.right) - box.left - box.right) / 2,
          };
        });
        const name = action + (phone ? '-touch' : hover ? '-hover' : '-rest');
        await shot(name);
        pills.push({ action, hover, ...metrics });
        if (!phone) assert.equal(metrics.hovered, hover);
        assert.ok(Math.abs(metrics.center) < .1 && Math.abs(metrics.gap - .38) < .01, name);
      }
    };
    const checkReply = async (id, expected) => {
      await page.locator('#inline-center-dossier-reply textarea[id="reply-' + id + '-writing-body"]:focus').waitFor();
      assert.equal(await replyField.count(), 1);
      assert.equal(await center.locator('.card-reply-composer').count(), 0);
      assert.equal(await page.locator('#new-message-sheet[open], #reader[open]').count(), 0);
      const box = await page.locator('#inline-composer').evaluate(node => {
        const { top, bottom } = node.getBoundingClientRect();
        return { top, bottom, viewport: innerHeight, ring: getComputedStyle(node).outlineStyle, morphs: window.morphs };
      });
      assert.ok(box.top >= -1 && box.bottom <= box.viewport + 1, JSON.stringify(box));
      assert.equal(box.ring, 'solid');
      assert.deepEqual(box.morphs, reduced ? [] : Array(expected).fill(220));
      await page.locator('.reply-pill-transition').waitFor({ state: 'detached' });
      await page.locator('#inline-composer').evaluate(node =>
        Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))));
      return box;
    };
    try {
      const served = await visit(topic);
      await press(page.locator('#inline-kind-message'));
      const words = 'Can we meet at the ferry terminal before the workshop?';
      await page.locator('#inline-writing-body').fill(words);
      // Keep the dock's fresh editor read pending through the first Edit.
      // The message is real and confirmed, but the page has not settled.
      await page.evaluate(() => { window.holdDock = true; });
      const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
        r.request().postDataJSON()?.kind === 'message.send').then(r => r.json());
      await press(page.locator('#inline-send'));
      const receipt = await sent;
      assert.equal(receipt.status, 'committed');
      const id = receipt.result.message_id;
      await page.locator('#messages [data-center-dossier][data-dossier="' + id + '"]').waitFor();
      await light();
      assert.equal(await center.getAttribute('data-id'), id);
      assert.match(await pill.getAttribute('aria-label'), /^Reply to /);
      assert.equal(await edit.getAttribute('aria-label'), 'Edit');
      await center.locator('.message-reply-slot').evaluate(slot =>
        Promise.all(slot.getAnimations({ subtree: true }).filter(animation => animation.animationName === 'reply-pill-enter')
          .map(animation => animation.finished.catch(() => {}))));
      const replyBox = await pill.boundingBox(), editBox = await edit.boundingBox();
      assert.ok(replyBox.x + replyBox.width <= editBox.x && Math.abs(replyBox.y - editBox.y) <= 1);
      if (phone) assert.ok(editBox.height >= 44 && editBox.width >= 44 && replyBox.height >= 44);
      const editor = center.locator('.message-edit-in-card .message-edit-field');
      for (let i = 0; i < 2; i++) {
        if (i) {
          await light();
          await shot('edit');
        }
        await press(edit);
        await editor.waitFor();
        assert.equal(await editor.evaluate(n => n.value), words);
        assert.equal(await editor.evaluate(n => n === document.activeElement), true);
        if (i) await shot('editing');
        else {
          assert.equal(await page.evaluate(() => window.heldDock), id);
          assert.equal(await replyField.count(), 0);
          await page.evaluate(() => window.releaseDock());
          await replyField.waitFor();
        }
        await page.keyboard.press('Escape');
        await editor.waitFor({ state: 'detached' });
      }
      await light();
      assert.equal(await edit.locator('[data-glyph=pencil]').count(), 1);
      assert.equal(await edit.locator('kbd').isVisible(), false);
      assert.equal(await edit.getAttribute('aria-keyshortcuts'), null);
      await measurePill('edit');
      const editWidth = await edit.evaluate(node => node.offsetWidth);
      await center.focus();
      await page.keyboard.press('r');
      const own = await checkReply(id, 1);
      await shot('shortcut');
      assert.deepEqual(errors, []);
      await page.close();
      await visit(other + '&at=latest');
      const theirs = note.result.message_id;
      await page.locator('#messages [data-center-dossier][data-dossier="' + theirs + '"]').waitFor();
      await light();
      assert.match(await pill.getAttribute('aria-label'), /^Reply to /);
      assert.equal(await pill.getAttribute('aria-keyshortcuts'), 'R');
      assert.equal(await pill.locator('kbd').isVisible(), !phone);
      await measurePill('reply');
      await shot('reply');
      // Start on the Dossier tab to exercise the hidden-to-visible path.
      await press(page.locator('#inline-kind-message'));
      await light();
      await press(pill);
      const first = await checkReply(theirs, 1);
      await shot('focused');
      const draft = 'I will meet you at the pier.';
      await replyField.fill(draft);
      if (!phone) await page.setViewportSize({ width, height: 490 });
      await light();
      // Put the foot near the viewport edge with the sheet below it.
      await center.evaluate(el => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
      await light();
      const clipped = await page.locator('#inline-composer').evaluate(node => node.getBoundingClientRect().bottom > innerHeight);
      assert.equal(clipped, true, 'exercise a dock below the screen');
      await press(pill);
      const second = await checkReply(theirs, 2);
      assert.equal(await replyField.inputValue(), draft);
      assert.deepEqual(errors, []);
      results.push({ key, engine, version: browser.version(), editWidth, pills, own, first, clipped, second, served });
      console.log('Captured', engine, key, editWidth);
    } catch (error) {
      await shot('error');
      console.error(engine, key, errors);
      throw error;
    } finally { await page.close(); }
  }
  assert.ok(results.length);
  // Collect the full set of before/after frames even when the control lacks the Edit fix.
  for (const { key, pills } of results) for (const { action, hover, caret, offset } of pills) {
    const edit = action === 'edit';
    assert.equal(caret, hover && !edit, key + ' ' + action + ' caret');
    assert.ok(Math.abs(offset - (edit ? -1 : 0)) < .1, key + ' ' + action + ' glyph offset ' + offset);
  }
  console.log('PASS', engine, results.length, 'Edit and Reply cases');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
}
