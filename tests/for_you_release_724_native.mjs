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
  { theme: 'Phone', engine: webkit, scheme: 'light', phone: true },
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
      if (engine === webkit && changingDocument && /\/api\/(?:view|command) due to access control checks\.$/.test(error.message))
        ++departureCancellations;
      else errors.push(error.message);
    });
    page.setDefaultTimeout(15000);
    await loadDocument(() => page.goto(origin + '/?topic=t1'));
    if (theme === 'Paper') await page.getByRole('button', { name: 'Paper', exact: true }).click();
    const press = target => phone ? target.tap() : target.click();
    const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const heading = phone ? page.locator('.for-you-chip') : panel.locator('.floating-window-title');
    const name = phone ? panel.getByRole('heading') : panel.locator('.floating-window-name');
    const peek = panel.locator('.floating-window-byline');
    const list = panel.locator('.for-you-list-row');
    const release = panel.locator('[data-release-item="' + item + '"]');
    const ask = panel.locator('[data-dossier="' + go + '"]');
    await press(heading);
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
    if (phone) {
      assert.equal(await heading.getAttribute('aria-label'), 'For you · 4');
      for (const target of [link, release.getByRole('button', { name: 'OK' })]) {
        const box = await target.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44);
      }
    } else {
      assert.equal((await peek.textContent()).trim(), '— ' + item + ' is live in Release 9');
      assert.equal((await page.locator('#outline-only-waiting').textContent()).trim(), '4 waiting on you');
      await press(heading);
      await page.screenshot({ path: join(output, theme + '-folded.png') });
      await press(heading);
      const drag = async (handle, y) => {
        const box = await handle.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2, y, { steps: 8 });
        await page.mouse.up();
      };
      await drag(heading, 56);
      await drag(panel.locator('.floating-window-grip'), 845);
    }
    await page.screenshot({ path: join(output, theme + '-release.png') });
    const waits = panel.getByRole('button', { name: 'Hide this dossier until its cover changes' });
    while (await waits.count()) {
      const row = waits.first().locator('xpath=../../..');
      const dossier = await row.getAttribute('data-dossier');
      await press(waits.first());
      await panel.locator('[data-dossier="' + dossier + '"]').waitFor({ state: 'detached' });
    }
    await panel.getByText('For you', { exact: true }).waitFor();
    if (phone) {
      await press(panel.getByRole('button', { name: 'Close For you' }));
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 880 });
        const chip = page.getByRole('button', { name: 'For you: 1 release notice', exact: true });
        await chip.waitFor();
        assert.equal((await chip.innerText()).trim(), 'For you');
        assert.equal(await chip.evaluate(button => getComputedStyle(button).backgroundColor),
          await page.locator('#rail-open').evaluate(button => getComputedStyle(button).backgroundColor));
        await page.screenshot({ path: join(output, 'phone-release-only-' + width + '.png') });
        await press(chip);
        await release.waitFor();
        if (width === 390) await press(panel.getByRole('button', { name: 'Close For you' }));
      }
    } else assert.equal((await peek.textContent()).trim(), '— ' + item + ' is live in Release 9');
    assert.equal(await release.isVisible(), true);
    await press(link);
    await page.locator('#messages .reply-stack[data-stack="' + preview + '"]').waitFor();

    await loadDocument(() => page.goto(origin + '/?topic=t1'));
    await press(heading);
    await ask.waitFor();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'for_you.release_ack');
    await press(release.getByRole('button', { name: 'OK', exact: true }));
    const receipt = await saved;
    assert.deepEqual(receipt.request().postDataJSON().target, { item, release: 9 });
    assert.equal((await receipt.json()).status, 'committed');
    await release.waitFor({ state: 'detached' });
    await ask.waitFor();
    await loadDocument(() => page.reload());
    await press(heading);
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
