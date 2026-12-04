import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, topic_id = `rail-shortcuts-${width}`, label = `${width}-${colorScheme}`;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    page.setDefaultTimeout(12000);
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Survey desk' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: `${topic_id}-${++serial}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, extra = {}) => commit({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
      body, read: true, divergence_reason: 'An independent test dossier.', ...extra });
    const creek = await post('Creek crossing', { join: true });
    const trail = await post('North trail');
    const marker = await post('Survey marker');
    const kept = await post('Kept map');
    await commit({ method: 'stack_act', sender: actor, message_id: kept.message_id,
      kind: 'message.star', args: { starred: true } });
    await commit({ method: 'stack_act', sender: actor, message_id: kept.message_id,
      kind: 'stack.aside', args: { through: kept.seq, clear_new: true } });
    const writes = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') writes.push(request.postDataJSON());
    });
    const after = async (act, kind = 'stack.batch') => {
      const receipt = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON()?.kind === kind);
      await act();
      const response = await receipt;
      return { envelope: response.request().postDataJSON(), receipt: await response.json() };
    };
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#things-open').tap();
    const rail = page.locator('#things');
    const section = rail.locator('.things-sec[data-key=dossiers]');
    const row = dossier => rail.locator(`button[data-open-dossier="${dossier.message_id}"]`);
    const notice = rail.locator('.dossier-set-notice');
    const toast = page.locator('.kept-dossier-toast');
    const press = locator => phone ? locator.tap() : locator.click();
    const capture = name => page.screenshot({ path: join(out, `${label}-${name}.png`), animations: 'disabled' });
    const undo = async act => {
      const { receipt } = await after(act, 'stack.batch_undo');
      assert.equal(receipt.status, 'committed');
      await notice.getByText('Put back the dossier set.', { exact: true }).waitFor();
    };
    const undoToast = () => press(toast.getByRole('button', { name: 'Undo ⌘Z', exact: true }));
    const beforeHeader = writes.filter(request => request.kind === 'stack.batch').length;
    await row(creek).waitFor();
    const header = section.locator('summary');
    await header.press('Meta+ArrowLeft');
    assert.equal(await section.evaluate(node => node.open), false);
    await header.press('Meta+ArrowRight');
    assert.equal(await section.evaluate(node => node.open), true);
    await row(creek).press('Meta+ArrowLeft');
    assert.equal(await section.evaluate(node => node.open), true);
    assert.equal(writes.filter(request => request.kind === 'stack.batch').length, beforeHeader);

    const archived = await after(() => row(trail).press('Meta+ArrowRight'));
    assert.equal(archived.receipt.status, 'committed');
    assert.equal(archived.envelope.args.act, 'stack.aside');
    assert.equal(archived.envelope.args.clear_new, true);
    assert.deepEqual(archived.envelope.args.targets.map(target => target.message_id), [trail.message_id]);
    await row(trail).waitFor({ state: 'detached' });
    const rowList = section.locator('.open-dossiers-rows');
    if (phone) {
      assert.equal(await rowList.evaluate(list => list.getAnimations({ subtree: true }).length), 0);
    } else {
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#things .open-dossiers-rows > li'))
        .some(row => row.getAnimations().length > 0));
    }
    await undo(() => press(notice.getByRole('button', { name: 'Undo', exact: true })));
    await row(trail).waitFor();

    const trashed = await after(() => row(creek).press('Meta+Backspace'));
    assert.equal(trashed.receipt.status, 'committed');
    assert.equal(trashed.envelope.args.act, 'stack.trash');
    assert.deepEqual(trashed.envelope.args.targets.map(target => target.message_id), [creek.message_id]);
    await toast.getByText('Moved “Creek crossing” to Trash', { exact: true }).waitFor();
    await capture('trash');
    await undo(() => page.keyboard.press('Meta+z'));
    await row(creek).waitFor();

    await row(creek).click({ modifiers: ['Shift'] });
    await row(trail).click({ modifiers: ['Meta'] });
    const batch = await after(() => row(trail).press('Meta+Backspace'));
    assert.equal(batch.receipt.status, 'committed');
    assert.equal(batch.envelope.args.act, 'stack.trash');
    assert.deepEqual(new Set(batch.envelope.args.targets.map(target => target.message_id)),
      new Set([creek.message_id, trail.message_id]));
    await toast.getByText('Moved 2 dossiers to Trash', { exact: true }).waitFor();
    await capture('set-trash');
    await undo(undoToast);
    await row(trail).waitFor();

    const beforeKept = writes.filter(request => request.kind === 'stack.batch').length;
    await row(kept).press('Meta+ArrowRight');
    assert.equal(writes.filter(request => request.kind === 'stack.batch').length, beforeKept);
    const keptTrash = await after(() => row(kept).press('Meta+Backspace'));
    assert.equal(keptTrash.receipt.status, 'committed');
    await toast.getByText('Moved “Kept map” to Trash', { exact: true }).waitFor();
    await undo(undoToast);
    await row(kept).waitFor();
    assert.equal(await row(kept).getAttribute('data-kept'), '');

    const beforeTyping = writes.filter(request => request.kind === 'stack.batch').length;
    await rail.evaluate(node => {
      const editor = document.createElement('input');
      editor.id = 'shortcut-writing-probe';
      editor.value = 'typing';
      node.querySelector('.things-head').append(editor);
      editor.focus();
    });
    const editor = page.locator('#shortcut-writing-probe');
    await editor.press('Meta+ArrowRight');
    await editor.press('Meta+Backspace');
    assert.equal(writes.filter(request => request.kind === 'stack.batch').length, beforeTyping);
    await editor.evaluate(node => node.remove());

    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      const target = request.args?.targets?.[0];
      if (request.kind !== 'stack.batch' || target?.message_id !== marker.message_id) return route.continue();
      target.revision++;
      await route.continue({ postData: JSON.stringify(request) });
    });
    const refused = await after(() => row(marker).press('Meta+Backspace'));
    assert.equal(refused.receipt.status, 'rejected');
    await notice.getByText(/Nothing changed/).waitFor();
    assert.equal(await row(marker).evaluate(button => document.activeElement === button), true);
    assert.equal(await notice.getByRole('button').count(), 0);
    await page.close();
    console.log(`${engine} ${label}: rail header, focused and selected shortcuts, editor, refusal and Undo passed.`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
