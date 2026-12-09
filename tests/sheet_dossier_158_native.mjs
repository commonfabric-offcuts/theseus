import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['app.mjs', 'sheet-dossier.mjs', 'ask-choice-controls.mjs', 'dossier-cover.mjs',
  'cover-answers.mjs', 'sheet-dossier-reply.mjs', 'sheet-dense.css', 'write-black.css']);
const runs = [], captures = [];
let browser;

const questionText = 'Which route should we check first?';
const options = ['Check the north route', 'Keep the usual route'];
const goAheadText = 'May I share the route report?';
const editedGoAheadText = 'May I share the final route report with the team?';
const other = 'fixture-other-person';

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, target, args, expected = {}) =>
    api.command({ v: 1, instance_id: facts.instance_id, operation_id, kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...expected } });
  const member = await command('workspace.member_set', '158-member', target, { actor_id: facts.agent, present: true },
    { workspace_revision: workspace.version });
  assert.equal(member.status, 'committed');
  const second = await command('workspace.member_set', '158-other', target, { actor_id: other, present: true },
    { workspace_revision: member.result.version });
  assert.equal(second.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '158-coordinator', target, { actor_id: facts.agent },
    { workspace_revision: second.result.version });
  assert.equal(coordinator.status, 'committed');
  return { ...facts, api, command, topic: workspace.conversation_id };
}

async function ask(facts, key, root, goAhead, recipient, cliOptions) {
  const cover = await facts.command('stack.cover', key + '-cover', { message_id: root },
    { nature: 'Decision', stands: 'The route review is ready.', waiting: [] }, { cover_revision: 0 });
  assert.equal(cover.status, 'committed');
  const words = goAhead ? goAheadText : questionText;
  if (cliOptions) {
    const result = await control({ method: 'agent_ask_options', operation_id: key + '-ask',
      reply_to: root, body: words, options, default: options[1] });
    return result.result.message_id;
  }
  const result = await control({ method: 'agent_message', operation_id: key + '-ask', topic_id: facts.topic, whole_topic: true,
    body: words, post_args: { reply_to: root, reply_without_quote: 'This follows up on the whole dossier.',
      addressees: [recipient], intent: 'ask', go_ahead: goAhead,
      ask_wait: { root_id: root, cover_revision: cover.result.cover_revision,
        questions: [{ actor_id: recipient, text: words, options: goAhead ? [] : options,
          default: goAhead ? null : options[1], reason: goAhead ? 'Sharing needs approval.' : null }] } } });
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result.message_id;
}

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => run.errors.push(error.message));
  const label = run.route === 'workspace=w1' ? 'Outcome' : 'Topic';
  const key = ['158', label, run.width, run.theme, run.mode ?? 'choice'].join('-');
  const commands = [];
  const selection = Promise.withResolvers(), release = Promise.withResolvers();
  const saved = Promise.withResolvers(), showDossier = Promise.withResolvers();
  const kind = run.goAhead ? 'message.answer' : 'message.choose';
  const lost = run.mode === 'lost-go-ahead';
  const retry = run.mode === 'retry-go-ahead';
  const lostChoice = run.mode === 'lost-choice-edit';
  let holdDossier = false;
  let askId, edit;
  if (lost || retry || lostChoice || run.mode === 'other') await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (holdDossier && request.name === 'topic_messages' && request.args?.dossier_id)
      await showDossier.promise;
    return route.continue();
  });
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    commands.push(request);
    if (request.kind === kind && run.mode !== 'ineligible') {
      selection.resolve(request);
      await release.promise;
      if (lostChoice) return route.abort('connectionreset');
      if (lost) {
        holdDossier = true;
        try {
          const response = await route.fetch();
          saved.resolve(await response.json());
        } catch (error) { saved.reject(error); }
        return route.abort('connectionreset');
      }
      if (retry && !holdDossier) {
        holdDossier = true;
        return route.abort('connectionreset');
      }
      if (['stale', 'stale-go-ahead'].includes(run.mode) && !edit) {
        const words = run.goAhead ? editedGoAheadText : 'Which route should we walk together?';
        edit = await control({ method: 'agent_edit', sender: facts.agent, operation_id: key + '-edit', message_id: askId,
          body: '> This follows up on the whole dossier.\n\n' + words });
        assert.equal(edit.status, 'committed', JSON.stringify(edit));
      }
    }
    return route.continue();
  });
  await page.goto(facts.origin + '/?' + run.route);
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const view = sheet.getByRole('region', { name: 'Posted dossier' });
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  const field = sheet.locator('#inline-writing-body');
  await field.fill('Can you finish the route review?');
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  const responseFor = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === kind);
  const posted = responseFor('message.post');
  await field.press('Meta+Enter');
  const post = await (await posted).json();
  assert.equal(post.status, 'committed');
  const root = post.result.message_id;
  askId = await ask(facts, key, root, run.goAhead, run.mode === 'ineligible' ? other : facts.actor, run.mode === 'cli-options');
  const panel = view.getByRole('region', { name: 'Ask', exact: true });
  const cover = view.getByRole('note', { name: 'Dossier cover' });
  const first = run.goAhead ? '✅ Go ahead' : options[0];
  const coverChoice = cover.getByRole('button', { name: first, exact: true });
  const messageChoice = panel.getByRole('button', { name: first, exact: true });
  await cover.getByText(run.goAhead ? goAheadText : questionText, { exact: true }).waitFor();
  await panel.waitFor();

  if (run.mode === 'ineligible') {
    assert.equal(await cover.getByRole('button').count(), 0);
    assert.equal(await panel.getByRole('button').count(), 0);
    assert.ok(await cover.getByText(options[0], { exact: true }).isVisible());
    assert.ok(commands.every(command => !['message.choose', 'message.answer'].includes(command.kind)));
    assert.deepEqual(run.errors, []);
    return;
  }

  await coverChoice.waitFor();
  await messageChoice.waitFor();
  if (run.mode === 'cli-options') {
    const promised = new RegExp(options[1] + '.*default');
    await cover.getByRole('button', { name: promised }).waitFor();
    await panel.getByRole('button', { name: promised }).waitFor();
  }
  assert.equal(await cover.getByRole('link', { name: 'Answer in Conversation' }).count(), 0);
  if (run.width === 390) assert.ok((await coverChoice.boundingBox()).height >= 44);
  if (run.width === 1280 && !run.goAhead && !run.mode) {
    const otherButton = region => region.getByRole('button', { name: 'Other…', exact: true });
    run.hover = [];
    for (const chip of [coverChoice, otherButton(cover), messageChoice, otherButton(panel)]) {
      await chip.hover();
      const { background, expected } = await chip.evaluate(node => {
        const reference = node.ownerDocument.createElement('span');
        reference.style.backgroundColor = 'var(--row-hover)';
        node.append(reference);
        const result = { background: getComputedStyle(node).backgroundColor, expected: getComputedStyle(reference).backgroundColor };
        reference.remove();
        return result;
      });
      run.hover.push(background);
      assert.equal(background, expected);
    }
    await page.mouse.move(0, 0);
  }
  if (run.mode === 'other' || lostChoice) {
    let newest;
    const target = view.locator('#inline-dossier-reply-target');
    await target.filter({ hasText: questionText }).waitFor();
    let savedChoice;
    if (lostChoice) {
      await messageChoice.click();
      savedChoice = await selection.promise;
      assert.equal(savedChoice.target.message_id, askId);
      release.resolve();
      await panel.getByRole('status').filter({ hasText: /Answer unconfirmed/ }).waitFor();
      assert.equal(await cover.getByRole('status').filter({ hasText: /Answer unconfirmed/ }).count(), 0);
    }
    const revised = 'Which trail should we walk together?';
    const edit = await control({ method: 'agent_edit', sender: facts.agent, operation_id: key + '-revised-ask',
      message_id: askId, legacy_ask_revision: true, body: '> This follows up on the whole dossier.\n\n' + revised });
    assert.equal(edit.status, 'committed', JSON.stringify(edit));
    const edited = await facts.api.view('source', { source_ref: { kind: 'message', id: askId } });
    assert.equal(edited.revision, 2);
    assert.ok(edited.body.includes(revised));
    // Make all twelve arrive in one read so the linked Ask is beyond the
    // newest page even when the reader's current page is retained.
    holdDossier = true;
    try {
      for (let index = 1; index <= 12; index++) {
        const receipt = await control({ method: 'agent_message', operation_id: key + '-news-' + index,
          topic_id: facts.topic, whole_topic: true, body: 'Newer check ' + index,
          post_args: { reply_to: root, reply_without_quote: 'This follows up on the whole dossier.',
            addressees: [facts.actor], intent: 'tell' } });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        newest = receipt.result.message_id;
      }
    } finally {
      holdDossier = false;
      showDossier.resolve();
    }
    await view.getByText('Newer check 12', { exact: true }).waitFor();
    assert.equal(await panel.count(), 0, 'the linked Ask is beyond the recent page');
    const reply = view.getByRole('textbox', { name: 'Reply', exact: true });
    const status = view.locator('#inline-dossier-reply-state');
    const writable = () => page.waitForFunction(() => document.querySelector('.sheet-dossier-reply textarea')?.readOnly === false);
    const reference = id => ({ kind: 'message', id });
    const editor = id => facts.api.view('editor_state', { source_ref: reference(id), topic_id: facts.topic });
    await target.filter({ hasText: /Newer check 12/ }).waitFor();
    await writable();
    await reply.fill('Keep this separate draft.');
    await status.getByText('Saved to Theseus', { exact: true }).waitFor();
    const url = page.url();
    assert.equal(await cover.getByRole('button', { name: options[0], exact: true }).count(), 0);
    if (lostChoice) {
      const check = cover.getByRole('button', { name: 'Check answer', exact: true });
      assert.equal(await cover.getByRole('button', { name: 'Other…', exact: true }).count(), 0);
      await check.scrollIntoViewIfNeeded();
      const capture = out + '/check-answer-' + run.width + '-' + run.theme + '.png';
      await page.screenshot({ path: capture, animations: 'disabled' });
      captures.push(capture);
      const checked = page.waitForResponse(response => response.url().endsWith('/api/view') &&
        response.request().postDataJSON()?.name === 'operation');
      await check.click();
      const response = await checked;
      assert.deepEqual(response.request().postDataJSON().args, { operation_id: savedChoice.operation_id });
      assert.deepEqual(await response.json(), { instance_id: facts.instance_id, operation_id: savedChoice.operation_id,
        status: 'unknown', recorded: false });
      assert.equal(await cover.getByRole('button', { name: options[0], exact: true }).count(), 0);
    }
    const otherReply = cover.getByRole('button', { name: 'Other…', exact: true });
    await otherReply.scrollIntoViewIfNeeded();
    const capture = out + '/edited-ask-' + run.width + '-' + run.theme + '.png';
    await page.screenshot({ path: capture, animations: 'disabled' });
    captures.push(capture);
    await otherReply.press('Enter');
    await target.filter({ hasText: revised }).waitFor();
    await writable();
    assert.equal(page.url(), url);
    assert.equal(await reply.inputValue(), '');
    assert.equal((await editor(newest)).draft?.body, 'Keep this separate draft.');
    const words = 'Let’s compare both routes tomorrow.';
    await reply.fill(words);
    await status.getByText('Saved to Theseus', { exact: true }).waitFor();
    assert.equal((await editor(askId)).draft?.body, words);
    assert.ok(commands.some(command => command.kind === 'draft.save' && command.args.source_ref?.id === askId));
    await page.keyboard.press('Escape');
    await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
    await page.keyboard.press('Alt+c');
    await reply.waitFor();
    await writable();
    assert.equal(await reply.inputValue(), words);
    const sent = responseFor('message.send');
    await reply.press('Meta+Enter');
    const receipt = await (await sent).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const message = await facts.api.view('source', { kind: 'message', id: receipt.result.message_id });
    assert.equal(message.reply_to, askId);
    assert.equal(message.body, words);
    assert.equal(message.topic_id, facts.topic);
    assert.equal((await editor(newest)).draft?.body, 'Keep this separate draft.');
    assert.deepEqual(commands.filter(command => ['message.choose', 'message.answer'].includes(command.kind)),
      lostChoice ? [savedChoice] : []);
    assert.deepEqual(run.errors, []);
    return;
  }

  if (!run.mode) {
    await coverChoice.scrollIntoViewIfNeeded();
    const screenshot = out + '/' + label + ' cover wait ' + run.width + ' ' + run.theme + '.png';
    await page.screenshot({ path: screenshot, animations: 'disabled' });
    captures.push(screenshot);
  }
  const accepted = lost ? saved.promise : responseFor(kind).then(response => response.json());
  try {
    if (run.width === 390) await coverChoice.tap();
    else await coverChoice.press('Enter');
    await page.waitForFunction(goAhead => {
      const disabled = (where, control) => document.querySelector(where)?.querySelector(control)?.disabled;
      return disabled('.sheet-dossier .cover-wait', goAhead ? 'button.cover-answer' : 'button.ask-choice-chip') &&
        disabled('.sheet-dossier-ask', goAhead ? 'button.reaction-choice' : 'button.ask-choice-chip');
    }, run.goAhead);
  } finally { release.resolve(); }
  const request = await selection.promise;
  let receipt;
  try {
    const coverStatus = cover.locator('.cover-answer-status');
    const askStatus = panel.locator('.sheet-go-ahead [role=status]');
    if (retry) {
      const unknown = /whether that was saved is unknown/;
      await coverStatus.filter({ hasText: unknown }).waitFor();
      await askStatus.filter({ hasText: unknown }).waitFor();
      const unsaved = await facts.api.view('reactions', { message_id: askId });
      assert.deepEqual(unsaved.reactions.answers, []);
      await panel.getByRole('button', { name: '✓ Go ahead', exact: true }).press('Enter');
    }
    receipt = await accepted;
    if (lost || retry) {
      await page.waitForFunction(() => document.querySelector('.sheet-dossier .cover-answer-status')?.textContent === '' &&
        document.querySelector('.sheet-dossier-ask .cover-answer-status')?.textContent === '');
      assert.equal(await coverStatus.textContent(), '');
      assert.equal(await askStatus.textContent(), '');
    }
  } finally { showDossier.resolve(); }
  assert.deepEqual(request.target, { message_id: askId });
  assert.equal(request.expected.message_revision, 1);
  if (run.goAhead) assert.equal(request.expected.answer_revision, 0);
  const answers = commands.filter(command => command.kind === kind);
  assert.equal(answers.length, retry ? 2 : 1);
  assert.ok(answers.every(command => command.target.message_id === askId));
  if (run.mode === 'stale-go-ahead') {
    assert.equal(receipt.status, 'rejected');
    assert.equal(receipt.recorded, false);
    assert.equal(receipt.error.code, 'QUESTION_CHANGED');
    assert.match(receipt.error.message, /Review it before answering again/);
    const review = cover.getByRole('link', { name: 'Review edited Ask' });
    await review.waitFor();
    assert.ok((await review.getAttribute('href')).includes('message=' + askId));
    assert.equal(await coverChoice.count(), 0);
    const edited = await facts.api.view('source', { kind: 'message', id: askId });
    assert.equal(edited.revision, 2);
    assert.ok(edited.body.includes(editedGoAheadText));
    await review.scrollIntoViewIfNeeded();
    const capture = out + '/edited-go-ahead-' + run.width + '-' + run.theme + '.png';
    await page.screenshot({ path: capture, animations: 'disabled' });
    captures.push(capture);
    const newer = responseFor('message.answer');
    if (run.width === 390) await messageChoice.tap();
    else await messageChoice.press('Enter');
    const response = await newer;
    assert.equal(response.request().postDataJSON().expected.message_revision, 2);
    assert.equal((await response.json()).status, 'committed');
  } else if (run.mode === 'stale') {
    assert.equal(receipt.status, 'rejected');
    assert.ok(['QUESTION_NOT_WAITING', 'REVISION_CONFLICT', 'CHOICE_REVISION_STALE'].includes(receipt.error.code), JSON.stringify(receipt));
    const message = await facts.api.view('source', { kind: 'message', id: askId });
    assert.ok(message.question.choice_rows.every(row => row.answer === null));
  } else {
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const replyId = run.goAhead ? receipt.result.reply_id : receipt.result.choice.reply_id;
    const reply = await facts.api.view('source', { kind: 'message', id: replyId });
    assert.equal(reply.reply_to, askId);
    assert.equal(reply.topic_id, facts.topic);
    if (run.goAhead) await panel.getByRole('button', { name: '✓ Go ahead', pressed: true, exact: true }).waitFor();
    else {
      const answered = '✓ ' + first;
      await panel.getByText(answered, { exact: true }).waitFor();
      await cover.getByText(answered, { exact: true }).waitFor();
      assert.equal(await messageChoice.count(), 0);
    }
    await cover.getByText('Waits on you', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await coverChoice.count(), 0);
    assert.equal(await sheet.evaluate(node => node.open), true);
  }
  assert.deepEqual(run.errors, []);
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const variants = [390, 1280].flatMap(width => ['light', 'dark'].flatMap(theme =>
    ['topic=t1', 'workspace=w1'].map((route, index) => ({ width, theme, route, goAhead: (theme === 'dark') === Boolean(index) }))));
  const extra = ['ineligible', 'stale', 'other'].map(mode => ({ width: 1280, theme: 'light', route: 'topic=t1', mode }));
  extra.push({ width: 390, theme: 'dark', route: 'workspace=w1', mode: 'other' });
  extra.push({ width: 390, theme: 'dark', route: 'workspace=w1', mode: 'lost-choice-edit' },
    { width: 1280, theme: 'light', route: 'topic=t1', mode: 'lost-choice-edit' });
  extra.push({ width: 390, theme: 'dark', route: 'workspace=w1', mode: 'go-ahead', goAhead: true });
  extra.push({ width: 1280, theme: 'light', route: 'workspace=w1', mode: 'lost-go-ahead', goAhead: true });
  extra.push({ width: 1280, theme: 'light', route: 'workspace=w1', mode: 'retry-go-ahead', goAhead: true });
  extra.push(...[390, 1280].flatMap(width => ['light', 'dark'].map(theme =>
    ({ width, theme, route: 'topic=t1', mode: 'stale-go-ahead', goAhead: true }))));
  extra.push({ width: 390, theme: 'dark', route: 'workspace=w1', mode: 'cli-options' });
  const cases = process.env.AIM_COVER_CASE === 'hover' ? variants.filter(run => run.width === 1280 && !run.goAhead) :
    process.env.AIM_COVER_CASE === 'choice' ? variants.filter(run => !run.goAhead).slice(0, 1) :
    process.env.AIM_COVER_CASE ? extra.filter(run => run.mode === process.env.AIM_COVER_CASE) : [...variants, ...extra];
  assert.ok(cases.length);
  for (const variant of cases) {
    const context = await browser.newContext({ viewport: { width: variant.width, height: variant.width === 390 ? 844 : 900 },
      colorScheme: variant.theme, hasTouch: variant.width === 390, reducedMotion: 'reduce' });
    const run = { ...variant, errors: [] };
    runs.push(run);
    try { await verify(context, facts, run); run.passed = true; }
    finally { await context.close(); }
  }
} finally {
  try { if (browser) await browser.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ build, runs, captures, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(runs.length + ' Chrome hosted cover wait cases passed');
