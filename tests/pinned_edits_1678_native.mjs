// Run this file from each checkout to exercise its own HTTP fixture and verify its served assets.
// node tests/pinned_edits_1678_native.mjs OUT chromium|webkit control|candidate [one-label]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode, only] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine) && ['control', 'candidate'].includes(mode));
const candidate = mode === 'candidate';
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css', 'aim.css', 'pane-keys.mjs', 'message-menu.mjs', 'message-changes.mjs', 'edit-echo.mjs', 'marks.mjs']);
const rows = [];
await mkdir(out, { recursive: true });
const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });

async function sample(control) {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic_id = 't1';
  const post = async (sender, body, options) => {
    const result = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      sender, topic_id, read: true, join: true, body, ...options });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const root = await post('person', 'Harbor rates', { whole_topic: true });
  const id = await post(agent, 'The rate is 0.4%, ready today.', { reply_to: root,
    reply_without_quote: 'The rate applies to the whole harbor.' });
  const source = await control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id } } });
  const edit = await control({ method: 'agent_edit', operation_id: crypto.randomUUID(),
    sender: agent, message_id: id, body: source.body.replace('0.4%', '0.3%') });
  assert.equal(edit.status, 'committed', JSON.stringify(edit));
  for (const [kind, message_id] of [['dossier', root], ['message', id]]) {
    const pin = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'topic_pin.set', target: { topic_id, message_id }, args: { kind, pinned: true },
      expected: { authority: { authority_id, authority_epoch } } });
    assert.equal(pin.status, 'committed', JSON.stringify(pin));
  }
  return { origin, root, id, instance_id, actor };
}

async function exercise(page, row, { origin, root, id, instance_id, actor }, width, look) {
  const phone = width === 390;
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => row.errors.push(error.message));
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  await page.goto(origin + '/?topic=t1');
  const pin = kind => page.locator('#topic-pins .topic-pin[data-kind="' + kind + '"]');
  const pinned = kind => pin(kind).locator('[data-pin-message="' + id + '"]');
  const feed = page.locator('#messages .message-card[data-id="' + id + '"]');
  const button = card => card.locator(':scope > .message-author .message-changes-toggle');
  const press = async node => {
    await node.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    if (phone) await node.tap();
    else await node.click();
  };
  const shot = name => page.screenshot({ path: out + '/' + row.label + '-' + name + '.png' });
  await feed.waitFor();
  row.assets = await verifyPencilBuild(page, build);
  assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.dataset.look]), [width, look]);
  if (await feed.locator('.stack-who').isVisible()) await press(feed.locator('.stack-who'));
  await button(feed).waitFor();
  const card = pinned('message'), dossier = pinned('dossier');
  await press(pin('message').locator('.topic-pin-open'));
  await card.waitFor();
  const view = async (copy, shown, withToggle = true) => {
    const reader = copy === page;
    const text = reader ? page.locator('#source-body') : copy.locator(':scope > .message-preview');
    const toggle = reader ? page.locator('#reader-origin .message-changes-toggle') : button(copy);
    assert.equal(await text.locator('del.struck-words').count(), Number(shown));
    assert.equal(await text.locator('ins.added-words').count(), Number(shown));
    assert.match(await text.textContent(), /0\.3%/);
    if (shown) assert.match(await text.locator('del').textContent(), /0\.4%/);
    else assert.doesNotMatch(await text.textContent(), /0\.4%/);
    if (!withToggle) return assert.equal(await toggle.count(), 0);
    assert.equal(await toggle.getAttribute('aria-label'), shown ? 'Accept changes' : 'Show changes');
    assert.equal(await toggle.getAttribute('aria-pressed'), String(!shown));
  };
  const focus = async toggle => assert.ok(await toggle.evaluate(el => document.activeElement === el), 'retained focus ' + await page.evaluate(() => document.activeElement.outerHTML.slice(0,170)));
  const frame = async name => {
    await card.evaluate(async el => {
      await document.fonts.ready;
      window.scrollBy({ top: el.getBoundingClientRect().top - 134, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await shot(name);
  };
  await view(feed, true);
  await view(card, true, candidate);
  await frame('shown');
  if (!candidate) {
    await press(button(feed));
    await view(feed, false);
    await view(card, true, false);
    await frame('stale');
    row.reproduced = true;
    return;
  }

  const checkByline = async copy => {
    const author = copy.locator(':scope > .message-author');
    assert.match(await author.innerText(), /revised /);
    await author.locator('.message-edited time').waitFor();
    const bounds = await button(copy).boundingBox();
    assert.ok(bounds.width >= (phone ? 44 : 24) && bounds.height >= (phone ? 44 : 24));
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    assert.ok(await author.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    return bounds;
  };
  row.message = await checkByline(card);
  await press(button(card));
  await focus(button(card));
  assert.equal(await page.locator('#reader[open], [role=menu]:visible').count(), 0);
  await view(card, false);
  await view(feed, false);
  await frame('accepted');
  await press(pin('dossier').locator('.topic-pin-open'));
  await dossier.waitFor();
  row.dossier = await checkByline(dossier);
  const clean = pin('dossier').locator('[data-pin-message="' + root + '"]');
  await clean.waitFor();
  assert.equal(await button(clean).count(), 0);
  const synced = async shown => {
    for (const copy of [card, dossier, feed]) await view(copy, shown);
    assert.equal(await page.locator('[role=menu]:visible').count(), 0);
  };
  await synced(false);
  for (const copy of [card, dossier, feed]) {
    await button(copy).press('Enter');
    await focus(button(copy));
    await synced(true);
    await button(copy).press('Space');
    await focus(button(copy));
    await synced(false);
  }
  await press(button(dossier));
  await focus(button(dossier));
  await synced(true);
  await shot('dossier');
  await press(button(feed));
  await focus(button(feed));
  await synced(false);

  const history = card.locator('.message-edit-history-button');
  await press(history);
  await card.locator('.message-edit-history-revision').waitFor();
  assert.ok(await history.evaluate(el => {
    const id = el.getAttribute('aria-controls');
    return document.querySelectorAll('#' + CSS.escape(id)).length === 1 &&
      el.closest('[data-pin-message]').contains(document.getElementById(id));
  }));
  await press(history);
  assert.equal(await history.getAttribute('aria-expanded'), 'false');
  const author = feed.locator(':scope > .message-author');
  const bar = page.locator('.message-bar:visible');
  await author.scrollIntoViewIfNeeded();
  if (phone) {
    if (!await feed.evaluate(el => el.classList.contains('lit')) || !await bar.count()) await author.locator('.message-time time').tap();
  } else await author.hover();
  await feed.and(page.locator('.lit')).waitFor();
  await synced(false);
  await press(bar.locator('[data-act=more]'));
  await press(page.locator('.message-menu-list:visible [data-menu-key=open-reader]'));
  const reader = page.locator('#reader-origin .message-changes-toggle');
  await reader.waitFor();
  await view(page, false);
  await press(reader);
  await synced(true);
  await view(page, true);
  await reader.press('Enter');
  await focus(reader);
  await synced(false);
  await view(page, false);
  await press(page.locator('#reader-close'));
  const key = JSON.stringify(['aim-next', instance_id, actor, 'message-changes', id]);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), '2');
  await page.reload();
  await card.waitFor();
  await dossier.waitFor();
  await button(feed).waitFor();
  await synced(false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  row.persisted = true;
  assert.deepEqual(row.errors, []);
}

try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (only && only !== label) continue;
    const row = { label, version: browser.version(), errors: [] };
    rows.push(row);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    let page;
    try {
      const data = await sample(control);
      page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 940 }, isMobile: width === 390,
        hasTouch: width === 390, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
      await exercise(page, row, data, width, look);
      console.log(label, 'passed');
    } catch (error) {
      console.error(label, row.errors, await page?.locator('#topic-pins').innerText({ timeout: 1000 }).catch(() => ''));
      await page?.screenshot({ path: out + '/' + label + '-error.png' }).catch(() => {});
      throw error;
    } finally {
      await page?.close();
      fixture.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null });
      assert.equal(errors(), '');
      await writeFile(out + '/' + engine + '.json', JSON.stringify(rows, null, 2));
    }
  }
  assert.equal(rows.length, only ? 1 : 4);
} finally {
  await browser.close();
}
