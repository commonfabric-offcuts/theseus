import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const width = Number(process.env.W ?? 1280);
const readDiscussions = process.env.AIM_1157_READ === '1';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-research-home-fixture', '--wiki-frame-fixture', '--wiki-keeper-fixture', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_home_setup' });
  await control({ method: 'wiki_keeper_setup' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const deliveries = async (recipient, messageId) => {
    const answer = await control({ method: 'agent_view', actor: recipient, name: 'deliveries' });
    return answer.items.filter(item => item.message_id === messageId);
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const touch = width < 600;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), touch ? 'paper' : 'black');
  const press = control => touch ? control.tap() : control.click();
  const commands = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/command') commands.push(request.postDataJSON());
  });
  const openHome = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Tidal ecology Learns', exact: true }));
  };
  await page.goto(origin + '/?topic=t1');
  await openHome();
  const question = 'Why did the eelgrass return?';
  const home = page.locator('.research-home');
  const discuss = page.getByRole('button', { name: 'Discuss ' + question, exact: true });
  const card = home.locator('[data-question-id]').filter({ has: discuss });
  const button = card.getByRole('button', { name: 'Discuss ' + question, exact: true });
  const thread = card.getByRole('region', { name: 'Discussion about ' + question });
  const reply = thread.getByRole('textbox', { name: 'Reply about ' + question + '…' });
  const who = thread.locator('.who-chip');
  const showsAsk = (chip, name) => chip.filter({ hasText: 'Ask ' + name }).waitFor();
  const ref = await card.getAttribute('data-question-id');
  const source = { source_ref: { kind: 'fact', id: ref }, topic_id: 't1' };
  await press(button);
  await reply.waitFor();
  assert.match(await who.textContent(), /^Ask Kiran\s*· everyone here$/);
  assert.equal(await reply.inputValue(), '');
  await reply.press('Escape');
  await thread.waitFor({ state: 'detached' });
  assert.equal((await view('editor_state', source)).draft, null);
  assert.ok(!commands.some(command => command.kind === 'draft.save'));

  await press(button);
  await reply.waitFor();
  await showsAsk(who, 'Kiran');
  const questionWords = 'Which observations show that the flow was restored?';
  await reply.fill(questionWords);
  await press(thread.getByRole('button', { name: 'Ask', exact: true }));
  await thread.getByText(questionWords, { exact: true }).waitFor();
  const tagged = await view('knowledge_subject_messages', { topic_id: 't1', kind: 'fact', ref });
  const parent = tagged.items.find(item => item.excerpt === questionWords);
  const posted = (await view('topic_messages', { topic_id: 't1', message_ids: [parent.message_id] })).items[0];
  assert.deepEqual(posted.addressees, [seeded.keeper]);
  assert.equal(posted.intent, 'ask');
  assert.equal((await deliveries(seeded.keeper, posted.id)).length, 1);
  for (const other of ['fixture-keeper-a', 'fixture-keeper-b']) {
    assert.deepEqual(await deliveries(other, posted.id), []);
  }
  const answer = 'The survey log covers the restored flow.';
  await control({ method: 'wiki_frame_cli_reply', parent: parent.message_id, body: answer, sender: seeded.keeper });
  await thread.getByText(answer, { exact: true }).waitFor();

  await reply.press('Escape');
  await thread.waitFor({ state: 'detached' });
  const laterAnswer = 'The winter observations also show restored flow.';
  const followUp = await control({ method: 'agent_message', operation_id: '1157-later-answer',
    reply_to: parent.message_id, sender: 'fixture-keeper-a', body: laterAnswer,
    reply_without_quote: 'The fixture checks which answering agent is offered.' });
  assert.equal(followUp.status, 'committed');
  await press(button);
  await thread.getByText(laterAnswer, { exact: true }).waitFor();
  await reply.waitFor();
  assert.match(await who.textContent(), /^Ask Avery\b/);
  await press(who);
  await press(thread.locator('.recipient-everyone'));
  assert.equal(await who.textContent(), 'Everyone here');
  await reply.press('Escape');
  await thread.waitFor({ state: 'detached' });
  await press(button);
  await reply.waitFor();
  assert.equal(await who.textContent(), 'Everyone here');
  const draftWords = 'A follow-up for the whole discussion.';
  const saving = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
    response.request().postDataJSON().kind === 'draft.save' &&
    response.request().postDataJSON().args.body === draftWords);
  await reply.fill(draftWords);
  await saving;
  await reply.press('Escape');
  await thread.waitFor({ state: 'detached' });
  assert.deepEqual((await view('editor_state', source)).draft.addressees, []);
  await page.reload();
  await openHome();
  await press(button);
  await reply.waitFor();
  assert.equal(await reply.inputValue(), draftWords);
  assert.equal(await who.textContent(), 'Everyone here');
  const sendFollowUp = async words => {
    await press(thread.locator('.compose-send:visible'));
    await thread.getByText(words, { exact: true }).waitFor();
    assert.equal(await reply.inputValue(), '');
    await showsAsk(who, 'Avery');
  };
  await sendFollowUp(draftWords);
  const tellWords = 'The crew has the current observations.';
  await reply.fill(tellWords);
  await press(who);
  await press(thread.locator('.intent-row').getByRole('button', { name: 'Tell', exact: true }));
  await press(thread.locator('.who-panel').getByRole('button', { name: 'Close', exact: true }));
  assert.match(await who.textContent(), /^Tell Avery\b/);
  await sendFollowUp(tellWords);
  const namedWords = 'Could both of you review the next survey?';
  await reply.fill(namedWords);
  await press(who);
  if (touch) await press(thread.getByRole('button', { name: '+ Someone', exact: true }));
  const name = thread.locator('.naming-sheet .name-filter');
  await name.fill('fixture-keeper-b');
  await name.press('Enter');
  if (touch) await press(thread.locator('.naming-sheet').getByRole('button', { name: 'Done', exact: true }));
  await press(thread.locator('.who-panel').getByRole('button', { name: 'Close', exact: true }));
  assert.match(await who.textContent(), /Avery and Robin\b/);
  await sendFollowUp(namedWords);
  await reply.press('Escape');
  await thread.waitFor({ state: 'detached' });

  const nextQuestion = 'Did the inlet change?';
  await press(home.getByRole('button', { name: 'Discuss ' + nextQuestion, exact: true }));
  const nextThread = home.getByRole('region', { name: 'Discussion about ' + nextQuestion });
  const nextReply = nextThread.getByRole('textbox', { name: 'Reply about ' + nextQuestion + '…' });
  const nextWho = nextThread.locator('.who-chip');
  await nextReply.waitFor();
  await showsAsk(nextWho, 'Kiran');
  const changeKeeper = async (id, operation, wiki = seeded.wiki) => {
    const receipt = await control({ method: 'wiki_keeper_change', wiki_id: wiki, keeper_id: id,
      operation_id: operation });
    assert.equal(receipt.status, 'committed');
  };
  await changeKeeper('fixture-keeper-b', '1157-change-untouched');
  await showsAsk(nextWho, 'Robin');
  await nextReply.fill('Could @Avery send the next survey?');
  assert.match(await nextWho.textContent(), /^Ask Robin and Avery\b/);
  await changeKeeper('fixture-keeper-a', '1157-change-draft');
  await home.getByRole('button', { name: 'Researched by Avery', exact: true }).waitFor();
  assert.match(await nextWho.textContent(), /^Ask Robin and Avery\b/);

  const shared = await control({ method: 'wiki_frame_setup', discussions: true, records: true });
  await changeKeeper(null, '1157-keeperless-records', shared.wiki);
  await nextReply.press('Escape');
  await nextThread.waitFor({ state: 'detached' });
  const panel = page.locator('#topic-knowledge');
  await press(panel.getByRole('button', { name: '‹ Wikis' }));
  await press(panel.getByRole('button', { name: 'Harbor Field Guide', exact: true }));
  const frame = panel.locator('.wiki-page-frame');
  const openPage = async name => {
    const row = frame.locator('.wiki-contents-row').filter({ has: page.getByText(name, { exact: true }) });
    await press(row);
    await frame.getByRole('heading', { name, exact: true }).waitFor();
  };
  await openPage(shared.project_name);
  const everyoneActions = [
    ['everyone-button', 'Project observation 1', 'The pier survey is ready for everyone to read.'],
    ['remove-name', 'Project observation 2', 'The pier report also includes tide measurements.'],
  ];
  for (const [action, factName, recordsWords] of everyoneActions) {
    if (action === 'remove-name') await changeKeeper(null, '1157-clear-keeper-before-removing-name', shared.wiki);
    const dialog = frame.getByRole('dialog', { name: 'Fact card' });
    const discussName = 'Discuss ' + factName;
    let recordsDiscuss;
    if (readDiscussions) {
      await press(frame.locator('.wiki-section-prose .wiki-prose-sentence').filter({ hasText: factName }));
      recordsDiscuss = dialog.getByRole('button', { name: discussName, exact: true });
    } else {
      const fields = frame.getByRole('button', { name: 'Fields', exact: true });
      if (await fields.getAttribute('aria-pressed') !== 'true') await press(fields);
      recordsDiscuss = frame.getByRole('button', { name: discussName, exact: true });
    }
    const recordsRef = (await recordsDiscuss.getAttribute('data-subject')).slice('fact:'.length);
    const recordsSource = { source_ref: { kind: 'fact', id: recordsRef }, topic_id: 't1' };
    await press(recordsDiscuss);
    const recordsThread = frame.getByRole('region', { name: 'Discussion about ' + factName });
    const recordsReply = recordsThread.getByRole('textbox');
    const recordsWho = recordsThread.locator('.who-chip');
    const whoPanel = recordsThread.locator('.who-panel');
    await recordsReply.waitFor();
    await recordsWho.filter({ hasText: /^Everyone here$/ }).waitFor();
    assert.equal((await view('editor_state', recordsSource)).draft, null);
    await press(recordsWho);
    if (touch) await press(recordsThread.getByRole('button', { name: '+ Someone', exact: true }));
    const recordsName = recordsThread.locator('.naming-sheet .name-filter');
    await recordsName.fill('fixture-keeper-b');
    await recordsName.press('Enter');
    if (touch) await press(recordsThread.locator('.naming-sheet').getByRole('button', { name: 'Done', exact: true }));
    await showsAsk(recordsWho, 'Robin');
    if (action === 'everyone-button') await press(whoPanel.locator('.recipient-everyone'));
    else await press(whoPanel.getByRole('button', { name: 'Remove Robin', exact: true }));
    await press(whoPanel.getByRole('button', { name: 'Close', exact: true }));
    assert.equal(await recordsWho.textContent(), 'Everyone here');
    await changeKeeper('fixture-keeper-a', '1157-assign-keeper-after-' + action, shared.wiki);
    await frame.locator('.wiki-tell').filter({ hasText: 'Tell Avery about' }).waitFor();
    assert.equal(await recordsWho.textContent(), 'Everyone here',
      'assigning a keeper preserves the empty Everyone choice after ' + action);
    assert.equal(await recordsReply.inputValue(), '');
    assert.equal((await view('editor_state', recordsSource)).draft, null);
    await recordsReply.fill(recordsWords);
    await press(recordsThread.locator('.compose-send:visible'));
    await recordsThread.getByText(recordsWords, { exact: true }).waitFor();
    await showsAsk(recordsWho, 'Avery');
    await recordsReply.press('Escape');
    await recordsThread.waitFor({ state: 'detached' });
    if (readDiscussions) await press(dialog.getByRole('button', { name: 'Close', exact: true }));
  }
  await openPage(shared.name);
  const fields = frame.getByRole('button', { name: 'Fields', exact: true });
  if (await fields.getAttribute('aria-pressed') !== 'true') await press(fields);
  await press(frame.getByRole('button', { name: 'Discuss Vet', exact: true }));
  const sharedThread = frame.getByRole('region', { name: 'Discussion about Vet' });
  const sharedReply = sharedThread.getByRole('textbox');
  await sharedReply.waitFor();
  assert.equal(await sharedThread.locator('.who-chip').textContent(), 'Everyone here');
  await sharedReply.press('Escape');
  await sharedThread.waitFor({ state: 'detached' });
  await press(frame.getByRole('button', { name: 'Dr. Marlowe', exact: true }));
  const fact = frame.locator('.wiki-fact-card-host');
  await press(fact.getByRole('button', { name: 'Discuss Survey.txt', exact: true }));
  const fileThread = fact.getByRole('region', { name: 'Discussion about Survey.txt' });
  await fileThread.getByRole('textbox').waitFor();
  assert.equal(await fileThread.locator('.who-chip').textContent(), 'Everyone here');
  console.log(`${engine} ${width}: keeper delivery, last answer, explicit Everyone, keeper changes, Records, shared facts and Files passed.`);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  if (errors()) process.stderr.write(errors());
}
