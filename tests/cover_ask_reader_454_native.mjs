// Real HTTP/Core with a chronological Conversation window that starts below
// the dossier root. Delay the optional root supplement until the explicit act.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
assert.ok(out);
const engine = process.env.AIM_BROWSER ?? 'chromium';
const type = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const observed = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const { topic_id: topic } = await control({ method: 'coordinator', coordinator: agent, operation_id: 'cover-ask-reader-team' });
  const commit = async request => {
    const response = await control(request);
    assert.equal(response.status, 'committed', JSON.stringify(response));
    return response.result;
  };
  const post = (key, body, extra = {}) => commit({
    method: 'agent_message', operation_id: 'cover-ask-reader-' + key, topic_id: topic, source: 'topic',
    sender: agent, addressees: [actor], intent: 'tell', body, ...extra,
  });
  const passage = '🌱 The west platform will reopen.';
  const { message_id: root } = await post('root', 'Check the platform.', {
    sender: 'person', addressees: [agent], divergence_reason: 'A separate fixture subject.',
  });
  const follow = async (n, parent) => (await post('reply-' + n, `Platform update ${n}.`, {
    reply_to: parent, reply_without_quote: 'Answer the whole fixture message.',
  })).message_id;
  let leaf = await follow(1, root);
  await commit({
    method: 'stack_act', kind: 'stack.birth', operation_id: 'cover-ask-reader-birth',
    sender: agent, message_id: root, args: { reply_id: leaf, nature: 'Build', done_when: 'The platform opens.' },
  });
  const { cover_revision: revision } = await commit({
    method: 'stack_act', kind: 'stack.cover', operation_id: 'cover-ask-reader-cover',
    sender: agent, message_id: root, args: { stands: passage },
  });
  for (let n = 2; n <= 34; n++) leaf = await follow(n, leaf);

  const rootRef = { kind: 'message', id: root };
  const sentQuote = { source: { kind: 'cover', id: root, revision, part: 'stands' },
    start: 0, end: Array.from(passage).length, excerpt: passage, section: 'Where it stands' };
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const { instance_id: instance } = await view('topic', { topic_id: topic });
  const rootSource = ({ name, args }) => name === 'source' && (args.source_ref ?? args).id === root;
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const action of ['private', 'send', 'feed', 'composer']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 940 }, hasTouch: true, reducedMotion: 'reduce' });
    const requests = [], page = await context.newPage();
    let refuseRoot = false, refused = false;
    page.setDefaultTimeout(10_000);
    await page.route('**/api/view', async route => {
      const query = route.request().postDataJSON();
      const { name, args } = query;
      requests.push({ name, args });
      if (refuseRoot && rootSource(query)) {
        refuseRoot = false; refused = true;
        return route.fulfill({ status: 403, json: { instance_id: instance,
          error: { code: 'FORBIDDEN', message: 'The fixture refused the root source.', retryable: false } } });
      }
      if (name === 'topic_messages' && args.message_ids?.includes(root)) return route.abort('failed');
      if (action === 'private' && rootSource(query)) {
        // The checked source can reveal privacy that the reply's summary
        // cannot. Exercise that guard with a scoped source response.
        const response = await route.fetch();
        const source = await response.json();
        assert.equal(source.whisper, false);
        return route.fulfill({ response, json: { ...source, whisper: true } });
      }
      return route.continue();
    });
    const wording = {
      private: 'Keep this private-root draft.',
      send: 'Can we confirm one more reopening check?',
      composer: 'Can I attach the inspection photo?',
      feed: 'Can the feed reopen the first message?',
    }[action];
    try {
      const fromFeed = action === 'feed';
      await page.goto(origin + '/?' + new URLSearchParams(fromFeed ? { topic } : { topic, message: leaf }));
      await page.locator('body[data-ready=true]').waitFor();
      const reader = page.locator('#reader');
      const cover = fromFeed
        ? page.locator(`#messages .reply-stack[data-dossier="${root}"] > .dossier-cover`)
        : reader.locator('#reader-cover');
      if (!fromFeed) {
        await reader.waitFor();
        await cover.locator('#reader-cover-line').click();
      }
      const field = cover.locator('.cover-ask-field:enabled');
      await field.waitFor();
      assert.equal(await field.getAttribute('aria-label'), `Ask ${agent} about this…`);
      const rootCard = page.locator(`#messages .message-card[data-id="${root}"]`);
      assert.equal(await rootCard.count(), 0, 'the dossier root is outside the loaded page');
      assert.equal(requests.some(rootSource), false,
        'opening the cover asks for no canonical root source');
      await field.fill(wording);
      const ask = cover.getByRole('button', { name: 'Ask', exact: true });
      const open = cover.getByRole('button', { name: 'Open in composer ↗', exact: true });
      if (action === 'private') {
        for (const control of [ask, open]) {
          await control.tap();
          await cover.getByRole('status').filter({ hasText: 'This cover belongs to a whisper' }).waitFor();
          assert.equal(await reader.isVisible(), true);
          assert.equal(await field.inputValue(), wording);
          assert.equal(await rootCard.count(), 0);
        }
      } else if (action === 'send' || fromFeed) {
        if (!fromFeed) {
          refuseRoot = true;
          await ask.tap();
          await cover.getByRole('status').filter({ hasText: /not available|unavailable|refused/ }).waitFor();
          assert.equal(refused, true);
          assert.equal(await reader.isVisible(), true);
          assert.equal(await field.inputValue(), wording, 'the exact Ask stays with the open Reader after refusal');
          assert.equal(await rootCard.count(), 0);
        }
        await ask.tap();
        await reader.waitFor({ state: 'hidden' });
        let sent;
        for (let n = 0; n < 60 && !sent; n++) {
          const record = await view('topic_messages', { topic_id: topic, direction: 'before', limit: 20 });
          sent = record.items.find(item => item.body === `> ${passage}\n\n${wording}`);
          if (!sent) await pause(100);
        }
        assert.ok(sent, 'a canonical reply reached the record');
        assert.equal(sent.reply_to, root);
        const source = await view('source', { source_ref: { kind: 'message', id: sent.id } });
        assert.equal(source.intent, 'ask');
        assert.deepEqual(source.quotes, [sentQuote]);
        assert.deepEqual(source.addressees, [agent]);
      } else {
        await open.tap();
        await reader.waitFor({ state: 'hidden' });
        const composer = page.locator(`#reply-${root}-writing-body`);
        await composer.waitFor();
        assert.equal(await composer.inputValue(), `> ${passage}\n\n${wording}`);
        const state = await view('editor_state', { source_ref: rootRef, topic_id: topic });
        assert.deepEqual(state.draft.quotes, [sentQuote]);
        assert.deepEqual(state.draft.addressees, [agent]);
        assert.equal(state.draft.source_ref.id, root);
        await page.locator(`#reply-${root}-plus-button`).tap();
        await page.getByRole('button', { name: 'Add file', exact: true }).and(page.locator(`#reply-${root}-choose-image`)).waitFor();
      }
      assert.ok(requests.some(rootSource));
      observed.push({ action, root, openedReply: leaf, passed: true });
    } catch (error) {
      observed.push({ action, error: error.stack });
      await page.screenshot({ path: `${out}/${action}-failure.png` }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(`${out}/results.json`, JSON.stringify({ engine, observed, fixtureExit, fixtureErrors: errors() }, null, 2));
}
