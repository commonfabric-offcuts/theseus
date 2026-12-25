import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { project_name: projectName, documents_page: pageId, quote, live_file: liveFile, archive_file: archiveFile, grouped_file: groupedFile } =
    await control({ method: 'wiki_frame_setup', documents: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  const documentReads = [];
  const pageErrors = [];
  async function openWiki(look, mobile = false) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      isMobile: mobile, hasTouch: mobile, colorScheme: look === 'black' ? 'dark' : 'light',
    });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/view') return;
      const read = request.postDataJSON();
      if (read.name === 'knowledge_page_sources' && read.args.documents) documentReads.push(read.args);
    });
    const countBeforeOpen = documentReads.length;
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await page.getByRole('button', { name: 'Harbor Field Guide Learns' }).waitFor();
    assert.equal(documentReads.length, countBeforeOpen, 'Feed and the unopened Wiki issue no Documents read');
    await page.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
    if (mobile) await page.getByRole('button', { name: /^Contents/ }).tap();
    await page.getByRole('link', { name: projectName + ' New ✓ done', exact: true }).click();
    const docs = page.getByRole('region', { name: 'Documents', exact: true });
    await docs.waitFor();
    return { page, docs };
  }

  function card(docs, title) {
    return docs.locator('.wiki-document-card').filter({ has: docs.page().getByRole('button', { name: title, exact: true }) });
  }

  async function checkLayout(docs, mobile) {
    const boxes = await docs.locator('.wiki-document-card').evaluateAll(cards =>
      cards.slice(0, 2).map(card => card.getBoundingClientRect().toJSON()));
    const [first, second] = boxes;
    assert.equal(first.x === second.x, mobile, JSON.stringify(boxes));
    assert.equal(first.y === second.y, !mobile, JSON.stringify(boxes));
    if (!mobile) assert.ok(first.height < 75, JSON.stringify(first));
    const verifyTouch = async control => {
      const { width, height } = await control.boundingBox();
      assert.ok(width >= 44 && height >= 44, JSON.stringify({ width, height }));
    };
    const sample = card(docs, 'Signed quote.pdf');
    const tile = await sample.locator('.wiki-document-kind').boundingBox();
    assert.deepEqual([tile.width, tile.height], [38, 44]);
    const longName = docs.locator('.wiki-document-open').filter({ hasText: 'City permit' });
    const title = await longName.locator('.wiki-document-name').textContent();
    const clipped = await longName.locator('.wiki-document-name').evaluate(node => {
      const style = getComputedStyle(node);
      return { words: node.textContent, height: node.getBoundingClientRect().height,
        lineHeight: parseFloat(style.lineHeight), limit: style.webkitLineClamp };
    });
    assert.equal(clipped.words, title);
    assert.equal(clipped.limit, '2');
    assert.ok(Math.abs(clipped.height - clipped.lineHeight * 2) < 1, JSON.stringify(clipped));
    if (mobile) {
      await verifyTouch(sample.getByRole('button', { name: 'Signed quote.pdf', exact: true }));
      await verifyTouch(sample.getByRole('button', { name: '2 facts', exact: true }));
      const name = await sample.locator('.wiki-document-name').boundingBox();
      const size = await sample.locator('.wiki-document-size').boundingBox();
      assert.ok(size.y - (name.y + name.height) < 12, JSON.stringify({ name, size }));
    }
  }

  async function checkDiscussionAudience(docs, screenshot) {
    const sample = card(docs, 'Signed quote.pdf');
    const discuss = sample.getByRole('button', { name: 'Discuss Signed quote.pdf', exact: true });
    const grouped = card(docs, 'Power bills').getByRole('button', { name: 'Discuss files in Power bills', exact: true });
    await discuss.click();
    await sample.getByRole('textbox', { name: 'Reply about Signed quote.pdf…' }).waitFor();
    const audience = sample.locator('.wiki-data-reply .who-chip');
    await audience.waitFor();
    const dimensions = await audience.evaluate(button => {
      // Measure the label itself. The hit area's ::after extends past the button.
      const style = getComputedStyle(button);
      const label = document.createRange();
      label.selectNodeContents(button);
      return { words: button.textContent, labelEnd: label.getBoundingClientRect().right,
        availableEnd: button.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth) };
    });
    assert.match(dimensions.words, /Everyone here/);
    assert.ok(dimensions.labelEnd <= dimensions.availableEnd + 1, JSON.stringify(dimensions));
    assert.equal(await grouped.getAttribute('data-quiet'), '');
    await sample.screenshot({ path: join(output, screenshot) });
    await discuss.click();
  }

  async function checkContrast(docs) {
    const ratios = await docs.evaluate(region => {
      const selectors = ['.wiki-document-name', '.wiki-document-kind', '.wiki-document-size', '.wiki-document-facts-toggle'];
      const frame = region.closest('.wiki-page-frame');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const luminance = rgb => [0.2126, 0.7152, 0.0722].reduce((total, weight, index) => {
        const value = rgb[index] / 255;
        return total + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      }, 0);
      return Object.fromEntries(selectors.map(selector => {
        const style = getComputedStyle(region.querySelector(selector));
        ctx.fillStyle = getComputedStyle(frame).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        ctx.fillStyle = style.backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        const background = luminance(ctx.getImageData(0, 0, 1, 1).data);
        ctx.fillStyle = style.color;
        ctx.fillRect(0, 0, 1, 1);
        const ink = luminance(ctx.getImageData(0, 0, 1, 1).data);
        return [selector, (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05)];
      }));
    });
    assert.ok(Object.values(ratios).every(ratio => ratio >= 4.5), JSON.stringify(ratios));
  }

  const { page, docs } = await openWiki('black');
  await docs.getByRole('button', { name: 'All 8 documents ›', exact: true }).waitFor();
  assert.equal(await card(docs, 'Z archive.txt').count(), 0);
  await control({ method: 'wiki_document_remove', file: archiveFile, operation: 'wiki-document-remove-archive' });
  const all = docs.getByRole('button', { name: 'All 7 documents ›', exact: true });
  await all.waitFor();
  assert.equal(await docs.locator('.wiki-document-card').count(), 6);
  assert.equal(await docs.locator('.wiki-document-name').first().textContent(), 'Signed quote.pdf');
  assert.equal(await card(docs, 'Field notebook').locator('.wiki-document-kind').textContent(), '✎');
  await checkLayout(docs, false);
  await checkContrast(docs);
  assert.ok(documentReads.some(read => read.page_id === pageId && read.limit === 6));
  await docs.screenshot({ path: join(output, 'documents-black-1280.png') });
  await checkDiscussionAudience(docs, 'discussion-black-1280.png');

  for (const [theme, mobile] of [['paper', false], ['black', true], ['paper', true]]) {
    const view = await openWiki(theme, mobile);
    await checkLayout(view.docs, mobile);
    await checkContrast(view.docs);
    await view.docs.screenshot({ path: join(output, `documents-${theme}-${mobile ? 390 : 1280}.png`) });
    await checkDiscussionAudience(view.docs, `discussion-${theme}-${mobile ? 390 : 1280}.png`);
    await view.page.close();
  }

  await all.click();
  await docs.locator('.wiki-document-card').nth(6).waitFor();
  assert.equal(await docs.locator('.wiki-document-card').count(), 7);
  const group = card(docs, 'Power bills');
  assert.equal(await group.locator('.wiki-document-kind').textContent(), '2');
  assert.equal(await group.getByRole('button', { name: 'January bill.png', exact: true }).count(), 0);
  await group.getByRole('button', { name: 'Power bills', exact: true }).click();
  await group.getByRole('button', { name: 'January bill.png', exact: true }).waitFor();
  await group.getByRole('button', { name: 'February bill.txt', exact: true }).waitFor();
  await group.getByRole('button', { name: 'Discuss January bill.png', exact: true }).click();
  await group.getByRole('textbox', { name: 'Reply about January bill.png…' }).waitFor();
  await group.getByRole('button', { name: 'Discuss January bill.png', exact: true }).click();
  await group.getByRole('button', { name: 'Power bills', exact: true }).click();

  for (const [name, picture] of [['Meter photo.png', true], ['Installation.zip', false]]) {
    const popup = page.waitForEvent('popup');
    await docs.getByRole('button', { name, exact: true }).click();
    const fileTab = await popup;
    await fileTab.getByRole('heading', { name, exact: true }).waitFor();
    await fileTab.getByRole('link', { name: 'Download', exact: true }).waitFor();
    assert.equal(await fileTab.locator('.attachment-file-picture').count(), Number(picture));
    await fileTab.close();
  }
  const signed = card(docs, 'Signed quote.pdf');
  await signed.getByRole('button', { name: '2 facts', exact: true }).click();
  const support = signed.locator('.wiki-document-support');
  await support.getByRole('button', { name: 'Signed quote includes a meter', exact: true }).waitFor();
  await checkContrast(docs);
  const open = signed.getByRole('button', { name: 'Signed quote.pdf', exact: true });
  await open.scrollIntoViewIfNeeded();
  const box = await open.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const afterCitation = page.waitForResponse(response => {
    const request = response.request();
    return new URL(request.url()).pathname === '/api/view' &&
      request.postDataJSON()?.name === 'knowledge_page' && request.postDataJSON()?.args.page_id === pageId;
  });
  await control({ method: 'wiki_document_cite', page: pageId, files: [quote, liveFile] });
  await (await afterCitation).finished();
  assert.deepEqual(await open.boundingBox(), box, 'a facts repaint leaves the held card in place');
  assert.ok(await signed.getByRole('button', { name: '2 facts', exact: true }).isVisible());
  const openedMedia = page.waitForRequest(request => new URL(request.url()).pathname === '/api/view' &&
    request.postDataJSON()?.name === 'media' && request.postDataJSON()?.args.media_id === quote);
  const pdfPreview = page.context().waitForEvent('response', response =>
    new URL(response.url()).pathname === '/api/media/pdf-preview');
  await page.mouse.up();
  const media = await openedMedia;
  assert.equal(media.postDataJSON().args.source_ref?.kind, 'message');
  const pdf = await pdfPreview;
  assert.equal(pdf.status(), 200);
  assert.equal((await pdf.allHeaders())['content-type'], 'application/pdf');
  await page.bringToFront();
  await support.getByRole('button', { name: 'A new survey is recorded', exact: true }).waitFor();
  assert.equal(await signed.getByRole('button', { name: '3 facts', exact: true }).getAttribute('aria-expanded'), 'true');
  const live = card(docs, 'Live survey.txt');
  await live.waitFor();
  await control({ method: 'wiki_document_remove', file: liveFile, operation: 'wiki-document-remove-live' });
  await live.waitFor({ state: 'detached' });
  assert.equal(await docs.locator('.wiki-document-card').count(), 7);

  await group.getByRole('button', { name: 'Power bills', exact: true }).click();
  await group.getByRole('button', { name: 'Discuss January bill.png', exact: true }).click();
  await group.getByRole('textbox', { name: 'Reply about January bill.png…' }).fill('Check the meter date.');
  await control({ method: 'wiki_document_remove', file: groupedFile, operation: 'wiki-document-remove-grouped' });
  await group.getByRole('button', { name: 'February bill.txt', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await group.locator('.wiki-document-kind').textContent(), 'IMG');
  await group.getByRole('button', { name: 'Discuss January bill.png', exact: true }).click();
  assert.equal(await group.getByRole('textbox', { name: 'Reply about January bill.png…' }).inputValue(), 'Check the meter date.');
  assert.deepEqual(pageErrors, []);
  console.log('Documents: no early read, ranked and grouped sources, layouts, touch targets, discussion, file opener, held open, live supporting facts, removal and draft recovery passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  fixture.kill();
  await exit;
  if (errors()) console.error(errors());
}
