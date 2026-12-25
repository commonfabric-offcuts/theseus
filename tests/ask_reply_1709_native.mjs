// Run from either checkout with the candidate driver. The fixture serves that checkout's Core and built Web.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const script = fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['whisper-choice.mjs', 'aim.css', 'reader-dense.css']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function check(place, body, expected, explicit = false) {
  const label = [engine, place, explicit ? 'explicit' : expected].join('-');
  if (!new RegExp(filter).test(label)) return;
  const child = spawn('/usr/bin/python3', ['-IB', script]);
  const fixture = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.setDefaultTimeout(8000);
  const report = { label, before, body, browser: browser.version(), errors: [] };
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/command') return;
    const { kind, args } = request.postDataJSON();
    if (kind === 'submission.prepare' || kind === 'draft.save')
      report.submitted = (args.visible_reply ?? args).intent ?? report.submitted;
  });
  const shot = name => page.screenshot({ path: join(out, label + '-' + name + '.png') });
  try {
    const data = await fixture.control({ method: 'ready' });
    const direct = place === 'dm';
    const parent = direct ? data.incoming : data.shared;
    await page.goto(data.origin + '/?topic=' + (direct ? data.dm : 't1'));
    await page.locator('body[data-ready=true]').waitFor();
    report.assets = await verifyPencilBuild(page, build);
    let row;
    if (direct) {
      row = page.locator(`.dm-bubble[data-id="${parent}"]`);
      await row.hover();
    } else if (place === 'person') {
      await page.locator('.person-row[data-person-id="other-reader"]').click();
      await page.locator('#person-waiting').click();
      row = page.locator(`.person-waiting [data-ask="${data.shared}"]`);
    } else {
      const panel = page.locator('.for-you-window');
      await panel.locator('.floating-window-title').click();
      row = panel.locator(`[data-dossier="${data.shared}"]`);
    }
    await row.getByRole('button', { name: direct ? 'Reply' : 'Reply…', exact: true }).click();
    const editor = row.locator('.card-reply-composer');
    const field = editor.locator('textarea[id$="-writing-body"]');
    await field.fill(body);
    await editor.locator('.who-chip').click();
    const audience = editor.locator('[id$="-who-panel"]');
    const ask = audience.locator('button[data-intent="ask"]');
    if (explicit) await ask.click();
    report.preview = await audience.locator('[data-intent][aria-pressed="true"]').getAttribute('data-intent');
    report.chips = await audience.evaluate(panel => {
      const bounds = panel.getBoundingClientRect();
      return [...panel.querySelectorAll('button[data-intent]')].map(chip => {
        const rect = chip.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return { intent: chip.dataset.intent, width: rect.width, panel: bounds.width,
          fits: rect.left >= bounds.left && rect.right <= bounds.right &&
            chip.scrollHeight <= chip.clientHeight + 1 && chip.scrollWidth <= chip.clientWidth + 1,
          reachable: chip.contains(hit) };
      });
    });
    await shot('preview');
    if (!before) {
      assert.equal(report.chips.length, 3);
      assert.ok(report.chips.every(chip => chip.fits && chip.reachable), JSON.stringify(report.chips));
    }
    await audience.getByRole('button', { name: 'Close', exact: true }).click();
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === 'message.send');
    await editor.locator('.compose-send:enabled').click();
    if (place === 'person') await page.locator('#reply-target-confirm[open]').getByText('Send reply', { exact:true }).click();
    const receipt = await (await response).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    report.saved = await fixture.control({ method: 'reply_state', message: receipt.result.message_id });
    const intent = before ? 'ask' : expected;
    const open = intent === 'ask';
    assert.equal(report.preview, intent);
    assert.equal(report.submitted, before || explicit ? 'ask' : direct ? 'tell' : 'reply_default');
    assert.deepEqual(report.saved, { ask: parent, intent, waiting: open ? ['owner'] : [], person: open, feed: open });
    assert.equal(receipt.result.answered_ask?.id, open ? undefined : parent);
    if (!open && !direct) await row.waitFor({ state: 'hidden' });
    await shot('result');
    assert.deepEqual(report.errors, []);
    console.log(label, report.preview, report.submitted, report.saved.intent, report.saved.waiting);
  } catch (error) {
    report.failure = String(error.stack ?? error);
    await shot('failure');
    await writeFile(join(out, label + '.html'), await page.content());
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    await fixture.exit;
    await writeFile(join(out, label + '.json'), JSON.stringify(report, null, 2));
  }
}

try {
  await check('person', 'I want Friday', 'tell');
  await check('feed', 'Friday works', 'tell');
  await check('person', 'Can we do Saturday?', 'ask');
  await check('feed', 'I want Friday', 'ask', true);
  await check('dm', 'Can we do Saturday?', 'tell');
} finally { await browser.close(); }
