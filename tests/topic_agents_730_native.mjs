import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, selected = '.', mode] = process.argv.slice(2);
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
          const add = roster.getByRole('button', { name: 'Add Relay', exact: true });
          const feed = page.getByRole('tab', { name: 'Feed', exact: true });
          const undo = page.locator('.topic-participation-undo').getByRole('button', { name: 'Undo', exact: true });
          await page.goto(origin + '/?topic=t1');
          await page.locator('body[data-ready=true]').waitFor();
          if (mode === '--controls-only') {
            await toggle.waitFor();
            assert.equal(await toggle.locator('.topic-header-agent-count').count(), 0, 'the Agents tab has no count');
            await page.getByRole('tab', { name: 'Agents', exact: true }).waitFor();
            for (let visit = 0; visit < 2; visit++) {
              await press(toggle);
              await card('agent-a').waitFor();
              assert.equal(await page.getByRole('button', { name: '‹ Feed', exact: true }).count(), 0);
              const controls = page.locator('.topic-agents-list .topic-agents-controls');
              assert.deepEqual(await controls.evaluate(row => {
                const { borderBlockEndWidth, marginBlockEnd } = getComputedStyle(row);
                return { height: row.getBoundingClientRect().height, borderBlockEndWidth, marginBlockEnd };
              }), { height: 0, borderBlockEndWidth: '0px', marginBlockEnd: '0px' });
              if (visit === 0) await page.screenshot({ path: join(output, name + '-controls.png') });

              const agent = card('agent-a').locator('button[data-team-action=agent]');
              await press(agent);
              const day = page.locator('[data-agent-view=agent-a]');
              await day.waitFor();
              await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
              await agent.and(page.locator(':focus')).waitFor();
              await press(feed);
              await page.locator('#messages').waitFor();
            }
            const source = await fixture.control({ method: 'topic-author-post' });
            await page.waitForLoadState('networkidle');
            await page.goto(origin + '/?topic=t1&land=only&message=' + source.message);
            const message = page.locator(`#messages .message-card[data-id="${source.message}"]`);
            const author = message.locator('.author-name');
            await author.waitFor();
            await press(author);
            const day = page.locator('[data-agent-view=agent-a]');
            await day.waitFor();
            assert.equal(await day.getByRole('button', { name: '‹ Feed', exact: true }).count(), 0);
            await toggle.and(page.locator(':focus')).waitFor();
            await press(feed);
            await message.and(page.locator(':focus')).waitFor();

            await page.waitForLoadState('networkidle');
            await page.goto(origin + '/?conversation=w1&member=agent-a');
            await press(day.getByRole('button', { name: '‹ Team', exact: true }));
            await page.waitForURL(url => url.searchParams.get('team') === 'w1');
            assert.deepEqual(errors, []);
            report.passed = true;
            continue;
          }
          assert.ok((await page.locator('#topic-title').textContent()).length > 300);
          const visitorPill = titlePeople.locator('[data-topic-team=relay]');
          await visitorPill.waitFor();
          await press(visitorPill);
          const litAdd = add.and(page.locator('.team-card-arrival:focus'));
          await litAdd.waitFor();
          assert.equal(await card('relay').count(), 0);
          assert.equal(await page.locator('[data-agent-view]').count(), 0);
          await assertInView(litAdd);
          await page.screenshot({ path: join(output, name + '-visitor-arrival.png') });
          await press(feed);
          await visitorPill.and(page.locator(':focus')).waitFor();
          const badge = visitorPill.locator('..').locator('button.pill-wait-count');
          await press(badge);
          await page.locator('#messages .waiting-landing:focus').filter({ hasText: 'Would you read the visitor’s note?' }).waitFor();

          const namePill = titlePeople.locator('[data-topic-team=agent-a]');
          if (phone) await press(namePill);
          else await namePill.press('Enter');
          const litCard = card('agent-a').and(page.locator('.team-card-arrival:focus'));
          await litCard.waitFor();
          await assertInView(litCard);
          await page.screenshot({ path: join(output, name + '-member-arrival.png') });
          await press(namePill);
          await litCard.waitFor();
          const cardName = card('agent-a').locator('button[data-team-action=agent]');
          const day = page.locator('[data-agent-view=agent-a]');
          await press(cardName);
          await day.waitFor();
          await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
          await cardName.and(page.locator(':focus')).waitFor();
          if (!phone) {
            const newTab = context.waitForEvent('page');
            await cardName.click({ modifiers: ['Meta'] });
            const tab = await newTab;
            try {
              await tab.locator('[data-agent-view=agent-a]').waitFor({ timeout: 9000 });
              assert.equal(new URL(tab.url()).searchParams.get('member'), 'agent-a');
              await cardName.waitFor();
            } finally {
              await tab.close();
            }
            await press(feed);
            await namePill.click({ button: 'right' });
            await day.locator('.team-inline-setup').waitFor();
            await press(feed);
            await press(toggle);
          }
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
          const outsideName = titlePeople.getByRole('button', { name: 'Additional agent', exact: true });
          assert.equal(await outsideName.getAttribute('data-topic-team'), null);
          if (phone) await press(outsideName);
          else await outsideName.press('Enter');
          const litShortCard = added.and(page.locator('.topic-only-agent.team-card-arrival:focus'));
          await litShortCard.waitFor();
          await assertInView(litShortCard);
          assert.equal(await page.locator('[data-agent-view]').count(), 0);
          assert.equal(await litShortCard.locator('button[data-team-action=agent]').count(), 0);
          await page.screenshot({ path: join(output, name + '-topic-only-arrival.png') });
          await press(feed);
          await outsideName.and(page.locator(':focus')).waitFor();
          if (!phone) {
            await outsideName.click({ button: 'right' });
            const picker = page.locator('.color-picker');
            await picker.waitFor();
            await page.keyboard.press('Escape');
            await picker.waitFor({ state: 'hidden' });
          }
          const titleAdd = titlePeople.getByRole('button', { name: 'Add to this topic', exact: true });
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
          await page.locator('#messages .waiting-landing:focus').filter({ hasText: 'Please check this topic-only sample.' }).waitFor();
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

          async function assertInView(target) {
            const box = await target.boundingBox();
            assert.ok(box && box.y < 930 && box.y + box.height > 0, 'the selected target is in view');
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
