import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

try {
  const { origin, agent } = await control({ method: 'ready' });
  const topic_id = 'swipe-band-check';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
  const posted = await control({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
    operation_id: 'swipe-band-check-post', body: 'Weather log', join: true, read: true,
    divergence_reason: 'An independent fixture dossier.' });
  assert.equal(posted.status, 'committed', JSON.stringify(posted));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme, hasTouch: phone,
      isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#open-dossiers-count').click();
    const popup = page.locator('#open-dossiers-popup');
    const row = popup.locator(`[data-open-dossier="${posted.result.message_id}"]`);
    await row.waitFor();
    // Preview the real band and row fold while the archive command belongs
    // to the following slice. The fixture makes no archive write.
    await row.evaluate(async node => {
      const ui = await import('/dossier-swipe-band.mjs');
      const box = node.closest('.open-dossiers-list');
      const { wheelSwipe, finishRailWheel } = await import('/message-fold-swipe.mjs');
      node.addEventListener('wheel', event => {
        event.stopPropagation();
        wheelSwipe(box, event, () => {
          const archive = () => { box.restoreAfterRefusal = ui.foldDossierRow(node); };
          archive.drag = ui.dossierSwipeBand(node);
          return archive;
        }, across => across < 0, { release: true });
      }, { passive: false });
      box.release = () => finishRailWheel(box);
      box.foldAgain = () => { box.restoreAfterRefusal = ui.foldDossierRow(node); };
    });
    const band = popup.locator('.dossier-swipe-band');
    const wheel = deltaX => row.dispatchEvent('wheel', { deltaX, bubbles: true, cancelable: true });
    await row.focus();
    await wheel(-64);
    await band.waitFor();
    assert.equal(await band.getAttribute('data-ready'), null);
    assert.equal(await row.evaluate(node => node.style.translate), '64px');
    await wheel(-40);
    assert.equal(await band.getAttribute('data-ready'), '');
    assert.equal(await band.textContent(), 'Archive');
    assert.equal(await row.evaluate(node => node.style.translate), '104px');
    await page.screenshot({ path: join(out, `321-${engine}-${width}-${colorScheme}.png`) });
    await popup.locator('.open-dossiers-list').evaluate(box => box.release());
    await row.waitFor({ state: 'hidden' });
    assert.equal(await band.count(), 0, 'plain fold has no slide-out');
    await popup.locator('.open-dossiers-list').evaluate(box => box.restoreAfterRefusal());
    await row.waitFor();
    assert.equal(await row.evaluate(node => node.ownerDocument.activeElement === node), true);
    await popup.locator('.open-dossiers-list').evaluate(box => box.foldAgain());
    const heading = popup.getByRole('heading', { name: 'Open dossiers' });
    await heading.focus();
    await popup.locator('.open-dossiers-list').evaluate(box => box.restoreAfterRefusal());
    assert.equal(await heading.evaluate(node => node.ownerDocument.activeElement === node), true,
      'refusal leaves new focus alone');
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Archive band threshold, plain fold, and refusal focus passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
