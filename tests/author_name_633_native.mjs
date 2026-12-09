import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
assert.ok(output, 'Supply an evidence directory.');
await mkdir(output, { recursive: true });

const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const results = [];
let browser;

function measure(header) {
  return header.evaluate(element => {
    const names = [...element.querySelectorAll('.author-name')];
    const fragments = names.flatMap(name => {
      const range = document.createRange();
      range.selectNodeContents(name);
      return [...range.getClientRects()].map(box => box.toJSON());
    });
    const nameStyle = getComputedStyle(names[0]);
    const scrollArea = element.closest('.message-window-body') ?? document.scrollingElement;
    return {
      name: names.map(name => name.textContent).join(''),
      nameElements: names.length,
      fragments,
      clipped: names.some(name => name.scrollWidth > name.clientWidth + 1 && name.clientWidth > 0),
      overflow: nameStyle.overflowX,
      textOverflow: nameStyle.textOverflow,
      horizontalRange: scrollArea.scrollWidth - scrollArea.clientWidth,
      header: element.getBoundingClientRect().toJSON(),
      unread: element.querySelector('.unread-mark').getBoundingClientRect().toJSON(),
      time: element.querySelector('time').getBoundingClientRect().toJSON(),
    };
  });
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const examples = [
    { sender: agent, name: 'fixture-notebook-agent' },
    { sender: 'smarter-agent', name: 'Sam', wraps: false },
    { sender: 'fixture-planning-agent', name: 'fixture-notebook-agent-weekly-planning-team', wraps: true },
    { sender: 'fixture-writing-agent', name: 'Agent' + 'W'.repeat(65), wraps: true, clips: true },
  ];
  for (const { sender, name } of examples) {
    await control({ method: 'actor_name', actor_id: sender, name });
  }
  const views = [390, 1280].flatMap(width => ['light', 'dark'].map(colorScheme => ({ width, colorScheme })));
  for (const view of views) {
    view.cases = [];
    for (const [index, { sender, name, wraps, clips }] of examples.entries()) {
      const label = `${view.width}-${view.colorScheme}-${index}`;
      const topic = 'author-name-' + label;
      const post = async (suffix, fields) => {
        const receipt = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-' + suffix, ...fields });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
      const root = await post('root', { sender: actor, whole_topic: true, body: 'Confirm the workshop plans.' });
      const reply = await post('reply', {
        sender, member: true, reply_to: root, addressees: [actor],
        reply_without_quote: 'This reply answers the whole plan.',
        body: 'The workshop is ready for next week.',
      });
      await control({ method: 'mark', operation_id: topic + '-mark', message_ids: [reply], marked: true });
      view.cases.push({ label, topic, reply, name, wraps, clips });
    }
  }
  browser = await webkit.launch();
  for (const { width, colorScheme, cases } of views) {
    const phone = width === 390;
    const context = await browser.newContext({
      viewport: { width, height: 900 }, colorScheme, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
    });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      for (const { label, topic, reply, name, wraps, clips } of cases) {
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(`${origin}/?topic=${topic}&message=${reply}&land=dossier`);
        await page.locator('body[data-ready=true]').waitFor();
        const feedCard = page.locator(`#messages .message-card[data-id="${reply}"]`);
        let card = feedCard;
        if (!phone) {
          const button = page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' });
          await feedCard.focus();
          await button.focus();
          await button.press('Enter');
          const panel = page.locator(`.message-window[data-window-message="${reply}"]`);
          await panel.waitFor();
          assert.equal(Math.round((await panel.boundingBox()).width), 400);
          await panel.locator('.message-window-title').focus();
          await page.mouse.move(0, 0);
          card = panel.locator(`.message-card[data-id="${reply}"]`);
        }
        const header = card.locator(':scope > .message-author');
        await header.locator('.unread-mark').waitFor();
        const measured = await measure(header);
        const { fragments, unread, time } = measured;
        const nameTop = fragments[0].top;
        const nameBottom = Math.max(...fragments.map(box => box.bottom));
        const issues = [];
        if (measured.name !== name) issues.push('the header changed the author name');
        if (clips && !(measured.clipped && measured.overflow === 'clip' && measured.textOverflow === 'ellipsis')) {
          issues.push('a name wider than the header is missing its ellipsis');
        }
        if (!clips && (measured.clipped || fragments.some(box => box.right > measured.header.right + 1))) {
          issues.push('author text leaves its header');
        }
        if (measured.nameElements !== 1) issues.push('the author name is split into elements');
        if (fragments.some(box => Math.abs(box.top - nameTop) > 1)) issues.push('the author name breaks across rows');
        if (Math.min(unread.bottom, time.bottom) <= Math.max(unread.top, time.top)) issues.push('Unread and time separated');
        if (wraps === true && Math.min(unread.top, time.top) < nameBottom - 1) issues.push('metadata did not move below the long name');
        if (wraps === false && Math.abs(time.top - nameTop) > 1) issues.push('the short name and time no longer align');
        if (Math.max(unread.right, time.right) > measured.header.right + 1) issues.push('metadata leaves its header');
        if (measured.horizontalRange > 1) issues.push('the surface scrolls sideways');
        await card.screenshot({ path: join(output, label + '.png') });
        assert.deepEqual(pageErrors, []);
        await page.close();
        results.push({ label, ...measured, issues });
        console.log(label, issues.length ? issues.join('; ') : 'passed');
      }
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
}
assert.equal(results.length, 16);
assert.ok(results.every(result => !result.issues.length), 'See header measurements in result.json.');
