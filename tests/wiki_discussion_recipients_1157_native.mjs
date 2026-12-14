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
  const card = home.locator('[data-question-id]').filter({ has: page.getByRole('heading', { name: question }) });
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
  await home.getByText(/Researched.* by Avery/).waitFor();
  assert.match(await nextWho.textContent(), /^Ask Robin and Avery\b/);

  const shared = await control({ method: 'wiki_frame_setup', discussions: true, records: true });
  await changeKeeper('fixture-keeper-a', '1157-shared-wiki-keeper', shared.wiki);
  await nextReply.press('Escape');
  await nextThread.waitFor({ state: 'detached' });
  const panel = page.locator('#topic-knowledge');
  await press(panel.getByRole('button', { name: '‹ Wikis' }));
  await press(panel.getByRole('button', { name: 'Harbor Field Guide Keeps', exact: true }));
  const frame = panel.locator('.wiki-page-frame');
  const factName = 'Project observation 1';
  await press(frame.locator('.wiki-contents-name').getByText(shared.project_name, { exact: true }));
  if (readDiscussions) {
    await press(frame.locator('.wiki-section-prose .wiki-prose-sentence').filter({ hasText: factName }));
    await press(frame.getByRole('dialog', { name: 'Fact card' }).getByRole('button', { name: 'Discuss ' + factName, exact: true }));
  } else {
    await press(frame.getByRole('button', { name: 'Fields', exact: true }));
    await press(frame.getByRole('button', { name: 'Discuss ' + factName, exact: true }));
  }
  const recordsThread = frame.getByRole('region', { name: 'Discussion about ' + factName });
  const recordsReply = recordsThread.getByRole('textbox');
  await recordsReply.waitFor();
  await showsAsk(recordsThread.locator('.who-chip'), 'Avery');
  await recordsReply.press('Escape');
  await recordsThread.waitFor({ state: 'detached' });
  if (readDiscussions) await press(frame.getByRole('dialog', { name: 'Fact card' }).getByRole('button', { name: 'Close', exact: true }));
  await press(frame.locator('.wiki-contents-name').getByText(shared.name, { exact: true }));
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
