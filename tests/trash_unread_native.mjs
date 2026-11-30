import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const build = pencilBuild(['app.mjs', 'archive-trash.mjs', 'stack-feed.mjs']);
const report = { engine, cases: [] };
let browser;

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const view = (name, args) => control({ method: 'agent_view', actor: facts.actor, name, args });
  const cases = [1280, 390].flatMap(width =>
    ['light', 'dark'].map(colorScheme => ({ width, colorScheme, label: width + '-' + colorScheme })));
  await control({ method: 'navigation_topics', topics: cases.map(({ label }) =>
    ({ id: 'trash-new-' + label, title: 'Trash reading ' + label })) });
  const post = async (operation_id, topic_id, body, reply_to = null, read = true) => {
    const receipt = await control({ method: 'agent_message', operation_id, topic_id, sender: facts.agent,
      source: 'topic', body, read, ...(reply_to ? { reply_to, reply_without_quote: 'Synthetic continuation.' }
        : { join: true, divergence_reason: 'Synthetic independent dossier.' }) });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const mark = async (operation_id, message_id, marked = true, revision = 0) => {
    const receipt = await api.command({ v: 1, instance_id: facts.instance_id, operation_id,
      kind: 'message.mark', target: { message_id }, args: { marked },
      expected: { authority: { authority_id, authority_epoch }, mark_revision: revision } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  };
  const trash = async (operation_id, message_id) => {
    const receipt = await api.command({ v: 1, instance_id: facts.instance_id, operation_id,
      kind: 'stack.trash', target: { message_id }, args: { trashed: true },
      expected: { authority: { authority_id, authority_epoch }, trash_revision: 0 } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  };
  const counts = async topic => {
    const [topics, outcomes, attention] = await Promise.all([
      view('workspace_topics', { workspace_id: 'w1' }), view('workspaces', {}), view('attention', {}),
    ]);
    return [topics.items.find(item => item.id === topic).unread,
      outcomes.items.find(item => item.id === 'w1').unread, attention.unread];
  };

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const { width, colorScheme, label } of cases) {
    const phone = width === 390, topic = 'trash-new-' + label;
    const fullPage = label === '1280-light';
    const fillers = [];
    let older, concurrent;
    if (fullPage) {
      older = await post(label + '-older', topic, 'Already on the second page');
      await trash(label + '-trash-older', older);
      for (let index = 0; index < 23; index++) {
        fillers.push(await post(`${label}-filler-${index}`, topic, `Trash filler ${index}`));
      }
      concurrent = await post(label + '-concurrent', topic, 'Concurrent Trash move');
    }
    const root = await post(label + '-root', topic, 'Dossier going to Trash');
    await post(label + '-child', topic, 'A reply already read', root);
    const other = await post(label + '-other', topic, 'Dossier that stays visible');
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(facts.origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const served = await verifyPencilBuild(page, build);
      const baseline = await counts(topic);
      const card = page.locator('#messages .message-card[data-id="' + root + '"]');
      const dossier = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
      const otherCard = page.locator('#messages .message-card[data-id="' + other + '"]');
      await card.waitFor();
      await otherCard.waitFor();
      if (phone) {
        await dossier.locator('.stack-who').first().tap();
        await dossier.locator('[data-tool=menu]').tap();
      } else await card.click({ button: 'right', position: { x: 30, y: 17 } });
      const move = page.getByRole('menuitem', { name: 'Move to trash', exact: true });
      await move.waitFor();
      await mark(label + '-mark-root', root);
      await mark(label + '-mark-other', other);
      assert.deepEqual(await counts(topic), baseline.map(count => count + 2));
      const response = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON()?.kind === 'stack.trash');
      if (phone) await move.tap(); else await move.click();
      const trashReceipt = await (await response).json();
      assert.equal(trashReceipt.status, 'committed');
      assert.equal(trashReceipt.result.cleared_new.marks, 1);
      assert.deepEqual(await counts(topic), baseline.map(count => count + 1));
      assert.equal((await view('topic_unread', { topic_id: topic })).oldest_unread.id, other);
      await card.waitFor({ state: 'hidden' });
      await otherCard.waitFor();
      for (const [index, id] of fillers.entries()) await trash(`${label}-trash-filler-${index}`, id);
      if (phone) await page.locator('#rail-open').tap();
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') === 'false') {
        if (phone) await disclosure.tap(); else await disclosure.click();
      }
      const unread = page.locator('#outline a[data-topic-id="' + topic + '"] .unread-count[data-lands]')
        .filter({ hasText: new RegExp(`^${baseline[0] + 1}$`) }).first();
      await unread.waitFor();
      assert.equal(await unread.textContent(), String(baseline[0] + 1));
      if (phone) await unread.tap(); else await unread.click();
      await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, other);
      if (phone) await page.locator('#things-open').tap();
      const summary = page.locator('#things .archive-trash > summary');
      if (!await summary.evaluate(element => element.parentElement.open)) {
        if (phone) await summary.tap(); else await summary.click();
      }
      const row = page.locator('#things .archive-trash li[data-id="' + root + '"]');
      const trashCount = async () => (await view('dossier_trash', { topic_id: topic, limit: 26 })).items
        .find(item => item.message_id === root).unread;
      await row.waitFor();
      assert.equal(await row.locator('.shelf-new').count(), 0);
      const later = await post(label + '-later', topic, 'Reply received while in Trash', root, false);
      await row.getByText('1 new', { exact: true }).waitFor();
      assert.equal(await trashCount(), 1);
      await page.screenshot({ path: join(out, label + '.png'), animations: 'disabled' });

      const action = row.getByRole('button');
      const originalRow = await row.elementHandle();
      await action.focus();
      if (fullPage) {
        assert.equal(await row.evaluate(element => element === element.parentElement.lastElementChild), true);
        await trash(label + '-shift-page', concurrent);
        const shifted = await view('dossier_trash', { topic_id: topic, limit: 24 });
        assert.equal(shifted.items.some(item => item.message_id === root), false);
      }
      const { seq } = await view('source', { source_ref: { kind: 'message', id: later } });
      const read = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: label + '-read-later',
        kind: 'topic.read_through', target: { topic_id: topic }, args: { from_seq: seq, seq },
        expected: { authority: { authority_id, authority_epoch } } });
      assert.equal(read.status, 'committed', JSON.stringify(read));
      assert.equal(await trashCount(), 0);
      await row.locator('.shelf-new').waitFor({ state: 'hidden' });
      assert.equal(await action.getAttribute('aria-label'), 'Actions for Dossier going to Trash');

      await mark(label + '-mark-later', later);
      assert.equal(await trashCount(), 1);
      await row.getByText('1 new', { exact: true }).waitFor();
      await mark(label + '-clear-later', later, false, 1);
      await row.locator('.shelf-new').waitFor({ state: 'hidden' });
      assert.equal(await row.evaluate((element, original) => element === original, originalRow), true);
      assert.equal(await action.evaluate(element => element === element.ownerDocument.activeElement), true);
      assert.equal(await summary.evaluate(element => element.parentElement.open), true);
      if (fullPage) {
        await page.locator('#things .archive-trash').getByRole('button', { name: 'Show more trashed dossiers' }).click();
        await page.locator('#things .archive-trash li[data-id="' + older + '"]').waitFor();
        assert.equal(await row.locator('.shelf-new').count(), 0);
      }

      assert.deepEqual(errors, []);
      report.cases.push({ label, served, fullPage });
      console.log('PASS', label);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });
