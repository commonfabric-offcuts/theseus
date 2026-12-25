import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser, page;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'picture-navigation';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden pictures' }] });
  const post = async (id, words) => {
    const result = await control({ method: 'agent_message', operation_id: '1392-' + id, topic_id: topic,
      sender: agent, source: 'topic', addressees: [actor], intent: 'tell', ...words });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const first = 'Garden.png', second = 'detail-'.repeat(42) + 'xx.png';
  assert.equal(second.length, 300);
  const root = await post('root', { join: true, member: true, divergence_reason: 'Open the garden pictures.',
    body: 'Garden plan and detail.', attachments: [
      { name: first, png: [960, 640] }, { name: 'Notes.txt', text: 'Garden notes' },
      { name: second, png: [320, 960] },
    ] });
  const single = await post('single', { reply_to: root, reply_without_quote: 'Share the single sketch.',
    body: 'One sketch.', attachments: [{ name: 'Sketch.png', png: [500, 400] }] });
  const coverTopic = 'cover-picture-navigation';
  const [cover] = await control({ method: 'navigation_topics', topics: [
    { id: coverTopic, title: 'Garden cover', participants: [agent] },
  ] });
  const coverRoot = cover.result.message_id;
  const commit = async (operation_id, request) => {
    const receipt = await control({ operation_id, sender: agent, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const payload = await commit('1392-cover-pictures', { method: 'agent_message', topic_id: coverTopic,
    body: 'Garden cover drawings', source: 'topic', join: true, reply_to: coverRoot,
    reply_without_quote: 'Share garden drawings.', attachments: [
      { name: first, png: [960, 640] }, { name: second, png: [320, 960] },
    ] });
  await commit('1392-cover-third-picture', { method: 'agent_message', topic_id: coverTopic,
    body: 'A separate sketch', source: 'topic', reply_to: coverRoot, reply_without_quote: 'Share the separate sketch.',
    attachments: [{ name: 'Separate sketch.png', png: [400, 300] }] });
  await commit('1392-cover-name', { method: 'stack_act', kind: 'stack.name', message_id: coverRoot,
    args: { name: 'Garden cover' } });
  await commit('1392-cover', { method: 'stack_act', kind: 'stack.cover', message_id: coverRoot,
    args: { nature: 'Design', stands: 'Garden cover drawings', payload: {
      kind: 'preview', text: 'Garden drawings', link: origin + '/garden', message_id: payload.message_id,
    } } });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 1280, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, height = phone ? 844 : 950;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone,
      reducedMotion: 'reduce' });
    page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const faults = [];
    let phase = 'opening Feed';
    page.on('pageerror', error => faults.push({ phase, message: error.message, stack: error.stack }));
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    const href = origin + '/?topic=' + topic;
    const open = locator => phone ? locator.tap() : locator.click();
    await page.goto(href);
    await open(page.locator(`.message-card[data-id="${root}"] .card-image img`).first());
    const view = page.locator(phone ? '#image-page' : '.image-window');
    const img = view.locator(phone ? '.image-page-view img' : '.floating-window-body img');
    const previous = view.getByRole('button', { name: 'Previous picture' });
    const next = view.getByRole('button', { name: 'Next picture' });
    const position = view.locator('.picture-run-position');
    const waitImage = async (name, count) => {
      await view.getByAltText(name, { exact: true }).waitFor();
      await img.evaluate(node => node.decode());
      if (count) await position.filter({ hasText: count }).waitFor();
    };
    await waitImage(first, '1 of 2');
    assert.equal(await previous.isHidden(), true);
    assert.equal(await next.isEnabled(), true);
    const before = phone ? null : await view.boundingBox();
    if (!phone) {
      await view.locator('.floating-window-body').hover();
      await view.getByRole('button', { name: 'Zoom in' }).click();
    }
    await open(next);
    await waitImage(second, '2 of 2');
    assert.equal(await next.isHidden(), true);
    assert.equal(await previous.isEnabled(), true);
    if (!phone) {
      assert.deepEqual(await view.boundingBox(), before);
      assert.equal(await view.getByRole('button', { name: 'Fit', exact: true }).getAttribute('aria-pressed'), 'true');
      assert.equal(await view.locator('.floating-window-name').textContent(), second);
      assert.ok((await view.getByRole('link', { name: 'Open message ›' }).getAttribute('href')).includes(root));
      await view.getByRole('button', { name: 'More image actions' }).click();
      const back = page.getByRole('menuitem', { name: /Previous picture/ });
      await back.waitFor();
      assert.equal(await back.locator('[data-glyph]').getAttribute('data-glyph'), 'back');
      assert.equal(await page.getByRole('menuitem', { name: /Next picture/ }).isDisabled(), true);
      if (width === 1280) await page.screenshot({ path: `${out}/menu-${look}-${width}.png` });
      await page.keyboard.press('Escape');
      await view.locator('.floating-window-body').hover();
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `${out}/${look}-${width}.png` });
    if (phone) {
      const arrow = await previous.boundingBox();
      assert.ok(arrow && arrow.y >= 0 && arrow.y + arrow.height <= height);
      await open(previous);
    }
    else {
      await view.locator('.floating-window-body').focus();
      await page.keyboard.press('ArrowLeft');
    }
    await waitImage(first, '1 of 2');
    assert.equal(await previous.isHidden(), true);
    if (phone) await page.goto(href);
    else {
      await view.getByRole('button', { name: 'Close window' }).click();
      await view.waitFor({ state: 'detached' });
    }
    await open(page.locator(`.message-card[data-id="${single}"] .card-image img`));
    await waitImage('Sketch.png');
    assert.equal(await previous.count(), 0);
    assert.equal(await next.count(), 0);
    if (!phone) await view.getByRole('button', { name: 'Close window' }).click();
    await page.goto(href);
    await open(page.getByRole('tab', { name: /^Knowledge/ }));
    phase = 'navigating Files';
    const files = page.locator('.knowledge-resources [data-key=images]');
    const thumbs = files.locator('[data-rail-image]');
    await files.getByRole('link', { name: 'Notes.txt', exact: true }).waitFor();
    await open(files.getByRole('button', { name: 'All 4 ›', exact: true }));
    await thumbs.nth(2).waitFor();
    const names = await thumbs.locator('.file-name').allTextContents();
    assert.deepEqual(names.slice().sort(), [first, second, 'Sketch.png'].sort());
    await open(thumbs.first());
    const frame = view.locator(phone ? '.image-page-frame' : '.floating-window-body');
    // A transparent arrow still has a box. Check what the viewer actually paints.
    const painted = async expected => {
      const labels = await frame.locator('.picture-arrow').evaluateAll(buttons => buttons
        .filter(button => button.getClientRects().length && Number(getComputedStyle(button).opacity))
        .map(button => button.getAttribute('aria-label')));
      assert.deepEqual(labels, expected);
    };
    const checkPosition = async (index, available) => {
      await waitImage(names[index], `${index + 1} of 3 · Files`);
      assert.equal(await previous.isHidden(), index === 0);
      assert.equal(await next.isHidden(), index === 2);
      if (!phone) {
        await page.mouse.move(1, 1);
        await frame.focus();
        await painted([]);
        await frame.hover();
      }
      await painted(available);
    };
    await checkPosition(0, ['Next picture']);
    if (!phone) {
      await view.getByRole('button', { name: 'More image actions' }).click();
      assert.equal(await page.getByRole('menuitem', { name: /Previous picture/ }).isDisabled(), true);
      assert.equal(await page.getByRole('menuitem', { name: /Next picture/ }).isEnabled(), true);
      await page.keyboard.press('Escape');
    }
    await open(next);
    await checkPosition(1, ['Previous picture', 'Next picture']);
    await open(next);
    await checkPosition(2, ['Previous picture']);
    if (!phone) {
      await page.mouse.move(1, 1);
      for (const [key, end, label] of [['ArrowLeft', 0, 'Previous picture'], ['ArrowRight', 2, 'Next picture']]) {
        await page.keyboard.press(key);
        await waitImage(names[1], '2 of 3 · Files');
        const arrow = end === 0 ? previous : next;
        // macOS WebKit can skip buttons during Tab navigation.
        if (engine === 'webkit') await arrow.focus();
        else {
          await page.keyboard.press('Tab');
          if (end === 2) await page.keyboard.press('Tab');
        }
        assert.equal(await arrow.evaluate(button => button.matches(':focus-visible')), true);
        await painted([label]);
        await page.keyboard.press(key);
        await waitImage(names[end], `${end + 1} of 3 · Files`);
        assert.equal(await frame.evaluate(node => node === document.activeElement), true);
        await painted([]);
      }
      await frame.hover();
    }
    const filesMessage = names[2] === 'Sketch.png' ? single : root;
    assert.ok((await view.getByRole('link', { name: /^Open (its )?message/ }).getAttribute('href')).includes(filesMessage));
    await page.screenshot({ path: `${out}/files-${look}-${width}.png` });
    if (!phone) await view.getByRole('button', { name: 'Close window' }).click();

    phase = 'opening cover';
    await page.goto(origin + '/?topic=' + coverTopic);
    const coverImage = page.locator('#messages .cover-payload-image img');
    await open(coverImage);
    await waitImage(first, '1 of 2');
    if (!phone) {
      phase = 'reopening the cover and adopting Files';
      const activate = async target => {
        await target.focus();
        await page.keyboard.press('Enter');
      };
      await activate(coverImage);
      assert.equal(await view.count(), 1);
      await waitImage(first, '1 of 2');
      assert.equal(await next.isEnabled(), true);
      await activate(page.getByRole('tab', { name: /^Knowledge/ }));
      const coverFiles = page.locator('.knowledge-resources [data-key=images] [data-rail-image]');
      await coverFiles.nth(2).waitFor();
      const ordered = await coverFiles.locator('.file-name').allTextContents();
      const index = ordered.indexOf(first);
      assert.equal(ordered.length, 3);
      assert.ok(index >= 0);
      await activate(coverFiles.nth(index));
      await waitImage(first, `${index + 1} of 3 · Files`);
      assert.equal(await view.count(), 1);
      const readAgain = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/view')) return false;
        const request = response.request().postDataJSON();
        return request?.name === 'source' && request.args?.source_ref?.id === payload.message_id;
      });
      await commit(`1392-refresh-${width}-${look}`, { method: 'agent_message', topic_id: coverTopic,
        body: 'Update the open viewer.', source: 'topic', reply_to: coverRoot, reply_without_quote: 'Refresh the topic.' });
      await (await readAgain).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await waitImage(first, `${index + 1} of 3 · Files`);
      await activate(page.getByRole('tab', { name: /^Feed/ }));
      await activate(coverImage);
      await waitImage(first, '1 of 2');
      assert.equal(await view.count(), 1);
    }
    await open(next);
    await waitImage(second, '2 of 2');
    assert.deepEqual(faults, []);
    report.push({ width, look, surface: 'Feed, Files and cover', passed: true });
    await context.close();
  }

  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const team = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce' });
    try {
      const { origin } = await team.control({ method: 'ready' });
      const ids = await team.control({ method: 'for-you-deliveries' });
      page = await context.newPage();
      page.setDefaultTimeout(12000);
      const faults = [];
      const observe = tab => tab.on('pageerror', error => faults.push(error.message));
      observe(page);
      await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
      const press = target => phone ? target.tap() : target.click();
      await page.goto(origin + '/?topic=t1');
      const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
      await press(phone ? page.locator('.for-you-chip[aria-haspopup="dialog"]') : panel.locator('.floating-window-title'));
      const row = panel.locator(`[data-dossier="${ids.preview.root}"]`);
      const image = row.locator('.for-you-question-resources img').first();
      await row.locator('.cover-accept').waitFor();
      const openPicture = async () => {
        if (!phone) {
          await press(image);
          return page;
        }
        const [tab] = await Promise.all([context.waitForEvent('page'), press(image)]);
        observe(tab);
        return tab;
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        const tab = await openPicture();
        const view = tab.locator(phone ? '#image-page' : '.image-window');
        const count = view.locator('.picture-run-position');
        const next = view.getByRole('button', { name: 'Next picture' });
        for (let position = 1; position <= 5; position++) {
          const photo = view.getByAltText(`preview-${position}.png`, { exact: true });
          await photo.waitFor();
          await photo.evaluate(node => node.decode());
          await count.filter({ hasText: `${position} of 5` }).waitFor();
          if (position < 5) await press(next);
        }
        assert.equal(await next.isHidden(), true);
        if (!attempt) await tab.screenshot({ path: `${out}/for-you-${look}-${width}.png` });
        if (phone) {
          assert.equal(await tab.evaluate(() => window.opener), null);
          await tab.close();
        } else await view.getByRole('button', { name: 'Close window' }).click();
      }
      assert.deepEqual(faults, []);
      report.push({ width, look, surface: 'For you', passed: true });
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await team.exit, { code: 0, signal: null }, team.errors());
    }
  }
} catch (error) {
  report.push({ error: error.stack });
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ report, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
