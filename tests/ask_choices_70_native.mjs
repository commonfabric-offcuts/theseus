import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const [repo, out, chrome, driver, only = '.*'] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(driver + '/index.mjs'));
const { fixtureControl } = await import(pathToFileURL(repo + '/tests/fixture_control.mjs'));
const { Api } = await import(pathToFileURL(repo + '/web/api.mjs'));
await mkdir(out, { recursive: true });
const report = { source: execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const question = 'Which schedule should we send to the workshop group before they book travel for next week?';
const options = ['Keep the morning session', 'Move it to Friday afternoon'];
let fixture, channel, browser, failure;
try {
  fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--teardown-observations', out + '/teardown.jsonl'], { cwd: repo });
  channel = fixtureControl(fixture);
  const { control } = channel, facts = await control({ method: 'ready' }), { origin } = facts;
  const api = new Api(facts.token, (url, opts) => fetch(new URL(url, origin), { ...opts, headers: { ...opts?.headers, Origin: origin } }));
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  report.chrome = browser.version();
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const key = width + '-' + colorScheme;
    if (!new RegExp(only).test(key)) continue;
    const reduced = key === '1280-dark';
    const mobile = width === 390, topic = 'choices-' + key, title = 'Workshop decisions ' + key;
    const result = { key, images: [], commands: [], errors: [] }; report.cases.push(result);
    await control({ method: 'navigation_topics', topics: [{ id: topic, title }] });
    const ask = await control({ method: 'agent_message', operation_id: 'waiting-ask-' + key, topic_id: topic,
      join: true, whole_topic: true, read: true, body: 'Please choose the schedule to send to the group.',
      post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
        divergence_reason: 'Keep the decision on the workshop schedule together.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
          options, default: options[0], reason: null }] } } });
    assert.equal(ask.status ?? ask.receipt?.status ?? 'committed', 'committed');
    const id = ask.message_id ?? ask.result?.message_id;
    assert.ok(id, JSON.stringify(ask));
    const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 930 }, colorScheme, reducedMotion: reduced ? 'reduce' : 'no-preference', deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
    const page = await context.newPage(); page.setDefaultTimeout(8500);
    page.on('pageerror', error => result.errors.push(error.message));
    const press = target => mobile ? target.tap() : target.click();
    const picture = async (target, name) => {
      const file = key + '-' + name + '.png';
      await target.screenshot({ path: out + '/' + file, animations: name === 'topic-click' ? 'allow' : 'disabled' });
      result.images.push(file);
    };
    const reader = page.locator('#reader');
    const waitUntil = async (predicate, failureText) => {
      for (let attempt = 0; attempt < 50; attempt++) {
        if (await predicate()) return;
        await page.waitForTimeout(100);
      }
      throw Error(failureText);
    };
    const visit = async query => {
      await page.goto(origin + '/?' + query);
      await page.locator('body[data-ready=true]').waitFor();
    };
    const noTapHighlight = target => target.evaluate(el => getComputedStyle(el).webkitTapHighlightColor === 'rgba(0, 0, 0, 0)');
    const closedReader = async () => {
      await press(page.locator('#reader-close'));
      await page.locator('#reader[open]').waitFor({ state: 'hidden' });
    };
    const checkLongOptions = async () => {
      const longTopic = 'long-choices-' + key, longQuestion = 'What should the printed workshop schedule say?';
      const shared = 'Keep the registration desk staffed through the lunch break and send the same reminder to everyone who asked for workshop travel information. ';
      const choices = [shared + 'Use the north entrance.', shared + 'Use the south entrance.'];
      await control({ method: 'navigation_topics', topics: [{ id: longTopic, title: 'Workshop schedule' }] });
      const answer = await control({ method: 'agent_message', operation_id: longTopic, topic_id: longTopic,
        join: true, whole_topic: true, read: true, body: longQuestion, post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
          divergence_reason: 'Keep the schedule choice together.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: longQuestion,
            options: choices, default: choices[0], reason: null }] } } });
      assert.equal(answer.status, 'committed');
      const askId = answer.result.message_id;
      await visit('topic=' + longTopic);
      const cover = page.locator('#messages .dossier-cover').filter({ hasText: longQuestion }).first();
      const inCover = cover.getByRole('group', { name: longQuestion });
      const inReader = page.locator('#reader-ask-choices').getByRole('group', { name: longQuestion });
      const measure = async group => {
        await group.locator('button[data-wrapped]').nth(1).waitFor();
        const sameRow = await group.evaluate(element => {
          const close = element.querySelector('.ask-choice-close').getBoundingClientRect();
          const other = element.querySelector('.ask-choice-other').getBoundingClientRect();
          return close.left >= other.right && close.top < other.bottom && close.bottom > other.top;
        });
        assert.equal(sameRow, true, 'Close remains beside Other on the final choice row');
        const view = await group.locator('button .ask-choice-label').evaluateAll(labels => labels.map(label => {
          const chip = label.parentElement, css = getComputedStyle(chip), box = chip.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(label);
          const lines = [...range.getClientRects()], last = lines.at(-1), suffix = chip.querySelector('.ask-choice-suffix');
          const suffixBox = suffix.getBoundingClientRect();
          return { words: label.textContent, lines: new Set(lines.map(line => Math.round(line.top))).size,
            boxWidth: box.width, groupWidth: chip.parentElement.clientWidth,
            bodyOnLeft: Math.abs(lines[0].left - box.left - parseFloat(css.paddingLeft) - parseFloat(css.borderLeftWidth)) < 1,
            marginToLastLine: box.bottom - last.bottom, radius: css.borderTopLeftRadius,
            border: css.borderTopWidth, padding: [css.paddingTop, css.paddingLeft],
            suffix: suffix.textContent.trim(), suffixInline: Math.abs(last.top - suffixBox.top) < 1 && suffixBox.left >= last.right - 1 };
        }));
        assert.deepEqual(view.map(label => label.words), choices);
        for (const label of view) {
          assert.ok(label.lines > 2 && label.marginToLastLine >= 0, JSON.stringify(label));
          assert.ok(Math.abs(label.boxWidth - label.groupWidth) < 2 && label.bodyOnLeft);
          assert.equal(label.radius, '9.6px');
          assert.equal(label.border, '1px');
          assert.deepEqual(label.padding, ['8px','12px']);
        }
        assert.equal(view[0].suffix, '· default');
        assert.equal(view[0].suffixInline, true, JSON.stringify(view[0]));
        return view;
      };
      result.longOptions = { cover: await measure(inCover) };
      await picture(cover, 'long-options-cover');
      await press(cover.getByRole('link', { name: 'Waits on you' }));
      await page.locator('#reader[open]').waitFor();
      result.longOptions.reader = await measure(inReader);
      await picture(page.locator('#reader-ask-choices'), 'long-options-reader');
      if (key === '390-dark') {
        await page.setViewportSize({ width: 1280, height: 844 });
        const south = inReader.locator('button[data-wrapped]').filter({ hasText: 'Use the south entrance.' });
        await south.waitFor({ state: 'hidden' });
        assert.equal(await inReader.locator('button[data-wrapped]').filter({ hasText: 'Use the north entrance.' }).count(), 1);
        await page.setViewportSize({ width, height: 844 });
        await measure(inReader);
        result.longOptions.respondedToResize = true;
      }
      if (key === '390-light') {
        let pending, releaseViews;
        await page.route('**/api/view', async route => {
          if (pending) await pending;
          return route.continue();
        });
        const exactChoice = command => command.kind === 'message.choose' && command.target.message_id === askId;
        await page.route('**/api/command', async route => {
          const command = route.request().postDataJSON();
          if (!exactChoice(command) || result.reopened) return route.fallback();
          pending = new Promise(resolve => { releaseViews = resolve; });
          try {
            const response = await route.fetch();
            const receipt = await response.json();
            assert.equal(receipt.status, 'committed');
            assert.equal(receipt.result.choice.option, choices[1]);
            const replyId = receipt.result.choice.reply_id;
            const unsent = await api.command({ v: 1, instance_id: facts.instance_id, operation_id: 'unsend-' + longTopic, kind: 'message.unsend',
              target: { message_id: replyId }, expected: { authority: command.expected.authority }, args: {} });
            assert.equal(unsent.status, 'committed', JSON.stringify(unsent));
            const reopened = await api.view('source', { kind: 'message', id: askId });
            assert.equal(reopened.question.choice_rows[0].revision, command.expected.message_revision);
            assert.equal(reopened.question.choice_rows[0].can_choose, true);
            result.reopened = { revision: reopened.question.choice_rows[0].revision, replyId };
            releaseViews(); pending = null;
            await route.fulfill({ response });
          } catch (error) {
            result.errors.push(error.message);
            await route.abort().catch(() => {});
          } finally {
            releaseViews?.(); pending = null;
          }
        });
        const second = inReader.getByRole('button', { name: choices[1], exact: true });
        await press(second);
        await waitUntil(() => result.reopened, 'Core did not reopen the exact Ask after unsending the recorded choice');
        await waitUntil(async () => (await inReader.locator('button.ask-choice-chip:enabled').count()) === 3 &&
          (await inCover.locator('button.ask-choice-chip:enabled').count()) === 3, 'The reopened Ask did not regain all choices on both surfaces');
        assert.equal(await page.locator('#messages [data-id="' + result.reopened.replyId + '"]').count(), 0);
        assert.equal(await reader.isVisible(), true, 'an already unsent choice keeps the Reader open');

        let releaseAnswer;
        const heldAnswer = new Promise(resolve => { releaseAnswer = resolve; });
        await page.route('**/api/command', async route => {
          if (!exactChoice(route.request().postDataJSON())) return route.fallback();
          await heldAnswer;
          return route.continue();
        });
        const field = page.locator('#writing-body');
        const writing = 'I started writing while the answer was sending.';
        try {
          await press(inReader.getByRole('button', { name: /Use the north entrance/ }));
          await inReader.getByRole('button', { name: /sending/ }).waitFor();
          await press(field);
          await page.keyboard.type(writing);
          assert.equal(await field.inputValue(), writing);
        } finally { releaseAnswer(); }
        const chip = inReader.locator('[data-result=chosen]');
        await chip.waitFor({ state: 'attached' });
        // Let the accepted answer's close and local draft save finish on the old head.
        await page.waitForTimeout(300);
        assert.equal(await reader.isVisible(), true, 'a newer writing gesture keeps the Reader open after the choice is drawn');
        assert.equal(await field.evaluate(node => node === document.activeElement), true);
        assert.equal(await field.inputValue(), writing);
        assert.equal(await chip.innerText(), '✓ ' + choices[0]);
        result.writingSurvivedChoice = true;
        const chosen = (await api.view('source', { kind: 'message', id: askId })).question.choice_rows[0].answer;
        assert.equal(chosen.option, choices[0]);
        assert.notEqual(chosen.reply_id, result.reopened.replyId);
        result.reopened.newReplyId = chosen.reply_id;
      }
      if (await reader.isVisible()) await closedReader();
    };
    const checkNavigation = async () => {
      const workspace = 'waiting-paths-' + key;
      const ordinary = workspace + '-topic', build = workspace + '-build';
      await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace, title: 'Workshop follow-up', team: ['fixture-notebook-agent'] }] });
      await control({ method: 'navigation_topics', topics: [{ id: ordinary, title: 'Planning questions', workspace_id: workspace }] });
      await control({ method: 'light_outcome', outcome: workspace, exists: true, topic: { id: build, title: 'Workshop build' } });
      const pipe = (kind, target, args) => control({ method: 'pipeline', kind: 'pipeline.' + kind, operation_id: workspace + '-' + kind,
        target, workspace_id: workspace, args });
      await pipe('configure', { workspace_id: workspace }, { enabled: true });
      await pipe('stages_set', { workspace_id: workspace }, { stages: [{ stage_id: 'build', name: 'Build' }] });
      const item = await pipe('item_add', { workspace_id: workspace }, { title: 'Workshop build', section: 'now',
        size: 'small', sources: [{ note: 'The workshop build' }] });
      await pipe('piece_start', { workspace_id: workspace }, { numbers: [item.result.number], topic_id: build, stage_id: 'build' });
      const { conversation } = await api.view('conversation', { workspace_id: workspace });
      const seeded = {};
      for (const [name, topicId] of Object.entries({ ordinary, build, conversation: conversation.topic_id })) {
        const body = 'Please choose the workshop schedule for the ' + name + ' check.';
        const sent = await control({ method: 'agent_message', operation_id: workspace + '-' + name, topic_id: topicId,
          whole_topic: true, read: true, body, post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
            divergence_reason: 'Keep the workshop decision together.',
            ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
              options, default: options[0], reason: null }] } } });
        assert.equal(sent.status, 'committed', JSON.stringify(sent));
        seeded[name] = { id: sent.result.message_id, body };
      }
      result.navigation = [];
      const follows = async (label, link, name) => {
        await link.waitFor();
        assert.match(await link.getAttribute('href'), /land=waiting/);
        await press(link);
        await page.locator('#messages .message-card.waiting-landing[data-id="' + seeded[name].id + '"]').waitFor();
        assert.equal(await reader.evaluate(dialog => dialog.open), false);
        result.navigation.push(label);
      };
      const opens = async (label, pill, name) => {
        await pill.waitFor();
        assert.equal(await noTapHighlight(pill), true);
        await press(pill);
        await page.locator('#reader[open]').waitFor();
        const info = page.locator('#reader-ask-choices');
        await info.getByText(question, { exact: true }).waitFor();
        assert.equal(await info.getByRole('button', { name: /Keep the morning session.*default/ }).count(), 1);
        await waitUntil(async () => (await page.locator('#source-body').innerText()) === seeded[name].body, 'Wrong Reader source for ' + label);
        const messageParam = new URL(page.url()).searchParams.get('message');
        if (messageParam) assert.equal(messageParam, seeded[name].id);
        result.navigation.push(label);
        await closedReader();
      };
      await visit('workspace=' + workspace);
      if (mobile) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id="' + workspace + '"] .ol-disclosure');
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      if (mobile) await page.locator('#rail-backdrop').tap({ position: { x: 380, y: 500 } });
      await follows('Outcome topic card lands in feed', page.locator('.outcome-topic-card[data-topic-id="' + ordinary + '"]'), 'ordinary');
      await visit('conversation=' + workspace);
      if (mobile) await press(page.locator('#things-open'));
      await follows('Build row lands in feed', page.locator('#things .pipe-builds a[href*="topic=' + build + '"]'), 'build');
      await visit('conversation=' + workspace);
      await opens('Conversation header Waiting opens Reader', page.locator('#topic-description a.topic-state'), 'conversation');
      // The current overview hides the standing panel whenever its media
      // enhancement is available. Exercise the real pill in its fallback.
      await page.addInitScript(() => {
        const media = window.matchMedia.bind(window);
        window.matchMedia = query => query === 'all' ? undefined : media(query);
      });
      await visit('workspace=' + workspace);
      await opens('Outcome Waiting opens Reader in standing layout', page.locator('#outcome-standing .state-line button.state-question'), 'ordinary');
      if (mobile) {
        await visit('topic=' + facts.topic_id);
        await press(page.locator('#rail-open'));
        await opens('Phone drawer Waiting opens Reader', page.locator('#outline .ol-outcome[data-workspace-id="' + workspace + '"] .ol-waiting'), 'build');
      }
    };
    try {
      await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await visit('topic=' + facts.topic_id);
      if (mobile) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
      await disclosure.waitFor();
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      const railLink = page.locator('#outline a[data-topic-id="' + topic + '"]:visible');
      await railLink.waitFor();
      assert.match(await railLink.getAttribute('href'), /land=waiting/);
      await press(railLink);
      const lit = page.locator('#messages .message-card.waiting-landing');
      await lit.waitFor();
      assert.equal(await reader.evaluate(dialog => dialog.open), false);
      result.landing = await lit.evaluate(card => {
        const css = getComputedStyle(card);
        const fade = card.getAnimations().find(animation => animation.animationName === 'waiting-landing-fade');
        return { width: css.outlineWidth, style: css.outlineStyle, color: css.outlineColor,
          animation: fade ? { delay: fade.effect.getTiming().delay, duration: fade.effect.getTiming().duration } : null };
      });
      assert.equal(result.landing.width, '2px');
      assert.equal(result.landing.style, 'solid');
      assert.deepEqual(result.landing.animation, reduced ? null : { delay: 1500, duration: 600 });
      await picture(page, 'topic-click');
      if (reduced) {
        await page.waitForTimeout(1300);
        assert.equal(await lit.evaluate(card => getComputedStyle(card).outlineColor), result.landing.color);
      } else {
        await page.waitForFunction(({ id, color }) => {
          const card = [...document.querySelectorAll('.message-card.waiting-landing')].find(el => el.dataset.id === id);
          const outline = card && getComputedStyle(card).outlineColor;
          return Boolean(outline && outline !== color && outline !== 'rgba(0, 0, 0, 0)');
        }, { id, color: result.landing.color });
      }
      await lit.waitFor({ state: 'hidden' });
      const cover = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
      const row = cover.getByRole('group', { name: question });
      const morning = row.getByRole('button', { name: /Keep the morning session.*default/ });
      const friday = row.getByRole('button', { name: options[1], exact: true });
      const other = row.getByRole('button', { name: 'Other…' });
      await morning.waitFor();
      assert.equal(await row.locator('button').count(), 4);
      const border = button => button.evaluate(el => {
        const css = getComputedStyle(el);
        return { color: css.borderTopColor, width: css.borderTopWidth };
      });
      const defaultBorder = await border(morning);
      assert.equal(defaultBorder.width, '1px');
      assert.deepEqual(await border(friday), defaultBorder);
      assert.equal(await morning.getAttribute('data-wrapped'), null);
      const shortRadius = await morning.evaluate(el => getComputedStyle(el).borderTopLeftRadius);
      assert.equal(shortRadius, '999px');
      assert.equal(await other.evaluate(el => getComputedStyle(el).borderStyle), 'dashed');
      assert.equal((await border(other)).width, '1px');
      assert.notEqual((await border(other)).color, defaultBorder.color);
      assert.equal(await morning.locator('.ask-choice-suffix').evaluate(el => getComputedStyle(el).color ===
        getComputedStyle(el.closest('button')).color), false);
      result.targets = [];
      for (const button of [morning, friday, other]) {
        const size = await button.boundingBox();
        result.targets.push([size.width, size.height]);
        if (mobile) assert.ok(size.width >= 44 && size.height >= 44, JSON.stringify(size));
      }
      assert.equal(await cover.getByText('Options:', { exact: false }).count(), 0);
      await picture(cover, 'cover');
      const askCard = page.locator('#messages .message-card[data-id="' + id + '"]');
      const cardRow = askCard.locator('.message-ask-choices').getByRole('group', { name: question, includeHidden: true });
      const cardDefault = cardRow.getByRole('button', { name: /Keep the morning session.*default/ });
      const cardFriday = cardRow.getByRole('button', { name: options[1], exact: true });
      if (!await cardDefault.isVisible()) await press(askCard.locator('.stack-head .stack-who'));
      await cardDefault.waitFor();
      await askCard.getByText(question, { exact: true }).waitFor();
      assert.equal(await cardRow.locator('button').count(), 4);
      if (mobile) assert.ok((await cardFriday.boundingBox()).height >= 44);
      await picture(askCard, 'ask-card');
      const coverWait = cover.getByRole('link', { name: 'Waits on you' });
      assert.equal(await noTapHighlight(coverWait), true);
      assert.equal(await noTapHighlight(other), true);
      await press(coverWait);
      await page.locator('#reader[open]').waitFor();
      const info = page.locator('#reader-ask-choices');
      await info.getByText(question, { exact: true }).waitFor();
      assert.equal(await info.getByRole('button', { name: /Keep the morning session.*default/ }).count(), 1);
      assert.equal(await info.getByRole('button', { name: options[1], exact: true }).count(), 1);
      assert.equal(await page.locator('#source-body').innerText(), 'Please choose the schedule to send to the group.');
      await picture(reader, 'waiting-pill-reader');
      if (mobile) await page.screenshot({ path: out + '/' + key + '-reader-crop.png', clip: { x: 0, y: 0, width, height: 640 } });
      const chooseInReader = colorScheme === 'light';
      if (!chooseInReader) await closedReader();
      const chooseInCard = key === '390-dark';
      const choiceHost = chooseInReader ? info : chooseInCard ? askCard : cover;
      const actionRow = chooseInCard ? cardRow : choiceHost.getByRole('group', { name: question });
      const actionFriday = actionRow.getByRole('button', { name: options[1], exact: true });
      if (mobile) {
        const opener = chooseInReader ? info.getByRole('button', { name: 'Other…' }) : other;
        assert.equal(await noTapHighlight(opener), true);
        await press(opener);
        await page.locator('#reader[open]').waitFor();
        const field = page.locator('#writing-body');
        await waitUntil(async () => (await field.inputValue()).includes('> ' + question), 'Other did not quote the full question');
        assert.equal(await field.evaluate(el => el === document.activeElement), true);
        const measure = () => field.evaluate(el => {
          const box = el.getBoundingClientRect(), composer = el.closest('.composer');
          const audience = composer.querySelector('.compose-head').getBoundingClientRect();
          const action = composer.querySelector('.compose-send').getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, width: box.width, headBottom: audience.bottom, headWidth: audience.width,
            actionTop: action.top, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
            selection: window.getSelection()?.toString(), passageLights: document.querySelectorAll('#source-body .hover-quote,#source-body .light-table-row').length };
        });
        await waitUntil(async () => {
          const box = await measure();
          return box.top >= box.headBottom && box.bottom <= box.actionTop && box.scrollHeight <= box.clientHeight + 1;
        }, 'The full quote is not visible in a separate row between the audience and Send');
        result.quotedQuestion = await measure();
        assert.ok(result.quotedQuestion.width >= result.quotedQuestion.headWidth - 1);
        assert.equal(result.quotedQuestion.scrollTop, 0);
        assert.equal(result.quotedQuestion.selection, '');
        assert.equal(result.quotedQuestion.passageLights, 0);
        await picture(reader, 'other-reply');
        const y = Math.max(0, Math.floor(result.quotedQuestion.headBottom - 210));
        await page.screenshot({ path: out + '/' + key + '-other-crop.png', clip: { x: 0, y, width, height: 844 - y } });
        await closedReader();
        if (chooseInReader) {
          await press(coverWait);
          await info.getByText(question, { exact: true }).waitFor();
        }
      }
      if (chooseInReader && !mobile) {
        await press(info.getByRole('button', { name: 'Other…' }));
        const field = page.locator('#writing-body');
        await waitUntil(async () => (await field.inputValue()).includes('> ' + question), 'Other did not quote the question');
        assert.equal(await field.evaluate(el => el === document.activeElement), true);
        assert.equal(await reader.isVisible(), true);
      }
      let release, started, refused = false;
      const refuseChoice = width === 1280;
      const held = new Promise(resolve => { release = resolve; });
      const startedPromise = new Promise(resolve => { started = resolve; });
      await page.route('**/api/command', async route => {
        if (route.request().method() !== 'POST') return route.continue();
        const command = route.request().postDataJSON();
        if (command?.kind !== 'message.choose') return route.continue();
        result.commands.push(command);
        if (refuseChoice && !refused) {
          refused = true;
          return route.fulfill({ json: { instance_id: facts.instance_id, operation_id: command.operation_id, kind: command.kind, status: 'rejected', recorded: true,
            error: { code: 'FIXTURE_REFUSAL', message: 'This answer was refused in the test.' } } });
        }
        started();
        await held;
        if (chooseInReader && !mobile) {
          const response = await route.fetch();
          assert.equal((await response.json()).status, 'committed');
          await cardRow.locator('span[data-result=chosen]').waitFor({ state: 'attached' });
          assert.equal(await reader.isVisible(), true, 'a fresh read can arrive before the exact choice receipt');
          return route.fulfill({ response });
        }
        await route.continue();
      });
      if (refuseChoice) {
        await press(actionFriday);
        await actionRow.getByRole('status').getByText('This answer was refused in the test').waitFor();
        assert.equal(await reader.isVisible(), chooseInReader);
        assert.equal(await actionFriday.isEnabled(), true);
        assert.equal(await friday.isEnabled(), true);
        assert.equal(await cardFriday.isEnabled(), true);
        await picture(choiceHost, 'refusal');
      }
      if (mobile) await press(actionFriday);
      else {
        await actionRow.getByRole('button', { name: /Keep the morning session.*default/ }).focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await actionFriday.evaluate(el => el === document.activeElement), true);
        assert.equal(await actionFriday.evaluate(el => getComputedStyle(el).outlineWidth), '2px');
        await picture(choiceHost, 'keyboard');
        await page.keyboard.press(key === '1280-light' ? 'Enter' : 'Space');
      }
      let commandTimeout;
      try {
        await Promise.race([startedPromise, new Promise((_, reject) => {
          commandTimeout = setTimeout(() => reject(Error('No choice command was sent')), 8500);
        })]);
      } finally { clearTimeout(commandTimeout); }
      try {
        if (chooseInReader) assert.equal(await reader.isVisible(), true, 'the Reader stays open while the choice sends');
        await actionRow.getByRole('button', { name: /sending/ }).waitFor();
        assert.equal(await actionRow.locator('button:disabled').count(), 4);
        assert.equal(await row.locator('button:disabled').count(), 4);
        assert.equal(await cardRow.locator('button:disabled').count(), 4);
        await picture(choiceHost, 'sending');
      } finally { release(); }
      if (chooseInReader) {
        await reader.waitFor({ state: 'hidden' });
        assert.equal(await askCard.evaluate(node => node === document.activeElement), true, 'focus returns to the updated Ask card');
        assert.equal(await cardRow.locator('[data-result=chosen]').innerText(), '✓ ' + options[1]);
        result.returnedToCard = true;
      }
      await cardRow.locator('span[data-result=chosen]').waitFor({ state: 'attached' });
      assert.equal(await cardRow.locator('span[data-result=chosen]').innerText(), '✓ ' + options[1]);
      assert.equal(await cardRow.locator('button').count(), 0);
      assert.equal(await cardRow.getByRole('button', { name: 'Change' }).count(), 0);
      const answered = page.locator('#messages .dossier-cover .ask-choice-group').filter({ hasText: 'answered by' }).first();
      await answered.waitFor();
      assert.equal(await answered.locator('button').count(), 0);
      assert.match(await answered.locator('[data-result=chosen]').innerText(), /✓ Move it to Friday afternoon/);
      await picture(answered, 'answered');
      const actual = (await api.view('topic_messages', { topic_id: topic })).items.filter(item => item.reply_to === id);
      assert.equal(actual.length, 1, JSON.stringify(actual));
      assert.equal(actual[0].body, options[1]);
      assert.equal(actual[0].ask_choice.ordinal, 1);
      assert.equal(actual[0].author_id, facts.actor);
      assert.equal(result.commands.length, refuseChoice ? 2 : 1);
      for (const command of result.commands) {
        assert.deepEqual(command.target, { message_id: id });
        assert.equal(command.expected.message_revision, 1);
        assert.deepEqual(command.args, { ordinal: 1 });
        delete command.expected.authority;
      }
      await page.unroute('**/api/command');
      if (mobile) await checkLongOptions();
      if (key === '1280-light' || key === '390-dark') await checkNavigation();
      assert.deepEqual(result.errors, []);
    } catch (error) {
      result.failure = error.stack;
      await page.screenshot({ path: out + '/' + key + '-failure.png' }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} catch (error) { failure = error; report.failure = error.stack; }
finally {
  if (browser) { await browser.close(); report.browserClosed = !browser.isConnected(); }
  if (fixture) { fixture.stdin.end(); report.fixture = await channel.exit; }
  await writeFile(out + '/native.json', JSON.stringify(report, null, 2) + '\n');
}
if (failure) throw failure;
assert.equal(report.browserClosed, true);
assert.equal(report.fixture.code, 0);
assert.equal(report.fixture.signal, null);
assert.equal(channel.errors(), '');
console.log(JSON.stringify({ cases: report.cases.length, browserClosed: report.browserClosed, fixture: report.fixture }));
