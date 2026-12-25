import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only, surface = 'gallery'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const report = [];
try {
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) for (const strength of ['quiet', 'vivid']) {
    const id = `${width}-${theme}-${strength}`;
    if (only && !id.includes(only)) continue;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, hasTouch: width === 390 });
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const press = locator => width === 390 ? locator.tap() : locator.click();
    const sent = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === kind).then(response => response.json());
    try {
      if (strength === 'vivid') await context.addInitScript(() => localStorage.setItem('theseus-agent-colors', 'vivid'));
      const { origin } = await fixture.control({ method: 'ready' });
      const { actor, seat } = await fixture.control({ method: 'inline-setup' });
      await fixture.control({ method: 'inline-setup-apply-prompt', actor, version: 1 });
      const navigateTeam = async workspace => {
        await page.goto(origin + '/?team=' + workspace);
        await page.locator('body[data-ready=true]').waitFor();
      };
      if (surface === 'team') await navigateTeam('w1');
      else {
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.locator('#topic-team-link'));
      }
      const card = page.locator(`[data-team-actor="${actor}"]`);
      const gear = root => root.getByRole('button', { name: /^Setup for / });
      const day = page.locator(`[data-agent-view="${actor}"]`);
      const sideGear = day.getByRole('button', { name: 'Agent setup', exact: true });
      if (surface === 'side') {
        await press(card.getByRole('button', { name: 'smarter-agent-setup', exact: true }));
        await day.locator('.agent-day-waits li').first().waitFor();
        const size = selector => day.locator(selector).first().evaluate(node => getComputedStyle(node).fontSize);
        assert.equal(await size('.agent-day-waits li'), await size('.agent-day-now p'));
        if (id === '1280-light-quiet') await page.screenshot({ path: join(output, 'waiting-on-others.png'), fullPage: true });
        await press(sideGear);
      } else await press(gear(card));
      const setup = surface === 'side' ? day.locator('.team-inline-setup') : card.locator('.team-inline-setup');
      await setup.getByRole('textbox', { name: 'Prompt', exact: false }).waitFor();
      await setup.getByText('Theseus · Codex', { exact: true }).waitFor();
      assert.equal(await page.locator('dialog[open]').count(), 0);
      const layout = await setup.evaluate(node => {
        const chip = node.querySelector('.agent-setup-chip[aria-pressed=true]');
        const headings = [...node.querySelectorAll('.agent-setup-heading')]
          .map(heading => [heading.textContent, getComputedStyle(heading).fontVariantCaps]);
        return {
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          name: node.querySelector('.agent-setup-header h2')?.textContent ?? null,
          color: document.documentElement.dataset.agentColors ?? 'quiet',
          swatch: node.querySelector('.agent-setup-swatch').getBoundingClientRect().height,
          chipHeight: chip.getBoundingClientRect().height,
          chipLabel: chip.innerText,
          chipBackground: getComputedStyle(chip).backgroundColor,
          headings,
        };
      });
      assert.equal(layout.name, surface === 'side' ? null : 'smarter-agent-setup');
      if (surface === 'side') assert.match(await day.locator('.person-pill').first().textContent(), /smarter-agent-setup/);
      assert.equal(layout.overflow, false, id);
      assert.equal(layout.color, strength);
      assert.ok(layout.swatch >= (width === 390 ? 44 : 16), id);
      assert.ok(width === 390 ? layout.chipHeight >= 44 : layout.chipHeight >= 28 && layout.chipHeight < 36, id);
      assert.match(layout.chipLabel, /^✓ /);
      assert.notEqual(layout.chipBackground, 'rgba(0, 0, 0, 0)');
      for (const label of ['Prompt · v1 saved', 'Versions and sources · 1 version', 'Advanced']) {
        assert.equal(new Map(layout.headings).get(label), 'small-caps', label);
      }
      await setup.getByRole('button', { name: 'End seat…', exact: true }).waitFor();
      await page.screenshot({ path: join(output, `${id}-setup.png`), fullPage: true });

      if (strength === 'quiet') {
        const color = setup.getByRole('button', { name: 'blue', exact: true });
        const picked = sent('color.set');
        await press(color);
        assert.equal((await picked).status, 'committed');
        await page.waitForFunction(() => document.querySelector('.agent-setup-swatch[data-color=blue]')?.getAttribute('aria-pressed') === 'true');
        const outcome = setup.getByRole('button', { name: 'Other setup outcome', exact: true });
        const member = sent('workspace.member_set');
        await press(outcome);
        assert.equal((await member).status, 'committed');
        await setup.getByText('Added to Other setup outcome. Saved.', { exact: true }).waitFor();
        const model = setup.getByRole('combobox', { name: 'Model', exact: true });
        assert.equal(await model.locator('option[value="gpt-6.3-astra"]').textContent(), 'GPT-6.3 Astra');
        const [runtime] = await Promise.all([sent('workspace.hosted_seat_runtime_set'), model.selectOption('gpt-6.3-astra')]);
        assert.equal(runtime.status, 'committed', JSON.stringify(runtime));
        await setup.getByText('Saved. Applies from the next fresh turn.', { exact: true }).waitFor();
        if (id === '1280-light-quiet') {
          await page.screenshot({ path: join(output, 'astra-runtime.png'), fullPage: true });
        }
        const effort = setup.getByRole('combobox', { name: 'Reasoning effort', exact: true });
        if (id === '1280-light-quiet' && surface !== 'side') {
          const operations = [];
          const commandRoute = async route => {
            const request = route.request().postDataJSON();
            if (request?.kind !== 'workspace.hosted_seat_runtime_set') return route.continue();
            operations.push(request);
            if (operations.length !== 1) return route.continue();
            const response = await route.fetch();
            assert.equal((await response.json()).status, 'committed');
            return route.abort();
          };
          await page.route('**/api/command', commandRoute);
          await effort.selectOption('high');
          const retry = setup.getByRole('button', { name: 'Retry previous change', exact: true });
          await retry.waitFor();
          await effort.selectOption('xhigh');
          assert.equal(operations.length, 1);
          const [receipt] = await Promise.all([sent('workspace.hosted_seat_runtime_set'), press(retry)]);
          assert.equal(receipt.status, 'committed');
          assert.equal(operations[1].operation_id, operations[0].operation_id);
          assert.deepEqual(operations[1].args, { reasoning_effort: 'high' });
          await setup.getByText('The previous change was confirmed.', { exact: true }).waitFor();
          await page.unroute('**/api/command', commandRoute);
        } else {
          const [receipt] = await Promise.all([sent('workspace.hosted_seat_runtime_set'), effort.selectOption('high')]);
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        }
        const prompt = setup.getByRole('textbox', { name: 'Prompt', exact: false });
        await prompt.fill('Read the exact frozen comparison.');
        const saved = sent('agent_prompt.save');
        await press(setup.getByRole('button', { name: 'Save as v2', exact: true }));
        assert.equal((await saved).status, 'committed');
        await setup.getByText('Prompt · v2 saved', { exact: true }).waitFor();
        await press(setup.getByText('Versions and sources · 2 versions', { exact: true }));
        const history = setup.locator('.team-editor-history li');
        const inUse = version => history.filter({ hasText: new RegExp(`^v${version} · .* · in use`) });
        await inUse(1).waitFor();
        const compare = setup.getByRole('link', { name: 'Compare v1 with the saved prompt', exact: true });
        await press(compare);
        await setup.locator('.team-prompt-compare').getByText('Read the work.', { exact: true }).waitFor();
        await prompt.fill('Keep this unsaved draft through the Team refresh.');
        await compare.focus();
        assert.equal(await compare.evaluate(link => link === document.activeElement), true);
        await fixture.control({ method: 'inline-setup-apply-prompt', actor, version: 2 });
        await inUse(2).waitFor();
        assert.equal(await inUse(1).count(), 0);
        assert.equal(await prompt.inputValue(), 'Keep this unsaved draft through the Team refresh.');
        assert.equal(await compare.evaluate(link => link === document.activeElement), true);
        await prompt.fill('Read the exact frozen comparison.');
        await press(setup.getByText('Advanced', { exact: true }));
        await press(setup.getByRole('button', { name: 'Intake', exact: true }));
        const roles = sent('agent_roles.set');
        await press(setup.getByRole('button', { name: 'Save roles', exact: true }));
        assert.equal((await roles).status, 'committed');
        const record = await fixture.control({ method: 'inline-setup-state', actor, seat });
        assert.equal(record.member, true);
        assert.equal(record.seat.model, 'gpt-6.3-astra');
        assert.equal(record.seat.reasoning_effort, 'high');
        assert.deepEqual(record.roles, ['intake']);
        assert.equal(record.prompt.body, 'Read the exact frozen comparison.');
        if (surface === 'team') {
          await navigateTeam('setup-extra');
          await press(gear(card));
          const home = setup.getByRole('button', { name: 'Release work', exact: true });
          const runtime = setup.getByRole('combobox', { name: 'Model', exact: true });
          assert.equal(await runtime.isEnabled(), true);
          const [removed] = await Promise.all([sent('workspace.member_set'), press(home)]);
          assert.equal(removed.status, 'committed');
          await setup.getByText('Taken off Release work. Saved.', { exact: true }).waitFor();
          assert.equal(await runtime.isEnabled(), false);
          const [restored] = await Promise.all([sent('workspace.member_set'), press(home)]);
          assert.equal(restored.status, 'committed');
          await setup.getByText('Added to Release work. Saved.', { exact: true }).waitFor();
          assert.equal(await runtime.isEnabled(), true);
          await navigateTeam('w1');
          await press(gear(card));
        }
        if (surface !== 'side' || id === '1280-light-quiet') {
          const leaveWithUndo = id === '1280-light-quiet' && surface !== 'team';
          const backToFeed = page.getByRole('tab', { name: 'Feed', exact: true });
          const setupBack = surface === 'side' ? day.getByRole('button', { name: '‹ Agents', exact: true }) : backToFeed;
          await press(setup.getByRole('button', { name: 'Retire…', exact: true }));
          const handoff = setup.getByRole('combobox', { name: 'What happens to its open work' });
          await handoff.selectOption('relay');
          await setup.getByText('0 asks and 0 deliveries go to Relay.', { exact: true }).waitFor();
          if (id === '1280-light-quiet') {
            let original;
            let failTeamRefresh = false;
            const viewRoute = route => {
              const request = route.request().postDataJSON();
              if (failTeamRefresh && (request?.view ?? request?.name) === 'workspace_team') return route.abort();
              return route.continue();
            };
            const commandRoute = async route => {
              const request = route.request().postDataJSON();
              if (request?.kind !== 'agent.retire') return route.continue();
              if (original) { assert.equal(request.operation_id, original.operation_id); return route.continue(); }
              original = request;
              failTeamRefresh = leaveWithUndo;
              const response = await route.fetch();
              assert.equal((await response.json()).status, 'committed');
              return route.abort();
            };
            await page.route('**/api/command', commandRoute);
            if (leaveWithUndo) await page.route('**/api/view', viewRoute);
            await press(setup.getByRole('button', { name: 'Retire', exact: true }));
            const retry = setup.getByRole('button', { name: 'Retry previous change', exact: true });
            await retry.waitFor();
            if (surface === 'team') {
              await press(page.getByRole('button', { name: 'Retired', exact: true }));
              await retry.waitFor();
            }
            if (leaveWithUndo) {
              await setup.getByText('The Team could not be refreshed. Confirm the retirement result here.', { exact: true }).waitFor();
              await press(setupBack);
              assert.equal(await setup.isVisible(), true, 'Back keeps the pending retirement visible');
              await setup.getByText('Retry retirement to confirm the result before leaving.', { exact: true }).waitFor();
              assert.equal(await retry.evaluate(node => node === document.activeElement), true);
              await page.unroute('**/api/view', viewRoute);
            }
            assert.equal((await fixture.control({ method: 'inline-setup-state', actor, seat })).enabled, false);
            const [receipt] = await Promise.all([sent('agent.retire'), press(retry)]);
            assert.equal(receipt.status, 'committed');
            assert.equal(receipt.result.handoff_to, 'relay');
            await page.unroute('**/api/command', commandRoute);
          } else {
            const [receipt] = await Promise.all([sent('agent.retire'), press(setup.getByRole('button', { name: 'Retire', exact: true }))]);
            assert.equal(receipt.status, 'committed');
          }
          let undoButton = setup.getByRole('button', { name: 'Undo', exact: true });
          if (leaveWithUndo) {
            await undoButton.waitFor();
            if (surface === 'side') {
              await press(setupBack);
              await day.waitFor({ state: 'detached' });
              await page.locator('.team-retirement-toast').getByRole('button', { name: 'Undo', exact: true }).waitFor();
            }
            await press(backToFeed);
            await page.locator('#team-page').waitFor({ state: 'hidden' });
            undoButton = page.locator('[data-agent-undo-pin]').getByRole('button', { name: 'Undo', exact: true });
          }
          const undo = sent('agent.retire_undo');
          if (leaveWithUndo) await undoButton.focus();
          await press(undoButton);
          assert.equal((await undo).status, 'committed');
          if (leaveWithUndo) {
            const receipt = page.locator('[data-agent-undo-pin]').getByText('smarter-agent-setup restored.', { exact: true });
            await receipt.waitFor();
            assert.equal(await receipt.evaluate(node => node === document.activeElement), true);
          }
          await setup.waitFor({ state: 'detached' });
          assert.equal((await fixture.control({ method: 'inline-setup-state', actor, seat })).enabled, true);
          if (surface === 'team') await press(page.getByRole('button', { name: /^Everyone/ }));
          if (leaveWithUndo) {
            await press(page.locator('#topic-team-link'));
            if (surface === 'side') await press(card.getByRole('button', { name: 'smarter-agent-setup', exact: true }));
          }
          await press(surface === 'side' ? sideGear : gear(card));
          const endSeat = setup.getByRole('button', { name: 'End seat…', exact: true });
          const cancelEnd = setup.getByRole('button', { name: 'Cancel', exact: true });
          const confirmEnd = setup.getByRole('button', { name: 'Confirm end seat', exact: true });
          await press(endSeat);
          assert.equal(await cancelEnd.evaluate(node => node === document.activeElement), true);
          if (width === 1280) {
            await page.keyboard.press('Tab');
            assert.equal(await confirmEnd.evaluate(node => node === document.activeElement), true);
          }
          await press(cancelEnd);
          assert.equal(await endSeat.evaluate(node => node === document.activeElement), true);
          await press(endSeat);
          const ended = sent('workspace.hosted_seat_end');
          await press(confirmEnd);
          assert.equal((await ended).status, 'committed');
          assert.equal((await fixture.control({ method: 'inline-setup-state', actor, seat })).seat.state, 'ending');
        }
      }
      if (surface === 'side' || strength !== 'quiet') {
        await press(setup.getByRole('button', { name: 'Done', exact: true }));
        await setup.waitFor({ state: 'detached' });
      }
      assert.deepEqual(errors, []);
      report.push({ id, surface, layout });
    } catch (error) {
      await page.screenshot({ path: join(output, `${id}-failure.png`), fullPage: true }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally { await browser.close(); }
await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
