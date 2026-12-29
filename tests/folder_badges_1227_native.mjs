import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const [head, tree] = execFileSync('git', ['show', '-s', '--format=%H %T'], { encoding: 'utf8' }).trim().split(' ');
const report = { engine, head, tree, cases: [], failures: [], pageErrors: [] };
const commit = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const parentName = 'Fieldwork';
const childName = 'Plans and fieldwork references for the summer harbor survey';
let browser;

try {
  const { actor, agent, origin, token, instance_id: instance } = await control({ method: 'ready' });
  const cases = [['black', 1280], ['paper', 1280], ['black', 390], ['paper', 390]];
  for (const receipt of await control({ method: 'navigation_topics', topics: [
    { id: 'badge-start', title: 'Start' }, { id: 'badge-notes', title: 'Unread notes' },
    ...cases.map(([look, width]) => ({ id: `badge-ask-${look}-${width}`, title: 'Filed questions' })),
  ] })) commit(receipt);
  const create = (id, name, args = {}) => control({ method: 'folder', kind: 'folder.create',
    target: { workspace_id: 'w1' }, args: { name, ...args }, operation_id: '1227-folder-' + id,
  }).then(receipt => commit(receipt).folder.id);
  const unread = await create('unread', 'Unread notes', { topic_ids: ['badge-notes'] });
  const empty = await create('empty', 'Empty folder');
  const parent = await create('parent', parentName);
  const child = await create('child', childName, { parent_id: parent,
    topic_ids: cases.map(([look, width]) => `badge-ask-${look}-${width}`) });
  commit(await control({ method: 'agent_message', sender: agent, topic_id: 'badge-notes', join: true, whole_topic: true,
    post_args: { divergence_reason: 'Separate update for the fixture.' },
    body: 'The notes are ready.', operation_id: '1227-unread' }));

  const dim = await control({ method: 'agent_view', actor, name: 'rail_dimming', args: { version: 2 } });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  const { authority } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const { authority_id, authority_epoch } = authority;
  const value = {
    ...dim.value, selected: 1, sets: [{ ...dim.value.sets[0],
      folders: [parent, child, unread, empty].map(id => ['w1', id, true]),
    }, dim.value.sets[1]],
  };
  const dimResponse = await fetch(origin + '/api/command', { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({
      v: 1, instance_id: instance, operation_id: '1227-dim', kind: 'rail.dimming_set', target: {},
      expected: { dim_revision: dim.dim_revision, authority: { authority_id, authority_epoch } }, args: { value },
    }),
  });
  commit(await dimResponse.json());

  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const [look, width] of cases) {
    const phone = width === 390;
    const label = `${look}-${width}`;
    const topic = 'badge-ask-' + label;
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: 'light', reducedMotion: 'reduce' });
    try {
      await context.addInitScript(({ instance, actor, look }) => {
        localStorage.setItem('theseus-look', look);
        sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
      }, { instance, actor, look });
      const page = await context.newPage();
      page.on('pageerror', error => report.pageErrors.push({ label, message: error.message }));
      page.setDefaultTimeout(10000);
      await page.goto(origin + '/?topic=badge-start');
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#rail-open').tap();
      assert.deepEqual(await page.evaluate(() => ({
        // This is the media query the rail uses for its touch layout.
        width: innerWidth, look: document.documentElement.dataset.look, touch: matchMedia('(pointer: coarse)').matches,
      })), { width, look, touch: phone });

      const box = id => page.locator(`#outline .ol-folder[data-folder-id="${id}"]`);
      const row = id => box(id).locator(':scope > .ol-folder-name');
      const press = target => phone ? target.tap() : target.click();
      const mark = (id, selector) => row(id).locator(':scope > .ol-folder-marks ' + selector);
      const waitMark = id => mark(id, '.topic-state.mine');
      const unreadMark = id => mark(id, '.unread-count');
      const observe = async (id, phase, expected) => {
        if (!phone) await page.mouse.move(800, 200);
        const folder = row(id);
        if (expected.fit) await folder.waitFor({ state: 'visible' });
        const seen = await folder.evaluate(button => {
          const name = button.querySelector('.ol-folder-title');
          const rail = button.closest('#rail').getBoundingClientRect();
          const rowBounds = button.getBoundingClientRect();
          const marks = [...button.querySelectorAll('.ol-folder-marks :is(.topic-state.mine,.unread-count)')];
          const badgeGroup = button.querySelector('.ol-folder-marks');
          return {
            dimmed: button.dataset.dimmed === 'true', closed: button.getAttribute('aria-expanded') === 'false',
            waiting: marks.some(mark => mark.classList.contains('mine')),
            unread: marks.some(mark => mark.classList.contains('unread-count')),
            allVisible: getComputedStyle(badgeGroup).opacity === '1' &&
              marks.every(mark => getComputedStyle(mark).visibility === 'visible'),
            fit: marks.every(mark => {
              const rect = mark.getBoundingClientRect();
              return rect.width > 0 && rect.left >= Math.max(rail.left, rowBounds.left) - 1 &&
                rect.right <= Math.min(rail.right, rowBounds.right) + 1;
            }),
            nameTruncates: name.scrollWidth > name.clientWidth,
          };
        });
        report.cases.push({ label, phase, ...seen });
        for (const [key, value] of Object.entries(expected)) {
          if (seen[key] !== value) report.failures.push({ label, phase, key, expected: value, actual: seen[key] });
        }
      };
      const ask = key => control({ method: 'agent_message', sender: agent, topic_id: topic, join: true,
        whole_topic: true, body: 'Where should the survey notes go?', operation_id: label + '-ask-' + key,
        post_args: { addressees: [actor], intent: 'ask', go_ahead: false, divergence_reason: 'Fixture question.',
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor,
            text: 'Where should the survey notes go?', options: [], default: null, reason: 'Fixture free answer.' }] } },
      }).then(commit);
      const answer = (key, id) => control({ method: 'agent_message', sender: 'person', topic_id: topic,
        whole_topic: true, body: 'File them with the survey.', operation_id: label + '-answer-' + key,
        post_args: { reply_to: id },
      }).then(commit);

      await row(parent).and(page.locator('[data-dimmed=true]')).waitFor();
      await unreadMark(unread).waitFor({ state: 'attached' });
      await observe(unread, 'unread only', { dimmed: true, closed: true, unread: true, waiting: false, allVisible: true, fit: true });
      await observe(empty, 'empty', { dimmed: true, closed: true, unread: false, waiting: false });

      const first = await ask('first');
      await waitMark(parent).waitFor({ state: 'attached' });
      await observe(parent, 'closed parent wakes for nested wait', {
        dimmed: false, closed: true, waiting: true, unread: true, allVisible: true, fit: true,
      });
      await row(parent).screenshot({ path: join(output, label + '-parent-waiting.png') });
      await press(row(parent).locator('.ol-folder-title'));
      await waitMark(child).waitFor({ state: 'attached' });
      await observe(child, 'closed nested folder wakes', {
        dimmed: false, closed: true, waiting: true, unread: true, allVisible: true, fit: true,
        ...(phone && { nameTruncates: true }),
      });
      await row(child).screenshot({ path: join(output, label + '-nested-waiting.png') });
      await answer('first', first.message_id);
      await waitMark(child).waitFor({ state: 'detached' });
      await observe(child, 'answer restores saved nested dim', { dimmed: true, closed: true, waiting: false });

      // Press the disclosure glyph for the second fold so a fast repeat tap
      // on the title cannot start a rename.
      await press(row(parent).locator('.glyph').first());
      // The badge is covered while the folder has focus. Observe its rest
      // state after the touch action by moving focus away from the row.
      if (phone) await press(page.locator('#outline-heading'));
      const second = await ask('second');
      await waitMark(parent).waitFor({ state: 'attached' });
      await observe(parent, 'second wait wakes the parent again', {
        dimmed: false, closed: true, waiting: true, unread: true, allVisible: true, fit: true,
      });
      await answer('second', second.message_id);
      await waitMark(parent).waitFor({ state: 'detached' });
      await observe(parent, 'answer restores saved parent dim', { dimmed: true, closed: true, waiting: false });
      const kept = await control({ method: 'agent_view', actor, name: 'rail_dimming', args: { version: 2 } });
      assert.deepEqual(kept.value, value, 'Temporary wake leaves the saved folder choices alone.');
    } catch (error) {
      report.harnessFailure = { label, stack: error.stack };
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.equal(report.fixtureExit.code, 0, errors());
}
assert.deepEqual(report.pageErrors, []);
assert.equal(report.cases.length, 28);
assert.deepEqual(report.failures, []);
