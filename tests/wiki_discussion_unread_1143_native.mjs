import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine = 'chromium', look = 'black', width = '1280', evidence] = process.argv.slice(2);
if (evidence) await mkdir(evidence, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { wiki, project_name: project } = await control({ method: 'wiki_frame_setup', discussions: true, records: true });
  const setup = await control({ method: 'wiki_frame_unread_start', wiki });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: Number(width), height: 900 } });
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.evaluate(theme => { document.documentElement.dataset.look = theme; }, look);

  const knowledge = page.getByRole('tab', { name: /^Knowledge/ });
  const wikiRow = page.locator('[data-wiki-id="' + wiki + '"]');
  const contentsRow = page.locator('[data-page-key="' + setup.page_id + '"]');
  const section = page.getByRole('tab', { name: /^About/ });
  const fact = page.locator('.wiki-field-row [data-subject="fact:' + setup.fact_id + '"]');
  const readFact = page.locator('.wiki-section-prose [data-subject="fact:' + setup.fact_id + '"]');
  const question = page.locator('.wiki-prose-fact [data-subject="fact:' + setup.question_id + '"]');
  const cardFact = page.locator('.knowledge-card [data-subject="fact:' + setup.fact_id + '"]');
  const fileSubject = '[data-subject="file:' + setup.file_id + '"]';
  const fileSurfaces = ['.knowledge-card', '.wiki-page-documents']
    .map(host => page.locator(host).locator(fileSubject + ':visible'));
  const checkFileButtons = async check => {
    await Promise.all(fileSurfaces.map(surface => surface.first().waitFor()));
    const buttons = (await Promise.all(fileSurfaces.map(surface => surface.all()))).flat();
    await Promise.all(buttons.map(check));
  };
  const mark = node => node.locator('.discussion-unread');
  const expectUnread = async (node, visible = true) => {
    await mark(node).waitFor({ state: visible ? 'visible' : 'hidden' });
    if (visible) assert.equal(await mark(node).textContent(), '1 new');
  };
  const openProject = async () => {
    await wikiRow.click();
    await contentsRow.click();
    await page.getByRole('heading', { name: project, exact: true }).waitFor();
  };

  await knowledge.click();
  const unrelated = 'A CLI reply for the other discussion participant.';
  await control({ method: 'wiki_frame_cli_reply', parent: setup.unrelated, body: unrelated });
  await openProject();
  await readFact.filter({ hasText: '💬 3' }).waitFor();
  if (Number(width) <= 760) {
    await question.waitFor();
    assert.equal(await question.evaluate(node => Number(getComputedStyle(node).opacity)), .75);
  }
  await page.getByRole('button', { name: 'Fields', exact: true }).click();
  await fact.filter({ hasText: '💬 3' }).waitFor();
  const discuss = await fact.getAttribute('aria-label');
  await expectUnread(knowledge, false);
  await expectUnread(contentsRow, false);
  await expectUnread(section, false);
  await expectUnread(fact, false);
  await page.getByRole('button', { name: '‹ Wikis', exact: true }).click();
  await expectUnread(wikiRow, false);
  const factual = 'The CLI reply is ready for the project.';
  await control({ method: 'wiki_frame_cli_reply', parent: setup.fact_root, body: factual });
  await expectUnread(knowledge);
  await expectUnread(wikiRow);
  await openProject();
  await expectUnread(contentsRow);
  assert.ok(!await contentsRow.locator('.wiki-new').isVisible());
  await expectUnread(section);
  await page.getByRole('tab', { name: 'Notes', exact: true }).press('ArrowLeft');
  assert.equal(await section.getAttribute('aria-selected'), 'true');
  assert.equal(await section.evaluate(tab => tab === document.activeElement), true);
  await expectUnread(readFact);
  assert.equal(await readFact.getAttribute('aria-label'), `${discuss}, 4 messages, 1 new`);
  assert.equal(await readFact.evaluate(node => Number(getComputedStyle(node).opacity)), 1);
  if (evidence) await page.screenshot({ path: join(evidence, `${engine}-${look}-${width}-wiki.png`) });
  await page.locator('.wiki-prose-sentence[data-fact-id="'
    + setup.fact_id + '"]').click();
  await expectUnread(cardFact);
  await expectUnread(knowledge);
  assert.equal(await cardFact.getAttribute('aria-label'), `${discuss}, 4 messages, 1 new`);
  await cardFact.click();
  await page.locator('.wiki-discussion').getByText(factual, { exact: true }).scrollIntoViewIfNeeded();
  await expectUnread(cardFact, false);
  assert.equal(await cardFact.textContent(), '💬 4');
  await expectUnread(readFact, false);
  await expectUnread(section, false);
  await expectUnread(contentsRow, false);
  await expectUnread(knowledge, false);
  await cardFact.click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '‹ Wikis', exact: true }).click();
  await expectUnread(wikiRow, false);

  await openProject();
  await page.getByRole('button', { name: 'Fields', exact: true }).click();
  await page.getByRole('button', { name: 'The checklist has one entry.', exact: true }).click();
  await checkFileButtons(button => expectUnread(button, false));
  const filed = 'The CLI updated the checklist discussion.';
  await control({ method: 'wiki_frame_cli_reply', parent: setup.file_root, body: filed });
  await expectUnread(knowledge);
  await checkFileButtons(button => expectUnread(button));
  if (evidence) await page.screenshot({ path: join(evidence, `${engine}-${look}-${width}-file.png`) });
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Feed', exact: true }).click();
  const reply = page.getByText(filed, { exact: true }).first();
  await reply.scrollIntoViewIfNeeded();
  await expectUnread(knowledge, false);
  await knowledge.click();
  await openProject();
  await page.getByRole('button', { name: 'Fields', exact: true }).click();
  await page.getByRole('button', { name: 'The checklist has one entry.', exact: true }).click();
  await checkFileButtons(async button => {
    await button.filter({ hasText: '💬 2' }).waitFor();
    await expectUnread(button, false);
    assert.equal(await button.textContent(), '💬 2');
  });
  assert.deepEqual(pageErrors, []);
  console.log(engine, look, width, 'shows and clears live Wiki and Files discussion marks');
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
}
