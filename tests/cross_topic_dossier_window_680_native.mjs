import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, selected = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const results = [];

try {
  for (const theme of ['light', 'dark'].filter(each => !selected || each === selected)) {
    const result = { theme, errors: [], reads: [], commands: [] };
    results.push(result);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      const { topics, roots, parked } = await fixture.control({ method: 'cross-window-openings' });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      let step = 'open';
      page.on('pageerror', error => result.errors.push(error.message));
      page.on('request', request => {
        if (request.url().endsWith('/api/view') && request.method() === 'POST') {
          const { name, args } = request.postDataJSON();
          if (topics.includes(args.scope?.id) && name === 'changes' || args.window_snapshot ||
              topics.includes(args.topic_id) && name === 'message_acts' && args.versions) {
            result.reads.push({ step, name, args, priority: request.headers()['x-aim-read-class'] });
          }
        }
        if (request.url().endsWith('/api/command') && request.method() === 'POST') {
          const { kind, target, args } = request.postDataJSON();
          if (kind === 'topic.read_through' || kind === 'message.thumb') result.commands.push({ kind, target, args });
        }
      });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await page.getByRole('tab', { name: 'Agents', exact: true }).click();
      await page.locator('[data-team-actor=agent-a]').getByRole('button', { name: 'Builder', exact: true }).click();
      const day = page.locator('[data-agent-view=agent-a]');
      const windowFor = id => page.locator(`[data-cross-topic-window][data-window-dossier="${id}"]`);
      const opener = id => day.locator(`[data-dossier="${id}"]`).getByRole('link', { name: 'Open in topic ›', exact: true });
      const windows = page.locator('[data-cross-topic-window]');
      // Hold the older snapshot after Core has taken it. A second window from
      // that topic finishes first and includes the intervening reply in its watermark.
      step = 'opening-overlap';
      const ready = Promise.withResolvers();
      const release = Promise.withResolvers();
      const olderOpening = request => {
        if (request.method() !== 'POST' || !request.url().endsWith('/api/view')) return false;
        const { name, args } = request.postDataJSON();
        return name === 'topic_messages' && args.window_snapshot === true && args.dossier_id === roots[0];
      };
      const hold = async route => {
        if (!olderOpening(route.request())) return route.fallback();
        try {
          const response = await route.fetch();
          ready.resolve(await response.json());
          await release.promise;
          await route.fulfill({ response });
        } catch (error) {
          ready.reject(error);
          throw error;
        }
      };
      await page.route('**/api/view', hold);
      try {
        const [older] = await Promise.all([
          ready.promise, page.waitForRequest(olderOpening), opener(roots[0]).click({ modifiers: ['Alt'] }),
        ]);
        const body = 'Reply between overlapping opening snapshots';
        const reply = await fixture.control({ method: 'cross-window-post', topic: topics[0], root: roots[0], body });
        assert.ok(older.items.every(item => item.id !== reply));
        await opener(roots[1]).click({ modifiers: ['Alt'] });
        await windowFor(roots[1]).getByText('Window opening 2', { exact: true }).waitFor();
        assert.equal(await windows.getByText(body, { exact: true }).count(), 0);
        release.resolve();
        await windowFor(roots[0]).getByText(body, { exact: true }).waitFor();
        assert.equal(await windows.getByText(body, { exact: true }).count(), 1);
        const catchUp = result.reads.filter(read => read.step === 'opening-overlap' &&
          read.name === 'topic_messages' && read.args.direction === 'after' && read.args.topic_id === topics[0]);
        assert.deepEqual(catchUp.map(read => read.args.cursor), [older.newest_seq]);
      } finally {
        release.resolve();
        await page.unroute('**/api/view', hold);
      }

      step = 'open';
      await opener(roots[2]).click({ modifiers: ['Alt'] });
      await windowFor(roots[2]).getByText(/From Window source/).waitFor();
      assert.equal(await windows.count(), 3);
      assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');
      const coverCard = windowFor(roots[0]).locator('.message-card > .dossier-cover');
      await coverCard.getByText('Follow the open window', { exact: true }).waitFor();
      await windowFor(roots[1]).locator(`[data-id="${roots[1]}"]`).getByText('Window opening 2', { exact: true }).waitFor();
      const opened = result.reads.filter(read => read.name === 'topic_messages' && read.args.dossier_id);
      assert.deepEqual(opened.map(read => read.args.dossier_id), roots);
      assert.ok(opened.every(read => read.priority === 'background'));
      assert.deepEqual(result.reads.filter(read => read.name === 'changes' && !read.args.cursor).map(read => read.args.scope.id), topics);
      await page.getByRole('tab', { name: 'Feed', exact: true }).click();

      for (let i = 0; i < 10; i++) {
        step = `post-${i + 1}`;
        const role = i % 3, root = roots[role], topic = topics[role === 2 ? 1 : 0];
        const body = `Live reply ${i + 1} to window ${role + 1}`;
        const responses = topics.map(id => page.waitForResponse(response => {
          if (!response.url().endsWith('/api/view') || !response.ok()) return false;
          const data = response.request().postDataJSON();
          return data.name === 'changes' && data.args.scope?.id === id && data.args.cursor;
        }));
        await fixture.control({ method: 'cross-window-post', topic, root, body });
        await Promise.all(responses);
        await windowFor(root).getByText(body, { exact: true }).waitFor();
        assert.equal(await windows.getByText(body, { exact: true }).count(), 1);
        assert.deepEqual(result.reads.filter(read => read.step === step && read.name === 'changes')
          .map(read => read.args.scope.id).sort(), topics);
      }
      step = 'join';
      await fixture.control({ method: 'cross-window-join', message: parked, root: roots[0] });
      await windowFor(roots[0]).getByText('An older message joined into the open cover', { exact: true }).waitFor();
      await windowFor(roots[0]).getByText('An older reply travels with the joined message', { exact: true }).waitFor();
      assert.equal(await windows.getByText('An older message joined into the open cover', { exact: true }).count(), 1);
      assert.equal(result.reads.filter(read => read.args.dossier_id && !read.args.dossier_branch).length, 3);
      assert.ok(result.reads.some(read => read.name === 'message_acts' && read.args.versions));
      await page.screenshot({ path: join(output, `${theme}-three-windows.png`) });

      step = 'reaction';
      const body = 'An agent reply to read and like';
      const seen = page.waitForRequest(request => {
        if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return false;
        const command = request.postDataJSON();
        return command.kind === 'topic.read_through' && command.target.topic_id === topics[1];
      });
      const reply = await fixture.control({ method: 'cross-window-post', topic: topics[1], root: roots[2], body, actor: 'agent-a' });
      const card = windowFor(roots[2]).locator(`[data-id="${reply}"]`);
      await card.getByText(body, { exact: true }).scrollIntoViewIfNeeded();
      assert.ok(Object.hasOwn((await seen).postDataJSON().args.seen_revisions, reply));
      const thumb = card.locator('button[data-react=thumb]');
      await thumb.click();
      await page.waitForFunction(id => document.querySelector(`[data-cross-topic-window] [data-id="${id}"] [data-react=thumb]`)?.getAttribute('aria-pressed') === 'true', reply);
      assert.ok(result.commands.some(command => command.kind === 'message.thumb' && command.target.message_id === reply));
      assert.ok(result.commands.some(command => command.kind === 'topic.read_through' && command.target.topic_id === topics[1] &&
        Object.hasOwn(command.args.seen_revisions ?? {}, reply)));

      step = 'close';
      await windowFor(roots[2]).getByRole('button', { name: 'Close (Esc)', exact: true }).click();
      await windowFor(roots[2]).waitFor({ state: 'detached' });
      const remaining = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/view') || !response.ok()) return false;
        const data = response.request().postDataJSON();
        return data.name === 'changes' && data.args.scope?.id === topics[0] && data.args.cursor;
      });
      await fixture.control({ method: 'cross-window-post', topic: topics[1], root: roots[2], body: 'After this window closed' });
      await remaining;
      assert.equal(result.reads.filter(read => read.step === 'close' && read.args.scope?.id === topics[1]).length, 0);
      await windowFor(roots[0]).getByRole('link', { name: 'Go to topic ›', exact: true }).click();
      await page.waitForURL(url => url.searchParams.get('topic') === topics[0]);
      assert.deepEqual(result.errors, []);
      result.passed = true;
    } catch (error) {
      result.failure = error.stack;
      const page = context.pages()[0];
      await page?.screenshot({ path: join(output, `${theme}-failure.png`) }).catch(() => {});
    } finally {
      await context.close();
      child.stdin.end();
      result.fixtureExit = await fixture.exit;
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2));
}
assert.ok(results.length);
assert.deepEqual(results.filter(result => !result.passed).map(result => [result.theme, result.failure]), []);
