import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-panels-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
const labels = ['Cost', 'Saved so far', 'Switched on', 'Paid back'];
let browser, page;

function contrast(panel) {
  const canvas = panel.ownerDocument.createElement('canvas');
  canvas.width = canvas.height = 1;
  const color = canvas.getContext('2d', { willReadFrequently: true });
  const backgrounds = [panel.closest('.wiki-page-frame'), panel]
    .map(node => getComputedStyle(node).backgroundColor);
  const rgb = fills => {
    color.clearRect(0, 0, 1, 1);
    for (const fill of fills) {
      color.fillStyle = fill;
      color.fillRect(0, 0, 1, 1);
    }
    return Array.from(color.getImageData(0, 0, 1, 1).data.slice(0, 3));
  };
  const luminance = rgb => rgb.map(value => value / 255)
    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((total, value, index) => total + [.2126, .7152, .0722][index] * value, 0);
  return [...panel.querySelectorAll('.wiki-figure-button')].flatMap(button => {
    const surface = luminance(rgb([...backgrounds, getComputedStyle(button).backgroundColor]));
    return [...button.children].map(line => {
      const ink = luminance(rgb([getComputedStyle(line).color]));
      return (Math.max(surface, ink) + .05) / (Math.min(surface, ink) + .05);
    });
  });
}

try {
  const { origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_panels_setup', figures: true });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 320, 390]) for (const look of ['black', 'paper']) for (const colorScheme of ['light', 'dark']) {
    const key = [engine, width, look, colorScheme].join('-');
    const phone = width < 500;
    const refreshCase = width === 390 && look === 'paper' && colorScheme === 'dark';
    page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme, isMobile: phone, hasTouch: phone });
    const pageErrors = [], reads = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
    });
    await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
    const press = locator => phone ? locator.tap() : locator.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(reads.some(call => call.name.startsWith('knowledge_')), false);
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Harbor records', exact: true }));
    const frame = page.locator('.wiki-page-frame');
    const harbor = frame.getByRole('button', { name: /^Main Harbor/ });
    await harbor.waitFor();
    assert.equal(reads.some(call => call.name === 'knowledge_page'), false);
    await press(harbor);

    const panel = frame.getByRole('region', { name: 'About pinned facts' });
    const pins = panel.locator('.wiki-pinned-values');
    const figures = pins.locator('.wiki-figure-button');
    const cost = figures.first();
    await figures.nth(3).waitFor();
    assert.equal(await figures.count(), labels.length);
    assert.equal(await cost.evaluate(async button => {
      const { findWikiPictureRow } = await import('/wiki-picture.mjs');
      return findWikiPictureRow(button.closest('.wiki-page-frame'), 'Cost') === button;
    }), true, 'a picture pin finds the visible pinned figure');
    assert.deepEqual(await figures.locator('.wiki-figure-label').allTextContents(), labels);
    assert.deepEqual(await figures.locator('.wiki-figure-value').allTextContents(), ['$18,400', '≈ $530', 'April 24, 2026', '2036']);
    assert.deepEqual(await figures.locator('.wiki-figure-source').allTextContents(),
      ['Installer’s invoice', 'Against last year’s bills', 'Installer’s report', 'Estimate, not checked']);
    assert.equal(await figures.first().locator('.wiki-figure-source[data-review]').count(), 0);
    const rows = pins.locator('.wiki-pinned-row:not(.wiki-pinned-figure)');
    assert.equal(await rows.count(), 4);
    assert.deepEqual(await rows.locator('.wiki-value-words').allTextContents(),
      ['Line\nTwo', '123456789012345', 'These words fill the blank value.', 'Every hour']);
    assert.equal(await rows.last().getByRole('button', { name: 'Every hour', exact: true }).count(), 1);
    assert.ok(await pins.evaluate(grid => [...grid.children].slice(0, 4).every(row => row.matches('.wiki-pinned-figure'))));
    const layout = await panel.evaluate(node => {
      const figures = [...node.querySelectorAll('.wiki-figure-button')];
      return {
        panel: node.getBoundingClientRect().toJSON(),
        columns: new Set(figures.map(button => button.getBoundingClientRect().left)).size,
        fontSizes: figures.map(button => getComputedStyle(button.querySelector('.wiki-figure-value')).fontSize),
        controls: figures.map(button => button.getBoundingClientRect().toJSON()),
        within: node.scrollWidth <= node.clientWidth,
      };
    });
    assert.equal(layout.columns, phone ? 2 : 4, key);
    assert.ok(layout.panel.left >= 0 && layout.panel.right <= width && layout.panel.width <= 610 && layout.within, key);
    assert.ok(layout.fontSizes.every(size => size === '20px'), key);
    assert.ok(layout.controls.every(({ width, height }) => width >= 44 && height >= 44), key);

    const restingMin = Math.min(...await panel.evaluate(contrast));
    if (!phone) await cost.hover();
    const hoverMin = Math.min(...await panel.evaluate(contrast));
    assert.ok(Math.min(restingMin, hoverMin) >= 4.5, key);
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, key + '.png') });
    const card = frame.getByRole('dialog', { name: 'Fact card' });
    const closeCard = card.getByRole('button', { name: 'Close', exact: true });
    if ((width === 1280 || width === 390) && look === 'paper' && colorScheme === 'dark') {
      const positions = () => pins.evaluate(grid => {
        const bounds = grid.getBoundingClientRect();
        return [...grid.querySelectorAll('.wiki-figure-button')].map(button => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return { x: x - bounds.x, y: y - bounds.y, width, height };
        });
      });
      const thirdDiscussion = panel.getByRole('button', { name: 'Discuss Switched on', exact: true });
      const before = await positions();
      await press(thirdDiscussion);
      const thread = panel.getByRole('region', { name: 'Discussion about Switched on' });
      await thread.getByRole('textbox', { name: 'Reply about Switched on…' }).waitFor();
      assert.deepEqual(await positions(), before, 'opening the third discussion leaves all four figures in place');
      const opened = await thread.boundingBox();
      const grid = await pins.boundingBox();
      const lowestFigure = Math.max(...before.map(({ y, height }) => y + height));
      assert.ok(opened.y >= grid.y + lowestFigure && opened.width >= grid.width - 1);
      await panel.screenshot({ path: join(output, key + '-discussion.png') });
      await press(thirdDiscussion);
      await thread.waitFor({ state: 'detached' });
    }
    const discussionButton = panel.getByRole('button', { name: 'Discuss Paid back', exact: true });
    const discussionReply = panel.getByRole('textbox', { name: 'Reply about Paid back…' });
    let previousReply;
    if (refreshCase) {
      await press(discussionButton);
      await discussionReply.waitFor();
      previousReply = await discussionReply.elementHandle();
      await cost.scrollIntoViewIfNeeded();
    }
    const hit = await cost.locator('.wiki-figure-label').boundingBox();
    await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
    await page.mouse.down();
    let heldMin;
    try {
      heldMin = Math.min(...await panel.evaluate(contrast));
      assert.ok(heldMin >= 4.5, key);
      if (refreshCase) {
        const held = await cost.elementHandle();
        try {
          const refreshed = page.waitForResponse(async response => {
            if (new URL(response.url()).pathname !== '/api/view') return false;
            const { name, args } = response.request().postDataJSON();
            if (name !== 'knowledge_page' || args.page_id !== seeded.page || args.pinned) return false;
            return (await response.json().catch(() => ({}))).items?.some(fact => fact.words === 'Eight');
          });
          void refreshed.catch(() => {});
          const added = await control({ method: 'wiki_panels_neighbor', key: engine + '-figure-held',
            place: 'pinned', section: 'About', page: seeded.page, words: 'Eight' });
          assert.equal(added.status, 'committed');
          await (await refreshed).finished();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await held.evaluate(button => button === document.querySelector('.wiki-figure-button')), true);
          assert.equal(await held.evaluate((button, { x, y }) => button.contains(document.elementFromPoint(x, y)),
            { x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 }), true);
          assert.deepEqual(await figures.locator('.wiki-figure-label').allTextContents(), labels);
        } finally {
          await held.dispose();
        }
      }
    } finally {
      await page.mouse.up();
    }
    await card.getByText('Cost is $18,400.', { exact: true }).waitFor();
    await card.getByText('Installer’s invoice', { exact: true }).waitFor();
    await press(closeCard);
    await card.waitFor({ state: 'hidden' });
    if (refreshCase) {
      await panel.getByRole('button', { name: 'Neighbor Eight', exact: true }).waitFor();
      const demoted = rows.filter({ has: page.getByRole('button', { name: '2036', exact: true }) });
      await demoted.getByRole('textbox', { name: 'Reply about Paid back…' }).waitFor();
      assert.equal(await discussionReply.evaluate((reply, old) => reply === old, previousReply), true);
      await previousReply.dispose();
      await press(discussionButton);
      await discussionReply.waitFor({ state: 'hidden' });
    }
    await press(frame.getByRole('tab', { name: 'Safety', exact: true }));
    const safety = frame.getByRole('region', { name: 'Safety pinned facts' });
    await safety.getByText('Disputed', { exact: true }).waitFor();
    assert.ok(Math.min(...await safety.evaluate(contrast)) >= 4.5, key);
    await press(safety.getByRole('button', { name: 'Old reading 18 dB', exact: true }));
    await card.getByText('Old reading is 18 dB.', { exact: true }).waitFor();
    await press(closeCard);
    if (refreshCase) {
      await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
      const notesPins = frame.getByRole('region', { name: 'Notes pinned facts' });
      await notesPins.getByRole('button', { name: 'Noise limit 27 dB', exact: true }).waitFor();
      const disputed = await control({ method: 'wiki_panels_dispute', fact: seeded.note_pin });
      assert.equal(disputed.status, 'committed');
      await notesPins.getByText('Disputed', { exact: true }).waitFor();
      assert.equal(await frame.getByText('No facts in this section.', { exact: true }).count(), 0);

      await press(frame.getByRole('tab', { name: 'Contacts', exact: true }));
      const contacts = frame.getByRole('region', { name: 'Contacts pinned facts' });
      const factButton = contacts.getByRole('button', { name: 'Coordinator Mira Lane', exact: true });
      const marked = contacts.getByRole('button', { name: 'Mira Lane', exact: true });
      await press(factButton);
      await card.getByText('Mira Lane is the coordinator.', { exact: true }).waitFor();
      await press(closeCard);
      await card.waitFor({ state: 'hidden' });
      await press(marked);
      const offer = contacts.getByRole('dialog', { name: 'Mira Lane', exact: true });
      await offer.getByRole('button', { name: 'Make a page for Mira Lane', exact: true }).waitFor();
      assert.equal(await card.isVisible(), false, 'a marked name opens its offer without opening the fact card');
      await offer.screenshot({ path: join(output, engine + '-marked-name-offer.png') });
      const unpinned = await control({ method: 'wiki_panels_unpin', fact: seeded.name_pin });
      assert.equal(unpinned.status, 'committed');
      await offer.waitFor({ state: 'hidden' });
      await factButton.waitFor({ state: 'detached' });

      await press(contacts.getByRole('button', { name: 'Outer', exact: true }));
      const existing = contacts.getByRole('dialog', { name: 'Outer', exact: true });
      await existing.getByText('Outer Pier already has a page', { exact: true }).waitFor();
      await press(existing.getByRole('button', { name: 'Open ›', exact: true }));
      await frame.getByRole('heading', { name: 'Outer Pier', exact: true }).waitFor();
    }
    assert.deepEqual(pageErrors, []);
    report.push({ key, layout, restingMin, hoverMin, heldMin });
    await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    await page.close();
  }
} catch (error) {
  console.error(errors());
  await page?.screenshot({ path: join(output, 'failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
