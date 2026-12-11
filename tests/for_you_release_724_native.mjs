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
  { theme: 'Phone light', engine: webkit, scheme: 'light', phone: true },
  { theme: 'Phone dark', engine: webkit, scheme: 'dark', phone: true },
];
for (const { theme, engine, scheme, phone } of cases) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { item, preview, go, note } = await fixture.control({ method: 'dossier-wait-counts', landing_note: true });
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
    const landing = origin + '/?topic=t1&message=' + note + '&land=dossier';
    await loadDocument(() => page.goto(landing));
    if (theme === 'Paper') await page.getByRole('button', { name: 'Paper', exact: true }).click();
    const press = target => phone ? target.tap() : target.click();
    const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const heading = phone ? page.locator('.for-you-chip[aria-haspopup="dialog"]') : panel.locator('.floating-window-title');
    const name = phone ? panel.getByRole('heading') : panel.locator('.floating-window-name');
    const peek = panel.locator('.floating-window-byline');
    const list = panel.locator('.for-you-list-row');
    const release = panel.locator('[data-release-item="' + item + '"]');
    const ask = panel.locator('[data-dossier="' + go + '"]');
    await press(heading);
    await panel.getByText('Review the revised mock', { exact: true }).waitFor();
    assert.equal(await release.count(), 0);
    assert.equal((await fixture.control({ method: 'record-dossier-preview-release', item })).recorded, true);
    const releaseHeading = `Live: Ship the revised mock (${item})`;
    await release.getByText(releaseHeading, { exact: true }).waitFor();
    assert.equal(await release.count(), 1);
    const pill = release.locator('.for-you-agent');
    assert.equal(await pill.textContent(), 'Release 9');
    assert.ok((await pill.getAttribute('class')).split(/\s+/).every(name => !/^agent-/.test(name)));
    const neutral = await pill.evaluate(element => {
      const style = getComputedStyle(element), sample = element.cloneNode(false);
      sample.style.cssText = 'color:var(--ink);background:var(--soft)';
      element.after(sample);
      const expected = getComputedStyle(sample);
      const matches = style.color === expected.color && style.backgroundColor === expected.backgroundColor;
      sample.remove();
      return matches;
    });
    assert.equal(neutral, true);
    const link = release.locator('a.for-you-dossier');
    const href = new URL(await link.getAttribute('href'), origin);
    assert.equal(href.searchParams.get('message'), preview);
    assert.equal(href.searchParams.get('land'), 'dossier');
    assert.deepEqual(await release.getByRole('button').allTextContents(), ['OK']);
    assert.equal(await name.textContent(), 'For you · 4');
    assert.equal(await list.count(), 5);
    if (phone) {
      await page.getByRole('button', { name: 'For you · 4', exact: true }).waitFor();
      for (const target of [link, release.getByRole('button', { name: 'OK' })]) {
        const box = await target.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44);
      }
    } else {
      assert.equal((await peek.textContent()).trim(), '— ' + releaseHeading);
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
    if (phone) {
      await page.setViewportSize({ width: 320, height: 880 });
      await release.getByText(releaseHeading, { exact: true }).waitFor();
      await page.screenshot({ path: join(output, theme + '-release-320.png') });
      await page.setViewportSize({ width: 390, height: 880 });
    } else {
      const soloChild = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
      const soloFixture = fixtureControl(soloChild);
      const soloPage = await browser.newPage({
        viewport: { width: 1280, height: 880 },
        colorScheme: scheme,
        hasTouch: false,
        reducedMotion: 'reduce',
      });
      try {
        soloPage.setDefaultTimeout(15000);
        const { origin: soloOrigin } = await soloFixture.control({ method: 'ready' });
        const { item: soloItem, note: soloNote } = await soloFixture.control({
          method: 'dossier-wait-counts',
          landing_note: true,
        });
        await soloPage.goto(soloOrigin + '/?topic=t1&message=' + soloNote + '&land=dossier');
        await soloPage.locator('body[data-ready=true]').waitFor();
        const soloPanel = soloPage.locator('.for-you-window');
        const soloHeading = soloPanel.locator('.floating-window-title');
        const soloPeek = soloPanel.locator('.floating-window-byline');
        const soloRelease = soloPanel.locator('[data-release-item="' + soloItem + '"]');
        await soloHeading.click();
        await soloPanel.getByText('Review the revised mock', { exact: true }).waitFor();
        assert.equal((await soloFixture.control({ method: 'record-dossier-preview-release', item: soloItem })).recorded, true);
        const soloReleaseHeading = `Live: Ship the revised mock (${soloItem})`;
        await soloRelease.getByText(soloReleaseHeading, { exact: true }).waitFor();
        const waits = soloPanel.getByRole('button', {
          name: /Hide this dossier until its cover changes|Ask if still needed/,
        });
        while (await waits.count()) {
          const waitButton = waits.first();
          const row = waitButton.locator('xpath=ancestor::*[@data-dossier][1]');
          const dossier = await row.getAttribute('data-dossier');
          assert.ok(dossier);
          await waitButton.click();
          await soloPanel.locator('[data-dossier="' + dossier + '"]').waitFor({ state: 'detached' });
        }
        await soloPanel.getByText('For you', { exact: true }).waitFor();
        assert.equal((await soloPeek.textContent()).trim(), '— ' + soloReleaseHeading);
        assert.equal(await soloRelease.isVisible(), true);
      } finally {
        await soloPage.close();
        soloChild.stdin.end();
        assert.deepEqual(await soloFixture.exit, { code: 0, signal: null }, soloFixture.errors());
      }
    }
    assert.equal(await release.isVisible(), true);
    await press(link);
    await page.locator('#messages .reply-stack[data-stack="' + preview + '"]').waitFor();

    await loadDocument(() => page.goto(landing));
    await press(heading);
    try {
      await ask.waitFor();
    } catch (error) {
      throw new Error(JSON.stringify({ theme, url: page.url(), panel: await panel.allTextContents(),
        heading: await heading.count(), errors }), { cause: error });
    }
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
