import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME);
await mkdir(output, { recursive: true });

for (const width of [1280, 390]) {
  const phone = width === 390;
  const browser = await (phone ? webkit : chromium).launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { origin } = await control({ method: 'ready' });
    const ids = await control({ method: 'for-you-link-pills' });
    const context = await browser.newContext({ viewport: { width, height: 880 }, hasTouch: phone, reducedMotion: 'reduce' });
    await context.route('https://example.test/**', route => route.fulfill({ body: 'Mock fixture' }));
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const press = locator => phone ? locator.tap() : locator.click();
    const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const heading = phone ? page.locator('.for-you-chip[aria-haspopup="dialog"]') : panel.locator('.floating-window-title');
    const row = id => panel.locator(`.for-you-list-row[data-dossier="${id}"]`);
    const pill = id => row(id).locator('a.for-you-link');
    const tapOrKey = async (link, href, keyboard = false) => {
      assert.equal(await link.evaluate(element => element.href), new URL(href, origin).href);
      assert.equal(await link.getAttribute('target'), '_blank');
      assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
      const before = page.url();
      const opened = context.waitForEvent('page');
      if (keyboard) await link.press('Enter');
      else if (phone) {
        const box = await link.boundingBox();
        await link.tap({ position: { x: box.width / 2, y: 2 } });
      } else await press(link);
      const tab = await opened;
      await tab.waitForURL(url => url.href === new URL(href, origin).href);
      assert.equal(await tab.evaluate(() => window.opener), null);
      assert.equal(page.url(), before);
      assert.equal(await panel.isVisible(), true);
      assert.equal(await page.locator('.card-reply-composer:visible').count(), 0);
      await tab.close();
    };

    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(heading);
    const named = pill(ids.named);
    const bare = pill(ids.bare);
    await row(ids.named).locator('.agent-card-wait-source').waitFor();
    assert.equal(await named.count(), 1, 'named link is a pill in the visible window row');
    assert.equal(await named.textContent(), 'Phone header mock');
    assert.match(await bare.textContent(), /^example\.test\/artifact\/.+…$/);
    assert.equal(await row(ids.repeat).locator('.for-you-context').count(), 0);
    assert.doesNotMatch(await row(ids.bare).locator('.for-you-context').textContent(), /Which mock|\*\*/);
    const box = await bare.boundingBox();
    assert.ok(box.width > 0 && box.height >= (phone ? 44 : 22));
    const painted = await bare.locator('.for-you-link-label').boundingBox();
    assert.ok(painted.height >= 22 && painted.height <= 25, JSON.stringify(painted));
    const answerButton = row(ids.bare).getByRole('button', { name: /^Keep/ });
    await answerButton.scrollIntoViewIfNeeded();
    await answerButton.evaluate(button => {
      const box = button.getBoundingClientRect();
      const atCenter = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (!button.contains(atCenter)) throw Error('The link press area covers the answer button.');
    });
    await row(ids.named).screenshot({ path: join(output, width + '-named.png') });
    await row(ids.bare).screenshot({ path: join(output, width + '-bare.png') });
    await tapOrKey(named, 'https://example.test/header');
    await tapOrKey(bare, 'https://example.test/artifact/abcdefghijklmnop');
    await tapOrKey(pill(ids.local), '/?topic=t1#fixture-anchor', !phone);
    await tapOrKey(pill(ids.link_title), 'https://example.test/only');
    const long = row(ids.long);
    assert.equal(await long.locator('.for-you-context').evaluate(element => getComputedStyle(element).webkitLineClamp), '3');
    assert.equal(await long.locator('.for-you-context a').count(), 0);
    await tapOrKey(long.locator('.for-you-link-strip a'), 'https://example.test/notes');

    const excerpts = await page.evaluate(async () => {
      const { forYouRow } = await import('/for-you-row.mjs');
      const address = 'https://example.test/short';
      const partial = (address + ' https://example.test/' + 'x'.repeat(290)).slice(0, 280);
      const links = row => [...row.querySelectorAll('a')].map(link => link.href);
      const place = () => document.createElement('span');
      return {
        clippedPreview: links(forYouRow(document, { kind: 'preview', text: partial }, null, place())),
        shortPreview: links(forYouRow(document, { kind: 'preview', text: address }, null, place())),
        agentButton: links(forYouRow(document, { kind: 'ask', text: address }, () => {})),
      };
    });
    assert.deepEqual(excerpts, {
      clippedPreview: ['https://example.test/short'], shortPreview: ['https://example.test/short'], agentButton: [],
    });

    await press(row(ids.named).locator('a.for-you-dossier'));
    await page.locator(`#messages [data-id="${ids.named}"]`).waitFor();
    const boundary = await control({ method: 'for-you-link-boundaries' });
    const boundaryPage = await context.newPage();
    boundaryPage.setDefaultTimeout(8000);
    const sources = new Map();
    let allowComplete, busyOnce = true;
    const held = new Promise(resolve => { allowComplete = resolve; });
    const sourceId = response => {
      if (!response.url().endsWith('/api/view') || response.request().method() !== 'POST') return null;
      const request = response.request().postDataJSON();
      return request.name === 'source' ? request.args?.source_ref?.id : null;
    };
    // A busy response has no source to cache. Count completed reads and
    // require the same reuse after a real retry as after a first success.
    boundaryPage.on('response', response => {
      const id = sourceId(response);
      if (id && response.ok()) sources.set(id, (sources.get(id) ?? 0) + 1);
    });
    await boundaryPage.route('**/api/view', async route => {
      const request = route.request().postDataJSON();
      // Current message waits carry the cover writer's instructions. Recreate
      // the legacy clipped excerpt here, with real source reads and edits.
      if (request.name === 'for_you') {
        const response = await route.fetch();
        const answer = await response.json();
        for (const { wait } of answer.items ?? []) {
          const target = Object.values(boundary).find(item => item.id === wait.message_id);
          if (target) wait.text = target.excerpt;
        }
        return route.fulfill({ response, json: answer });
      }
      const id = request.name === 'source' && request.args?.source_ref?.id;
      if (!Object.values(boundary).some(source => source.id === id)) return route.continue();
      if (id === boundary.complete.id) {
        await held;
        if (busyOnce) {
          busyOnce = false;
          return route.fulfill({ status: 503, json: { error: { code: 'SERVER_BUSY', message: 'Fixture read lane busy' } } });
        }
      }
      if (id === boundary.denied.id)
        return route.fulfill({ status: 200, json: { error: { code: 'FORBIDDEN', message: 'Fixture denial' } } });
      return route.continue();
    });
    const boundaryPanel = boundaryPage.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const boundaryRow = ({ id }) => boundaryPanel.locator(`.for-you-list-row[data-dossier="${id}"]`);
    const deny = boundaryPage.waitForResponse(response => sourceId(response) === boundary.denied.id);
    let firstLink;
    try {
      await boundaryPage.goto(origin + '/?topic=t1');
      await boundaryPage.locator('body[data-ready=true]').waitFor();
      const title = phone ? boundaryPage.locator('.for-you-chip[aria-haspopup="dialog"]') : boundaryPanel.locator('.floating-window-title');
      await press(title);
      await boundaryRow(boundary.denied).scrollIntoViewIfNeeded();
      await (await deny).finished();
      const completeRow = boundaryRow(boundary.complete);
      await completeRow.scrollIntoViewIfNeeded();
      firstLink = completeRow.locator('.for-you-link[href="https://example.test/background"]');
      await firstLink.focus();
      assert.equal(await completeRow.locator('.for-you-link').count(), 1, 'unconfirmed target stays as words');
      assert.match(await completeRow.locator('.agent-card-wait-source').textContent(), /example\.test\/complete/);
    } finally { allowComplete(); }
    const complete = boundaryRow(boundary.complete).locator(`.for-you-link[href="${boundary.complete.url}"]`);
    const clipped = boundaryRow(boundary.clipped).locator('.for-you-link');
    await complete.waitFor();
    assert.equal(await firstLink.evaluate(element => document.activeElement === element), true, 'confirmation keeps link focus');
    await boundaryRow(boundary.clipped).scrollIntoViewIfNeeded();
    await clipped.waitFor();
    assert.equal(await complete.getAttribute('href'), boundary.complete.url);
    assert.equal(await clipped.getAttribute('href'), boundary.clipped.url);
    const denied = boundaryRow(boundary.denied);
    assert.equal(await denied.locator('.for-you-link').count(), 0);
    assert.match(await denied.locator('.agent-card-wait-source').textContent(), /example\.test\/denied/);
    assert.equal(await denied.locator('.for-you-dossier').isVisible(), true);
    const reread = boundaryPage.waitForResponse(response => response.ok() && response.url().endsWith('/api/view') &&
      response.request().method() === 'POST' && response.request().postDataJSON().name === 'for_you');
    await control({ method: 'for-you-link-unrelated' });
    await (await reread).finished();
    await boundaryPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const counts = () => Object.fromEntries(Object.entries(boundary).map(([kind, source]) => [kind, sources.get(source.id)]));
    assert.deepEqual(counts(), { complete: 1, clipped: 1, denied: 1 }, 'the same projected rows reuse their source reads');
    const corrected = boundary.clipped.url.slice(0, -1) + 'q';
    await control({ method: 'for-you-link-edit', source: boundary.clipped.id, url: corrected });
    await boundaryRow(boundary.clipped).locator(`.for-you-link[href="${corrected}"]`).waitFor();
    assert.equal(await boundaryRow(boundary.clipped).locator(`.for-you-link[href="${boundary.clipped.url}"]`).count(), 0);
    assert.equal(sources.get(boundary.clipped.id), 2, 'an edited source is confirmed again');
    console.log(JSON.stringify({ width, named: true, bare: true, originalFragment: true, duplicateRemoved: true,
      titleOnlyLink: true, longContextClamped: true, clippedPreviewIgnored: true, agentButtonUnchanged: true,
      paintedPillSmall: true, transparentHitArea: phone, confirmedMessageUrls: true, deniedSourceStaysWords: true,
      sourceReadsReused: true, editedSourceRechecked: true, focusedLinkKept: true }));
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
