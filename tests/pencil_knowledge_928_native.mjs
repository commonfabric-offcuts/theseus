import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--media']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];

try {
  const ready = await control({ method: 'ready' });
  const { origin, token, instance_id } = ready;
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  let sequence = 0;
  const command = async (kind, target, args, expected = {}) => {
    const answer = await api.command({ v: 1, instance_id, operation_id: 'pencil-knowledge-' + ++sequence,
      kind, target, args, expected: { authority, ...expected } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };
  const other = 'w-928-cross-outcome', otherTopic = 't-928-cross-outcome';
  await command('workspace.create', {}, { id: other, title: 'Estuary project', team: [] });
  await command('outcome.color_set', { workspace_id: other }, { color: 'violet' }, { color_revision: 0 });
  await control({ method: 'navigation_topics', topics: [{ id: otherTopic, workspace_id: other, title: 'Habitat' }] });
  const links = [
    { kind: 'url', ref: 'https://example.test/field-notes', label: 'Field notes' },
    { kind: 'url', ref: 'https://example.test/map', label: 'Map' },
  ];
  const cases = [
    ['chromium', 1280, 'dark', 'Otterwatch'],
    ['chromium', 1280, 'light', 'Sealwatch'],
    ['webkit', 390, 'dark', 'Heronwatch'],
    ['webkit', 390, 'light', 'Ternwatch'],
  ];
  for (const [engine, width, colorScheme, word] of cases) {
    const local = word + ' started beside the mudflat.';
    const remote = word + ' crossed the estuary at dusk.';
    await command('knowledge.add', { topic_id: 't1' }, { subject: 'Wildlife', words: local, sources: links });
    await command('knowledge.add', { topic_id: otherTopic }, { subject: 'Wildlife', words: remote, sources: links });
    await control({ method: 'agent_message', sender: 'person', whole_topic: true,
      operation_id: 'pencil-knowledge-dossier-' + word, topic_id: 't1', body: word + ' is also in this message.' });
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme,
        isMobile: width < 761, hasTouch: width < 761 });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const pageErrors = [], reads = [], changes = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/view') reads.push(request.postDataJSON());
        if (path === '/api/command') changes.push(request.postDataJSON());
      });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(reads.filter(read => /^knowledge|^search$/.test(read.name)).length, 0);
      await page.locator('#new-message').click();
      const sheet = page.locator('#new-message-sheet');
      await sheet.getByRole('tab', { name: 'Search' }).click();
      const scope = sheet.getByRole('group', { name: 'Search scope' });
      const all = scope.getByRole('button', { name: /^All my outcomes \(\d+\)$/ });
      await all.waitFor();
      assert.equal(await all.getAttribute('aria-pressed'), 'true');
      const query = sheet.getByRole('combobox');
      await query.fill(word);
      const knowledge = sheet.getByRole('group', { name: /^Knowledge/ });
      const localHit = knowledge.getByRole('option').filter({ hasText: local });
      const remoteHit = knowledge.getByRole('option').filter({ hasText: remote });
      await remoteHit.waitFor();
      assert.equal(await sheet.locator('[role=listbox] > [role=group]').first().locator('h3').innerText(), 'Knowledge 2');
      assert.equal(await remoteHit.locator('.knowledge-source').count(), 2);
      assert.equal(await localHit.getByText('Isolated wiring', { exact: true }).evaluate(node =>
        getComputedStyle(node).borderTopWidth), '1px');
      assert.equal(await remoteHit.getByText('Estuary project', { exact: true }).getAttribute('data-color'), 'violet');
      const card = sheet.getByRole('complementary', { name: 'Fact card' });
      const actionsFit = () => page.waitForFunction(() => {
        const frame = document.getElementById('new-message-sheet').getBoundingClientRect();
        const actions = document.querySelector('#pencil-fact-card .knowledge-card-actions');
        if (!actions) return false;
        const box = actions.getBoundingClientRect();
        return box.height > 0 && box.top >= Math.max(0, frame.top) && box.bottom <= Math.min(frame.bottom, innerHeight) + 1;
      });
      await scope.getByRole('button', { name: 'Isolated wiring', exact: true }).click();
      await localHit.waitFor();
      assert.equal(await remoteHit.count(), 0);
      await localHit.click();
      await actionsFit();
      if (width > 760) {
        await page.setViewportSize({ width, height: 440 });
        await actionsFit();
        await page.setViewportSize({ width, height: 844 });
      }
      await all.click();
      await remoteHit.click();
      const factWords = card.getByText(remote, { exact: true });
      await factWords.waitFor();
      const [ink, sheetInk] = await Promise.all([
        factWords.evaluate(node => getComputedStyle(node).color),
        sheet.evaluate(node => getComputedStyle(node).color),
      ]);
      assert.equal(ink, sheetInk);
      await card.getByText('Everyone on Estuary project, including its agents', { exact: true }).waitFor();
      await card.getByRole('link', { name: 'Field notes' }).waitFor();
      assert.equal(await card.getByText('Estuary project', { exact: true }).getAttribute('data-color'), 'violet');
      const [listBox, cardBox] = await Promise.all([knowledge.boundingBox(), card.boundingBox()]);
      assert.ok(width > 760 ? cardBox.x >= listBox.x + listBox.width : cardBox.y >= listBox.y + listBox.height,
        JSON.stringify({ listBox, cardBox }));
      await actionsFit();
      if (width < 761) {
        const alignment = await card.getByRole('link', { name: 'Field notes' }).evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const label = range.getBoundingClientRect();
          const chip = node.getBoundingClientRect();
          return { height: chip.height, inset: Math.abs(label.top + label.height / 2 - chip.top - chip.height / 2) };
        });
        assert.ok(alignment.height >= 44 && alignment.inset <= 3, JSON.stringify(alignment));
      }
      const variant = width + '-' + colorScheme + '.png';
      await page.screenshot({ path: join(output, 'fact-search-' + variant) });
      await card.screenshot({ path: join(output, 'fact-card-' + variant) });
      if (width > 760) {
        await page.setViewportSize({ width, height: 440 });
        await actionsFit();
        assert.ok(await card.locator('.knowledge-card-content').evaluate(node => node.scrollHeight > node.clientHeight));
        await page.setViewportSize({ width, height: 844 });
      }
      await card.getByRole('button', { name: 'Pin', exact: true }).click();
      await card.getByRole('button', { name: 'Unpin', exact: true }).waitFor();
      await card.getByRole('button', { name: 'Link into…' }).click();
      const link = page.getByRole('dialog', { name: 'Link fact into an outcome' });
      await link.getByRole('combobox').selectOption('w1');
      await link.getByRole('button', { name: 'Link fact' }).click();
      await link.waitFor({ state: 'hidden' });
      await card.getByRole('button', { name: 'Correct…' }).click();
      const edit = page.getByRole('dialog', { name: 'Correct fact' });
      const corrected = word + ' returned to the estuary at dawn.';
      await edit.getByRole('textbox', { name: 'Fact', exact: true }).fill(corrected);
      await edit.getByLabel('Source type').selectOption('url');
      await edit.getByLabel('Source URL').fill(links[0].ref);
      await edit.getByRole('button', { name: 'Save correction' }).click();
      await edit.waitFor({ state: 'hidden' });
      const replacement = knowledge.getByRole('option').filter({ hasText: corrected });
      await replacement.click();
      assert.equal(await remoteHit.count(), 0);
      await card.getByText(corrected, { exact: true }).waitFor();
      page.once('dialog', dialog => dialog.accept());
      await card.getByRole('button', { name: 'Retire', exact: true }).click();
      await replacement.waitFor({ state: 'hidden' });
      assert.deepEqual(changes.filter(change => change.kind.startsWith('knowledge.')).map(change => change.kind),
        ['knowledge.pin', 'knowledge.link', 'knowledge.supersede', 'knowledge.retire']);
      assert.deepEqual(pageErrors, []);
      results.push({ engine, width, colorScheme, checks: ['global and local scopes', 'group order', 'two source previews', 'outcome color', 'fact layout', 'four actions'] });
    } finally {
      await browser.close();
    }
  }

  const recorded = await control({ method: 'agent_message', sender: 'person', whole_topic: true,
    operation_id: '928-source-message', topic_id: 't1', body: 'A message cited by the field study.' });
  const sourceMessage = recorded.result.message_id;
  const sourcePage = 'n-928-source-page';
  await control({ method: 'agent_page', operation_id: '928-source-page', item_id: sourcePage, topic_id: 't1',
    title: 'Study Notebook', body: 'Notebook words cited by the field study.' });
  const sourced = 'Fieldstudy uses a message and a Notebook page.';
  await command('knowledge.add', { topic_id: 't1' }, { subject: 'Field study', words: sourced, sources: [
    { kind: 'message', ref: sourceMessage, label: 'Study message' },
    { kind: 'page', ref: sourcePage, label: 'Study Notebook' },
  ] });
  const browser = await engines.chromium.launch({ executablePath: process.env.AIM_CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 844 } });
    page.setDefaultTimeout(10000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/?workspace=w1');
    await page.locator('body[data-ready=true]').waitFor();
    const sheet = page.locator('#new-message-sheet');
    const query = sheet.locator('#inline-search-query');
    const card = sheet.getByRole('complementary', { name: 'Fact card' });
    const hit = words => sheet.getByRole('option').filter({ hasText: words });
    const search = async words => {
      if (!await sheet.evaluate(node => node.open)) await page.locator('#new-message').click();
      await sheet.getByRole('tab', { name: 'Search' }).click();
      await query.fill(words);
    };

    for (const [term, kind, args] of [
      ['Retirementcheck', 'knowledge.retire', {}],
      ['Revisioncheck', 'knowledge.pin', { pinned: true }],
    ]) {
      const words = term + ' appears in a previous Search answer.';
      const fact = await command('knowledge.add', { topic_id: 't1' }, { subject: term, words, sources: links });
      await search(term);
      await hit(words).waitFor();
      await command(kind, { fact_id: fact.fact_id }, args, { fact_revision: fact.fact_revision });
      await hit(words).click();
      await card.getByRole('status').filter({ hasText: 'This fact changed after the search.' }).waitFor();
      assert.equal(await card.getByText(words, { exact: true }).count(), 0);
      assert.equal(await card.getByRole('button', { name: 'Correct…' }).count(), 0);
      if (kind === 'knowledge.retire') await hit(words).waitFor({ state: 'hidden' });
      else {
        const fresh = page.waitForResponse(response => response.url().endsWith('/api/view') &&
          response.request().postDataJSON().name === 'search');
        await query.fill('');
        await query.fill(term);
        await fresh;
        await hit(words).click();
        await card.getByRole('button', { name: 'Unpin', exact: true }).waitFor();
      }
    }

    await search('Fieldstudy');
    await hit(sourced).click();
    await card.getByRole('button', { name: 'Study Notebook' }).click();
    const notebook = page.locator('#notebook-sheet-dialog');
    await notebook.locator('#notebook-sheet-title').filter({ hasText: 'Study Notebook' }).waitFor();
    await notebook.locator('.notebook-sheet-close').click();
    await search('Fieldstudy');
    await hit(sourced).click();
    await card.getByRole('button', { name: 'Study message' }).click();
    await page.waitForURL(url => url.searchParams.get('topic') === 't1' && url.searchParams.get('message') === sourceMessage);
    await page.getByText('A message cited by the field study.', { exact: true }).first().waitFor();
    assert.deepEqual(pageErrors, []);
    results.push({ engine: 'chromium', width: 1280, checks: ['reject retired hit', 'reject stale current revision',
      'open Notebook and message sources from Outcome Pencil'] });
  } finally {
    await browser.close();
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'observations.json'), JSON.stringify(results, null, 2) + '\n');
}
