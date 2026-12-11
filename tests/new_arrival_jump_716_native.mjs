import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only, mode = 'directions'] = process.argv.slice(2);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  if (output) await mkdir(output, { recursive: true });
  const evidence = [];
  for (const width of [390, 1280]) for (const look of ['paper', 'bookends']) {
    const variant = [width, look].join('-');
    if (only && variant !== only || mode === 'window' && width === 390) continue;
    const topic = ['new-arrivals', mode, variant].join('-'), phone = width === 390;
    const context = await browser.newContext({
      viewport: { width, height: 900 }, hasTouch: phone, reducedMotion: 'reduce',
      colorScheme: look === 'paper' ? 'light' : 'dark',
    });
    await context.addInitScript(({ look, watch, unownedReading }) => {
      localStorage.setItem('theseus-look', look);
      // Exercise presses independently of sighting a card en route to it.
      if (unownedReading) document.hasFocus = () => false;
      if (!watch) return;
      const Native = window.MutationObserver;
      window.arrivalSettles = [];
      window.MutationObserver = class extends Native {
        constructor(callback) {
          super(callback.name === 'settle' ? (records, observer) => {
            const at = performance.now();
            callback(records, observer);
            window.arrivalSettles.push({ at, ms: performance.now() - at });
          } : callback);
        }
      };
    }, { look, watch: mode === 'quiet', unownedReading: ['directions', 'same-direction', 'agents'].includes(mode) });
    const page = await context.newPage(), faults = [], reads = [], levelWrites = [];
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/view')) reads.push(request.postDataJSON()?.name);
      if (request.method() === 'POST' && request.url().endsWith('/api/command') &&
          request.postDataJSON()?.kind === 'stack.level') levelWrites.push(request.postDataJSON());
    });
    const workspace = topic + '-team';
    if (mode === 'agents') {
      const team = await control({ method: 'team_outcome', operation_id: workspace, workspace_id: workspace,
        title: 'Workshop team', team: [agent] });
      assert.equal(team.status, 'committed', JSON.stringify(team));
    }
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop arrivals',
      ...(mode === 'agents' && { workspace_id: workspace }) }] });
    let serial = 0;
    const post = async (body, { parent, sender = 'person', read = false } = {}) => {
      const receipt = await control({
        method: 'agent_message', topic_id: topic, operation_id: topic + '-' + ++serial,
        whole_topic: true, sender, body, read, join: sender !== 'person',
        post_args: {
          ...(parent && { reply_to: parent, reply_without_quote: 'Continue the workshop plan.' }),
          ...(sender !== 'person' && { intent: 'tell', addressees: [actor], divergence_reason: 'Separate workshop note.' }),
        },
      });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const tall = label => Array.from({ length: 32 }, (_, index) =>
      label + ' ' + (index + 1) + '. Check the room layout, confirm the supplies and note who can help.').join('\n\n');
    const seeds = [];
    if (mode === 'read') {
      const existing = await control({ method: 'agent_view', actor, name: 'topic_messages',
        args: { topic_id: topic, direction: 'before', limit: 1 } });
      const first = existing.items[0]?.id;
      if (first) {
        const place = await control({ method: 'stack_act', sender: actor, kind: 'stack.place',
          message_id: first, operation_id: topic + '-fixture-place', args: { key: 1000000 } });
        assert.equal(place.status, 'committed', JSON.stringify(place));
      }
      seeds.push(await post(tall('A dossier with a long discussion')));
      for (let index = 0; index < 6; index++) await post(tall('Earlier discussion ' + (index + 1)), { parent: seeds[0], sender: agent });
    } else {
      for (let index = 0; index < 7; index++) seeds.push(await post(tall('Existing workshop dossier ' + (index + 1))));
    }
    let releaseReads = () => {};
    if (mode !== 'read') {
      // Collect the offers before the fixture allows this page's normal
      // read receipts to race the deliberately separate dismissals.
      const readGate = new Promise(resolve => { releaseReads = resolve; });
      await page.route('**/api/command', async route => {
        if (route.request().postDataJSON()?.kind === 'topic.read_through') await readGate;
        await route.continue().catch(error => {
          if (!page.isClosed()) throw error;
        });
      });
    }
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const section = id => page.locator('#messages > .reply-stack[data-stack="' + id + '"]');
    const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
    for (const id of seeds) await section(id).waitFor();
    const pill = page.locator('.new-below'), upper = page.locator('.new-above');
    const activate = control => phone ? control.tap() : control.click();
    const geometry = () => page.evaluate(() => {
      const box = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON() ?? null;
      return { y: scrollY, height: innerHeight, column: box('#messages'),
        above: box('.new-above:not([hidden])'), below: box('.new-below:not([hidden])'),
        footer: box('.topic-dossier-count'), composer: box('#inline-composer'),
        label: document.querySelector('.new-below:not([hidden])')?.textContent ?? null,
        rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        room: getComputedStyle(document.getElementById('main')).getPropertyValue('--arrival-room') };
    });
    const landed = async (id, offset = 12) => {
      try {
        await page.waitForFunction(({ id, offset }) => {
          const node = document.querySelector('#messages .message-card[data-id="' + id + '"]');
          const edge = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
          return node?.contains(document.activeElement) && Math.abs(node.getBoundingClientRect().top - edge - offset) <= 2;
        }, { id, offset });
      } catch (error) {
        const found = await card(id).evaluate(node => ({
          top: node.getBoundingClientRect().top, active: document.activeElement?.closest('[data-id]')?.dataset.id,
          padding: getComputedStyle(document.documentElement).scrollPaddingTop,
        }));
        throw new Error(JSON.stringify({ variant, mode, id, found, layout: await geometry() }), { cause: error });
      }
    };
    const settleEnd = () => page.evaluate(() => new Promise((resolve, reject) => {
      const deadline = performance.now() + 2500;
      let quiet = 0, last = 0;
      const atEnd = () => {
        const height = document.scrollingElement.scrollHeight;
        if (height - innerHeight - scrollY > 1 || height !== last) {
          window.scrollTo({ top: height, behavior: 'instant' });
          quiet = 0;
        } else quiet++;
        last = height;
        if (quiet === 4) resolve();
        else if (performance.now() >= deadline) reject(new Error('The feed end did not settle.'));
        else requestAnimationFrame(atEnd);
      };
      atEnd();
    }));
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    if (mode === 'read') {
      const id = await post('Confirmed. We have all the supplies for Friday.', { parent: seeds[0], sender: agent });
      await pill.waitFor();
      await settleEnd();
      await page.getByRole('button', { name: 'Read 1 new message above', exact: true }).waitFor();
      await card(id).waitFor();
      const at = await card(id).boundingBox();
      await page.evaluate(top => { if (top < 65) window.scrollBy({ top: top - 65, behavior: 'instant' }); }, at.y);
      await page.waitForFunction(() => {
        const pill = document.querySelector('.new-below:not([hidden])')?.getBoundingClientRect();
        const composer = document.querySelector('#inline-composer').getBoundingClientRect();
        const gap = parseFloat(getComputedStyle(document.documentElement).fontSize) * .75;
        return pill && Math.abs(composer.top - pill.bottom - gap) <= 1;
      });
      const before = await geometry();
      assert.equal(before.label, '↑ 1 new', JSON.stringify(before));
      assert.ok(before.y > 0 && before.column.bottom <= before.height + 1 &&
        before.footer.height && before.footer.bottom <= before.below.top, JSON.stringify(before));
      if (output) await page.screenshot({ path: join(output, variant + '-reading-end-before.png') });
      await pill.waitFor({ state: 'hidden' });
      const after = await geometry();
      assert.ok(Math.abs(after.y - before.y) <= 1 && Math.abs(after.footer.top - before.footer.top) <= 1,
        JSON.stringify({ before, after }));
      if (output) await page.screenshot({ path: join(output, variant + '-reading-end-after.png') });
      assert.deepEqual(faults, []);
      evidence.push({ mode, variant, before, after });
      console.log(JSON.stringify({ mode, variant, endLabel: before.label, footerDrift: after.footer.top - before.footer.top, scrollDrift: after.y - before.y }));
      releaseReads();
      await context.close();
      continue;
    }
    const order = await page.locator('#messages > .reply-stack').evaluateAll(nodes =>
      nodes.map(node => node.dataset.stack).filter(Boolean));
    const [first, second] = [order.at(2), order.at(5)];
    assert.ok(seeds.includes(first) && seeds.includes(second));
    assert.ok(await section(first).evaluate(node => node.getBoundingClientRect().top > innerHeight));
    const later = await post(tall('Second new message in feed order'), { parent: second, sender: agent });
    await card(later).waitFor();
    await page.getByRole('button', { name: 'Read 1 new message below', exact: true }).waitFor();
    if (mode === 'agents') {
      const agentsTab = page.getByRole('tab', { name: /^Agents/ });
      const feedTab = page.getByRole('tab', { name: 'Feed', exact: true });
      const agentCard = page.locator(`#team-page .team-grid [data-team-actor="${agent}"]`);
      const showAgents = async () => {
        await activate(agentsTab);
        await page.locator('body[data-topic-agents]').waitFor({ state: 'attached' });
        await page.locator('#messages').waitFor({ state: 'hidden' });
        await agentCard.waitFor();
      };
      const dock = async (name, paired = false) => {
        const state = await page.evaluate(() => {
          const main = document.getElementById('main'), css = getComputedStyle(main);
          const contentLeft = main.getBoundingClientRect().left + main.clientLeft + parseFloat(css.paddingLeft);
          const contentRight = contentLeft + main.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
          const box = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON();
          return { contentLeft, contentRight, width: innerWidth, feed: box('#messages'),
            above: box('.new-above:not([hidden])'), below: box('.new-below:not([hidden])'),
            label: document.querySelector('.new-below:not([hidden])')?.textContent };
        });
        if (output) await page.screenshot({ path: join(output, variant + '-agents-' + name + '.png') });
        assert.equal(state.feed.width, 0);
        assert.ok(state.below?.width > 0 && state.below.left >= 0 && state.below.right <= state.width, JSON.stringify(state));
        if (paired) {
          assert.ok(state.above?.width > 0 && state.above.left >= 0, JSON.stringify(state));
          assert.ok(Math.abs(state.above.top - state.below.top) <= 1, JSON.stringify(state));
          assert.ok(Math.abs(state.below.left - state.above.right - 8) <= 1, JSON.stringify(state));
          assert.equal(await upper.textContent(), '↑ 1 new in Feed');
          assert.equal(await upper.getAttribute('aria-label'), 'Read 1 new message above in Feed');
          if (output && phone) {
            const y = Math.floor(state.below.top) - 16;
            await page.screenshot({ path: join(output, variant + '-agents-pair-crop.png'),
              clip: { x: 0, y, width, height: Math.ceil(state.below.bottom) - y + 16 } });
          }
        }
        assert.ok(Math.abs((paired ? state.above.left : state.below.left) + state.below.right -
          state.contentLeft - state.contentRight) <= 2, JSON.stringify(state));
        assert.equal(state.label, '↓ 1 new in Feed');
        return state;
      };
      const showFeedAt = async (button, id) => {
        await activate(button);
        assert.equal(await feedTab.getAttribute('aria-selected'), 'true');
        await landed(id);
      };
      const feedBefore = await geometry();
      assert.equal(feedBefore.label, '↓ 1 new');
      await showAgents();
      const retained = await dock('retained');
      await activate(feedTab);
      assert.equal(await feedTab.getAttribute('aria-selected'), 'true');
      assert.equal(await pill.textContent(), '↓ 1 new');
      const higher = await post('A new dossier above the reader.', { sender: agent });
      await upper.waitFor();

      await showAgents();
      const paired = await dock('paired', true);
      await activate(upper);
      assert.equal(await feedTab.getAttribute('aria-selected'), 'true');
      await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, higher);
      await upper.waitFor({ state: 'hidden' });
      assert.equal(await pill.textContent(), '↓ 1 new');

      await showAgents();
      await showFeedAt(pill, later);
      await pill.waitFor({ state: 'hidden' });

      await showAgents();
      await activate(agentCard.locator('.person-pill button'));
      await page.locator('body[data-agent-day]').waitFor({ state: 'attached' });
      const freshWords = tall('Arrived while viewing the Agents tab');
      const fresh = await post(freshWords, { parent: first, sender: agent });
      await card(fresh).waitFor({ state: 'attached' });
      await pill.waitFor();
      const arriving = await dock('fresh');
      const followup = await post(tall('The second reply in this dossier'), { parent: first, sender: agent });
      await card(followup).waitFor({ state: 'attached' });
      const source = await control({ method: 'agent_view', actor: agent, name: 'source',
        args: { source_ref: { kind: 'message', id: fresh } } });
      assert.ok(source.body.includes(freshWords));
      const revised = await control({ method: 'agent_edit', sender: agent, message_id: fresh,
        operation_id: topic + '-edit-' + ++serial,
        body: source.body.replace(freshWords, tall('The moved reply now contains different workshop notes')) });
      assert.equal(revised.status, 'committed', JSON.stringify(revised));
      await page.waitForFunction(({ firstId, secondId }) => {
        const find = id => document.querySelector(`#messages .message-card[data-id="${id}"]`);
        const firstCard = find(firstId), secondCard = find(secondId);
        return firstCard && secondCard &&
          Boolean(secondCard.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING);
      }, { firstId: fresh, secondId: followup });
      await page.getByRole('button', { name: 'Read 2 new messages in Feed', exact: true }).waitFor();
      await showFeedAt(pill, followup);
      await showAgents();
      await showFeedAt(pill, fresh);
      await pill.waitFor({ state: 'hidden' });

      assert.deepEqual(faults, []);
      evidence.push({ mode, variant, retained, arriving, paired, landed: [higher, later, followup, fresh] });
      releaseReads();
      await context.close();
      continue;
    }
    if (mode === 'same-direction') {
      const root = await post('A separate question about Friday’s workshop opening.', { sender: agent });
      await upper.waitFor();
      await settleEnd();
      await upper.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Read 2 new messages above', exact: true }).waitFor();
      assert.equal(await pill.textContent(), '↑ 2 new');
      if (output) await page.screenshot({ path: join(output, variant + '-both-above.png') });
      await activate(pill);
      await landed(later);
      await page.getByRole('button', { name: 'Read 1 new message above', exact: true }).waitFor();
      assert.equal(await pill.textContent(), '↑ 1 new');
      await upper.waitFor({ state: 'hidden' });
      await activate(pill);
      await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, root);
      await pill.waitFor({ state: 'hidden' });
      await upper.waitFor({ state: 'hidden' });
      assert.deepEqual(faults, []);
      evidence.push({ mode, variant, counts: [2, 1, 0], landed: [later, root] });
      releaseReads();
      await context.close();
      continue;
    }
    const earlier = await post(tall('First new message in feed order'), { parent: first, sender: agent });
    await card(earlier).waitFor();
    try {
      await page.getByRole('button', { name: 'Read 2 new messages below', exact: true }).waitFor();
    } catch (error) {
      throw new Error(JSON.stringify({ variant, mode, earlier, later, box: await geometry(),
        label: await pill.textContent() }), { cause: error });
    }
    assert.equal(await card(earlier).evaluate((node, id) =>
      Boolean(node.compareDocumentPosition(document.querySelector('#messages .message-card[data-id="' + id + '"]')) &
        Node.DOCUMENT_POSITION_FOLLOWING), later), true);
    const newRoot = await post('A separate question about Friday’s workshop opening.', { sender: agent });
    await upper.waitFor();
    const both = await geometry();
    assert.ok(both.above.top > both.height / 2 &&
      Math.abs(both.above.top - both.below.top) <= 1 && Math.abs(both.above.height - both.below.height) <= 1 &&
      Math.abs(both.below.left - both.above.right - 8) <= 1 &&
      Math.abs((both.above.left + both.below.right) / 2 - (both.column.left + both.column.right) / 2) <= 1,
    JSON.stringify(both));
    assert.equal(await upper.textContent(), '↑ 1 new');
    if (mode === 'quiet') assert.match(await pill.textContent(), /^↓ [12] new$/);
    else assert.equal(await pill.textContent(), '↓ 2 new');
    if (output) await page.screenshot({ path: join(output, variant + '-both.png') });
    if (mode === 'quiet') {
      const quiet = await page.evaluate(async () => {
        const start = performance.now();
        await new Promise(resolve => setTimeout(resolve, 3000));
        const runs = window.arrivalSettles.filter(sample => sample.at >= start);
        return { runs, lastSecond: runs.filter(sample => sample.at >= start + 2000).length };
      });
      assert.equal(quiet.lastSecond, 0, JSON.stringify(quiet));
      assert.ok(await upper.isVisible() && await pill.isVisible(), 'both pills remain docked');
      assert.deepEqual(faults, []);
      evidence.push({ mode, variant, quiet });
      console.log(JSON.stringify({ mode, variant, quiet }));
      releaseReads();
      await context.close();
      continue;
    }
    if (mode === 'other-read') {
      await post('The whole workshop topic was read on another device.', { read: true });
      await pill.waitFor({ state: 'hidden' });
      assert.deepEqual(faults, []);
      evidence.push({ mode, variant, cleared: 2 });
      releaseReads();
      await context.close();
      continue;
    }
    const activationReads = reads.length;
    await activate(upper);
    await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, newRoot);
    await upper.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForFunction(({ earlier, later }) => {
      const card = id => document.querySelector('#messages .message-card[data-id="' + id + '"]').getBoundingClientRect();
      const a = card(earlier), b = card(later);
      return scrollY === 0 && a.top >= 0 && a.top < b.top && a.bottom > innerHeight;
    }, { earlier, later });
    assert.equal(await pill.textContent(), '↓ 2 new');
    await activate(pill);
    await landed(earlier);
    assert.equal(await pill.textContent(), '↓ 1 new');
    const assertNoHistory = mark => assert.ok(!reads.slice(mark).some(name =>
      name === 'dossier_cover_revisions' || name === 'topic_messages'), JSON.stringify(reads.slice(mark)));
    assertNoHistory(activationReads);
    let end, windowLanding, recordLanding;
    if (mode === 'directions') {
      const last = order.at(-1);
      const thumb = await control({ method: 'agent_thumb', sender: agent, message_id: last,
        operation_id: topic + '-' + ++serial });
      assert.equal(thumb.status, 'committed', JSON.stringify(thumb));
      const reactions = card(last).locator('.message-reactions');
      await reactions.locator('.reaction-count').waitFor();
      await settleEnd();
      await page.getByRole('button', { name: 'Read 1 new message above', exact: true }).waitFor();
      end = await geometry();
      const reactionBox = await reactions.boundingBox();
      assert.ok(reactionBox.height && reactionBox.y + reactionBox.height <= end.below.top, JSON.stringify({ end, reactionBox }));
      assert.ok(end.footer.height && end.footer.bottom <= end.below.top, JSON.stringify(end));
      assert.ok(Math.abs(end.composer.top - end.below.bottom - end.rem * .75) <= 1, JSON.stringify(end));
      assert.ok(Math.abs(end.below.height + end.rem * .75 - parseFloat(end.room)) <= 1, JSON.stringify(end));
      if (output) await page.screenshot({ path: join(output, variant + '-at-end.png') });
      await activate(pill);
      await landed(later);
    } else if (mode === 'record' || mode === 'folded') {
      const act = async (kind, args) => {
        const result = await control({ method: 'stack_act', sender: actor, kind, message_id: second,
          operation_id: topic + '-' + ++serial, args });
        assert.equal(result.status, 'committed', JSON.stringify(result));
      };
      if (mode === 'record') {
        await act('stack.cover', { nature: 'Tracking', stands: 'The workshop notes stay in this Record.' });
        const sibling = await post('The workshop keeps its field notes together.', { parent: second });
        await card(sibling).waitFor({ state: 'attached' });
      }
      await act('stack.level', { level: 'folded' });
      const recordToggle = section(second).locator('.stack-record-toggle');
      const chevron = section(second).locator(':scope > .stack-toggle');
      await page.waitForFunction(id =>
        document.querySelector('#messages > .reply-stack[data-stack="' + id + '"]')?.dataset.fold === 'folded', second);
      assert.equal(await chevron.getAttribute('aria-expanded'), 'false');
      if (mode === 'record') {
        await recordToggle.waitFor();
        assert.equal(await recordToggle.getAttribute('aria-expanded'), 'false');
      } else {
        assert.equal(await recordToggle.count(), 0);
      }
      const beforeMembers = await section(second).locator('.message-card[data-id]:visible')
        .evaluateAll(cards => cards.map(member => member.dataset.id));
      // Exercise the interval in which the closed Record owns the arrival's
      // entry. Apply the compact projection before the actual native click
      // reaches the app, so subsequent live paints cannot undo the fixture.
      await page.evaluate(id => {
        document.querySelector('.new-below').addEventListener('click', () => {
          const card = document.querySelector('#messages .message-card[data-id="' + id + '"]');
          const wrapper = card.closest('[data-id][data-seq]:not(.message-card)');
          (wrapper?.dataset.id === id ? wrapper : card).hidden = true;
          window.arrivalWasFolded = card.getClientRects().length === 0;
        }, { capture: true, once: true });
      }, later);
      const mark = reads.length;
      const before = await geometry();
      await activate(pill);
      assert.equal(await page.evaluate(() => window.arrivalWasFolded), true);
      try { await landed(later); }
      catch (error) {
        const target = await card(later).evaluate(node => ({ hidden: node.hidden, box: node.getBoundingClientRect().toJSON(),
          focused: node.contains(document.activeElement), active: document.activeElement?.outerHTML?.slice(0, 160),
          section: node.closest('.reply-stack')?.dataset.fold, text: node.textContent?.slice(0, 90) }));
        throw new Error(JSON.stringify({ before, after: await geometry(), target,
          expanded: await chevron.getAttribute('aria-expanded'), reads: reads.slice(mark) }), { cause: error });
      }
      assert.equal(await chevron.getAttribute('aria-expanded'), 'false');
      if (mode === 'record') assert.equal(await recordToggle.getAttribute('aria-expanded'), 'false');
      const afterMembers = await section(second).locator('.message-card[data-id]:visible')
        .evaluateAll(cards => cards.map(member => member.dataset.id));
      assert.ok(afterMembers.includes(later));
      assert.ok(afterMembers.every(id => id === later || beforeMembers.includes(id)),
        JSON.stringify({ variant, mode, root: second, later, beforeMembers, afterMembers }));
      assert.deepEqual(levelWrites, []);
      assertNoHistory(mark);
      recordLanding = { id: later, dossierOpen: false, recordOpen: false };
      if (output) await page.screenshot({ path: join(output, variant + '-record.png') });
    } else {
      assert.equal(mode, 'window');
      const windowOf = id => page.locator('.message-window[data-window-message="' + id + '"]');
      const pop = async id => {
        await card(id).hover();
        await card(id).getByRole('button', { name: 'Pop out message', exact: true }).click();
        await windowOf(id).waitFor();
        return windowOf(id);
      };
      const blocker = await pop(order.at(0));
      const home = await pop(later);
      await home.locator('.message-window-title').press('Enter');
      assert.equal(await home.getAttribute('data-folded'), 'true');
      await blocker.locator('.message-window-title').press('Enter');
      const z = panel => panel.evaluate(element => Number(element.style.zIndex));
      assert.ok(await z(home) < await z(blocker));
      await pill.waitFor();
      const position = await page.evaluate(() => scrollY);
      const mark = reads.length;
      await activate(pill);
      await home.locator('.message-card[data-id="' + later + '"]:focus').waitFor();
      assert.equal(await home.getAttribute('data-folded'), 'false');
      assert.ok(await z(home) > await z(blocker));
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - position) <= 1);
      assertNoHistory(mark);
      windowLanding = { id: later, front: true, position };
      if (output) await page.screenshot({ path: join(output, variant + '-window.png') });
    }
    await pill.waitFor({ state: 'hidden' });
    assert.equal((await geometry()).room, '');
    assert.deepEqual(faults, []);
    const record = { mode, variant, first, second, both, end, arrivals: [earlier, later], recordLanding, windowLanding };
    evidence.push(record);
    console.log(JSON.stringify(record));
    releaseReads();
    await context.close();
  }
  if (output) await writeFile(join(output, 'summary.json'), JSON.stringify(evidence, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
