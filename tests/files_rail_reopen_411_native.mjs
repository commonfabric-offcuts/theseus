import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const baseline = process.argv.includes('--baseline');
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const topics = { 'files-a': 'Files on topic A', 'files-b': 'Files on topic B' };
const a = 'files-a', b = 'files-b';
const media = id => `${id}-carrier-media-0`;
const file = (page, id) => page.locator(`[data-rail-image="${media(id)}"]`);
const view = request => new URL(request.url()).pathname === '/api/view' ? request.postDataJSON() : null;
const actorChanges = request => {
  const query = view(request);
  return query?.name === 'changes' && query.args.scope.kind === 'actor' ? query : null;
};

async function run(engine, width) {
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const counts = {}, gapReads = [];
  let browser, page;
  try {
    const facts = await control({ method: 'ready' });
    const { origin } = facts;
    const receipts = await control({ method: 'navigation_topics',
      topics: Object.entries(topics).map(([id, title]) => ({ id, title })) });
    assert.ok(receipts.every(result => result.status === 'committed'));
    for (const topic_id of Object.keys(topics)) {
      const sent = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id,
        body: topics[topic_id], operation_id: `${topic_id}-carrier`, attachments: [{ name: `${topic_id}.png`, png: [70, 40] }] });
      assert.equal(sent.status, 'committed');
    }
    const api = new Api(facts.token, (url, init) => fetch(new URL(url, origin), {
      ...init, headers: { ...init.headers, Origin: origin },
    }));
    const boot = await api.bootstrap();
    const { authority_id, authority_epoch } = boot.authority;
    const tagA = async name => {
      const result = await api.command({ v: 1, instance_id: boot.instance_id, kind: 'stack.tag',
        operation_id: name, target: { topic_id: a, media_id: media(a) }, args: { name, applied: true },
        expected: { tag_revision: 0, authority: { authority_id, authority_epoch } } });
      assert.equal(result.status, 'committed', JSON.stringify(result));
    };

    browser = await playwright[engine].launch({
      headless: true, ...(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {}),
    });
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 940 },
      colorScheme: phone ? 'dark' : 'light', isMobile: phone, hasTouch: phone });
    await context.addInitScript(({ instance, actor }) => {
      sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`, JSON.stringify({ w1: true }));
    }, { instance: facts.instance_id, actor: facts.actor });
    page = await context.newPage();
    page.setDefaultTimeout(12000);
    const reads = [], pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      const query = view(request);
      if (query?.name === 'topic_messages' && query.args.direction === 'before' && query.args.limit === 50 ||
          query?.name === 'topic_images' && query.args.limit === 24 && query.args.include_files)
        reads.push({ name: query.name, topic: query.args.topic_id });
    });
    const mark = (name, since, topic, pairs) => {
      const actual = reads.slice(since).filter(read => read.topic === topic);
      counts[name] = ['topic_messages', 'topic_images'].map(type => actual.filter(read => read.name === type).length);
      assert.deepEqual(counts[name], [pairs, pairs], `${engine} ${width} ${name}`);
    };
    const press = locator => phone ? locator.tap() : locator.click();
    const showFiles = async id => {
      await page.waitForURL(url => url.searchParams.get('topic') === id);
      await page.locator('body[data-ready=true]').waitFor();
      if (await page.locator('#things-open[aria-expanded=false]').isVisible()) await press(page.locator('#things-open'));
      await file(page, id).waitFor({ state: 'visible' });
      await page.locator('.things-sections:not([aria-busy])').waitFor();
    };
    const move = async id => {
      if (await page.locator('#things-close').isVisible()) await press(page.locator('#things-close'));
      if (await page.locator('#rail-open').isVisible()) await press(page.locator('#rail-open'));
      await press(page.locator(`#outline a.nav-item[data-topic-id="${id}"]`));
      await showFiles(id);
      assert.equal(await page.evaluate(() => window.files411InPlace), true, 'navigation retains the document');
    };
    const nextImages = id => page.waitForResponse(response => {
      const query = view(response.request());
      return query?.name === 'topic_images' && query.args.topic_id === id && query.args.include_files;
    });
    const sawTag = async (response, name) => {
      const image = (await response.json()).items.find(item => item.attachment.id === media(a));
      assert.ok(image.file_tag_labels.includes(name), JSON.stringify(image.file_tag_labels));
    };

    await page.goto(`${origin}/?topic=${a}`);
    await showFiles(a);
    await page.evaluate(() => { window.files411InPlace = true; });
    mark('firstA', 0, a, 1);
    let since = reads.length;
    await move(b);
    mark('firstB', since, b, 1);
    since = reads.length;
    await move(a);
    mark('unchangedA', since, a, baseline ? 1 : 0);
    since = reads.length;
    await move(b);
    mark('unchangedB', since, b, baseline ? 1 : 0);

    since = reads.length;
    const seenTag = page.waitForResponse(async response => {
      if (!actorChanges(response.request())?.args.cursor || !response.ok()) return false;
      return (await response.json()).items.some(item => item.resource_kind === 'file_tags' && item.resource_id === a);
    });
    await tagA('Changed-while-closed');
    await seenTag;
    const taggedImages = nextImages(a);
    await move(a);
    await sawTag(await taggedImages, 'Changed-while-closed');
    mark('taggedA', since, a, 1);
    mark('whileBOpen', since, b, 0);
    if (!baseline) {
      await move(b);
      since = reads.length;
      // Model a missed history window with a cursor beyond Core's current
      // history. Core itself refuses this incremental request.
      // Several readers follow actor changes. Give each an expired cursor
      // until it has a fresh checkpoint through the commit during the gap.
      let setGapEnd;
      const gapEnd = new Promise(resolve => { setGapEnd = resolve; });
      const actorScope = { kind: 'actor', id: facts.actor };
      await page.route('**/api/view', async route => {
        const query = actorChanges(route.request());
        if (!query?.args.cursor || query.args.cursor.after_seq >= await gapEnd) return route.continue();
        query.args.cursor.after_seq = Number.MAX_SAFE_INTEGER;
        if (query.args.cursor.kind === 'continuation') query.args.cursor.through_seq = Number.MAX_SAFE_INTEGER;
        return route.continue({ postData: JSON.stringify(query) });
      });
      page.on('response', async response => {
        const query = view(response.request());
        if (!query || !['changes', 'topic_images', 'topic_messages', 'topic_tools'].includes(query.name)) return;
        const data = await response.json().catch(() => null);
        gapReads.push({ name: query.name, scope: query.args.scope?.kind, topic: query.args.topic_id,
          cursor: query.args.cursor?.after_seq, status: response.status(), error: data?.error?.code,
          checkpoint: data?.checkpoint?.after_seq });
      });
      const refused = page.waitForResponse(async response => actorChanges(response.request()) &&
        (await response.json()).error?.code === 'RESYNC_REQUIRED');
      const baselineRead = page.waitForResponse(response => {
        const query = actorChanges(response.request());
        return query && !query.args.cursor && response.ok();
      });
      const openImages = nextImages(b);
      try {
        await tagA('Changed-during-gap');
        setGapEnd((await api.view('changes', { scope: actorScope, limit: 1 })).checkpoint.after_seq);
      } finally { setGapEnd(0); }
      await Promise.all([refused, baselineRead, openImages]);
      await page.locator('.things-sections:not([aria-busy])').waitFor();
      mark('gapOpenB', since, b, 1);
      since = reads.length;
      const recoveredImages = nextImages(a);
      await move(a);
      await sawTag(await recoveredImages, 'Changed-during-gap');
      mark('gapReturnA', since, a, 1);
    }
    assert.deepEqual(pageErrors, []);
    console.log(JSON.stringify({ engine, version: browser.version(), width, baseline, counts }));
  } catch (error) {
    const rail = await page?.locator('.things-sections').getAttribute('aria-busy', { timeout: 1000 }).catch(() => null);
    console.error(JSON.stringify({ engine, width, baseline, counts, gapReads: gapReads.slice(-24), rail }));
    throw error;
  } finally {
    try { await browser?.close(); }
    finally {
      fixture.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null }, errors());
    }
  }
}

for (const engine of (process.env.AIM_ENGINE ? [process.env.AIM_ENGINE] : ['chromium', 'webkit']))
  for (const width of (process.env.AIM_WIDTH ? [Number(process.env.AIM_WIDTH)] : [1280, 390]))
    await run(engine, width);
