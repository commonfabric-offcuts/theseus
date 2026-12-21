// Run from the checkout under test with an evidence directory and browser name.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['wiki-page-documents.mjs', 'topic-knowledge.mjs', 'wiki-proposed.mjs', 'notebook-sheet.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture', '--wiki-proposed-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, build, cases: [], errors: [] };
let browser, page;
try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const seed = await control({ method: 'wiki_frame_setup', documents: true });
  const notebook = 'wiki-proposed-notebook';
  const proposed = 'The earlier trip took a train.';
  const created = await control({ method: 'agent_page', operation_id: notebook, item_id: notebook,
    topic_id: 't1', title: 'Travel notes', body: 'Planning\n' + proposed });
  assert.equal(created.status, 'committed');
  await control({ method: 'wiki_proposed_setup', notebook });
  const { conversation } = await api.view('conversation', { workspace_id: 'w1' });
  const { items } = await api.view('knowledge_page_sources', { page_id: seed.documents_page, documents: true, limit: 6 });
  const note = items.find(item => item.kind === 'page');
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const words = 'At sunrise, meet at the west pier.';
  const revision = await api.command({ v: 1, instance_id, operation_id: 'pier-notes', kind: 'memory.revise',
    target: { item_id: note.ref }, expected: { authority: { authority_id, authority_epoch }, item_revision: 1 },
    args: { title: 'Survey notes', body: '## Field notebook\n\n' + words, attachments: [], references: [] } });
  assert.equal(revision.status, 'committed', JSON.stringify(revision));
  browser = await playwright[engine].launch({
    executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT,
  });
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    for (const [place, topic] of [['topic', 't1'], ['outcome', conversation.topic_id]]) {
      const key = [engine, width, look, place].join('-');
      const result = { key };
      report.cases.push(result);
      const press = target => phone ? target.tap() : target.click();
      const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
      let frame, sheet, reader;
      const openWiki = async name => {
        page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 },
          hasTouch: phone, isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => report.errors.push([key, error.message]));
        await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        if (!report.served) report.served = await verifyPencilBuild(page, build);
        await press(page.getByRole('tab', { name: /^Knowledge/ }));
        await press(page.locator('.topic-wiki-choice').filter({ hasText: name }));
        frame = page.locator('.wiki-page-frame');
        sheet = page.locator('#notebook-sheet-dialog[open]');
        reader = page.locator('#reader[open]');
        await frame.locator('button.wiki-search:enabled').waitFor();
        const toggle = frame.locator('.wiki-contents-toggle');
        if (phone && await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
      };
      const openNote = async (button, text, label) => {
        const location = page.url();
        await press(button);
        await sheet.or(reader).waitFor();
        if (await reader.isVisible()) {
          await reader.locator('#source-body').waitFor();
          result[label] = 'Reader';
        } else {
          const editor = sheet.locator('.notebook-text:focus');
          await editor.waitFor();
          assert.ok(await editor.evaluate((el, words) => el.isContentEditable && el.value.includes(words), text));
          assert.equal(await reader.count(), 0);
          assert.equal(page.url(), location);
          result[label] = 'Notebook';
        }
        await shot(label);
      };
      await openWiki('Harbor Field Guide');
      const project = frame.locator('.wiki-contents-row').filter({ hasText: seed.project_name });
      await press(project);
      const docs = frame.locator('.wiki-page-documents');
      const fieldNote = docs.getByRole('button', { name: 'Field notebook', exact: true });
      await fieldNote.waitFor();
      const discuss = docs.getByRole('button', { name: 'Discuss Signed quote.pdf', exact: true });
      await press(discuss);
      await docs.getByRole('textbox', { name: 'Reply about Signed quote.pdf…' }).waitFor();
      assert.equal(await sheet.or(reader).count(), 0);
      await press(discuss);
      result.discussion = 'inline';
      await openNote(fieldNote, words, 'document');
      await press(result.document === 'Notebook' ? sheet.locator('.notebook-sheet-close') : reader.locator('#reader-close'));
      await sheet.or(reader).waitFor({ state: 'hidden' });
      const tile = docs.locator('.wiki-document-card').filter({ hasText: 'Field notebook' });
      await press(tile.locator('.wiki-document-facts-toggle'));
      await press(tile.locator('[data-fact-id]'));
      const card = frame.getByRole('dialog', { name: 'Fact card' });
      await openNote(card.getByRole('button', { name: 'Field notebook', exact: true }), words, 'fact');
      await page.close();
      await openWiki('Rivera household');
      await press(frame.locator('button.wiki-proposed'));
      const proposals = frame.locator('.wiki-proposal-queue');
      const all = proposals.getByRole('button', { name: 'All', exact: true });
      await press(all);
      const citation = proposals.getByRole('link', { name: 'from this page ↗' }).first();
      assert.equal(await citation.getAttribute('href'), '?topic=t1&page=' + notebook + '&revision=1');
      await press(proposals.getByRole('button', { name: 'from this message ↗' }).first());
      await reader.locator('#source-body').getByText('Mice in cars').waitFor();
      assert.equal(await sheet.count(), 0);
      result.message = 'Reader';
      await press(reader.locator('#reader-close'));
      await reader.waitFor({ state: 'hidden' });
      if (!phone && place === 'topic') {
        const href = await citation.evaluate(link => {
          const modified = new MouseEvent('click', { metaKey: true, cancelable: true });
          link.onclick?.(modified);
          return modified.defaultPrevented ? null : link.href;
        });
        assert.ok(href);
        const revision = await browser.newPage();
        await revision.goto(href);
        await revision.locator('#reader[open] #source-body').filter({ hasText: proposed }).waitFor({ timeout: 8000 });
        await revision.close();
        result.revision = 'Reader';
      }
      await openNote(citation, proposed, 'proposal');
      await page.close();
      page = null;
      console.log(result);
    }
  }
  assert.deepEqual(report.errors, []);
  for (const row of report.cases) {
    assert.equal(row.document, 'Notebook', row.key + ' document');
    assert.equal(row.fact, 'Notebook', row.key + ' fact');
    assert.equal(row.proposal, 'Notebook', row.key + ' proposal');
  }
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(out, engine + '-failure.png') });
    console.error(page.url(), await page.evaluate(() => document.activeElement.outerHTML.slice(0, 220)));
  }
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
