import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const reports = [];

for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
  const title = `${width}-${colorScheme}`;
  if (!new RegExp(selected).test(title)) continue;
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730']);
  const { control, exit } = fixtureControl(fixture);
  const report = { width, colorScheme, commands: [], pageErrors: [] };
  reports.push(report);
  let browser, page;
  try {
    const { origin } = await control({ method: 'ready' });
    browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page = await context.newPage();
    const rosterReceipts = [];
    const observe = watched => {
      watched.setDefaultTimeout(8500);
      watched.on('pageerror', error => report.pageErrors.push(error.message));
      watched.on('request', request => {
        if (!request.url().endsWith('/api/command')) return;
        const { kind, args } = request.postDataJSON();
        if (['participation.set', 'submission.prepare', 'message.send'].includes(kind)) report.commands.push({ kind, args });
      });
      watched.on('response', response => {
        if (!response.url().endsWith('/api/command')) return;
        const { kind, args } = response.request().postDataJSON();
        if (kind !== 'participation.set') return;
        rosterReceipts.push(response.json().then(receipt => {
          if (receipt.status === 'committed') return args;
          assert.equal(receipt.error?.code, 'REVISION_CONFLICT');
          return null;
        }));
      });
    };
    observe(page);
    const closeForYou = async () => {
      const close = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await close.isVisible()) await press(close);
    };
    const press = locator => phone ? locator.tap() : locator.click();
    const send = async (button, activate = () => press(button)) => {
      const answered = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.send');
      await activate();
      const receipt = await (await answered).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return control({ method: 'topic-visitor-sent', message_id: receipt.result.message_id });
    };
    const rosterBar = page.locator('.topic-header-roster');
    const pill = id => rosterBar.locator(`.person-pill:has([data-topic-team="${id}"]):visible`);
    const visitor = pill('relay'), member = pill('agent-a');
    const top = async () => {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await rosterBar.waitFor();
    };
    const revealVisitor = async () => {
      await top();
      const more = rosterBar.locator('.topic-header-more');
      if (!await visitor.isVisible() && await more.isVisible()) await press(more);
      await visitor.waitFor();
    };
    const appearance = el => {
      const css = getComputedStyle(el);
      return { fill: css.backgroundColor, border: css.borderTopStyle, width: css.borderTopWidth };
    };
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await closeForYou();
    if (!phone) {
      await revealVisitor();
      report.visitor = await visitor.evaluate(appearance);
      report.member = await member.evaluate(appearance);
      assert.deepEqual(report.visitor, { fill: 'rgba(0, 0, 0, 0)', border: 'dashed', width: '1px' });
      assert.notEqual(report.member.fill, report.visitor.fill);
      assert.notEqual(report.member.border, 'dashed');
      assert.equal(await visitor.locator('.pill-name').getAttribute('title'), "Ask Relay · Relay isn't in this topic · 1 waiting on you here");
      await page.screenshot({ path: `${output}/${title}-title.png` });

      const badge = visitor.locator('.pill-wait-count');
      assert.equal(await badge.textContent(), '1');
      await press(badge);
      await page.waitForFunction(() => document.activeElement?.closest('.reply-stack')?.textContent.includes('Would you read the visitor’s note?'));
      report.badge = 'focused the oldest question';
      if (title === '1280-light') {
        const questionId = await control({ method: 'topic-visitor-question' });
        const question = page.locator(`#messages .message-card[data-id="${questionId}"]`);
        await press(question.locator(':scope > .message-preview'));
        const reply = question.locator('.card-reply-composer');
        await reply.getByRole('textbox', { name: 'Reply', exact: true }).fill('I can read the note as a direct reply.');
        assert.equal(await reply.getByRole('button', { name: 'Add Relay', exact: true }).count(), 0);
        assert.deepEqual(await send(reply.locator('.compose-send:visible')), {
          body: 'I can read the note as a direct reply.', addressees: ['relay'], topic_id: 't1',
        });
        report.reply = 'the default direct reply still reaches Relay as a visitor';
        await control({ method: 'topic-visitor-new-question' });
        await revealVisitor();
        await visitor.locator('.pill-name[data-visiting]').waitFor();
      }

      await press(page.locator('#topic-team-link'));
      const roster = page.locator('.topic-agent-roster'), rosterAdd = roster.getByRole('button', { name: 'Add Relay', exact: true });
      await press(roster.locator('.topic-roster-toggle[aria-expanded=false]'));
      await press(rosterAdd);
      await revealVisitor();
      await visitor.locator('.pill-name:not([data-visiting])').waitFor();
      await closeForYou();
      await press(page.locator('#participants .topic-participation-undo button'));
      await revealVisitor();
      await visitor.locator('.pill-name[data-visiting]').waitFor();
      await press(page.getByRole('tab', { name: 'Feed', exact: true }));

    }

    await press(page.locator('#new-message'));
    const sheet = page.locator('#new-message-sheet'), writing = sheet.locator('#inline-writing-body');
    const draft = 'When will you start on this @Relay?';
    await writing.fill(draft);
    const to = sheet.locator('#inline-writing-to');
    await to.getByText('To Relay', { exact: true }).waitFor();
    assert.equal(await to.getAttribute('title'), 'Relay gets this message and answers here.');
    assert.match(await sheet.locator('#inline-send').textContent(), /^Ask/u);
    assert.equal(await sheet.locator('.unreachable, .reach').count(), 0);
    assert.equal(await sheet.getByRole('button', { name: 'Add Relay', exact: true }).count(), 0);
    await page.screenshot({ path: `${output}/${title}-compose.png` });
    const rosterChanges = report.commands.filter(({ kind }) => kind === 'participation.set').length;
    assert.deepEqual(await send(sheet.locator('#inline-send')), { body: draft, addressees: ['relay'], topic_id: 't1' });
    await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });
    assert.equal(report.commands.filter(({ kind }) => kind === 'participation.set').length, rosterChanges);

    // The same words can be sent for everyone, or to just the remaining name.
    for (const remove of ['everyone', 'relay']) {
      await press(page.locator('#new-message'));
      const body = remove === 'everyone'
        ? 'Background: @Relay shared the note.'
        : 'For @agent-a and @Relay to see.';
      await writing.fill(body);
      await press(sheet.locator('#inline-who-chip'));
      if (remove === 'everyone') {
        await press(sheet.getByRole('button', { name: 'Everyone here', exact: true }));
        assert.equal(await to.textContent(), 'To everyone here');
      } else if (phone) {
        await press(sheet.locator('#inline-recipient-named').getByRole('button', { name: 'Remove Relay', exact: true }));
        assert.equal(await to.textContent(), 'To Builder');
      } else {
        await press(sheet.locator('#inline-recipient-chips').getByRole('button', { name: 'Remove Relay', exact: true }));
        assert.equal(await to.textContent(), 'To Builder');
      }
      await press(sheet.locator('#inline-who-done'));
      assert.deepEqual(await send(sheet.locator('#inline-send')), {
        body, addressees: remove === 'everyone' ? [] : ['agent-a'], topic_id: 't1',
      });
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });
    }

    await top();
    const topicAdd = rosterBar.getByRole('button', { name: 'Add to this topic', exact: true });
    await press(topicAdd);
    const follow = page.locator('#topic-add-people button[data-id=relay]');
    await follow.getByText('Relay', { exact: true }).waitFor();
    assert.equal(await follow.getAttribute('aria-label'), 'Have Relay follow this topic');
    const followHeading = page.locator('#topic-add-people .topic-follow-heading');
    assert.equal(await followHeading.locator('strong').textContent(), 'Have an agent follow this topic');
    assert.equal(await followHeading.locator('small').textContent(), 'It reads every message here, which uses more of its allowance.');
    const followSearch = page.locator('#topic-add-people input');
    const headingBox = await followHeading.boundingBox(), searchBox = await followSearch.boundingBox();
    assert.ok(headingBox && searchBox && headingBox.y + headingBox.height <= searchBox.y,
      'the follow heading and its description are above the search field');
    await page.screenshot({ path: `${output}/${title}-follow.png` });
    await press(follow);
    await follow.waitFor({ state: 'hidden' });
    if (!phone) {
      await revealVisitor();
      const joined = await visitor.evaluate(appearance);
      assert.equal(joined.border, report.member.border);
      assert.equal(joined.width, report.member.width);
      assert.notEqual(joined.fill, report.visitor.fill);
    }
    report.layout = await page.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.scrollWidth,
      outside: [...document.querySelectorAll('#topic-people .person-pill')]
        .filter(el => el.getBoundingClientRect().right > innerWidth).map(el => el.textContent),
    }));
    assert.deepEqual(report.layout.outside, []);
    report.committedRosterChanges = (await Promise.all(rosterReceipts)).filter(Boolean);
    assert.deepEqual(report.committedRosterChanges, (phone ? [true] : [true, false, true]).map(present => ({ actor_id: 'relay', present })));
    const original = await control({ method: 'topic-author-post' });
    const openReply = async () => {
      // Keep previous pages alive until browser teardown so WebKit can finish
      // their background reads without a navigation cancelling their fetches.
      page = await context.newPage();
      observe(page);
      await page.goto(`${origin}/?topic=t1&message=${original.message}`);
      const reader = page.locator('#reader[open]');
      await reader.locator('#writing-body').waitFor();
      return reader;
    };
    for (const publicWords of ['We can get started tonight @Relay',
      '```text\n@owner is text in the pasted block```\nCan you look @Relay?']) {
      const publicReader = await openReply(), reply = publicReader.locator('#writing-body');
      await reply.fill(publicWords);
      assert.equal(await publicReader.locator('#writing-to').textContent(), 'To Builder and Relay');
      assert.deepEqual(await send(publicReader.locator('#send-reply'), () => reply.press('Meta+Enter')), {
        body: publicWords, addressees: ['agent-a', 'relay'], topic_id: 't1',
      });
    }
    const reader = await openReply(), privateReply = reader.locator('#writing-body');
    await privateReply.fill('The private reply stays with its author.');
    await press(reader.locator('#who-chip'));
    await press(reader.getByRole('button', { name: 'Whisper', exact: true }));
    await press(reader.locator('#who-done'));
    const privateWords = 'Should we ask @Relay about it later?';
    await privateReply.fill(privateWords);
    assert.equal(await reader.locator('#writing-to').textContent(), 'To Builder');
    assert.match(await reader.locator('#send-reply').textContent(), /^Whisper/u);
    assert.deepEqual(await send(reader.locator('#send-reply'), () => privateReply.press('Meta+Enter')), {
      body: privateWords, addressees: ['agent-a'], topic_id: 't1',
    });
    const prepared = report.commands.filter(command => command.kind === 'submission.prepare').at(-1);
    assert.deepEqual(await control({ method: 'topic-pill-prepared', submission_id: prepared.args.submission_id }),
      { addressees: ['agent-a'], intent: null, whisper: true });
    assert.deepEqual(report.pageErrors, []);
    report.sent = 'the visitor received the ask before following, Everyone here and explicit removal survived preparation';
  } catch (error) {
    report.error = String(error);
    await page?.screenshot({ path: `${output}/${title}-failure.png` }).catch(() => {});
    throw error;
  } finally {
    await writeFile(`${output}/results.json`, JSON.stringify(reports, null, 2) + '\n');
    await browser?.close();
    fixture.stdin.end();
    await exit;
  }
}
