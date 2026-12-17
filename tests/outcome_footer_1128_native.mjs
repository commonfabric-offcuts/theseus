import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

import { fixtureControl } from './fixture_control.mjs';
import { notebookActionEnvelope } from '../web/notebook-writing.mjs';

const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const evidence = process.argv[2];
await mkdir(evidence, { recursive: true });

const fixture = spawn('/usr/bin/python3', ['tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const observations = [];

function colors(control) {
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const pixels = css => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = css.trim();
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  };
  const luminance = rgb => {
    const [r, g, b] = rgb.slice(0, 3).map(byte => {
      const channel = byte / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  };
  const css = getComputedStyle(control);
  const foreground = pixels(css.color);
  const ink = pixels(css.getPropertyValue('--ink'));
  const ownBackground = pixels(css.backgroundColor);
  const background = ownBackground[3] ? ownBackground : pixels(css.getPropertyValue('--paper'));
  const lum = [luminance(foreground), luminance(background)];
  return { contrast: (Math.max(...lum) + 0.05) / (Math.min(...lum) + 0.05),
    usesInk: foreground.every((channel, index) => channel === ink[index]),
    fill: ownBackground, currentFill: pixels(css.getPropertyValue('--row-current')),
    focused: control.matches(':focus-visible'), ring: css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) > 0 };
}

async function checkFooterLook(page, button, setOpen, kind, phone) {
  const results = [];
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const look of ['paper', 'black']) {
      await page.evaluate(value => { document.documentElement.dataset.look = value; }, look);
      const read = () => button.evaluate(colors);
      const verify = (state, sample, { open, ink, keyboard = false }) => {
        const where = `${kind} ${look} ${scheme} ${state}`;
        if (open) {
          assert.deepEqual(sample.fill, sample.currentFill, `${where} uses the current-page fill`);
          assert.ok(sample.fill[3] > 0, `${where} has a distinct fill`);
        } else {
          assert.equal(sample.fill[3], 0, `${where} remains transparent`);
        }
        assert.equal(sample.usesInk, ink, `${where} ink`);
        if (keyboard) assert.equal(sample.focused, true, `${where} focus-visible`);
        assert.equal(sample.ring, keyboard, `${where} outline`);
      };
      await page.mouse.move(1, 1);
      await setOpen(false);
      await page.mouse.move(1, 1);
      verify('closed', await read(), { open: false, ink: false });
      if (!phone) {
        await button.hover();
        verify('closed hover', await read(), { open: false, ink: true });
      }
      await setOpen(true);
      await page.mouse.move(1, 1);
      const open = await read();
      verify('opened by pointer', open, { open: true, ink: true });
      if (!phone) {
        await button.hover();
        verify('open hover', await read(), { open: true, ink: true });
      }
      await button.press('Tab');
      await button.focus();
      const keyboard = await read();
      verify('open keyboard focus', keyboard, { open: true, ink: true, keyboard: true });
      await setOpen(false);
      const closed = await read();
      assert.equal(closed.fill[3], 0, 'a pointer close removes the fill immediately');
      assert.equal(closed.ring, false, 'a pointer close clears the keyboard ring');
      assert.equal(await button.evaluate(el => document.activeElement === el), true, 'the pointer close keeps its tree focus');
      await page.mouse.move(1, 1);
      verify('after pointer close', await read(), { open: false, ink: false });
      results.push({ kind, scheme, look, fill: open.fill, focusRing: keyboard.ring });
    }
  }
  return results;
}

async function checkContrast(page, chat, header, engine, width) {
  const results = [];
  await chat.evaluate(control => control.blur());
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const look of ['bookends', 'paper', 'black']) {
      await page.evaluate(value => {
        if (value === 'bookends') delete document.documentElement.dataset.look;
        else document.documentElement.dataset.look = value;
      }, look);
      await page.mouse.move(1, 1);
      const rest = await chat.evaluate(colors);
      assert.ok(rest.contrast >= 4.5,
        `${engine} ${width} ${look} ${scheme} resting contrast ${rest.contrast.toFixed(3)}`);
      await header.screenshot({ path: `${evidence}/${engine}-${width}-${look}-${scheme}-rest.png` });
      await chat.hover();
      const hover = await chat.evaluate(colors);
      assert.ok(hover.usesInk && hover.contrast >= 4.5,
        `${engine} ${width} ${look} ${scheme} should use full ink on hover`);
      results.push({ look, scheme, rest: rest.contrast, hover: hover.contrast });
    }
  }
  await page.mouse.move(1, 1);
  return results;
}

try {
  const { actor, agent, origin, token } = await control({ method: 'ready' });
  const headers = { Authorization: `Bearer ${token}`, Origin: origin, 'Content-Type': 'application/json' };
  const bootstrap = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  for (const engine of process.env.AIM_BROWSER ? [process.env.AIM_BROWSER] : ['chromium', 'webkit']) {
    const browser = await engines[engine].launch({ headless: true,
      ...(engine === 'chromium' && process.env.AIM_CHROME ? { executablePath: process.env.AIM_CHROME } : {}) });
    try {
      for (const width of [1280, 390]) {
        const phone = width === 390;
        const workspace = `footer-${engine}-${width}`;
        const view = (name, args) => control({ method: 'agent_view', actor, name, args });
        const topics = Array.from({ length: 8 }, (_, index) => ({
          id: `${workspace}-${index}`, title: `Topic ${index}`, workspace_id: workspace,
        }));
        await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace, title: workspace, team: [agent], coordinator: agent }] });
        await control({ method: 'navigation_topics', topics });
        const { conversation } = await view('conversation', { workspace_id: workspace });
        const context = await browser.newContext({ viewport: { width, height: 920 }, hasTouch: phone });
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => { window.footerDocument = Math.random(); });
        await page.goto(`${origin}/?topic=${topics.at(-1).id}`);
        await page.locator('body[data-ready=true]').waitFor();
        const documentId = await page.evaluate(() => window.footerDocument);
        const outcome = page.locator(`.ol-outcome[data-workspace-id="${workspace}"]`);
        const header = outcome.locator('.ol-row');
        const name = header.locator('.ol-name');
        const chat = header.locator('.ol-conversation-control');
        const footer = outcome.locator('.ol-topic-foot > .ol-footer-glyphs');
        const doneGroup = outcome.locator('details:has(> .topic-list[aria-label^="Done topics in "])');
        const archivedGroup = outcome.locator('details:has(> .topic-list[aria-label^="Archived topics in "])');
        const setGroupOpen = async (button, group, open) => {
          if (await group.evaluate(details => details.open) !== open) {
            if (phone) await button.tap();
            else await button.click();
          }
          await button.and(footer.locator(`[aria-expanded="${open}"]`)).waitFor();
        };
        const reveal = async () => {
          if (phone && !await page.locator('#rail').evaluate(rail => rail.classList.contains('open')))
            await page.locator('#rail-open').click();
          const disclosure = outcome.locator('.ol-disclosure');
          if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
          await chat.waitFor();
        };
        const revealAfterNavigation = async () => {
          await page.locator('body[data-ready=true]').waitFor();
          if (phone) await page.locator('#rail-open[aria-expanded="false"]').waitFor();
          await reveal();
        };
        await reveal();
        await outcome.locator('.ol-topic-more:visible').waitFor();
        assert.equal(await outcome.locator('.ol-topic-more').textContent(), '＋ 1 more topic');
        assert.equal(await footer.locator('.ol-footer-control:visible').count(), 0);
        assert.equal(await chat.getAttribute('aria-label'), `${workspace}, its page`);
        assert.equal(await chat.getAttribute('title'), null);
        assert.equal(await outcome.locator(`a[data-topic-id="${conversation.topic_id}"]`).count(), 0);
        const box = await chat.boundingBox();
        assert.ok(box.height >= (phone ? 44 : 26));
        assert.equal((await chat.locator('svg').boundingBox()).width, phone ? 20 : 17);
        const contrast = await checkContrast(page, chat, header, engine, width);

        const question = 'Can you check this?';
        const sent = await control({ method: 'agent_message', operation_id: workspace + '-ask',
          topic_id: conversation.topic_id, body: question, sender: agent, whole_topic: true,
          post_args: { addressees: [actor], intent: 'ask', go_ahead: false,
            ask_wait: { root_id: null, cover_revision: 0, questions: [{
              actor_id: actor, text: question, options: [], default: null, reason: 'An open-ended fixture question.',
            }] } } });
        assert.equal(sent.status, 'committed');
        try {
          await page.waitForFunction(id => document.querySelector(`.ol-outcome[data-workspace-id="${id}"] .ol-conversation-control`)
            ?.getAttribute('aria-label') === `${id}, its page, 1 waiting on you`, workspace);
        } catch (error) {
          const topic = (await view('workspace_topics', { workspace_id: workspace, build: false, limit: 20 })).conversation_topic;
          console.error({ engine, width, label: await chat.getAttribute('aria-label'), unread: topic.unread,
            waitCounts: topic.wait_counts, asks: topic.asks, errors });
          throw error;
        }
        assert.equal(await chat.locator('.ol-conversation-waiting').textContent(), '1');
        assert.equal(await page.evaluate(() => window.footerDocument), documentId);
        await header.screenshot({ path: `${evidence}/${engine}-${width}-waiting.png` });

        const closed = await control({ method: 'topic_state', operation_id: workspace + '-done',
          topic_id: topics[0].id, args: { state: 'done' } });
        assert.equal(closed.status, 'committed');
        const done = footer.locator('[aria-label="Done, 1 topic"]');
        await done.waitFor();
        await name.focus();
        await page.keyboard.press('ArrowDown');
        assert.equal(await chat.evaluate(el => document.activeElement === el), true);
        await done.focus();
        await page.keyboard.press('Enter');
        await outcome.locator(`details a[data-topic-id="${topics[0].id}"]`).waitFor();
        assert.equal(await done.getAttribute('aria-expanded'), 'true');

        const retired = await control({ method: 'topic_state', operation_id: workspace + '-archive',
          topic_id: topics[1].id, args: { archived: true } });
        assert.equal(retired.status, 'committed');
        const archived = footer.locator('[aria-label="Archived, 1 topic"]');
        await archived.waitFor();
        await page.keyboard.press('ArrowRight');
        assert.equal(await archived.evaluate(el => document.activeElement === el), true);
        await page.keyboard.press('Enter');
        await outcome.locator(`details a[data-topic-id="${topics[1].id}"]`).waitFor();
        assert.equal(await archived.getAttribute('aria-expanded'), 'true');
        await page.keyboard.press('ArrowLeft');
        assert.equal(await done.evaluate(el => document.activeElement === el), true);
        await chat.focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(url => url.searchParams.get('topic') === conversation.topic_id);
        await revealAfterNavigation();
        await chat.and(header.locator('[aria-current="page"]')).waitFor();

        await setGroupOpen(done, doneGroup, false);
        await setGroupOpen(archived, archivedGroup, false);
        const spacing = await footer.evaluate(row => ({
          gap: row.parentElement.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom,
          children: [...row.parentElement.children].map(el => ({
            className: el.className, height: el.getBoundingClientRect().height, display: getComputedStyle(el).display,
            text: el.textContent.slice(0, 70),
          })),
        }));
        assert.ok(Math.abs(spacing.gap) < 1, `${engine} ${width} closed group spacing ${JSON.stringify(spacing)}`);

        const posted = await control({ method: 'agent_message', operation_id: workspace + '-star-source',
          topic_id: conversation.topic_id, sender: 'person', whole_topic: true, body: 'Starred Conversation dossier',
          post_args: { divergence_reason: 'A separate synthetic dossier to star in the Conversation' } });
        assert.equal(posted.status, 'committed');
        const dossierId = posted.result.message_id;
        const starred = await control({ method: 'stack_act', kind: 'message.star', operation_id: workspace + '-dossier-star',
          sender: actor, message_id: dossierId, args: { starred: true } });
        assert.equal(starred.status, 'committed');
        const pageId = 'notebook-' + workspace;
        const savedPage = await control({ method: 'agent_page', operation_id: workspace + '-page-source', item_id: pageId,
          topic_id: conversation.topic_id, title: 'Starred Conversation page', body: 'A page in Conversation' });
        assert.equal(savedPage.status, 'committed');
        const state = await view('memory_current', { item_id: pageId });
        const starPage = notebookActionEnvelope(bootstrap, pageId, state, 'memory.star', { starred: true });
        const pageStar = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify(starPage) })).json();
        assert.equal(pageStar.status, 'committed');

        const active = topics.at(-1);
        const activePosted = await control({ method: 'agent_message', operation_id: workspace + '-active-star-source',
          topic_id: active.id, sender: 'person', whole_topic: true, body: 'Starred active-topic dossier',
          post_args: { divergence_reason: 'A separate synthetic dossier to star in the active topic' } });
        assert.equal(activePosted.status, 'committed');
        const activeDossierId = activePosted.result.message_id;
        const activeStar = await control({ method: 'stack_act', kind: 'message.star', operation_id: workspace + '-active-dossier-star',
          sender: actor, message_id: activeDossierId, args: { starred: true } });
        assert.equal(activeStar.status, 'committed');

        const activeTopic = outcome.locator(`a[data-topic-id="${active.id}"]`);
        await activeTopic.click();
        await page.waitForURL(url => url.searchParams.get('topic') === topics.at(-1).id);
        await revealAfterNavigation();
        const dossier = outcome.locator(`.ol-dossier[data-dossier-id="${dossierId}"]`);
        const starredPage = outcome.locator(`.ol-page[data-page-id="${pageId}"]`);
        await dossier.waitFor();
        await starredPage.waitFor();
        const activeDossier = outcome.locator(`.ol-dossier[data-dossier-id="${activeDossierId}"]`);
        await activeDossier.waitFor();
        for (const star of [dossier, starredPage, activeDossier]) assert.match(await star.textContent(), /^★ /);
        await setGroupOpen(done, doneGroup, true);
        await setGroupOpen(archived, archivedGroup, true);
        const doneTopic = doneGroup.locator(`a[data-topic-id="${topics[0].id}"]`);
        const archivedTopic = archivedGroup.locator(`a[data-topic-id="${topics[1].id}"]`);
        await doneTopic.waitFor();
        await archivedTopic.waitFor();
        const ordered = [header, dossier, starredPage, activeTopic, activeDossier, footer, doneTopic, archivedTopic];
        const tops = await Promise.all(ordered.map(row => row.evaluate(el => el.getBoundingClientRect().top)));
        assert.ok(tops.every((top, index) => !index || top > tops[index - 1]),
          `outcome, Conversation stars, active topic and star, footer and open rows in order: ${tops}`);

        await name.focus();
        const waiting = header.locator('.ol-waiting:visible');
        const conversationRows = await waiting.count() ? [chat, waiting, dossier, starredPage] : [chat, dossier, starredPage];
        for (const row of conversationRows) {
          await page.keyboard.press('ArrowDown');
          const focus = await row.evaluate(el => ({
            matches: document.activeElement === el,
            expected: el.textContent,
            actual: document.activeElement?.outerHTML.slice(0, 380),
          }));
          assert.equal(focus.matches, true, `${engine} ${width}, keyboard rail order: ${JSON.stringify(focus)}`);
        }
        await page.keyboard.press('ArrowLeft');
        assert.equal(await chat.evaluate(el => document.activeElement === el), true, 'Conversation pages keep the balloon as parent');
        await activeTopic.focus();
        await page.keyboard.press('ArrowDown');
        assert.equal(await activeDossier.evaluate(el => document.activeElement === el), true);
        await done.focus();
        await page.keyboard.press('ArrowDown');
        assert.equal(await doneTopic.evaluate(el => document.activeElement === el), true, 'the footer leads to the open groups');
        await page.keyboard.press('ArrowDown');
        assert.equal(await archivedTopic.evaluate(el => document.activeElement === el), true);

        const footerLooks = [];
        for (const [kind, button, group] of [['Done', done, doneGroup], ['Archived', archived, archivedGroup]]) {
          footerLooks.push(...await checkFooterLook(page, button, open => setGroupOpen(button, group, open), kind, phone));
        }
        if (phone) {
          await archived.tap();
          await page.locator('#rail-backdrop').tap({ position: { x: width - 4, y: 300 } });
          await page.locator('#rail-open[aria-expanded=false]').tap();
          assert.equal(await archived.evaluate(el => document.activeElement === el), true, 'the drawer restores the footer position');
          assert.equal((await archived.evaluate(colors)).ring, false, 'a touch reopen adds no keyboard ring');
          await page.keyboard.press('Escape');
          await page.locator('#rail-open[aria-expanded=false]').press('Enter');
          assert.equal(await archived.evaluate(el => document.activeElement === el), true, 'keyboard reopen restores the footer position');
          assert.equal((await archived.evaluate(colors)).ring, true, 'keyboard reopen keeps a visible ring');
        }
        await setGroupOpen(done, doneGroup, true);
        await setGroupOpen(archived, archivedGroup, true);
        await outcome.screenshot({ path: `${evidence}/${engine}-${width}-stars.png` });
        assert.deepEqual(errors, []);
        observations.push({ engine, width, conversation: conversation.topic_id, contrast, gap: spacing.gap, stars: 3, footerLooks, result: 'passed' });
        await context.close();
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  await exit;
  await writeFile(`${evidence}/outcome-footer.json`, JSON.stringify(observations, null, 2));
}
