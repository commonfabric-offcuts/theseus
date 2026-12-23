import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { fixtureControl } from './fixture_control.mjs';
import { Api } from '../web/api.mjs';

const [output, engine, mode = 'candidate'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'display-pictures', wholeTopic = 'whole-display-picture';
const questionTopic = 'wheelhouse-display-picture';
const note = 'display-picture-notebook';
const foldTopics = new Map([1280, 390].map(width => [width, { topic: 'fold-display-picture-' + width }]));
const foldOnly = mode === 'fold-held' || mode === 'fold-candidate';
const report = { engine, mode, cases: [] };
const violations = [];
let browser;
let currentPage;
await mkdir(output, { recursive: true });

function instrument(instance) {
  localStorage.setItem(JSON.stringify(['aim-next', instance, 'reader-layout', 'mode']), 'wide');
  const state = window.pictureEvidence = {
    decodes: [], held: 0, peakHeld: 0, peakPixels: 0, created: [], revoked: [], firstWholeCopies: [],
    pinnedAndWhole: [],
  };
  document.addEventListener('load', event => {
    const image = event.target;
    if (!image.matches?.('img.image-thumb')) return;
    const surface = image.closest('#topic-pins') ? 'pinned'
      : image.closest('[data-whole-pictures]') ? 'whole' : null;
    if (surface) {
      const pin = document.querySelector('#topic-pins .topic-pin-thumbnail');
      const photo = pin?.querySelector('img'), glyph = pin?.querySelector('.glyph');
      const visible = node => node?.getClientRects().length && getComputedStyle(node).visibility === 'visible';
      const pinPaint = visible(photo) && photo.complete && photo.naturalWidth ? 'picture'
        : visible(glyph) ? 'glyph' : pin ? 'blank' : 'absent';
      state.pinnedAndWhole.push({ surface, pinPaint, millisecond: performance.now() });
    }
  }, true);
  const bitmaps = new WeakMap(), copies = new WeakMap();
  const make = window.createImageBitmap;
  window.createImageBitmap = async (...args) => {
    const receipt = { type: args[0].type, bytes: args[0].size, heldAtStart: state.held };
    state.decodes.push(receipt);
    state.peakHeld = Math.max(state.peakHeld, ++state.held);
    try {
      const bitmap = await make(...args);
      bitmaps.set(bitmap, receipt);
      receipt.width = bitmap.width;
      receipt.height = bitmap.height;
      state.peakPixels = Math.max(state.peakPixels, bitmap.width * bitmap.height);
      return bitmap;
    } catch (error) {
      state.held--;
      throw error;
    }
  };
  const close = ImageBitmap.prototype.close;
  ImageBitmap.prototype.close = function () {
    const receipt = bitmaps.get(this);
    if (receipt) {
      bitmaps.delete(this);
      receipt.closed = true;
      state.held--;
    }
    return close.call(this);
  };
  const encode = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
    const dimensions = [this.width, this.height];
    return encode.call(this, blob => {
      if (blob) copies.set(blob, dimensions);
      callback(blob);
    }, ...args);
  };
  const create = URL.createObjectURL;
  const release = URL.revokeObjectURL;
  const urls = new Map(), blobs = new Map();
  URL.createObjectURL = blob => {
    const url = create(blob);
    blobs.set(url, blob);
    state.created.push({ url, type: blob.type, raster: copies.get(blob) ?? null });
    if (copies.has(blob)) urls.set(url, copies.get(blob));
    return url;
  };
  URL.revokeObjectURL = url => {
    urls.delete(url);
    blobs.delete(url);
    state.revoked.push(url);
    return release(url);
  };
  state.sha256 = async url => {
    const result = await crypto.subtle.digest('SHA-256', await blobs.get(url).arrayBuffer());
    return [...new Uint8Array(result)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(url) {
    const tile = this.closest('[data-whole-pictures] > .card-image');
    if (tile && this.matches('.image-thumb')) state.firstWholeCopies.push({
      layoutWidth: tile.style.getPropertyValue('--picture-width'),
      width: this.getBoundingClientRect().width,
      raster: urls.get(url) ?? null,
    });
    src.set.call(this, url);
  } });
}

const send = async (fields) => {
  const sent = await control({ method: 'agent_message', source: 'topic', read: true,
    divergence_reason: 'Independent native display picture fixture.', ...fields });
  assert.equal(sent.status, 'committed', JSON.stringify(sent));
  return sent.result.message_id;
};
const fixtureHash = async name => createHash('sha256').update(await readFile('tests/fixtures/media/' + name)).digest('hex');
const urlHash = (page, url) => page.evaluate(url => pictureEvidence.sha256(url), url);

async function geometry(images, count, sourceWidth = 3200, sourceHeight = 3016, sized = true) {
  const deadline = Date.now() + 16000;
  let values;
  do {
    await images.nth(count - 1).waitFor({ state: 'attached', timeout: Math.max(1, deadline - Date.now()) });
    values = await images.evaluateAll(async (nodes, count) => {
      if (nodes.length !== count) return null;
      const sources = nodes.map(img => img.src);
      try { await Promise.all(nodes.map(img => img.decode())); }
      catch { return null; } // A repaint can retire a thumbnail during decode.
      if (nodes.some((img, index) => !img.isConnected || img.src !== sources[index])) return null;
      return nodes.map(img => {
        const style = getComputedStyle(img), box = img.getBoundingClientRect();
        const space = (...names) => names.reduce((sum, name) => sum + parseFloat(style[name]), 0);
        return {
          cssWidth: box.width - space('borderLeftWidth', 'borderRightWidth', 'paddingLeft', 'paddingRight'),
          cssHeight: box.height - space('borderTopWidth', 'borderBottomWidth', 'paddingTop', 'paddingBottom'),
          width: img.naturalWidth, height: img.naturalHeight, src: img.src, fit: style.objectFit,
          dpr: devicePixelRatio, decoding: img.getAttribute('decoding'),
        };
      });
    }, count);
  } while (!values && Date.now() < deadline);
  assert.ok(values, `The ${count} pictures finished decoding on their current elements`);
  for (const value of values) {
    if (sized) {
      const horizontal = value.cssWidth / sourceWidth;
      const vertical = value.cssHeight / sourceHeight;
      const fit = value.fit === 'contain' ? Math.min(horizontal, vertical) : Math.max(horizontal, vertical);
      const expected = Math.min(1, fit * value.dpr);
      if (Math.abs(value.width - Math.ceil(sourceWidth * expected)) > 1 ||
          Math.abs(value.height - Math.ceil(sourceHeight * expected)) > 1 || value.decoding !== 'async') {
        violations.push({ phase: report.phase, expected, ...value });
      }
    }
  }
  return values;
}

async function sharedDisplay(page) {
  const physical = Buffer.alloc(21);
  physical.writeUInt32BE(9);
  physical.write('pHYs', 4);
  physical.writeUInt32BE(5669, 8);
  physical.writeUInt32BE(5669, 12);
  physical[16] = 1;
  physical.writeUInt32BE(crc32(physical.subarray(4, 17)), 17);
  await page.evaluate(async density => {
    const { paintThumb, pictureSize, setInlineImageRatio } = await import('/image-pick.mjs');
    window.originalPictureSize = pictureSize;
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
    const encoded = type => new Promise(resolve => canvas.toBlob(resolve, type));
    canvas.width = 1900; canvas.height = 900;
    context.fillStyle = 'red'; context.fillRect(0, 0, 950, 900);
    context.fillStyle = 'blue'; context.fillRect(950, 0, 950, 900);
    const landscape = await encoded('image/jpeg');
    // EXIF APP1 with a single orientation=6 entry. The display turns the
    // left-hand red half to the top and the right-hand blue half to the bottom.
    const app1 = Uint8Array.of(255, 225, 0, 34, 69, 120, 105, 102, 0, 0,
      73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0);
    const rotated = new Blob([landscape.slice(0, 2), app1, landscape.slice(2)], { type: 'image/jpeg' });
    canvas.width = 742; canvas.height = 298;
    context.fillRect(0, 0, 742, 298);
    const screen = await encoded('image/png');
    const marked = new Blob([screen.slice(0, 33), Uint8Array.from(density), screen.slice(33)], { type: 'image/png' });

    window.sharedDisplayReadCount = 0;
    for (const [name, blob] of [['first', rotated], ['second', rotated], ['marked', marked]]) {
      const host = document.createElement('div');
      host.dataset.displayFixture = name;
      host.className = 'deck-image';
      host.style.width = '340px';
      host.style.maxWidth = '100%';
      document.body.append(host);
      paintThumb(host, blob.type, () => {
        if (blob === rotated) window.sharedDisplayReadCount++;
        return blob;
      }, img => {
        if (name === 'marked') img.style.cssText = 'width:150px;height:100px;border:0';
        setInlineImageRatio(img);
        host.append(img);
      }, name === 'second' ? { inlineName: 'Rotated harbor' } : {});
    }
  }, [...physical]);
  const fixture = name => page.locator(`[data-display-fixture="${name}"] img[src]`);
  const first = fixture('first'), second = fixture('second'), marked = fixture('marked');
  const [initial] = await geometry(first, 1, 900, 1900);
  const [reuse] = await geometry(second, 1, 900, 1900);
  const [retina] = await geometry(marked, 1, 742, 298);
  assert.equal(await page.evaluate(() => sharedDisplayReadCount), 1);
  assert.equal(initial.src, reuse.src);
  assert.equal(await page.evaluate(url => pictureEvidence.created.find(item => item.url === url).type, initial.src), 'image/jpeg');
  const colors = await first.evaluate(img => {
    const canvas = document.createElement('canvas');
    canvas.width = 10; canvas.height = 10;
    const context = canvas.getContext('2d');
    context.drawImage(img, 0, 0, 10, 10);
    return [2, 7].map(row => [...context.getImageData(5, row, 1, 1).data]);
  });
  assert.ok(colors[0][0] > 240 && colors[0][2] < 15 && colors[1][0] < 15 && colors[1][2] > 240, JSON.stringify(colors));
  const logical = await marked.evaluate(img => originalPictureSize(img));
  assert.deepEqual(logical, { width: 371, height: 149 });
  assert.notEqual(retina.width, logical.width);
  assert.equal(await marked.evaluate(img => img.style.getPropertyValue('--inline-image-width')), '371px');

  await second.click();
  await page.locator('[data-display-fixture="second"]').getByRole('button', { name: 'Open in new tab' }).waitFor();
  await page.waitForFunction(width => {
    const img = document.querySelector('[data-display-fixture="second"] img');
    return img?.complete && img.naturalWidth > width;
  }, initial.width);
  const [grown] = await geometry(second, 1, 900, 1900);
  assert.equal(await first.evaluate(img => img.src), initial.src);
  const original = await page.evaluate(() => pictureEvidence.created.find(item => item.type === 'image/jpeg').url);
  await first.evaluate(img => img.parentElement.remove());
  await page.waitForFunction(url => pictureEvidence.revoked.includes(url), initial.src);
  assert.equal(await page.evaluate(url => pictureEvidence.revoked.includes(url), original), false);
  await second.evaluate(img => img.parentElement.remove());
  await page.waitForFunction(urls => urls.every(url => pictureEvidence.revoked.includes(url)), [original, grown.src]);
  return { initial, grown, retina, logical, colors, originalAndCopiesReleased: true };
}

async function foldedDisplay(page, origin, { topic, first, reply, attachment }, expectedReads, phone, width) {
  const card = page.locator('#messages .message-card[data-id="' + reply + '"]');
  const header = card.locator(':scope > .message-fold-header');
  const row = card.locator(':scope > .message-folded');
  const fullImage = card.locator(':scope > .card-images img.image-thumb[src]');
  const foldImage = row.locator('.fold-picture img.image-thumb[src]');
  const reads = [];
  let deny = false;
  const matches = request => {
    const {media_id, source_ref} = request.postDataJSON();
    return media_id === attachment.id && source_ref?.id === reply;
  };
  await page.route('**/api/media/read', route => {
    if (matches(route.request())) {
      reads.push(route.request().postDataJSON().media_id);
      if (deny) return route.fulfill({status: 503, body: 'Repeated read refused by the fixture'});
    }
    return route.continue();
  });
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const stack = page.locator('#messages .reply-stack[data-stack="' + first + '"]');
  const toggle = stack.locator(':scope > .stack-toggle');
  if (await toggle.count() && await toggle.getAttribute('data-state') !== 'open') {
    await (phone ? toggle.tap() : toggle.click());
  }
  if (!await header.isVisible()) {
    const run = stack.locator('.stack-run[aria-expanded=false]:visible').first();
    if (await run.isVisible()) await (phone ? run.tap() : run.click());
    const earlier = card.locator(':scope > .message-earlier:visible');
    if (await earlier.isVisible()) await (phone ? earlier.tap() : earlier.click());
  }
  await header.scrollIntoViewIfNeeded();
  const [full] = await geometry(fullImage, 1, 3200, 3016, false);
  const original = await page.evaluate(() => pictureEvidence.created.findLast(
    entry => !entry.raster && !pictureEvidence.revoked.includes(entry.url)).url);
  assert.equal(await urlHash(page, original), attachment.sha256);
  const beforeFold = reads.length;
  assert.equal(beforeFold, 1, 'The mounted card has one verified original');
  deny = true;
  const folds = [];
  for (let repeat = 0; repeat < 2; repeat++) {
    const refused = expectedReads > 1 ? page.waitForResponse(response =>
      response.url().endsWith('/api/media/read') && response.status() === 503 && matches(response.request()))
      .catch(error => error) : null;
    await card.press('x');
    await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    console.log(width, 'folded picture-only reply', repeat + 1, 'requests', reads.length);
    assert.equal(await fullImage.count(), 1, 'The folded card retains its full image');
    if (refused) {
      const response = await refused;
      if (response instanceof Error) throw response;
      await row.locator('.fold-picture img').waitFor({state: 'detached'});
      assert.equal(await foldImage.count(), 0);
    } else {
      const [folded] = await geometry(foldImage, 1, 3200, 3016, false);
      assert.ok(folded.width <= full.width && folded.height <= full.height);
      if (mode !== 'control') assert.notEqual(folded.src, full.src);
      folds.push(folded);
    }
    await page.screenshot({path: join(output, width + '-fold-' + (repeat + 1) + '.png')});
    if (repeat === 0) {
      await (phone ? row.tap() : row.click());
      await row.waitFor({state: 'hidden'});
      const [reopened] = await geometry(fullImage, 1, 3200, 3016, false);
      assert.equal(reopened.src, full.src);
    }
  }
  assert.equal(reads.length - beforeFold, expectedReads - 1);
  const urls = Array.from(new Set([original, full.src, ...folds.map(fold => fold.src)]));
  assert.ok(await page.evaluate(url => !pictureEvidence.revoked.includes(url), original));
  await card.evaluate(element => element.remove());
  await page.waitForFunction(values => values.every(url => pictureEvidence.revoked.includes(url)), urls);
  return { full, folds, readsBeforeFold: beforeFold, foldReads: reads.length - beforeFold, urlsReleased: urls.length };
}

try {
  const facts = await control({ method: 'ready' });
  await control({ method: 'coordinator', coordinator: facts.agent, operation_id: 'harbor-fixture-coordinator' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Six harbor charts' },
    { id: wholeTopic, title: 'A whole chart' }, { id: questionTopic, title: 'Harbor decisions', participants: [facts.agent] },
    ...[...foldTopics.values()].map(({ topic }) => ({ id: topic, title: 'A folded harbor chart', participants: [facts.agent] }))] });
  const photos = Array.from({ length: 6 }, (_, index) => ({ name: 'harbor-' + (index + 1) + '.png', png: [3200, 3016] }));
  for (const target of foldTopics.values()) {
    const post = (suffix, fields) => send({ operation_id: target.topic + suffix, topic_id: target.topic,
      sender: facts.agent, ...fields });
    target.first = await post('-start', { body: 'Seasonal harbor charts.' });
    const reply = (suffix, fields) => post(suffix, { sender: 'person', reply_to: target.first, ...fields });
    target.reply = await reply('-picture', { body: '', attachments: [photos[0]] });
    await reply('-end', { sender: facts.agent, body: 'The seasonal charts are ready.',
      reply_without_quote: 'Add to the harbor record.', addressees: [facts.actor] });
    const source = await api.view('source', { kind: 'message', id: target.reply });
    target.attachment = source.attachments[0];
  }
  const baseline = await send({ operation_id: 'six-harbor-charts', topic_id: topic, sender: facts.agent, join: true,
    body: 'Six charts of the harbor.', attachments: photos });
  const animation = await send({ operation_id: 'harbor-animation', topic_id: topic, sender: facts.agent,
    body: 'Harbor motion.', attachments: [{ name: 'beacon.gif', image: 'one.gif' },
      { name: 'waves.png', image: 'animated.png' }, { name: 'flag.webp', image: 'animated.webp' },
      { name: 'small.png', image: 'one.png' }] });
  const whole = await send({ operation_id: 'whole-harbor-chart', topic_id: wholeTopic, sender: 'person',
    body: 'A whole chart of the harbor.', attachments: [photos[0]] });
  const { items } = await control({ method: 'agent_view', actor: facts.actor, name: 'topic_messages',
    args: { topic_id: topic, limit: 10 } });
  const original = items.find(item => item.id === baseline)?.attachments?.[0];
  const originalHash = original?.sha256;
  assert.match(originalHash ?? '', /^[0-9a-f]{64}$/);
  report.originalSha256 = originalHash;

  const wholeSource = await api.view('source', { kind: 'message', id: whole });
  const pinned = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: 'pin-whole-chart',
    kind: 'topic_pin.set', target: { topic_id: wholeTopic, message_id: whole, attachment_id: wholeSource.attachments[0].id },
    args: { kind: 'picture', pinned: true }, expected: { authority: { authority_id, authority_epoch } } });
  assert.equal(pinned.status, 'committed', JSON.stringify(pinned.error));
  const question = 'Which chart should we use?';
  const wheelAsk = await send({ operation_id: 'choose-a-harbor-chart', topic_id: questionTopic, sender: facts.agent,
    whole_topic: true, body: question + '\n\nLook at the chart before choosing.',
    post_args: { intent: 'ask', addressees: [facts.actor], go_ahead: false, attachments: [{ id: original.id }],
      divergence_reason: 'Separate harbor decision for the native file check.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
        options: ['Harbor', 'Coast'], default: 'Harbor', reason: null }] } } });
  const pulse = await control({ method: 'agent_pulse', topic_id: questionTopic, sender: facts.agent,
    operation_id: 'harbor-question-pulse', revision: 0, args: { headline: 'The harbor charts are ready.', moves: [] } });
  assert.equal(pulse.status, 'committed', JSON.stringify(pulse.error));
  await control({ method: 'outcome_reference', operation_id: note, item_id: note, title: 'Harbor Notebook',
    body: `## Chart\nThe harbor at noon.\n![harbor-1.png](attachment:${note}-media-0)`, attachments: [photos[0]] });

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const viewport of [{ width: 1280, height: 900, dpr: 2 }, { width: 390, height: 844, dpr: 3 }]) {
    const { width, height, dpr } = viewport;
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr,
      hasTouch: width === 390, reducedMotion: 'reduce', colorScheme: 'light' });
    const sample = { viewport, faults: [] };
    report.cases.push(sample);
    await context.addInitScript(instrument, facts.instance_id);
    const visit = async (route, observe = () => {}) => {
      const tab = await context.newPage();
      currentPage = tab;
      tab.setDefaultTimeout(16000);
      tab.on('pageerror', error => sample.faults.push(error.message));
      observe(tab);
      await tab.goto(facts.origin + route);
      return tab;
    };

    report.phase = width + ' repeated picture-only reply folding';
    const foldPage = await context.newPage();
    foldPage.setDefaultTimeout(16000);
    foldPage.on('pageerror', error => sample.faults.push(error.message));
    currentPage = foldPage;
    sample.fold = await foldedDisplay(foldPage, facts.origin, foldTopics.get(width),
      mode === 'fold-held' ? 3 : 1, width === 390, width);
    await foldPage.close();
    if (foldOnly) {
      assert.deepEqual(sample.faults, []);
      await context.close();
      continue;
    }

    report.phase = width + ' feed';
    let page = await visit('/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
    const feed = card(baseline).locator('.card-images');
    await feed.scrollIntoViewIfNeeded();
    sample.feed = await geometry(feed.locator('img.image-thumb[src]'), 6);
    sample.feedWork = await page.evaluate(() => ({
      decodes: pictureEvidence.decodes.slice(), peakHeld: pictureEvidence.peakHeld,
      largestDecodeBytes: pictureEvidence.peakPixels * 4,
    }));
    await page.screenshot({ path: join(output, width + '-feed.png') });

    report.phase = width + ' original animated formats';
    const animated = card(animation).locator('.card-images');
    await animated.scrollIntoViewIfNeeded();
    const animationImages = await geometry(animated.locator('img.image-thumb[src]'), 4, 0, 0, false);
    sample.animationHashes = await Promise.all(animationImages.map(image => urlHash(page, image.src)));
    assert.deepEqual(sample.animationHashes, await Promise.all(['one.gif', 'animated.png', 'animated.webp', 'one.png'].map(fixtureHash)));

    report.phase = width + ' Reader';
    const preview = card(baseline).locator('.message-preview').first();
    await preview.click();
    await card(baseline).locator('.card-reply-composer textarea[id$="-writing-body"]').waitFor();
    await preview.click();
    const reader = page.locator('#reader[open]');
    const readPictures = reader.locator('.reader-picture img.image-thumb[src]');
    sample.reader = await geometry(readPictures, 6);
    sample.readerWork = await page.evaluate(() => ({
      peakHeld: pictureEvidence.peakHeld, largestDecodeBytes: pictureEvidence.peakPixels * 4,
    }));
    await readPictures.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, width + '-reader.png') });
    if (width === 1280) {
      report.phase = width + ' wider Reader';
      const before = sample.reader[0];
      const divider = reader.locator('#reader-divider');
      await divider.press('Shift+ArrowRight');
      await divider.press('Shift+ArrowRight');
      await page.waitForFunction(previousWidth => {
        const image = document.querySelector('#reader[open] .reader-picture img');
        return image?.getBoundingClientRect().width > previousWidth + 20;
      }, before.cssWidth);
      if (mode !== 'control') await page.waitForFunction(previousWidth => {
        const images = [...document.querySelectorAll('#reader[open] .reader-picture img')];
        return images.length === 6 && images.every(image => image.complete && image.naturalWidth > previousWidth);
      }, before.width);
      sample.widerReader = await geometry(readPictures, 6);
      sample.feedRetained = await geometry(feed.locator('img.image-thumb[src]'), 6);
      assert.deepEqual(sample.feedRetained.map(image => image.src), sample.feed.map(image => image.src));
      if (mode !== 'control') assert.ok(sample.widerReader[0].width > before.width);
      await page.screenshot({ path: join(output, width + '-reader-wider.png') });

      report.phase = width + ' slight Reader shrink';
      const previous = sample.widerReader[0].cssWidth;
      const decodesBefore = await page.evaluate(() => pictureEvidence.decodes.length);
      await divider.press('Shift+ArrowLeft');
      await page.waitForFunction(previous => {
        const image = document.querySelector('#reader[open] .reader-picture img');
        return image && image.getBoundingClientRect().width < previous - 5;
      }, previous);
      // Let the resize observer and the trailing copy request run. The
      // existing copy should cover the smaller area without another decode.
      await page.waitForTimeout(250);
      sample.slightShrink = await geometry(readPictures, 6, 0, 0, false);
      if (mode !== 'control') {
        assert.deepEqual(sample.slightShrink.map(image => image.src), sample.widerReader.map(image => image.src));
        assert.equal(await page.evaluate(() => pictureEvidence.decodes.length), decodesBefore);
      }
    }

    report.phase = width + ' verified original in a new tab';
    const [viewer] = await Promise.all([
      context.waitForEvent('page'), reader.locator('.reader-picture-open').first().click(),
    ]);
    const full = viewer.locator('#image-page img[src]').first();
    await full.waitFor();
    const viewerSrc = await full.evaluate(image => image.src);
    sample.viewerSha256 = await urlHash(viewer, viewerSrc);
    assert.equal(sample.viewerSha256, originalHash);
    await viewer.close();

    report.phase = width + ' whole-picture first copy';
    const sharedReads = [];
    page = await visit('/?topic=' + wholeTopic, tab => tab.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/media/read') return;
      const { media_id, source_ref } = request.postDataJSON();
      if (media_id === wholeSource.attachments[0].id && source_ref?.id === whole) sharedReads.push(media_id);
    }));
    const strip = card(whole).locator('[data-whole-pictures]');
    await strip.scrollIntoViewIfNeeded();
    sample.whole = await geometry(strip.locator('img.image-thumb[src]'), 1);
    sample.wholeAssignments = await page.evaluate(() => pictureEvidence.firstWholeCopies);
    if (mode !== 'control') {
      assert.equal(sample.wholeAssignments.length, 1, JSON.stringify(sample.wholeAssignments));
      assert.ok(sample.wholeAssignments[0].width > 150);
      assert.deepEqual(sample.wholeAssignments[0].raster, [sample.whole[0].width, sample.whole[0].height]);
    }

    report.phase = width + ' pinned picture';
    const pin = page.locator('#topic-pins').getByRole('button', { name: 'harbor-1.png, Picture' });
    const pinnedThumb = pin.locator('img.image-thumb[src]');
    await pin.scrollIntoViewIfNeeded();
    sample.pinned = await geometry(pinnedThumb, 1);
    sample.pinnedAndWhole = await page.evaluate(() => pictureEvidence.pinnedAndWhole);
    sample.sharedMediaReads = sharedReads.length;
    if (mode !== 'control') {
      assert.equal(sample.sharedMediaReads, 1, 'the Pinned icon and feed share one verified read');
      assert.ok(sample.pinnedAndWhole.every(entry => entry.pinPaint !== 'blank'), JSON.stringify(sample.pinnedAndWhole));
    }
    // The first feed measurement above precedes scrolling back to the same
    // place for both review frames.
    sample.pinnedAndWholeFrame = await page.evaluate(async () => {
      window.scrollTo({ top: 0, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        scrollY,
        pinTop: document.querySelector('#topic-pins').getBoundingClientRect().top + scrollY,
        stripTop: document.querySelector('.message-card [data-whole-pictures]').getBoundingClientRect().top + scrollY,
      };
    });
    await page.screenshot({ path: join(output, width + '-whole-strip.png') });
    await page.screenshot({ path: join(output, width + '-pinned-picture.png') });

    report.phase = width + ' Knowledge Files';
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    const files = page.locator('.knowledge-resources');
    const tile = files.locator('[data-rail-image="' + wholeSource.attachments[0].id + '"]');
    const fileThumb = tile.locator('img.image-thumb[src]');
    sample.knowledge = await geometry(fileThumb, 1);
    await tile.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, width + '-knowledge-files.png') });

    report.phase = width + ' picture viewer';
    const openPicture = files.getByRole('button', {
      name: 'Open ' + wholeSource.attachments[0].name + ' in window', exact: true,
    });
    if (width === 390) {
      await fileThumb.tap();
      await openPicture.tap();
    } else {
      await fileThumb.click();
      await openPicture.click();
    }
    const pictureWindow = page.locator(width === 390 ? '#image-page img[src]' : '.image-window img[src]').first();
    await pictureWindow.waitFor();
    const pictureSrc = await pictureWindow.evaluate(async image => {
      await image.decode();
      return image.src;
    });
    assert.equal(await urlHash(page, pictureSrc), originalHash);
    await page.screenshot({ path: join(output, width + '-picture-viewer.png') });

    report.phase = width + ' Wheelhouse question file';
    page = await visit('/?topic=' + questionTopic);
    const wait = page.locator(':is(#feed-wheelhouse, #messages) .wh-wait[data-ask="' + wheelAsk + '"]:visible');
    await wait.getByRole('button', { name: 'More', exact: true }).press('Enter');
    const questionFiles = wait.locator('.wh-files');
    const questionThumb = questionFiles.locator('img.image-thumb[src]');
    sample.wheelhouse = await geometry(questionThumb, 1);
    await questionFiles.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, width + '-wheelhouse-file.png') });
    if (mode !== 'control') {
      await questionFiles.evaluate(strip => { strip.style.width = '72px'; });
      await page.waitForFunction(previous => {
        const image = document.querySelector('.wh-files img.image-thumb');
        return image?.complete && image.naturalWidth < previous && image.naturalWidth > 0;
      }, sample.wheelhouse[0].width);
      const [narrow] = await geometry(questionThumb, 1);
      sample.wheelhouseNarrow = narrow;
      await questionFiles.evaluate(strip => strip.style.removeProperty('width'));
      await page.waitForFunction(previous => {
        const image = document.querySelector('.wh-files img.image-thumb');
        return image?.complete && image.naturalWidth > previous;
      }, narrow.width);
      [sample.wheelhouseRegrown] = await geometry(questionThumb, 1);
      assert.equal(sample.wheelhouseRegrown.width, sample.wheelhouse[0].width);
    }

    report.phase = width + ' Notebook original fallback';
    page = await visit('/?cards=' + note + '&view=cards');
    const deck = page.locator('.deck-image');
    sample.notebook = await geometry(deck.locator('img.image-thumb[src]'), 1);
    const image = deck.locator('img.image-thumb[src]');
    const [popup] = await Promise.all([context.waitForEvent('page'), image.click()]);
    await popup.waitForURL(/^blob:/, { timeout: 10000 });
    await popup.waitForLoadState('domcontentloaded');
    sample.fallbackSha256 = await urlHash(page, popup.url());
    assert.equal(sample.fallbackSha256, originalHash);
    if (mode !== 'control') assert.notEqual(popup.url(), sample.notebook[0].src);
    await popup.close();

    if (mode !== 'control') {
      assert.equal(sample.feedWork.decodes.filter(decode => decode.width === 3200 && decode.height === 3016).length, 6);
      assert.equal(sample.feedWork.peakHeld, 1);
      assert.equal(sample.feedWork.largestDecodeBytes, 3200 * 3016 * 4);
      assert.ok(sample.feedWork.decodes.every(decode => decode.heldAtStart === 0 && decode.closed));
      assert.deepEqual(sample.readerWork, { peakHeld: 1, largestDecodeBytes: 3200 * 3016 * 4 });
      report.phase = width + ' shared copies, EXIF orientation and density';
      sample.shared = await sharedDisplay(page);
    }
    assert.deepEqual(sample.faults, []);
    await context.close();
  }
  if (mode === 'control') {
    assert.equal(violations.filter(value => value.phase.endsWith(' feed')).length, 12);
    assert.equal(violations.filter(value => ['1280 Reader', '390 Reader'].includes(value.phase)).length, 12);
    assert.equal(violations.filter(value => value.phase === '1280 wider Reader').length, 12);
    assert.ok(violations.every(value => value.width === 3200 && value.height === 3016));
  } else assert.deepEqual(violations, []);
} catch (error) {
  report.failure = error.message;
  if (currentPage && !currentPage.isClosed())
    await currentPage.screenshot({ path: join(output, 'failure.png'), timeout: 2500 }).catch(() => {});
  throw error;
} finally {
  report.violations = violations;
  await browser?.close();
  fixture.stdin.end();
  report.fixture = { ...(await exit), errors: errors() };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
