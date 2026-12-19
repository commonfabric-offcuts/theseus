// node tests/wiki_section_sentences_1164_native.mjs /absolute/output chromium|webkit
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
const browsers = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['wiki-table-view.mjs', 'wiki-page-frame.mjs', 'wiki-research-sections.mjs', 'wiki-comment-deadline.mjs']);
const words = 'Eelgrass shelters young fish at low tide.';
const source = { kind: 'url', ref: 'https://example.org/survey/low-tide', label: 'Low tide survey' };
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-research-sections-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const { wiki, home } = await control({ method: 'wiki_research_sections_setup' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority_id, authority_epoch } = (await api.bootstrap()).authority;
  const command = async (kind, target, args, expected = {}) => {
    const answer = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...expected } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };
  const fact = await command('knowledge.add', { topic_id: 't1' },
    { subject: 'Eelgrass', words, sources: [source] });
  await command('knowledge.place', { fact_id: fact.fact_id },
    { page_id: home, section: 'Sites', field: 'Habitat' }, { fact_revision: fact.fact_revision });

  const scope = { wiki_id: wiki, page_id: home, section: 'Sites' };
  const rows = await api.view('knowledge_page_view', scope);
  const direct = await api.view('knowledge_page', scope);
  assert.equal(rows.view.kind, 'table');
  assert.ok(rows.items.some(item => item.name === 'Tidal flow'));
  assert.ok(direct.items.some(item => item.fact_id === fact.fact_id));
  assert.deepEqual((await api.view('knowledge_page', { ...scope, page_subject: true })).items, []);
  // A disputed-only section still has a page tab, but no current facts for its table.
  const empty = { ...scope, section: 'Former sites' };
  const obsolete = await command('knowledge.add', { topic_id: 't1' },
    { subject: 'Former sites', words: 'Old survey area.', sources: [] });
  const target = { fact_id: obsolete.fact_id };
  const placed = await command('knowledge.place', target, { page_id: home, section: empty.section, field: 'Area' },
    { fact_revision: obsolete.fact_revision });
  await command('knowledge.mark_wrong', target, {}, { fact_revision: placed.fact_revision });
  await command('knowledge.page_view_set', { page_id: home }, { section: empty.section, kind: 'table' },
    { view_revision: 0 });
  assert.deepEqual((await api.view('knowledge_page', empty)).items, []);
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    const phone = width === 390, key = [engine, width, look].join('-');
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: 'dark', reducedMotion: 'reduce' });
    const reads = [], faults = [];
    const shot = label => page.screenshot({ path: join(output, key + '-' + label + '.png') });
    const press = button => phone ? button.tap() : button.click();
    page.setDefaultTimeout(7500);
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
    });
    const scopedReads = () => reads.filter(({ name, args }) =>
      name === 'knowledge_page' && args.page_id === home && args.section === 'Sites');
    try {
      await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.deepEqual(reads.filter(r => r.name.startsWith('knowledge')), []);
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      const panel = page.locator('#topic-knowledge');
      const open = panel.getByRole('button', { name: 'Tidal ecology Learns', exact: true });
      await open.waitFor();
      assert.deepEqual(reads.filter(r => r.args?.page_id || r.name === 'knowledge_page_view'), []);
      await press(open);
      const overview = panel.locator('.research-home');
      const check = async (host, surface) => {
        const table = host.getByRole('table');
        const row = table.getByRole('button', { name: 'Tidal flow', exact: true });
        const sentence = host.locator('.wiki-table-sentences').getByRole('button', { name: words, exact: true });
        await row.waitFor();
        await row.scrollIntoViewIfNeeded();
        await sentence.waitFor();
        await host.getByRole('button', { name: 'The outer flats are sandy.', exact: true }).waitFor();
        assert.equal(await sentence.getAttribute('data-fact-id'), fact.fact_id);
        await sentence.evaluate(el => el.scrollIntoView({ block: 'center' }));
        const [text, grid] = await Promise.all([sentence.boundingBox(), table.boundingBox()]);
        assert.ok(text.y + text.height <= grid.y, 'sentences precede the linked page rows');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await shot(surface);
        const card = panel.locator('.wiki-fact-card-host .knowledge-card');
        for (let attempt = 0; attempt < 2; attempt++) {
          await press(sentence);
          await card.getByText(words, { exact: true }).waitFor();
          await card.locator('a[href="' + source.ref + '"]').waitFor();
          if (!attempt) await shot(surface + '-sources');
          await press(card.getByRole('button', { name: 'Close', exact: true }));
          await card.waitFor({ state: 'hidden' });
        }
        return row;
      };
      await check(overview.locator('[data-section="Sites"]'), 'home');
      assert.deepEqual(scopedReads().map(r => r.args), [scope]);
      await press(overview.getByRole('button', { name: 'All facts and notes on this page ›', exact: true }));
      const frame = panel.locator('.wiki-page-frame');
      await press(frame.getByRole('tab', { name: empty.section, exact: true }));
      await frame.locator('.wiki-table-prose[hidden] .wiki-table-sentences[hidden]').waitFor({ state: 'attached' });
      const linked = frame.getByRole('table').getByRole('button', { name: 'Tidal flow', exact: true });
      await linked.waitFor();
      await linked.scrollIntoViewIfNeeded();
      assert.equal(await frame.locator('.wiki-table-prose [data-fact-id]').count(), 0);
      await shot('empty');
      await press(frame.getByRole('tab', { name: 'Sites', exact: true }));
      const row = await check(frame, 'page');
      assert.deepEqual(scopedReads().map(r => r.args), [scope, scope]);
      await verifyPencilBuild(page, build);
      await press(row);
      await frame.getByRole('heading', { name: 'Tidal flow', exact: true }).waitFor();
      assert.deepEqual(faults, []);
      console.log(key, 'Home and page sentences, sources, scoped reads and page navigation passed');
    } catch (error) {
      await shot('failure');
      throw error;
    } finally {
      await writeFile(join(output, key + '.json'), JSON.stringify({ reads, faults }, null, 2));
      await page.close();
    }
  }

  // More rows can finish before the independent fact read supplies the deadline.
  for (let i = 1; i <= 18; i++) {
    await command('knowledge.wiki_page_create', { wiki_id: wiki }, {
      name: 'Survey point ' + i, kind: 'Place', allow_duplicate: false, instructions: '', attachments: [], photo_ref: null,
    });
  }
  const comment = await command('knowledge.add', { topic_id: 't1' },
    { subject: 'Survey', words: 'Send a note to the survey crew.', sources: [] });
  const date = (Math.floor(Date.now() / 86400000) + 5) * 86400000;
  await command('knowledge.place', { fact_id: comment.fact_id },
    { page_id: home, section: scope.section, field: 'You can', date_ms: date }, { fact_revision: comment.fact_revision });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(7500);
  await page.goto(origin + '/?topic=t1');
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  const panel = page.locator('#topic-knowledge');
  const overview = panel.locator('.research-home');
  const frame = panel.locator('.wiki-page-frame');
  const checkPaging = async (host, open, surface) => {
    const isFacts = request => {
      if (new URL(request.url()).pathname !== '/api/view') return false;
      const { name, args } = request.postDataJSON();
      return name === 'knowledge_page' && args.page_id === home && args.section === scope.section;
    };
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const hold = async route => {
      if (isFacts(route.request())) await gate;
      await route.continue().catch(() => {});
    };
    await page.route('**/api/view', hold);
    const links = host.getByRole('table').locator('[data-page-id]');
    const sentence = host.locator('.wiki-table-sentences [data-fact-id="' + comment.fact_id + '"]');
    const deadline = host.locator('.wiki-comment-deadline').getByRole('button', { name: /^You can comment until / });
    try {
      await Promise.all([page.waitForRequest(isFacts), open.click()]);
      const more = host.getByRole('button', { name: 'More rows', exact: true });
      await more.waitFor();
      assert.equal(await links.count(), 20);
      await more.click();
      await links.nth(20).waitFor();
      assert.equal(await sentence.count(), 0);
      assert.equal(await deadline.count(), 0);
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await sentence.waitFor();
    await deadline.waitFor();
    assert.equal(await deadline.getAttribute('data-fact-id'), comment.fact_id);
    assert.equal(await links.count(), 21);
    await deadline.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, engine + '-' + surface + '-deadline.png') });
    console.log(engine, surface, 'deadline and sentence appeared after paging to 21 rows');
  };
  await checkPaging(overview.locator('[data-section="Sites"]'),
    panel.getByRole('button', { name: 'Tidal ecology Learns', exact: true }), 'home');
  await overview.getByRole('button', { name: 'All facts and notes on this page ›', exact: true }).click();
  await checkPaging(frame, frame.getByRole('tab', { name: 'Sites', exact: true }), 'page');
  await page.close();
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
