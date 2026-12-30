// Run this script from each checkout with OUT chromium|webkit [--before|--menu-only] [--quick|--paper|--narrow].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const menuOnly = flags.includes('--menu-only');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'cover-refresh.mjs', 'dossier-cover.mjs', 'stack-look.css']);
const results = [];
await mkdir(out, { recursive: true });

async function exercise(page, sample, control, phone) {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const commit = async promise => {
    const receipt = await promise;
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const topic_id = 't1';
  const post = (sender, body, extra) => commit(control({ method: 'agent_message', operation_id: crypto.randomUUID(),
    topic_id, source: 'topic', sender, body, ...extra }));
  const { message_id: root } = await post(actor, 'Reopen the waterfront trail', { divergence_reason: 'Isolated trail fixture.' });
  const reply = { reply_to: root, reply_without_quote: 'A route update for the walk.' };
  const { message_id: answer } = await post(agent, 'The west gate opens at nine.', { ...reply, join: true });
  const act = (kind, args) => commit(control({ method: 'stack_act', kind: 'stack.' + kind,
    operation_id: crypto.randomUUID(), sender: agent, message_id: root, args }));
  const stands = 'The west gate is ready. The footbridge still needs a safety check.';
  await act('birth', { nature: 'Build', reply_id: answer, stands, done_when: 'The trail is open to walkers.' });
  await act('cover', { sections: { why: 'Walkers need a safe way to the shore.',
    how: '| Step | State |\n| --- | --- |\n| Mark the trail | Done |\n| Check the bridge | Now |\n| Open the gate | Next |' } });
  const { message_id: picture } = await post(agent, 'Views from the coast.', { ...reply, attachments: [
    { name: 'Cliff.png', png: [176, 114] }, { name: 'Pier.png', png: [146, 90] }, { name: 'Cove.png', png: [160, 111] },
  ] });
  const source = await api.view('source', { source_ref: { kind: 'message', id: picture } });
  const keep_ids = source.attachments.map(file => file.id);
  assert.equal(keep_ids.length, 3);
  const friend = await control({ method: 'emoji_reactor', register: true, topic_id });
  const { message_id: human } = await post(friend, 'I will bring the maps.', reply);
  const item_id = 'field-notes';
  const command = (kind, target, args, expected = {}) => commit(api.command({ v: 1, instance_id,
    operation_id: crypto.randomUUID(), kind, target, args,
    expected: { ...expected, authority: { authority_id, authority_epoch } } }));
  await command('memory.create', { item_id, owner_scope: { kind: 'topic', id: topic_id } },
    { title: 'Field notes', body: 'Bring binoculars.', attachments: [], references: [] }, { item_revision: 0 });
  const pins = [['message', { message_id: answer }], ['cover', { message_id: root }],
    ['picture', { message_id: picture, attachment_id: keep_ids[0] }], ['message', { message_id: root }],
    ['message', { message_id: human }], ['page', { item_id }]];
  for (const [kind, target] of pins) await command('topic_pin.set', { topic_id, ...target }, { kind, pinned: true });
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), sample.look);
  await page.goto(origin + '/?topic=t1&message=' + root + '&land=dossier');
  const strip = page.locator('#topic-pins');
  const press = node => phone ? node.tap() : node.click();
  await page.locator('body[data-ready=true]').waitFor();
  await strip.locator('.topic-pin-open').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  sample.served = await verifyPencilBuild(page, build);
  const more = strip.locator('.topic-pins-more');
  if (await more.isVisible()) await press(more);
  const frame = async phase => {
    assert.ok(await strip.evaluate(node => node.scrollWidth <= node.clientWidth + 1), phase);
    await page.screenshot({ path: join(out, sample.label + '-' + phase + '.png'), animations: 'disabled' });
  };
  const edit = (message_id, body, extra = {}) => commit(control({ method: 'agent_edit', message_id,
    body: '> ' + reply.reply_without_quote + '\n\n' + body, sender: agent, operation_id: crypto.randomUUID(), ...extra }));
  const menuItems = page.getByRole('menuitem');
  const ask = page.getByRole('menuitem', { name: 'Ask for update', exact: true });
  const copy = page.getByRole('menuitem', { name: 'Copy link', exact: true });
  // Refuse one attempt before it reaches the fixture. The retry must go
  // to the real command handler, with the same target and a new operation.
  const updates = [];
  let refuse;
  await page.route('**/api/command', async route => {
    const call = route.request().postDataJSON();
    if (!['message.refresh', 'stack.cover_refresh'].includes(call.kind)) return route.continue();
    updates.push(call);
    if (!refuse) return route.continue();
    refuse.arrived.resolve();
    await refuse.promise;
    await route.fulfill({ json: { v: 1, instance_id, kind: call.kind, operation_id: call.operation_id,
      status: 'rejected', recorded: true, error: { code: 'FIXTURE_REFUSAL', message: 'Please try again.' } } });
  });
  for (const [index, label] of ['card', 'cover', 'picture', 'own', 'human', 'page'].entries()) {
    const row = strip.locator('.topic-pin').nth(index);
    const panel = row.locator('.topic-pin-panel');
    await press(row.locator('.topic-pin-open'));
    await panel.waitFor();
    const image = panel.locator('.topic-pin-picture img');
    const verifyPicture = async (name, width) => {
      await panel.getByRole('button', { name: 'Open ' + name + ' in window', exact: true }).waitFor();
      await image.waitFor();
      assert.equal(await image.evaluate(node => node.naturalWidth), width);
    };
    if (label === 'picture') await verifyPicture('Cliff.png', 176);
    if (label === 'cover') await panel.locator('.dossier-cover').waitFor();
    if (label === 'card') await panel.getByText('The west gate opens at nine.', { exact: false }).last().waitFor();
    const face = panel.locator('.topic-pin-update');
    const geometry = async () => {
      const bounds = await face.evaluate(node => {
        const box = node.getBoundingClientRect(), next = node.nextElementSibling;
        const menu = next.getBoundingClientRect(), head = node.parentElement;
        const icon = head.querySelector('.topic-pin-head-icon').getBoundingClientRect();
        const fold = head.querySelector('.topic-pin-fold').getBoundingClientRect();
        return { words: node.textContent, width: box.width, height: box.height,
          ordered: icon.right <= box.left && menu.right <= fold.left,
          menu: next.className, gap: menu.left - box.right, offset: Math.abs(menu.y + menu.height / 2 - box.y - box.height / 2),
          clipped: node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1 };
      });
      assert.equal(bounds.menu, 'topic-pin-menu');
      assert.ok(bounds.ordered && bounds.gap >= 0 && bounds.gap <= 12 && bounds.offset <= 1 && !bounds.clipped, JSON.stringify(bounds));
      if (phone) assert.ok(bounds.width >= 44 && bounds.height >= 44);
      sample.faces.push({ label, ...bounds });
    };
    if (before || menuOnly || index > 2) assert.equal(await face.count(), 0);
    else {
      await face.filter({ hasText: /^Ask for update$/ }).waitFor();
      await geometry();
      await frame(label + '-idle');
    }
    await press(panel.locator('.topic-pin-menu'));
    await copy.waitFor();
    const entries = await menuItems.allTextContents();
    sample.menus[label] = entries;
    await frame(label + '-menu');
    if (before || index > 2) {
      assert.equal(await ask.count(), 0);
      await page.keyboard.press('Escape');
    } else for (const pass of menuOnly ? [1, 2] : [1, 2, 3, 4]) {
      const direct = pass > 2, contact = updates.length;
      if (!direct) {
        if (pass === 2) await press(panel.locator('.topic-pin-menu'));
        await ask.waitFor();
        assert.equal(await ask.count(), 1, JSON.stringify(entries));
        const positions = await menuItems.evaluateAll(items =>
          items.map(item => item.dataset.menuKey === 'mark-done' ? 'Mark done' : item.textContent.trim()));
        const afterAsk = positions.indexOf('Ask for update') + 1;
        assert.deepEqual(positions.slice(afterAsk, positions.indexOf('Copy link') + 1),
          label === 'cover' ? ['Mark done', 'Copy link'] : ['Copy link']);
      } else {
        refuse = { ...Promise.withResolvers(), arrived: Promise.withResolvers() };
        try {
          if (phone || pass === 3) await press(face);
          else await face.press('Enter');
          await face.locator('time').waitFor();
          await Promise.race([refuse.arrived.promise, page.waitForTimeout(5000).then(() => {
            throw Error('No update command reached the fixture.');
          })]);
          assert.ok(await face.isDisabled());
          await geometry();
          assert.equal(updates.length, contact + 1);
        } finally { refuse.resolve(); refuse = null; }
        await face.filter({ hasText: 'Not sent · Try again' }).waitFor();
        assert.ok(await face.isEnabled());
        await geometry();
        if (pass === 3) await frame(label + '-retry');
      }
      const isCover = label === 'cover';
      const kind = isCover ? 'stack.cover_refresh' : 'message.refresh';
      const revision = isCover ? Number(await panel.locator('.dossier-cover').getAttribute('data-cover-quote-revision')) : pass;
      const sent = page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON()?.kind === kind);
      await press(direct ? face : ask);
      const response = await sent, envelope = response.request().postDataJSON();
      assert.deepEqual(envelope.target, { message_id: pins[index][1].message_id });
      assert.equal(envelope.expected[isCover ? 'cover_revision' : 'message_revision'], revision);
      const accepted = await commit(response.json());
      assert.equal(updates.length, contact + (direct ? 2 : 1));
      if (direct) {
        assert.notEqual(updates[contact].operation_id, envelope.operation_id);
        assert.deepEqual(updates[contact].target, envelope.target);
      }
      if (!menuOnly) {
        await face.locator('time[data-ms="' + accepted.refresh.at_ms + '"]').waitFor();
        assert.match(await face.textContent(), /^Asked · /);
        assert.ok(await face.isDisabled());
        await geometry();
      }
      sample.refresh.push({ label, kind, revision, direct });
      await panel.locator('[data-pending=true]').first().waitFor({ state: 'attached' });
      await panel.locator('.refresh-request-line').filter({ hasText: 'asked' }).first().waitFor();
      if (pass === 1) {
        await frame(label + '-waiting');
        await press(panel.locator('.topic-pin-menu'));
        await ask.waitFor();
        assert.equal(await ask.getAttribute('aria-disabled'), 'true');
        await ask.focus();
        await page.keyboard.press('Enter');
        assert.ok(await ask.isVisible(), 'the muted item keeps the menu open');
        await page.keyboard.press('Escape');
      }
      if (isCover) {
        const stands = ['The footbridge passed inspection.', 'The west gate is open.',
          'Work begins on the lower path.', 'The lower path is ready.'][pass - 1];
        await act('cover', { stands });
        await panel.getByText(stands, { exact: false }).first().waitFor();
      } else if (label === 'card') {
        const body = 'The west gate opens at ' + ['ten', 'noon', 'one', 'two'][pass - 1] + '.';
        await edit(answer, body, { revision: pass });
        await panel.getByText(body, { exact: false }).last().waitFor();
      } else {
        const name = ['Beach.png', 'Harbor.png', 'Trail.png', 'Gates.png'][pass - 1], width = 285 - pass * 25;
        await edit(picture, 'New view ' + pass, { revision: pass, keep_ids, append_images: [{ name, png: [width, 128] }] });
        await verifyPicture(name, width);
        const updated = await api.view('source', { source_ref: { kind: 'message', id: picture } });
        keep_ids.push(updated.attachments.at(-1).id);
      }
      await panel.locator('[data-pending=true]').first().waitFor({ state: 'detached' });
      if (!menuOnly) {
        await face.filter({ hasText: /^Ask for update$/ }).waitFor();
        assert.ok(await face.isEnabled());
      }
      if (pass === 1) await frame(label + '-updated');
    }
    await press(panel.locator('.topic-pin-fold'));
    await panel.waitFor({ state: 'hidden' });
  }
  if (before) return;

  const checkReadOnly = async (indexes, closed) => {
    const view = await page.context().newPage();
    view.setDefaultTimeout(10000);
    view.on('pageerror', error => sample.errors.push(error.stack));
    try {
      await view.goto(origin + '/?topic=t1');
      await view.locator('body[data-ready=true]').waitFor();
      if (closed) await view.locator('#outcome-kept:not([hidden])').waitFor({ state: 'attached' });
      for (const index of indexes) {
        const row = view.locator('#topic-pins .topic-pin').nth(index);
        await press(row.locator('.topic-pin-open'));
        const panel = row.locator('.topic-pin-panel');
        await panel.locator(['[data-pin-message]', '.dossier-cover', '.topic-pin-picture img'][index]).first().waitFor();
        await press(panel.locator('.topic-pin-menu'));
        await view.getByRole('menuitem', { name: 'Copy link', exact: true }).waitFor();
        assert.equal(await panel.locator('.topic-pin-update').count(), 0);
        assert.equal(await view.getByRole('menuitem', { name: 'Ask for update', exact: true }).count(), 0);
        await view.keyboard.press('Escape');
        await press(panel.locator('.topic-pin-fold'));
      }
      await view.waitForLoadState('networkidle');
    } finally { await view.close(); }
  };
  const archive = archived => commit(control({ method: 'topic_state', topic_id, operation_id: crypto.randomUUID(), args: { archived } }));
  await archive(true);
  await checkReadOnly([1], false);
  await archive(false);
  await commit(control({ method: 'item_738_end', state: 'archived', operation_id: crypto.randomUUID() }));
  await checkReadOnly([0, 1, 2], true);
  sample.readOnly = ['archived topic cover', 'closed outcome card, cover and picture'];
}

const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of flags.includes('--narrow') ? [320] : [390, 1280]) for (const look of ['black', 'paper']) {
    if (flags.includes('--quick') && (width !== 390 || look !== 'black')) continue;
    if (flags.includes('--paper') && (width !== 1280 || look !== 'paper')) continue;
    const sample = { label: [engine, width, look].join('-'), version: browser.version(), look,
      menus: {}, refresh: [], faces: [], errors: [] };
    results.push(sample);
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
    const { control, exit, errors } = fixtureControl(child);
    const phone = width <= 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => sample.errors.push(error.stack));
    try {
      await exercise(page, sample, control, phone);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(sample.errors, []);
      console.log(sample.label, 'passed');
    } catch (error) {
      await page.screenshot({ path: join(out, sample.label + '-failure.png') });
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
}
