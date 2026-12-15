import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-picture-fixture', '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const firstAlt = 'Map of the fictional estuary';
const nextAlt = 'A more recent plan of the fictional estuary';
const pageAlt = 'Map on the fictional estuary’s tidal flow page';
let browser;

async function openHome(page, origin, look = 'black') {
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Tidal ecology Learns' }).click();
  await page.locator('.research-home-headline').waitFor();
}

async function loaded(image) {
  await image.and(image.page().locator('img[src]')).waitFor();
  await image.evaluate(async node => {
    if (!node.complete || !node.naturalWidth) await node.decode();
  });
}

async function focused(page, name) {
  await page.getByRole('button', { name, exact: true }).and(page.locator(':focus')).waitFor();
}

async function contrast(control) {
  return control.evaluate(node => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const parents = [];
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) parents.unshift(ancestor);
    const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
    const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map(value => value / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      .reduce((sum, value, channel) => sum + value * [0.2126, 0.7152, 0.0722][channel], 0);
    for (const ancestor of parents) paint(getComputedStyle(ancestor).backgroundColor);
    const background = luminance();
    paint(getComputedStyle(node).color);
    const foreground = luminance();
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  });
}

try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_picture_setup' });
  const offer = (variant, alt) => control({ method: 'wiki_picture_offer', variant, alt, ...seed });
  const firstOffer = await offer('first', firstAlt);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  const reader = await control({ method: 'wiki_picture_agent_reader' });
  const agent = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const carrierReads = request => request.method() === 'POST' &&
    new URL(request.url()).pathname === '/api/view' && request.postDataJSON().name === 'source' &&
    request.postDataJSON().args.source_ref?.id === firstOffer.carrier;
  const agentSourceReads = [];
  agent.on('request', request => { if (carrierReads(request)) agentSourceReads.push(request); });
  await openHome(agent, reader.origin);
  await agent.locator('.research-home').getByText('Home finding number 1.', { exact: true }).waitFor();
  assert.equal(await agent.locator('.wiki-picture-offer:visible').count(), 0);
  assert.deepEqual(agentSourceReads, []);
  console.log('Agent reader sees no Wiki offer and the Wiki makes no offer source request.');
  await agent.close();

  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
  const mediaReads = new Map();
  const pageErrors = [];
  const viewReads = [];
  const personSourceReads = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/media/read') {
      const id = request.postDataJSON().media_id;
      mediaReads.set(id, (mediaReads.get(id) ?? 0) + 1);
    }
    if (path === '/api/view') viewReads.push(request.postDataJSON().name);
    if (carrierReads(request)) personSourceReads.push(request);
  });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  assert.ok(!viewReads.includes('knowledge_research') && personSourceReads.length === 0);
  await page.getByRole('button', { name: 'Tidal ecology Learns' }).click();
  const home = page.locator('.research-home');
  const picture = home.locator('.wiki-picture');
  const waiting = picture.locator('.wiki-picture-offer');
  const first = picture.getByRole('img', { name: firstAlt });
  await loaded(first);
  assert.equal(await waiting.getByText('Kiran suggests this map', { exact: true }).count(), 1);
  assert.equal(await waiting.getByText('It shows on the page once someone keeps it.', { exact: true }).count(), 1);
  const choice = await waiting.getByRole('button', { name: 'Keep', exact: true }).boundingBox();
  assert.ok(choice.y + choice.height <= (await first.boundingBox()).y, 'the words and the choice come before the picture');
  assert.equal(await picture.evaluate(node => node.previousElementSibling.matches('.research-home-headline')), true);
  await picture.screenshot({ path: join(output, engine + '-first-offer-390.png') });

  await waiting.getByRole('button', { name: 'Drop', exact: true }).tap();
  await picture.getByText('Map dropped.', { exact: true }).waitFor();
  await home.locator('.research-home-headline:focus').waitFor();
  await picture.getByRole('button', { name: 'Undo', exact: true }).tap();
  await loaded(first);
  await waiting.getByRole('button', { name: 'Keep', exact: true }).tap();
  await focused(page, 'Open the map full size');
  assert.equal(await waiting.isVisible(), false);
  await loaded(first);
  const before = await first.evaluate(node => {
    window.testWikiImage = node;
    return node.src;
  });
  const mediaBefore = [...mediaReads];

  const imageButton = picture.getByRole('button', { name: 'Open the map full size' });
  const pin1 = picture.getByRole('button', { name: '1, Finding 1' });
  const pin2 = picture.getByRole('button', { name: '2, Finding 2' });
  const photo = await first.boundingBox();
  const firstHit = await pin1.boundingBox();
  const secondHit = await pin2.boundingBox();
  for (const hit of [firstHit, secondHit]) assert.deepEqual([hit.width, hit.height], [44, 44]);
  assert.ok(Math.abs((secondHit.x - firstHit.x) - photo.width * 0.03) < 1);
  assert.ok(secondHit.x - firstHit.x < 22);
  for (const [index, point] of [firstHit, secondHit].entries()) {
    await first.scrollIntoViewIfNeeded();
    const current = await first.boundingBox();
    await page.touchscreen.tap(point.x + 22, current.y + current.height * 0.4);
    await home.locator(`.wiki-picture-target[data-wiki-picture-row="Finding ${index + 1}"]`).waitFor();
  }
  await home.locator('.wiki-picture-target').first().waitFor({ state: 'detached' });
  assert.equal(await picture.getByRole('link', { name: 'Open the map ↗' }).getAttribute('href'), 'https://example.org/estuary');

  await imageButton.scrollIntoViewIfNeeded();
  const pressBox = await first.boundingBox();
  const observedRefresh = page.waitForResponse(response => {
    const request = response.request();
    return new URL(response.url()).pathname === '/api/view' && request.postDataJSON().name === 'knowledge_research' && response.ok();
  });
  await page.mouse.move(pressBox.x + pressBox.width * 0.15, pressBox.y + pressBox.height * 0.5);
  await page.mouse.down();
  try {
    await control({ method: 'wiki_picture_refresh', operation: 'press-1150', ...seed });
    await observedRefresh;
    assert.equal(await first.evaluate(node => window.testWikiImage === node), true);
  } finally {
    await page.mouse.up();
  }
  const dialog = picture.getByRole('dialog');
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('button', { name: '1, Finding 1' }).count(), 1);
  const previewBox = await dialog.getByRole('img', { name: firstAlt }).boundingBox();
  assert.ok(previewBox.width >= photo.width - 8, JSON.stringify({ previewBox, photo }));
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await home.getByText('Research observation press-1150.', { exact: true }).waitFor();
  assert.equal(await first.evaluate((node, url) => window.testWikiImage === node && node.src === url, before), true);
  assert.deepEqual([...mediaReads], mediaBefore);
  await picture.getByRole('button', { name: '9, Did the inlet change?' }).press('Enter');
  await home.locator('.wiki-picture-target[data-wiki-picture-row="Did the inlet change?"]').waitFor();
  console.log('Both touch presses reached the nearest row, and live refresh preserved a held picture press and its media.');

  const added = await control({ method: 'wiki_research_home_questions', wiki: seed.wiki, batch: 1150, count: 100 });
  assert.equal(added.status, 'committed');
  const race = await browser.newPage({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true });
  await openHome(race, origin);
  await race.getByRole('button', { name: 'More open questions', exact: true }).waitFor();
  assert.equal(await race.getByText('Did the inlet change?', { exact: true }).count(), 0);
  const isPageRead = (request, name) => request.method() === 'POST' &&
    new URL(request.url()).pathname === '/api/view' && request.postDataJSON().name === name;
  const isNextQuestions = request => isPageRead(request, 'knowledge_research') &&
    request.postDataJSON().args.section === 'open_questions' && request.postDataJSON().args.cursor != null;
  const { promise: releaseRowRead, resolve: releaseRead } = Promise.withResolvers();
  const holdRead = async route => {
    if (isNextQuestions(route.request())) await releaseRowRead;
    await route.continue().catch(error => {
      if (!isNextQuestions(route.request())) throw error;
    });
  };
  await race.route('**/api/view', holdRead);
  const rowRead = race.waitForRequest(isNextQuestions);
  let reopenedHome = false;
  const { promise: reopening, resolve: onReopen } = Promise.withResolvers();
  try {
    await race.getByRole('button', { name: '9, Did the inlet change?' }).press('Enter');
    await rowRead;
    race.on('request', request => {
      if (isPageRead(request, 'knowledge_wiki_sections') && request.postDataJSON().args.page_id === seed.home) {
        reopenedHome = true;
        onReopen();
      }
    });
    await race.locator('.wiki-contents-name').getByText('Tidal flow', { exact: true }).click();
  } finally {
    releaseRead();
    await race.unroute('**/api/view', holdRead);
  }
  const chosenPage = race.getByRole('heading', { name: 'Tidal flow', exact: true });
  await Promise.race([chosenPage.waitFor(), reopening]);
  await race.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(reopenedHome, false, 'a pending pin read must not reopen Home after the reader chooses another page');
  assert.equal(await chosenPage.isVisible(), true);
  await race.close();
  console.log('A pending Home pin read leaves the newer Wiki page open.');

  await offer('newer', nextAlt);
  await loaded(waiting.getByRole('img', { name: nextAlt }));
  assert.equal(await first.isVisible(), true);
  assert.equal(await waiting.getByText('Kiran suggests a newer plan', { exact: true }).count(), 1);
  assert.equal(await waiting.getByText(/ · replaces the one above$/).count(), 1);
  assert.equal(await picture.getByRole('button', { name: /^Remove/ }).count(), 0, 'the page itself has no Remove');
  await picture.getByRole('button', { name: 'Open the map full size' }).press('Enter');
  assert.equal(await dialog.getByRole('button', { name: 'Remove this map and the suggestion', exact: true }).count(), 1);
  await dialog.screenshot({ path: join(output, engine + '-full-size-remove-390.png') });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await waiting.getByRole('button', { name: 'Open the plan full size' }).tap();
  await dialog.getByRole('button', { name: '2, Finding 2' }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /^Remove/ }).count(), 0, 'a suggestion is dropped, not removed');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await picture.screenshot({ path: join(output, engine + '-newer-offer-390.png') });

  for (const width of [320, 390, 1280]) {
    for (const look of ['black', 'paper']) {
      for (const colorScheme of ['light', 'dark']) {
        const visual = await browser.newPage({ viewport: { width, height: 980 }, colorScheme,
          isMobile: width < 600, hasTouch: width < 600 });
        await openHome(visual, origin, look);
        const map = visual.locator('.research-home .wiki-picture');
        await loaded(map.getByRole('img', { name: firstAlt }));
        await loaded(map.getByRole('img', { name: nextAlt }));
        const geometry = await map.locator('.wiki-picture-stage').first().evaluate(stage => {
          const { width, height } = stage.querySelector('img').getBoundingClientRect();
          const pin = stage.querySelector('.wiki-picture-pin');
          const pinBox = pin.getBoundingClientRect();
          const box = stage.getBoundingClientRect();
          return { width, height, x: (pinBox.x + pinBox.width / 2 - box.x) / width,
            y: (pinBox.y + pinBox.height / 2 - box.y) / height, overflow: document.documentElement.scrollWidth };
        });
        assert.ok(Math.abs(geometry.width / geometry.height - 484 / 280) < 0.01, JSON.stringify(geometry));
        assert.ok(Math.abs(geometry.x - 0.48) < 0.002 && Math.abs(geometry.y - 0.4) < 0.002, JSON.stringify(geometry));
        assert.ok(geometry.width <= 610 && geometry.overflow === width, JSON.stringify(geometry));
        const controls = [
          map.locator('.wiki-picture-pin-number > span').first(),
          map.locator('.wiki-picture-pin-number > span').nth(1),
          map.getByRole('button', { name: 'Keep', exact: true }),
          map.getByRole('button', { name: 'Drop', exact: true }),
          map.getByRole('link', { name: 'Open the map ↗' }),
          map.locator('.wiki-picture-caption .wiki-picture-source').first(),
          map.locator('.wiki-picture-words > p').last(),
        ];
        for (const control of controls) {
          assert.ok(await contrast(control) >= 4.5, `${look} ${colorScheme} ${width} ${await control.textContent()}`);
          if (width === 1280) {
            await control.hover({ force: true });
            assert.ok(await contrast(control) >= 4.5);
          }
        }
        if (colorScheme === 'dark') {
          await visual.evaluate(() => window.scrollTo(0, 0));
          await visual.screenshot({ path: join(output, `${engine}-${look}-${width}.png`) });
        }
        await visual.close();
      }
    }
  }
  const keepAttempts = [];
  let withholding = true;
  const loseReceipt = async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'knowledge.page_picture_decide' || request.args.decision !== 'keep') return route.continue();
    keepAttempts.push(request);
    if (!withholding) return route.continue();
    if (keepAttempts.length === 1) assert.equal((await (await route.fetch()).json()).status, 'committed');
    await route.abort('failed');
  };
  await page.route('**/api/command', loseReceipt);
  await waiting.getByRole('button', { name: 'Keep', exact: true }).tap();
  const retry = picture.getByRole('button', { name: 'Retry', exact: true });
  await retry.waitFor();
  withholding = false;
  await retry.tap();
  await focused(page, 'Open the plan full size');
  assert.ok(keepAttempts.length >= 2);
  for (const attempt of keepAttempts.slice(1)) assert.deepEqual(keepAttempts[0], attempt);
  await page.unroute('**/api/command', loseReceipt);
  await picture.getByRole('button', { name: 'Undo', exact: true }).tap();
  await focused(page, 'Open the map full size');
  assert.equal(await waiting.getByRole('img', { name: nextAlt }).count(), 1);
  await waiting.getByRole('button', { name: 'Drop', exact: true }).tap();
  await picture.getByText('Plan dropped.', { exact: true }).waitFor();
  await focused(page, 'Open the map full size');

  await offer('page', pageAlt);
  await picture.getByRole('button', { name: '3, Tidal flow' }).press('Enter');
  const ordinary = page.locator('.wiki-page-body > .wiki-picture');
  await loaded(ordinary.getByRole('img', { name: pageAlt }));
  assert.equal(await ordinary.evaluate(node => node === node.parentElement.firstElementChild), true);
  await ordinary.getByRole('button', { name: 'Keep', exact: true }).tap();
  await focused(page, 'Open the map full size');
  await ordinary.getByRole('button', { name: 'Open the map full size' }).tap();
  await ordinary.getByRole('button', { name: 'Remove this map', exact: true }).tap();
  await ordinary.getByRole('dialog').waitFor({ state: 'detached' });
  await ordinary.getByText('Map removed.', { exact: true }).waitFor();
  await ordinary.getByRole('img', { name: pageAlt }).waitFor({ state: 'detached' });

  const shallowAlt = 'A very shallow chart of the test inlet';
  await offer('shallow', shallowAlt);
  await page.locator('.wiki-contents-name').getByText('Tidal ecology', { exact: true }).click();
  await loaded(waiting.getByRole('img', { name: shallowAlt }));
  await waiting.getByRole('button', { name: 'Keep', exact: true }).tap();
  await waiting.waitFor({ state: 'hidden' });
  const shallow = picture.getByRole('img', { name: shallowAlt });
  await loaded(shallow);
  assert.ok((await shallow.boundingBox()).height < 44);
  const bounds = await shallow.locator('..').evaluate(stage => {
    const frame = stage.getBoundingClientRect();
    const pin = stage.querySelector('.wiki-picture-pin').getBoundingClientRect();
    const image = stage.querySelector('img').getBoundingClientRect();
    const badgesOverlap = [...stage.querySelectorAll('.wiki-picture-pin-number > span')].every(badge => {
      const box = badge.getBoundingClientRect();
      const centre = box.top + box.height / 2;
      const radius = parseFloat(getComputedStyle(badge).getPropertyValue('--pin-radius'));
      return centre + radius > image.top && centre - radius < image.bottom;
    });
    return { stageBottom: frame.bottom, pinBottom: pin.bottom, pinHeight: pin.height, badgesOverlap };
  });
  assert.ok(bounds.pinBottom <= bounds.stageBottom + 0.5 && bounds.pinHeight === 44 &&
    bounds.badgesOverlap, JSON.stringify(bounds));
  const legend = picture.getByText('W'.repeat(128), { exact: true });
  assert.ok((await legend.boundingBox()).height > 25);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

  const extraAlt = 'Another chart suggested for the fictional estuary';
  await offer('replacement', extraAlt);
  await loaded(waiting.getByRole('img', { name: extraAlt }));
  await picture.getByRole('button', { name: 'Open the map full size', exact: true }).first().press('Enter');
  await dialog.getByRole('button', { name: 'Remove this map and the suggestion', exact: true }).tap();
  await dialog.waitFor({ state: 'detached' });
  await shallow.waitFor({ state: 'detached' });
  await waiting.getByRole('img', { name: extraAlt }).waitFor({ state: 'detached' });
  await picture.getByText('Map and suggestion removed.', { exact: true }).waitFor();
  await home.locator('.research-home-headline:focus').waitFor();

  await page.route('**/api/media/read', route => route.abort());
  const unavailableAlt = 'A map with an unavailable source';
  await offer('unavailable', unavailableAlt);
  await waiting.getByRole('button', { name: 'Retry loading map' }).waitFor();
  await waiting.getByRole('button', { name: 'Keep', exact: true }).tap();
  await waiting.waitFor({ state: 'hidden' });
  const unavailable = picture.getByRole('img', { name: unavailableAlt });
  assert.equal(await unavailable.getAttribute('src'), null);
  const failedOpener = picture.getByRole('button', { name: 'Open the map full size' });
  await failedOpener.waitFor();
  const { width, height } = await failedOpener.boundingBox();
  assert.ok(width >= 44 && height >= 44);
  await failedOpener.tap();
  await dialog.getByRole('button', { name: 'Remove this map', exact: true }).tap();
  await dialog.waitFor({ state: 'detached' });
  await unavailable.waitFor({ state: 'detached' });
  await picture.getByText('Map removed.', { exact: true }).waitFor();
  await home.locator('.research-home-headline:focus').waitFor();
  console.log('A kept picture can be removed in the viewer even when its image fails to load.');
  assert.deepEqual(pageErrors, []);
  console.log('Verified first and newer offers, notice and focus, both layouts, source link, page navigation, and removal.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  if (errors()) process.stderr.write(errors());
  assert.equal(status.code, 0, JSON.stringify(status));
}
