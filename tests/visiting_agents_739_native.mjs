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
    page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8500);
    page.on('pageerror', error => report.pageErrors.push(error.message));
    page.on('request', request => {
      if (!request.url().endsWith('/api/command')) return;
      const { kind, args } = request.postDataJSON();
      if (['participation.set', 'submission.prepare', 'message.send'].includes(kind)) report.commands.push({ kind, args });
    });
    const rosterReceipts = [];
    page.on('response', response => {
      if (!response.url().endsWith('/api/command')) return;
      const { kind, args } = response.request().postDataJSON();
      if (kind !== 'participation.set') return;
      rosterReceipts.push(response.json().then(receipt => {
        if (receipt.status === 'committed') return args;
        assert.equal(receipt.error?.code, 'REVISION_CONFLICT');
        return null;
      }));
    });
    const press = locator => phone ? locator.tap() : locator.click();
    const send = async button => {
      const answered = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.send');
      await press(button);
      const receipt = await (await answered).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return control({ method: 'topic-visitor-sent', message_id: receipt.result.message_id });
    };
    const visitor = page.locator('#participants .person-pill:has([data-topic-team=relay])');
    const member = page.locator('#participants .person-pill:has([data-topic-team="agent-a"])');
    const appearance = el => {
      const css = getComputedStyle(el);
      return { fill: css.backgroundColor, border: css.borderTopStyle, width: css.borderTopWidth };
    };
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await visitor.waitFor();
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
      await visitor.locator('.pill-name[data-visiting]').waitFor();
    }

    await press(page.locator('#topic-team-link'));
    const roster = page.locator('.topic-agent-roster'), rosterAdd = roster.getByRole('button', { name: 'Add Relay', exact: true });
    await press(rosterAdd);
    await visitor.locator('.pill-name:not([data-visiting])').waitFor();
    await press(page.locator('#participants .topic-participation-undo button'));
    await visitor.locator('.pill-name[data-visiting]').waitFor();
    await press(page.getByRole('tab', { name: 'Feed', exact: true }));

    await press(page.locator('#new-message'));
    const sheet = page.locator('#new-message-sheet'), writing = sheet.locator('#inline-writing-body');
    const draft = '@Relay I can review the visitor note.';
    await writing.fill(draft);
    const offer = sheet.locator('#inline-visitor-addresses');
    const add = offer.getByRole('button', { name: 'Add Relay', exact: true });
    await add.waitFor();
    assert.match(await offer.textContent(), /Relay isn't in this topic · Add Relay/);
    await page.screenshot({ path: `${output}/${title}-compose.png` });
    const previousPreparations = report.commands.filter(({ kind }) => kind === 'submission.prepare').length;
    await press(sheet.locator('#inline-send'));
    assert.equal(report.commands.filter(({ kind }) => kind === 'submission.prepare').length, previousPreparations);
    assert.equal(await writing.inputValue(), draft);
    if (title === '1280-light') {
      await control({ method: 'topic-visitor-membership', present: true });
      await add.waitFor({ state: 'hidden' });
      await control({ method: 'topic-visitor-membership', present: false });
      await add.waitFor();
      assert.equal(await writing.inputValue(), draft);
      report.remoteRoster = 'the open composer follows additions and removals committed elsewhere';
    }

    for (const undo of [true, false]) {
      await press(add);
      await add.waitFor({ state: 'hidden' });
      assert.equal(await writing.inputValue(), draft);
      await visitor.locator('.pill-name:not([data-visiting])').waitFor();
      const joined = await visitor.evaluate(appearance);
      assert.equal(joined.border, report.member.border);
      assert.equal(joined.width, report.member.width);
      assert.notEqual(joined.fill, report.visitor.fill);
      const button = sheet.locator('.topic-participation-undo').getByRole('button', { name: 'Undo', exact: true });
      await button.waitFor();
      if (undo) {
        await press(button);
        await add.waitFor();
        await visitor.locator('.pill-name[data-visiting]').waitFor();
      }
    }

    assert.deepEqual(await send(sheet.locator('#inline-send')), { body: draft, addressees: ['relay'], topic_id: 't1' });
    await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });
    report.layout = await page.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.scrollWidth,
      outside: [...document.querySelectorAll('#topic-people .person-pill, #inline-visitor-addresses')]
        .filter(el => el.getBoundingClientRect().right > innerWidth).map(el => el.textContent),
    }));
    assert.deepEqual(report.layout.outside, []);
    report.committedRosterChanges = (await Promise.all(rosterReceipts)).filter(Boolean);
    assert.deepEqual(report.committedRosterChanges, [true, false, true, false, true].map(present => ({ actor_id: 'relay', present })));
    assert.deepEqual(report.pageErrors, []);
    report.sent = 'message.send committed after the same participation action and Undo as the roster';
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
