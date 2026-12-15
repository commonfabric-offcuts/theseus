import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-panels-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;

try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_panels_setup', marks: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const phone of [false, true]) for (const look of ['black', 'paper']) {
    const width = phone ? 390 : 1280;
    const page = await browser.newPage({
      viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'black' ? 'light' : 'dark',
    });
    page.setDefaultTimeout(12000);
    const press = locator => phone ? locator.tap() : locator.click();
    const reads = [], pageErrors = [];
    const call = request => new URL(request.url()).pathname === '/api/view' ? request.postDataJSON() : null;
    page.on('request', request => { if (call(request)) reads.push(call(request)); });
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Harbor records', exact: true }));
    const frame = page.locator('.wiki-page-frame');
    const openHarbor = frame.getByRole('button', { name: /^Main Harbor/ });
    await openHarbor.waitFor();
    assert.ok(!reads.some(({ name, args }) =>
      ['knowledge_page', 'knowledge_wiki_sections', 'knowledge_page_destination'].includes(name) ||
      name === 'knowledge_proposed' && args.placement));

    await press(openHarbor);
    const prose = frame.locator('.wiki-section-prose');
    const nameLink = prose.getByRole('link', { name: 'Outer Pier' });
    const ownFact = prose.getByRole('button', { name: 'View fact: Outer Pier guides boats into harbor.' });
    await nameLink.waitFor();
    assert.equal(await ownFact.getAttribute('data-wiki-picture-row'), 'Route');
    const underline = await nameLink.evaluate(node => {
      const css = getComputedStyle(node);
      return { line: css.textDecorationLine, style: css.textDecorationStyle, colored: css.textDecorationColor !== css.color };
    });
    assert.deepEqual(underline, { line: 'underline', style: 'solid', colored: true });
    const plain = prose.getByRole('button', { name: 'Spare fuel is stored inland.', exact: true });
    assert.equal(await plain.getAttribute('data-wiki-validation'), null);
    assert.equal(await plain.evaluate(node => getComputedStyle(node).textDecorationLine), 'none');
    assert.equal(await plain.locator('.wiki-fact-status').count(), 0);
    const note = prose.getByText('Estimate, not checked', { exact: true });
    await note.waitFor();
    assert.equal(await note.evaluate(node => node.previousSibling.textContent), ' ');
    const together = prose.locator('.wiki-prose-paragraph').filter({
      has: page.getByRole('button', { name: 'The café reopens in April. Proposed', exact: true }),
    });
    await together.getByText('Disputed', { exact: true }).waitFor();
    assert.equal(await frame.locator('.wiki-validation-key').count(), 0);
    if (phone) await together.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `${look}-${width}-inline-marks.png`), animations: 'disabled' });
    if (!phone && look === 'black') await ownFact.press('Enter');
    else await press(ownFact);
    const card = frame.getByRole('dialog', { name: 'Fact card' });
    await card.getByText(/guides boats into harbor/).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await press(note);
    await card.getByText('The deck will last about ten more years', { exact: true }).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    let nameTap, lineSpacing;
    if (phone) {
      // A press 20 px above or below the name's middle still reaches it.
      await nameLink.scrollIntoViewIfNeeded();
      const target = await nameLink.evaluate(link => {
        const box = link.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
        const pitch = parseFloat(getComputedStyle(link.closest('.wiki-prose-paragraph')).lineHeight);
        const reaches = dy => link.contains(document.elementFromPoint(x, y + dy));
        return { x, y, reach: [-20, 0, 20].map(reaches), adjacentLines: [-pitch, pitch].map(reaches) };
      });
      assert.deepEqual(target.reach, [true, true, true]);
      assert.deepEqual(target.adjacentLines, [false, false]);
      nameTap = { x: target.x, y: target.y + (look === 'black' ? -20 : 20) };
      // The paragraph keeps even lines: the press grows, the text doesn't move.
      lineSpacing = await together.evaluate(paragraph => {
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        const { fontSize, lineHeight } = getComputedStyle(paragraph);
        const bottoms = new Set();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (getComputedStyle(node.parentElement).fontSize !== fontSize) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) if (rect.height) bottoms.add(Math.round(rect.bottom));
        }
        const sorted = [...bottoms].sort((a, b) => a - b);
        const gaps = sorted.slice(1).map((bottom, index) => bottom - sorted[index]).filter(gap => gap > 4);
        return { expected: parseFloat(lineHeight), gaps };
      });
      const { expected, gaps } = lineSpacing;
      assert.ok(gaps.length >= 3 && gaps.every(gap => Math.abs(gap - expected) <= 2), JSON.stringify(lineSpacing));
    }
    if (engine === 'chromium' && !phone && look === 'black') {
      let answer;
      const holdDestination = new Promise(resolve => { answer = resolve; });
      const closingRead = async route => {
        const request = call(route.request());
        if (request?.name !== 'knowledge_page_destination' && !(request?.name === 'knowledge_proposed' &&
            request.args.placement?.page_id === seeded.page && request.args.placement.section === 'About')) {
          return route.continue();
        }
        const response = await route.fetch();
        await holdDestination;
        return route.fulfill({ response });
      };
      await page.route('**/api/view', closingRead);
      await nameLink.scrollIntoViewIfNeeded();
      const original = await nameLink.elementHandle();
      const offer = await together.locator('.wiki-inline-offer').elementHandle();
      const rect = await nameLink.boundingBox();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.down();
      const revised = page.waitForResponse(response => {
        const read = call(response.request());
        return read?.name === 'knowledge_page' && read.args.page_id === seeded.page &&
          read.args.section === 'About' && !read.args.pinned;
      });
      try {
        assert.equal((await control({ method: 'wiki_panels_confirm', fact: seeded.named })).status, 'committed');
        await (await revised).finished();
        assert.equal(await original.evaluate(node => node.isConnected), true);
        const followed = page.waitForRequest(request => call(request)?.name === 'knowledge_page_destination');
        await page.mouse.up();
        await followed;
        await prose.locator('[data-wiki-validation=unchecked] .wiki-fact-name-link').waitFor({ state: 'detached' });
        assert.equal(await original.evaluate(node => node.isConnected), false);
        assert.equal(await offer.evaluate(node => node.isConnected && Boolean(node.closest('.wiki-prose-paragraph'))), true);
      } finally {
        answer();
        await original.dispose();
        await offer.dispose();
        await page.mouse.up();
      }
    } else if (nameTap) await page.touchscreen.tap(nameTap.x, nameTap.y);
    else await press(nameLink);
    await frame.getByRole('heading', { name: 'Outer Pier', exact: true }).waitFor();
    assert.equal(await card.isVisible(), false);

    await press(openHarbor);
    await press(frame.getByRole('tab', { name: 'Reports', exact: true }));
    const disputed = prose.locator('[data-wiki-validation=disputed]');
    await disputed.waitFor();
    assert.equal(await disputed.getAttribute('aria-description'), 'Disputed');
    assert.notEqual(await disputed.evaluate(node => getComputedStyle(node, '::before').backgroundColor), 'rgba(0, 0, 0, 0)');
    await press(disputed.getByText('Disputed', { exact: true }));
    await card.getByText('The first signal already sounded.', { exact: true }).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    if (phone) await disputed.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `${look}-${width}-disputed.png`), animations: 'disabled' });
    await press(frame.getByRole('button', { name: 'Fields', exact: true }));
    await frame.locator('.wiki-section-fields [data-wiki-validation=disputed]').waitFor();

    await press(frame.getByRole('tab', { name: 'Offers', exact: true }));
    await press(frame.getByRole('button', { name: 'More inline proposals', exact: true }));
    const inline = frame.getByRole('button', { name: seeded.inline.words + ' Proposed', exact: true });
    await inline.waitFor();
    if (phone && look === 'paper') {
      const stale = frame.locator(`[data-proposal-id="${seeded.stale_inline}"]`);
      await stale.waitFor();
      assert.equal((await control({ method: 'wiki_panels_dismiss_inline', wiki: seeded.wiki,
        fact: seeded.stale_inline })).status, 'committed');
      await stale.waitFor({ state: 'detached' });
      assert.equal(await inline.isVisible(), true);
    }
    const geometry = await inline.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const words = node.querySelector('.wiki-inline-offer-words');
      const surface = node.closest('.wiki-page-body').getBoundingClientRect();
      return { width: rect.width, height: rect.height, ink: getComputedStyle(node).color,
        underline: getComputedStyle(words).textDecorationStyle, fits: rect.right <= surface.right + 1 };
    });
    assert.equal(geometry.underline, 'dashed');
    assert.ok(geometry.fits, JSON.stringify(geometry));
    if (phone) assert.ok(geometry.width >= 44 && geometry.height >= 44, JSON.stringify(geometry));
    if (phone) await inline.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `${look}-${width}-offer.png`), animations: 'disabled' });
    await press(inline);
    const selected = frame.locator(`.wiki-proposal-row[data-proposal-id="${seeded.inline.id}"]`);
    await selected.waitFor();
    assert.equal(await selected.evaluate(node => node === document.activeElement), true);
    assert.ok(reads.some(({ name, args }) => name === 'knowledge_proposed' && args.fact_id === seeded.inline.id));
    assert.ok(reads.filter(({ name }) => name === 'knowledge_page' || name === 'knowledge_wiki_sections')
      .every(({ args }) => args.disputed));
    assert.deepEqual(pageErrors, []);
    report.push({ engine, look, width, reads, geometry, lineSpacing });
    await page.close();
  }
  console.log(engine + ': Wiki fact marks, name links, and exact inline offers passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (errors()) await writeFile(join(output, 'fixture.stderr'), errors());
}
