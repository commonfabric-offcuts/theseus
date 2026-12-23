import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE || 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-proposed-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, receipts: [], pageErrors: [] };
let browser, page;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const { direct, protected: review } = await control({ method: 'wiki_record_setup' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  async function state(wiki_id = review.wiki) {
    const { items } = await view('knowledge_wiki_contents', { wiki_id });
    const { groups } = await view('knowledge_proposed', { wiki_id });
    const pages = {};
    for (const { id, name } of items) {
      assert.ok(!pages[name], 'Unexpected duplicate page ' + name);
      pages[name] = (await view('knowledge_page', { page_id: id, sources: true })).items;
    }
    return { pages, proposed: groups.flatMap(group => group.facts.map(f => f.fact_id)) };
  }
  for (const [key, offers] of [['direct', direct], ['protected', review]]) {
    const initial = report[key] = await state(offers.wiki);
    const [recorded] = initial.pages.Station;
    assert.equal(recorded.fact_id, offers.owner.fact_id);
    assert.equal(recorded.source.ref, offers.owner.source);
    assert.equal(recorded.words, offers.owner.text);
    assert.deepEqual(initial.proposed.sort(), offers === direct ? [] : [review.first.fact_id, review.second.fact_id].sort());
    assert.equal(initial.pages.Ferries, undefined);
  }

  const label = 'Recorded in Travel Accounts';
  const question = 'Record the last ferry departure?';
  async function ask(key, text) {
    const posted = await control({ method: 'agent_message', operation_id: key, whole_topic: true,
      body: review.first.text + '\n\n' + text, post_args: {
        intent: 'ask', addressees: [actor], divergence_reason: 'Review this ferry timetable',
        subjects: [{ kind: 'wiki', ref: review.wiki }, { kind: 'fact', ref: review.first.fact_id }],
        ask_wait: { root_id: null, cover_revision: 0,
          questions: [{ actor_id: actor, text, options: [label, 'Leave proposed'], default: label, reason: null }] },
      } });
    return posted.result.message_id;
  }
  const stale = 'Record this ferry timetable?';
  const oldId = await ask('earlier-ask', stale);
  const askId = await ask('current-ask', question);
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const capture = name => page.screenshot({ path: join(output, name + '.png') });
  const visit = async () => {
    // Read back in a fresh tab so WebKit need not cancel the previous
    // document's in-flight view requests during navigation.
    page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => report.pageErrors.push(error.message));
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
  };
  const submit = async (button, kind, status = 'committed') => {
    const [response] = await Promise.all([page.waitForResponse(res =>
      res.url().endsWith('/api/command') && res.request().postDataJSON().kind === kind), button.click()]);
    const receipt = await response.json();
    report.receipts.push(receipt);
    assert.equal(receipt.status, status, JSON.stringify(receipt));
    return receipt;
  };
  const choice = text => page.locator('#messages .dossier-cover').getByRole('group', { name: text, exact: true })
    .locator('button.ask-choice-chip').filter({ hasText: label });
  await visit();
  await choice(question).waitFor();
  await capture('record-choice');
  // A label alone does not prove that Core will record a Wiki fact.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const holdChoice = async route => {
    if (route.request().postDataJSON().kind === 'message.choose') await held;
    await route.continue();
  };
  await page.route('**/api/command', holdChoice);
  const pending = submit(choice(question), 'message.choose');
  try {
    await choice(question).waitFor({ state: 'hidden' });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    assert.equal(await page.locator('.kept-dossier-toast').count(), 0, 'no Undo until Core confirms a recording');
    await capture('record-pending');
  } finally { release(); }
  const selected = await pending;
  await page.unroute('**/api/command', holdChoice);
  assert.equal(selected.result.message_id, askId);
  assert.equal(selected.result.wiki_record.facts[0].fact_id, review.first.fact_id);
  const notice = page.locator('.kept-dossier-toast').filter({ hasText: label + ' › Ferries' });
  const undo = notice.getByRole('button', { name: 'Undo', exact: true });
  await undo.waitFor();
  const saved = report.saved = await state();
  assert.deepEqual(saved.proposed, [review.second.fact_id]);
  assert.deepEqual(saved.pages.Ferries.map(f => f.fact_id), [review.first.fact_id]);
  await capture('recorded');
  await submit(undo, 'knowledge.record_undo');
  await page.locator('.kept-dossier-toast').getByText('Undone · back in Proposed', { exact: true }).waitFor();
  const reopened = page.locator('#messages .dossier-cover').getByRole('group', { name: question, exact: true });
  const restoredLine = reopened.getByText('Undone · back in Proposed', { exact: true });
  await restoredLine.waitFor();
  assert.equal(await choice(question).isEnabled(), true);
  assert.equal(await page.getByText(/^✓ Recorded in Travel Accounts/).count(), 0);
  const restored = report.restored = await state();
  assert.deepEqual(restored.proposed.sort(), report.protected.proposed);
  assert.equal(restored.pages.Ferries, undefined);
  await capture('undone');

  // The same Ask can be used again after Undo, including after a fresh read.
  await visit();
  await page.setViewportSize({ width: 390, height: 844 });
  const phone = page.locator('#messages .dossier-cover').getByRole('group', { name: question, exact: true });
  const phoneLine = phone.getByText('Undone · back in Proposed', { exact: true });
  await phoneLine.waitFor();
  const again = await submit(choice(question), 'message.choose');
  assert.equal(again.result.message_id, askId);
  assert.notEqual(again.result.choice.reply_id, selected.result.choice.reply_id);
  assert.deepEqual((await state()).proposed, [review.second.fact_id]);
  const phoneUndo = page.locator('.kept-dossier-toast').filter({ hasText: label + ' › Ferries' })
    .getByRole('button', { name: 'Undo', exact: true });
  await phoneUndo.waitFor();
  assert.ok(await page.locator('.wiki-record-notice [role="status"]').evaluate(node =>
    node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight), 'Phone shows the full page name');
  await capture('recorded-390');
  await submit(phoneUndo, 'knowledge.record_undo');
  await page.locator('.kept-dossier-toast').getByText('Undone · back in Proposed', { exact: true }).waitFor();
  await phoneLine.waitFor();
  assert.equal(await choice(question).isEnabled(), true);
  assert.equal(await page.getByText(/^✓ Recorded in Travel Accounts/).count(), 0);
  assert.deepEqual((await state()).proposed.sort(), report.protected.proposed);
  await capture('undone-390');

  await visit();
  const refusal = await submit(choice(stale), 'message.choose', 'rejected');
  assert.equal(refusal.error.code, 'REVISION_CONFLICT');
  await page.getByText(/This proposal changed\. Nothing was recorded\./).first().waitFor();
  await capture('stale');
  assert.deepEqual((await state()).proposed.sort(), report.protected.proposed);
  await visit();
  await choice(stale).waitFor();
  assert.notEqual(oldId, askId);

  // Both offers target a new page with the same name. Record one at a time
  // and verify the second resolves the existing page, leaving neither offer.
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Travel Accounts', exact: true }).click();
  const rail = page.getByRole('complementary', { name: 'Wiki Contents' });
  const badge = count => rail.getByRole('button', { name: '✦ Proposed · ' + count, exact: true });
  await badge(2).click();
  const queue = page.locator('.wiki-proposal-queue');
  for (const offer of [review.first, review.second]) {
    const checkbox = queue.getByRole('checkbox', { name: 'Select ' + offer.text, exact: true });
    await checkbox.check();
    await submit(queue.getByRole('button', { name: 'Record selected', exact: true }), 'knowledge.record_proposed');
    await checkbox.waitFor({ state: 'hidden' });
    const after = await state();
    assert.deepEqual(after.proposed, offer === review.first ? [review.second.fact_id] : []);
    if (offer === review.first) await badge(1).waitFor();
    else await badge(1).waitFor({ state: 'hidden' });
    await capture(offer === review.first ? 'new-page' : 'existing-page');
  }
  const final = report.final = await state();
  assert.deepEqual(final.pages.Ferries.map(f => f.fact_id).sort(), report.protected.proposed);
  assert.equal(await rail.getByRole('link', { name: /^Ferries/ }).count(), 1);
  assert.deepEqual(report.pageErrors, []);
  console.log(engine, 'owner source, direct recording, Record, Undo, stale, new and existing page passed');
} catch (error) {
  if (page) {
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
    report.text = await page.locator('body').innerText().catch(() => '');
  }
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  assert.equal(report.fixtureExit.code, 0, report.fixtureErrors);
}
