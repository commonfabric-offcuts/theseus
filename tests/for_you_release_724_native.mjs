import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];
const cases = [
  { theme: 'Bookends', engine: chromium, scheme: 'light', phone: false },
  { theme: 'Paper', engine: webkit, scheme: 'dark', phone: false },
  { theme: 'Phone without For you', engine: webkit, scheme: 'light', phone: true },
];
for (const { theme, engine, scheme, phone } of cases) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { item, preview, go } = await fixture.control({ method: 'dossier-wait-counts' });
    const page = await browser.newPage({ viewport: { width: phone ? 390 : 1280, height: 880 },
      colorScheme: scheme, hasTouch: phone, reducedMotion: 'reduce' });
    const errors = [];
    let changingDocument = false, departureCancellations = 0;
    const loadDocument = async action => {
      changingDocument = true;
      try {
        await action();
        await page.locator('body[data-ready=true]').waitFor();
      } finally { changingDocument = false; }
    };
    page.on('pageerror', error => {
      // WebKit reports an aborted fetch this way when the old document leaves.
      if (engine === webkit && changingDocument && /\/api\/view due to access control checks\.$/.test(error.message))
        ++departureCancellations;
      else errors.push(error.message);
    });
    page.setDefaultTimeout(15000);
    if (phone) {
      const reads = [];
      page.on('request', request => {
        if (request.url().endsWith('/api/view') && request.postDataJSON()?.name === 'for_you') reads.push(request.url());
      });
      assert.equal((await fixture.control({ method: 'record-dossier-preview-release', item })).recorded, true);
      await loadDocument(() => page.goto(origin + '/?topic=t1'));
      assert.equal(await page.locator('.for-you-window, .for-you-chip, #for-you-sheet').count(), 0);
      assert.deepEqual(reads, []);
      assert.deepEqual(errors, []);
      results.push({ theme, engine: engine.name(), forYouReads: reads.length });
      continue;
    }
    await loadDocument(() => page.goto(origin + '/?topic=t1'));
    if (theme === 'Paper') await page.getByRole('button', { name: 'Paper', exact: true }).click();
    const panel = page.locator('.for-you-window');
    const heading = panel.locator('.floating-window-title');
    const name = panel.locator('.floating-window-name');
    const peek = panel.locator('.floating-window-byline');
    const list = panel.locator('.for-you-list-row');
    const release = panel.locator('[data-release-item="' + item + '"]');
    const ask = panel.locator('[data-dossier="' + go + '"]');
    await heading.click();
    await panel.getByText('Review the revised mock', { exact: true }).waitFor();
    assert.equal(await release.count(), 0);
    assert.equal((await fixture.control({ method: 'record-dossier-preview-release', item })).recorded, true);
    await release.getByText(item + ' is live in Release 9', { exact: true }).waitFor();
    assert.equal(await release.count(), 1);
    const link = release.locator('a.for-you-dossier');
    const href = new URL(await link.getAttribute('href'), origin);
    assert.equal(href.searchParams.get('message'), preview);
    assert.equal(href.searchParams.get('land'), 'dossier');
    assert.deepEqual(await release.getByRole('button').allTextContents(), ['OK']);
    assert.equal(await name.textContent(), 'For you · 4');
    assert.equal(await list.count(), 5);
    assert.equal((await peek.textContent()).trim(), '— ' + item + ' is live in Release 9');
    assert.equal((await page.locator('#outline-only-waiting').textContent()).trim(), '4 waiting on you');
    await heading.click();
    await page.screenshot({ path: join(output, theme + '-folded.png') });
    await heading.click();

    const drag = async (handle, y) => {
      const box = await handle.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, y, { steps: 8 });
      await page.mouse.up();
    };
    await drag(heading, 56);
    await drag(panel.locator('.floating-window-grip'), 845);
    await page.screenshot({ path: join(output, theme + '-release.png') });
    const waits = panel.getByRole('button', { name: 'Hide this dossier until its cover changes' });
    while (await waits.count()) {
      const row = waits.first().locator('xpath=../../..');
      const dossier = await row.getAttribute('data-dossier');
      await waits.first().click();
      await panel.locator('[data-dossier="' + dossier + '"]').waitFor({ state: 'detached' });
    }
    await panel.getByText('For you', { exact: true }).waitFor();
    assert.equal((await peek.textContent()).trim(), '— ' + item + ' is live in Release 9');
    assert.equal(await release.isVisible(), true);
    await link.click();
    await page.locator('#messages .reply-stack[data-stack="' + preview + '"]').waitFor();

    await loadDocument(() => page.goto(origin + '/?topic=t1'));
    await heading.click();
    await ask.waitFor();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'for_you.release_ack');
    await release.getByRole('button', { name: 'OK', exact: true }).click();
    const receipt = await saved;
    assert.deepEqual(receipt.request().postDataJSON().target, { item, release: 9 });
    assert.equal((await receipt.json()).status, 'committed');
    await release.waitFor({ state: 'detached' });
    await ask.waitFor();
    await loadDocument(() => page.reload());
    await heading.click();
    await ask.waitFor();
    assert.equal(await release.count(), 0);
    assert.deepEqual(errors, []);
    results.push({ theme, engine: engine.name(), appearsAfterDeploy: true, opensDossier: true, dismissedAfterReload: true, countExcludesNews: true, departureCancellations });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
