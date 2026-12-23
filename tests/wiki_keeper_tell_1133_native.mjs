import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--other-person', '--wiki-keeper-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, writes: [], pageErrors: [] };
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const first = 'fixture-keeper-a', second = 'fixture-keeper-b';
  const { fallback } = await control({ method: 'wiki_keeper_setup', fallback: true });
  for (const keeper of [first, second]) await control({ method: 'wiki_keeper_touch_topic', keeper });
  const view = (reader, name, args) => control({ method: 'agent_view', actor: reader, name, args });
  const inbox = async reader => (await view(reader, 'deliveries', {})).items.map(item => item.message_id);

  const phone = engine === 'webkit';
  browser = phone ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({
    viewport: { width: phone ? 390 : 1280, height: 900 }, hasTouch: phone, isMobile: phone,
    colorScheme: phone ? 'light' : 'dark', reducedMotion: 'reduce',
  });
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'paper' : 'black');
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.pageErrors.push(error.message));

  let loseTell = true;
  let refuseTell = false;
  const startingQuestion = 'Which birds return to the south shore in June?';
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    if (['wiki.create', 'knowledge.wiki_questions', 'wiki.tell_keeper', 'wiki.update'].includes(request.kind)) {
      report.writes.push({ kind: request.kind, operation: request.operation_id, wiki: request.target.wiki_id });
    }
    if (request.kind !== 'wiki.tell_keeper') return route.continue();
    if (refuseTell) {
      return route.fulfill({ json: {
        instance_id: request.instance_id, kind: request.kind, operation_id: request.operation_id,
        status: 'rejected', recorded: true, error: { code: 'INVALID_RECIPIENT', message: 'Robin is unavailable.' },
      } });
    }
    if (!loseTell) return route.continue();
    loseTell = false;
    const questions = await view(first, 'knowledge_research', { ...request.target, section: 'open_questions' });
    assert.deepEqual(questions.open_questions.map(question => question.words), [startingQuestion]);
    const forwarded = await route.fetch();
    const answer = await forwarded.json();
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    report.message = answer.result.keeper_tell.message_id;
    await control({
      method: 'wiki_keeper_change', wiki_id: request.target.wiki_id, keeper_id: second,
      operation_id: 'switch-during-tell-retry',
    });
    const current = await view(actor, 'knowledge_wiki', request.target);
    report.reassignment = current.wiki.keeper_tell.message_id;
    await route.fulfill({ response: forwarded, json: {
      instance_id: request.instance_id, kind: request.kind, operation_id: request.operation_id,
      status: 'unknown', recorded: false, error: { message: 'The Tell confirmation was interrupted.' },
    } });
  });

  const start = async () => {
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await page.getByRole('button', { name: 'New wiki', exact: true }).click();
  };
  const dialog = page.getByRole('dialog', { name: 'New wiki' });
  const frame = page.locator('.wiki-page-frame');
  await start();
  await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
  await dialog.getByLabel('Who researches').selectOption(first);
  await dialog.getByLabel('Name').fill('South shore migration');
  await dialog.getByLabel('Question 1', { exact: true }).fill(startingQuestion);
  await dialog.getByRole('button', { name: 'Create wiki', exact: true }).click();
  await dialog.getByText("Your wiki is made. Theseus isn't sure Avery was told.", { exact: true }).waitFor();
  assert.deepEqual(report.writes.map(write => write.kind), ['wiki.create', 'knowledge.wiki_questions', 'wiki.tell_keeper']);
  assert.ok((await inbox(first)).includes(report.message));
  const secondInbox = await inbox(second);
  assert.ok(secondInbox.includes(report.reassignment));
  assert.ok(!secondInbox.includes(report.message));
  await page.screenshot({ path: join(output, 'keeper-tell-retry.png') });

  await page.waitForLoadState('networkidle');
  await start();
  await dialog.getByRole('button', { name: 'Tell Avery again', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await frame.locator('.wiki-page-title').filter({ hasText: /^South shore migration$/ }).waitFor();
  await frame.locator('.research-home').getByText(startingQuestion, { exact: true }).waitFor();
  assert.deepEqual(report.writes.slice(-2)[0], report.writes.at(-1));
  assert.equal(report.writes.length, 4);
  const wikiId = report.writes.at(-1).wiki;
  const readWiki = async () => (await view(actor, 'knowledge_wiki_contents', { wiki_id: wikiId })).wiki;
  const keeperTell = (await readWiki()).keeper_tell;
  assert.equal(keeperTell.keeper_id, second);
  assert.equal(keeperTell.message_id, report.reassignment);
  assert.equal(keeperTell.read, true);
  assert.equal((await inbox(first)).filter(message => message === report.message).length, 1);
  const senders = await view(actor, 'topic_messages', { topic_id: 't1', message_ids: [report.message] });
  const told = senders.items.find(item => item.id === report.message);
  assert.equal(told.author_id, actor);
  assert.equal(told.body, 'Please work on **South shore migration**: answer each open question on its Home page in plain English, then record the run.');

  await frame.getByRole('button', { name: 'Researched by Robin', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Avery', exact: true }).click();
  await frame.getByRole('button', { name: 'Researched by Avery', exact: true }).waitFor();
  assert.equal(report.writes.at(-1).kind, 'wiki.update');
  const changed = (await readWiki()).keeper_tell;
  assert.equal(changed.keeper_id, first);
  assert.notEqual(changed.message_id, report.message);
  assert.ok((await inbox(first)).includes(changed.message_id));
  assert.ok(!(await inbox(second)).includes(changed.message_id));
  await page.screenshot({ path: join(output, 'keeper-changed.png') });

  refuseTell = true;
  await frame.getByRole('button', { name: '‹ Wikis' }).click();
  await page.getByRole('button', { name: 'New wiki', exact: true }).click();
  await dialog.getByRole('radio', { name: /Learns a subject/ }).check();
  await dialog.getByLabel('Who researches').selectOption(second);
  await dialog.getByLabel('Name').fill('Harbor observations');
  await dialog.getByRole('button', { name: 'Create wiki', exact: true }).click();
  await dialog.getByText("Your wiki is made, but Robin couldn't be told. Robin is unavailable.", { exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'keeper-tell-refused.png') });
  await dialog.getByRole('button', { name: 'Open the wiki anyway', exact: true }).click();
  await frame.locator('.wiki-page-title').filter({ hasText: /^Harbor observations$/ }).waitFor();

  await frame.getByRole('button', { name: '‹ Wikis' }).click();
  await page.getByRole('button', { name: 'Fallback research Learns', exact: true }).click();
  const outcomeResearcher = frame.getByRole('button', { name: 'Researched by Robin', exact: true });
  await outcomeResearcher.click();
  await page.getByRole('menuitemcheckbox', { name: 'Avery', exact: true }).click();
  await frame.getByRole('button', { name: 'Researched by Avery', exact: true }).waitFor();
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  await undo.click();
  await outcomeResearcher.waitFor();
  const restored = (await view(actor, 'knowledge_wiki', { wiki_id: fallback })).wiki;
  assert.equal(restored.keeper_id, null);
  assert.equal(restored.keeper_tell.keeper_id, second);
  assert.ok((await inbox(second)).includes(restored.keeper_tell.message_id));
  assert.ok(!(await inbox(first)).includes(restored.keeper_tell.message_id));
  report.fallbackUndo = restored.keeper_tell.message_id;
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack ?? error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
