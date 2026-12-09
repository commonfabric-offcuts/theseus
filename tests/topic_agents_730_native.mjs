import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, selected = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730']);
const fixture = fixtureControl(child);
const reports = [];

try {
  const { origin } = await fixture.control({ method: 'ready' });
  for (const phone of [false, true]) {
    const width = phone ? 390 : 1280;
    const themes = ['light', 'dark'].filter(theme => new RegExp(selected).test(width + '-' + theme));
    if (!themes.length) continue;
    const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
    try {
      for (const colorScheme of themes) {
        const context = await browser.newContext({ viewport: { width, height: 930 }, colorScheme,
          isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
        const page = await context.newPage();
        page.setDefaultTimeout(9000);
        const name = width + '-' + colorScheme;
        const errors = [], commands = [], committed = [], replies = [], restrictedReads = [];
        const report = { width, colorScheme, errors, commands, committed, restrictedReads };
        reports.push(report);
        try {
          page.on('pageerror', error => errors.push(error.message));
          page.on('request', request => {
            if (request.method() !== 'POST') return;
            const path = new URL(request.url()).pathname;
            if (path === '/api/command') {
              const command = request.postDataJSON();
              if (['participation.set', 'workspace.member_set'].includes(command.kind))
                commands.push({ kind: command.kind, target: command.target, args: command.args });
            }
            if (path === '/api/view') {
              const view = request.postDataJSON();
              if (view?.name?.startsWith('workspace_team') &&
                  (view.args?.actor_id === 'visitor' || view.args?.actor_ids?.includes('visitor') ||
                   view.args?.actor_id === 'z-extra' || view.args?.actor_ids?.includes('z-extra'))) restrictedReads.push(view.name);
            }
          });
          page.on('response', response => {
            if (new URL(response.url()).pathname !== '/api/command') return;
            const command = response.request().postDataJSON();
            if (command?.kind !== 'participation.set') return;
            replies.push(response.json().then(receipt => {
              if (receipt.status === 'committed') return command.args;
              assert.equal(receipt.error?.code, 'REVISION_CONFLICT');
              return null;
            }));
          });
          const press = target => phone ? target.tap() : target.click();
          const titlePeople = page.locator('#participants');
          const toggle = page.locator('#topic-team-link');
          const roster = page.locator('.topic-agent-roster');
          const gallery = page.locator('.topic-agents-list .team-grid');
          const card = id => gallery.locator('[data-team-actor="' + id + '"]');
          const feed = page.getByRole('button', { name: '‹ Feed', exact: true });
          const undo = page.locator('.topic-participation-undo').getByRole('button', { name: 'Undo', exact: true });
          await page.goto(origin + '/?topic=t1');
          await page.locator('body[data-ready=true]').waitFor();
          assert.ok((await page.locator('#topic-title').textContent()).length > 300);
          const visitorPill = titlePeople.locator('[data-topic-team=relay]');
          await visitorPill.waitFor();
          await press(visitorPill);
          await page.locator('[data-agent-view=relay]').waitFor();
          await press(feed);
          await press(toggle);
          await card('agent-a').waitFor();
          await card('visitor').waitFor();
          assert.equal(await card('relay').count(), 0, 'a waiting visitor is offered as a choice');
          assert.equal(await page.getByRole('radiogroup', { name: 'Agents shown' }).count(), 0);
          const title = roster.locator('h2');
          const count = await cardIds();
          assert.equal(await title.textContent(), 'In this topic · ' + count.length);
          assert.match(await card('visitor').textContent(), /In this topic only · not on Release work's team/);
          assert.equal(await card('visitor').getByText('Its queue').count(), 0);
          await card('visitor').getByRole('button', { name: /^\d+ waiting on you here/ }).waitFor();
          const add = roster.getByRole('button', { name: 'Add Relay', exact: true });
          const pillStyle = await add.evaluate(el => ({ height: el.getBoundingClientRect().height,
            width: el.getBoundingClientRect().width, color: getComputedStyle(el).backgroundColor }));
          assert.ok(pillStyle.height >= (phone ? 44 : 30) && (phone || pillStyle.height <= 32));
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
          await roster.evaluate(el => el.scrollIntoView({ block: 'start' }));
          await page.screenshot({ path: join(output, name + '-topic.png') });

          await press(add);
          await add.waitFor({ state: 'hidden' });
          await card('relay').waitFor();
          assert.match(await card('relay').getAttribute('class'), /\bteam-card-arrival\b/);
          assert.match(await titlePeople.locator('.person-pill:has([data-topic-team=relay])').getAttribute('class'), /\bpill-arrive\b/);
          await press(undo);
          await card('relay').waitFor({ state: 'hidden' });
          await add.waitFor();
          assert.equal(await title.textContent(), 'In this topic · ' + count.length);

          const other = roster.getByRole('button', { name: /^Other agents · \d+ ›$/ });
          await press(other);
          const outside = roster.getByRole('button', { name: 'Add Additional agent', exact: true });
          await outside.waitFor();
          const outline = await outside.evaluate(el => ({ width: el.getBoundingClientRect().width,
            height: el.getBoundingClientRect().height, border: getComputedStyle(el).borderTopStyle }));
          assert.equal(outline.border, 'dashed');
          assert.ok(!phone || outline.height >= 44);
          const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
          assert.ok(await noOverflow());
          await page.screenshot({ path: join(output, name + '-other-agents.png') });

          await press(outside);
          const added = card('z-extra');
          await added.waitFor();
          assert.match(await added.textContent(), /In this topic only/);
          assert.equal(commands.filter(command => command.kind === 'workspace.member_set').length, 0);
          await press(feed);
          const titleAdd = titlePeople.getByRole('button', { name: '+ Add', exact: true });
          await press(titleAdd);
          const remove = titlePeople.getByRole('button', { name: 'Remove Additional agent' });
          await press(remove);
          await remove.waitFor({ state: 'hidden' });
          await press(undo);
          await remove.waitFor();
          await press(remove);
          await remove.waitFor({ state: 'hidden' });

          await press(toggle);
          const oldest = card('visitor').getByRole('button', { name: /^\d+ waiting on you here/ });
          await press(oldest);
          await roster.waitFor({ state: 'hidden' });
          await page.locator('#messages .waiting-landing').waitFor();
          await press(toggle);
          const creation = roster.getByRole('button', { name: 'New agent…', exact: true });
          await press(creation);
          const draft = page.locator('[data-agent-draft]');
          await draft.getByRole('textbox', { name: 'Agent name' }).waitFor();
          await draft.locator('[data-outcome=w1]').waitFor();
          assert.equal(await draft.locator('[data-outcome=w1]').getAttribute('aria-pressed'), 'true');
          assert.equal(await draft.locator('[data-outcome=w1]').isDisabled(), true);
          await press(draft.getByRole('button', { name: 'Cancel new agent' }));
          await draft.waitFor({ state: 'hidden' });

          const outcome = await context.newPage();
          outcome.setDefaultTimeout(9000);
          outcome.on('pageerror', error => errors.push(error.message));
          await outcome.goto(origin + '/?team=w1');
          const scope = outcome.getByRole('radiogroup', { name: 'Agents shown' });
          await scope.waitFor();
          await scope.getByRole('radio', { name: /^This team · / }).waitFor();
          await press(scope.getByRole('radio', { name: /^All agents · / }));
          await outcome.locator('.team-outside-card[data-outside-actor=z-extra]').waitFor();
          committed.push(...(await Promise.all(replies)).filter(Boolean));
          assert.deepEqual(committed.map(args => [args.actor_id, args.present]),
            [['relay', true], ['relay', false], ['z-extra', true], ['z-extra', false], ['z-extra', true], ['z-extra', false]]);
          assert.ok(commands.every(command => command.kind === 'participation.set' && command.target.topic_id === 't1'));
          assert.deepEqual(restrictedReads, []);
          assert.deepEqual(errors, []);
          report.count = count;
          report.pillStyle = pillStyle;
          report.passed = true;

          function cardIds() {
            return gallery.locator('[data-team-actor]').evaluateAll(cards => cards.map(card => card.dataset.teamActor));
          }
        } catch (error) {
          report.error = error.stack;
          await page.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  child.stdin.end();
  const fixtureExit = await fixture.exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ reports, fixtureExit, errors: fixture.errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, fixture.errors());
}
assert.ok(reports.length);
assert.deepEqual(reports.filter(report => !report.passed).map(report => [report.width, report.colorScheme, report.error]), []);
