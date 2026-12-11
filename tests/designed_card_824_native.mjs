import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [directory, mode = 'candidate'] = process.argv.slice(2);
assert.ok(directory && ['candidate', 'baseline'].includes(mode));
await mkdir(directory, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const title = 'Netanyahu is officially kaput';
const body = 'Two lines of commentary for the front page.\nKeep the originally written words.\n\n[BBC News](https://www.bbc.com/news)';
const afterLink = 'Here are the words after the link.';
const readerBody = body + '\n\n' + afterLink;
const formattedBody = '> A quoted source\n\n- [x] The checked detail\n\nAn `inline note` stays readable.' +
  '\n\nhttps://www.bbc.com/news\n\n' + afterLink;
const topics = [{ id: 'broadsheet-fixture', title: 'Front page fixture' }, { id: 'plain-fixture', title: 'Plain fixture' },
  { id: 'broadsheet-contrast', title: 'Contrast fixture' },
  { id: 'broadsheet-own-reader', title: 'Designed Reader fixture' },
  { id: 'broadsheet-cold', title: 'Earlier designed opening' },
  { id: 'broadsheet-covered', title: 'Designed opening with cover' },
  { id: 'broadsheet-waiting', title: 'Waiting designed opening' }];
const waitingWords = 'Observatory approval requested.\nCan you confirm the packet for Tuesday?';
const coverBody = body + '\n\n' + 'Notes from the evening workshop. '.repeat(170) + 'The last note from the opening.';
const activityTopics = Object.fromEntries([1280, 390].map(width => [width, {
  incoming: { id: `broadsheet-incoming-${width}`, title: 'Reader activities' },
  own: { id: `broadsheet-own-${width}`, title: 'Sender activities' },
}]));
const activity = Object.values(activityTopics).flatMap(Object.values);
const agentTopics = [...topics, ...activity];
const newWords = 'An edited note keeps its Broadsheet design.';
const replyWords = 'A plain reply to the designed card.';
const design = { family: 'broadsheet', palette: { ground: '#f2eee5', ink: '#271f1b', accent: '#892e2d' },
  face: 'playfair-display', crop: 'whole', loudness: 1, seed: 42 };
const results = [];

function contrast(first, second) {
  const luminance = rgb => rgb.match(/\d+/g).slice(0, 3).reduce((total, value, i) => {
    const c = Number(value) / 255;
    return total + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  const [a, b] = [luminance(first), luminance(second)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: agentTopics.map(topic =>
    topic.id.includes('-own-') ? { ...topic, participants: [agent] } : topic) });
  const roots = {};
  for (const topic of agentTopics) {
    const mine = topic.id.includes('-own-');
    const waiting = topic === topics[6];
    const receipt = await control({ method: 'agent_message', sender: mine ? 'person' : agent, topic_id: topic.id,
      source: 'topic', join: !mine, addressees: [mine ? agent : actor], intent: waiting ? 'ask' : 'tell', operation_id: topic.id,
      ...(waiting && { whole_topic: true, post_args: { addressees: [actor], intent: 'ask', go_ahead: false,
        divergence_reason: 'Isolated waiting design fixture.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor,
          text: 'Can you confirm the packet for Tuesday?', options: ['Yes', 'Later'], default: 'Later', reason: null }] } } }),
      body: waiting ? waitingWords : topic === topics[2] ? formattedBody :
        topic === topics[3] ? readerBody : topic === topics[5] ? coverBody : body,
      divergence_reason: 'Isolated Broadsheet fixture.', attachments: [{ name: 'News screenshot.png', image: 'screen.png' }] });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    roots[topic.id] = receipt.result.message_id;
  }
  const name = (topic, text, operation_id) => control({ method: 'stack_act', sender: agent, kind: 'stack.name',
    message_id: roots[topic.id], operation_id, args: { name: text } });
  const named = await name(topics[0], title, 'name-first-broadsheet');
  assert.equal(named.status, 'committed', JSON.stringify(named));
  const covered = await control({ method: 'stack_act', sender: agent, kind: 'stack.cover',
    message_id: roots[topics[5].id], operation_id: 'broadsheet-cover', args: { nature: 'Tracking', stands: 'Workshop notices.' } });
  assert.equal(covered.status, 'committed', JSON.stringify(covered));
  const neighbor = await control({ method: 'agent_message', sender: agent, topic_id: topics[6].id,
    whole_topic: true, operation_id: 'broadsheet-waiting-neighbor', body: 'The next workshop is on Wednesday.',
    post_args: { divergence_reason: 'A separate plain dossier stays current while For you is open.' } });
  assert.equal(neighbor.status, 'committed', JSON.stringify(neighbor));
  for (let index = 0; index < 12; index++) {
    const later = await control({ method: 'agent_message', sender: agent, join: false, topic_id: topics[4].id,
      body: `Later workshop opening ${index + 1}`, whole_topic: true, read: true,
      operation_id: 'later-broadsheet-' + index, post_args: { divergence_reason: 'Separate workshop fixture.' } });
    assert.equal(later.status, 'committed', JSON.stringify(later));
  }

  for (const [width, driver] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const browser = await driver.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const colorScheme of ['light', 'dark']) {
        const label = width + '-' + colorScheme;
        const row = { label, pageErrors: [], leavingReadCancellations: [], requests: [] };
        results.push(row);
        const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
          colorScheme, reducedMotion: 'reduce', ...(!phone && { permissions: ['clipboard-read', 'clipboard-write'] }) });
        const page = await context.newPage();
        try {
          page.setDefaultTimeout(8500);
          let leaving = false;
          page.on('pageerror', error => {
            const firstLine = error.stack?.split('\n')[0];
            if (phone && leaving && firstLine === `Fetch API cannot load ${origin}/api/view due to access control checks.`) {
              row.leavingReadCancellations.push(firstLine);
            } else row.pageErrors.push(error.stack ?? error.message);
          });
          page.on('request', request => {
            const name = new URL(request.url()).pathname;
            if (name.includes('/fonts/')) row.requests.push(name);
          });
          let injected = 0, record = design;
          const designedIds = new Set([...topics.filter(topic => topic !== topics[1]), ...activity].map(topic => roots[topic.id]));
          // Core 820 owns persistence. Use a real Core topic response and add
          // its agreed optional field to this one fixture message.
          const namedCardReads = [], coldRoot = roots[topics[4].id], coverRoot = roots[topics[5].id];
          let coldInOpening = false, denyCold = false, coverPreview = false, holdCold = null;
          await page.route('**/api/view', async route => {
            const { name, args } = route.request().postDataJSON();
            if (name === 'topic_messages' && args?.message_ids) namedCardReads.push(args.message_ids);
            const exactCold = name === 'topic_messages' && args?.message_ids?.includes(coldRoot);
            if (denyCold && exactCold) {
              return route.fulfill({ status: 403, json: { error: 'Fixture declined the optional detail read.' } });
            }
            if (!['topic_opening', 'topic_dossiers', 'topic_messages'].includes(name)) return route.continue();
            const response = await route.fetch();
            const payload = await response.json();
            for (const item of (name === 'topic_opening' ? payload.feed?.items : payload.items) ?? []) {
              if (name === 'topic_opening' && item.id === coldRoot) coldInOpening = true;
              if (name === 'topic_opening' && item.id === coverRoot && item.preview) coverPreview = true;
              if (designedIds.has(item.id)) {
                injected++;
                item.design = record;
              }
            }
            if (exactCold && holdCold) await holdCold.promise;
            return route.fulfill({ response, json: payload });
          });
          const visit = async topic => {
            leaving = true;
            await page.goto(origin + '/?topic=' + topic.id);
            await page.locator('body[data-ready=true]').waitFor();
            leaving = false;
            const card = page.locator(`#messages .message-card[data-id="${roots[topic.id]}"]`);
            await card.waitFor();
            return card;
          };
          const exact = card => card.locator(':scope > .message-preview').evaluate(async words => {
            const { drawnText } = await import('/message-format.mjs');
            return drawnText(words);
          });
          const plain = await visit(topics[1]);
          assert.equal(await plain.locator('.designed-card').count(), 0);
          assert.equal(await exact(plain), body);
          assert.deepEqual(row.requests, [], 'Plain cards do not load designed fonts');
          row.plain = await plain.evaluate(card => ({
            className: card.className,
            width: card.getBoundingClientRect().width,
            html: card.querySelector(':scope > .message-preview').innerHTML,
          }));

          const card = await visit(topics[0]);
          assert.ok(injected > 0, 'Design record was present on the genuine topic read');
          const frame = card.locator(':scope > .designed-card');
          if (mode === 'baseline') {
            assert.equal(await frame.count(), 0, 'The previous release renders the same record as plain');
            assert.equal(await exact(card), body);
            continue;
          }
          await frame.waitFor();
          await frame.getByRole('heading', { name: title }).waitFor();
          assert.match(await frame.locator('.broadsheet-name').textContent(), /^The Evening \S/);
          assert.ok(await frame.locator('time').getAttribute('datetime'));
          assert.match(await frame.locator('.broadsheet-rule').textContent(), /World.*From .*bbc\.com/i);
          const author = await card.locator(':scope > .message-author .author-name').textContent();
          const sentTime = (await frame.locator('time').textContent()).split(' · ').at(-1);
          assert.equal(await frame.locator('figcaption').textContent(), `As ${author.trim().split(/\s+/u)[0]} saw it · ${sentTime}`);
          assert.doesNotMatch(await frame.locator('figcaption').textContent(), /\.png/i);
          const photo = frame.locator('img.image-thumb');
          await photo.waitFor();
          await photo.evaluate(image => image.decode());
          assert.equal(await frame.getByRole('link', { name: 'BBC News' }).getAttribute('href'), 'https://www.bbc.com/news');
          assert.match(await frame.locator('.broadsheet-prose').textContent(), /Keep the originally written words/);
          assert.equal(await exact(card), body);
          if (!phone && colorScheme === 'light') {
            const railRow = page.locator(`#things button[data-open-dossier="${roots[topics[0].id]}"]`);
            await railRow.waitFor({ state: 'attached' });
            assert.equal(await railRow.locator('.open-dossier-title').textContent(), title);
            assert.equal(await railRow.locator('.designed-card, .designed-card-toggle').count(), 0);
            row.railPlain = true;
          }

          const layout = async () => frame.evaluate(async el => {
            await document.fonts.ready;
            const inspect = selector => {
              const part = el.querySelector(selector), style = getComputedStyle(part);
              const rect = part.getBoundingClientRect();
              return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
                font: style.fontFamily, color: style.color, ground: style.backgroundColor,
                width: rect.width, scrollWidth: part.scrollWidth };
            };
            return { frame: el.getBoundingClientRect().toJSON(), page: document.documentElement.scrollWidth,
              headline: inspect('.broadsheet-headline'), masthead: inspect('.broadsheet-masthead'),
              photo: inspect('.broadsheet-photo'), caption: inspect('figcaption'), rule: inspect('.broadsheet-rule'),
              margin: inspect('.broadsheet-margin'), prose: inspect('.broadsheet-prose'), link: inspect('.broadsheet-link') };
          });
          const observed = await layout();
          row.layout = observed;
          assert.ok(observed.page <= width);
          for (const part of ['headline', 'masthead', 'photo', 'caption', 'rule', 'margin', 'prose', 'link']) {
            const box = observed[part];
            assert.ok(box.right <= observed.frame.right + 1, part + ' fits the frame');
            assert.ok(box.scrollWidth <= Math.ceil(box.width) + 1, part + ' does not scroll horizontally');
          }
          if (phone) assert.ok(observed.margin.top >= observed.photo.bottom, 'photo and margin stack');
          else assert.ok(observed.margin.left > observed.photo.left && observed.margin.top === observed.photo.top);
          assert.match(observed.headline.font, /Playfair Display/);
          assert.match(observed.prose.font, /Caveat/);
          for (const part of ['headline', 'masthead', 'caption', 'rule']) {
            assert.ok(contrast(observed[part].color, observed[part].ground) >= 4.5);
          }
          for (const part of ['prose', 'link']) assert.ok(contrast(observed[part].color, observed.margin.ground) >= 4.5);
          await frame.screenshot({ path: join(directory, label + '-broadsheet.png') });

          const toggle = card.getByRole('button', { name: 'See the plain message' });
          const words = card.locator(':scope > .message-preview');
          assert.equal(await words.getAttribute('hidden'), 'until-found');
          if (!phone) {
            await card.hover({ position: { x: 10, y: 10 } });
            await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'More for this message' }).click();
            await page.getByRole('menuitem', { name: 'Copy text', exact: true }).click();
            await page.waitForFunction(async text => await navigator.clipboard.readText() === text, body);
          }
          const activate = locator => phone ? locator.tap() : locator.click();
          await activate(toggle);
          assert.equal(await words.getAttribute('hidden'), null);
          assert.equal(await exact(card), body);
          await frame.waitFor();
          await activate(card.getByRole('button', { name: 'Hide the plain message' }));
          assert.equal(await words.getAttribute('hidden'), 'until-found');
          if (!phone) {
            await card.hover({ position: { x: 10, y: 10 } });
            await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
            const moved = page.locator(`.message-window .message-card[data-id="${roots[topics[0].id]}"]`);
            await moved.locator(':scope > .designed-card').waitFor();
            const windowWords = moved.locator(':scope > .message-preview');
            assert.equal(await windowWords.getAttribute('hidden'), 'until-found');
            await moved.getByRole('button', { name: 'See the plain message' }).click();
            await windowWords.waitFor();
            assert.equal(await exact(moved), body);
            await moved.getByRole('button', { name: 'Hide the plain message' }).click();
            assert.equal(await windowWords.getAttribute('hidden'), 'until-found');
            row.windowDesign = true;
            await page.locator('.message-window').filter({
              has: page.locator(`.message-card[data-id="${roots[topics[0].id]}"]`),
            })
              .getByRole('button', { name: 'Close (Esc)', exact: true }).click();
            await frame.waitFor();
            assert.equal(await words.getAttribute('hidden'), 'until-found');
          }
          await activate(toggle);
          assert.equal(await words.getAttribute('hidden'), null);

          await card.screenshot({ path: join(directory, label + '-plain.png') });
          if (!phone) {
            const line = words.locator('.md-p').first();
            await line.scrollIntoViewIfNeeded();
            const point = await line.evaluate(node => {
              const range = document.createRange();
              range.selectNodeContents(node);
              const box = range.getClientRects()[0];
              return { x: box.left + 10, y: box.top + box.height / 2 };
            });
            await page.mouse.move(point.x, point.y);
            await page.waitForFunction(() => [...(CSS.highlights.get('lit-passage') ?? [])]
              .some(range => range.toString().includes('Two lines of commentary')));
            await page.keyboard.press('Enter');
            const reply = page.locator('#reader[open] #writing-body');
            await reply.waitFor();
            assert.match(await reply.inputValue(), /^> Two lines of commentary for the front page\./);
          }

          record = { ...design, face: 'dm-serif-display', palette: { ground: '#777777', ink: '#767676', accent: '#777777' } };
          const restyled = await visit(topics[2]);
          await restyled.locator('.broadsheet-headline').waitFor();
          const corrected = await restyled.locator('.designed-card').evaluate(async frame => {
            await document.fonts.ready;
            const headline = getComputedStyle(frame.querySelector('.broadsheet-headline'));
            const ground = getComputedStyle(frame.querySelector('.broadsheet-margin')).backgroundColor;
            const parts = [...frame.querySelectorAll('.broadsheet-prose :is(.md-quote, .md-done, .md-code)')].map(el => {
              const style = getComputedStyle(el);
              return { klass: el.className, ink: style.color,
                ground: style.backgroundColor === 'rgba(0, 0, 0, 0)' ? ground : style.backgroundColor };
            });
            return { face: headline.fontFamily, headline: [headline.color, headline.backgroundColor], parts };
          });
          row.corrected = corrected;
          assert.match(corrected.face, /DM Serif Display/);
          assert.ok(contrast(...corrected.headline) >= 4.5);
          assert.ok(corrected.parts.length >= 3);
          for (const part of corrected.parts) assert.ok(contrast(part.ink, part.ground) >= 4.5, part.klass);
          assert.equal(await exact(restyled), formattedBody);
          const authored = restyled.locator('.broadsheet-prose');
          const lastLine = authored.getByText(afterLink, { exact: true });
          const dimensions = await lastLine.evaluate(async line => {
            const { drawnText, drawnRevision, sourcePosition } = await import('/message-format.mjs');
            const words = line.closest('.broadsheet-prose');
            const last = line.firstChild;
            const quote = words.querySelector('.md-quote').querySelector('.md-p').firstChild;
            const caption = words.closest('.broadsheet').querySelector('figcaption').firstChild;
            return { body: drawnText(words), revision: drawnRevision(words),
              before: sourcePosition(quote, 2), after: sourcePosition(last, 0),
              caption: sourcePosition(caption, 0) };
          });
          assert.deepEqual(dimensions, { body: formattedBody, revision: 1,
            before: formattedBody.indexOf('quoted'), after: formattedBody.indexOf(afterLink), caption: null });
          const hiddenPlain = restyled.locator(':scope > .message-preview');
          assert.equal(await hiddenPlain.getAttribute('hidden'), 'until-found');
          await lastLine.scrollIntoViewIfNeeded();
          const selectionPoints = await lastLine.evaluate(line => {
            const range = document.createRange();
            const node = line.firstChild;
            range.setStart(node, 0);
            range.setEnd(node, 1);
            const first = range.getBoundingClientRect();
            range.setStart(node, node.length - 1);
            range.setEnd(node, node.length);
            const last = range.getBoundingClientRect();
            return [first, last].map(box => ({ x: box.x, y: box.y + box.height / 2, width: box.width }));
          });
          if (phone) {
            await lastLine.evaluate(line => {
              const range = document.createRange();
              range.selectNodeContents(line.firstChild);
              getSelection().removeAllRanges();
              getSelection().addRange(range);
            });
            await page.locator('#dossier-quote-selection').tap();
          } else {
            const [first, last] = selectionPoints;
            await page.mouse.move(first.x + .2, first.y);
            await page.mouse.down();
            await page.mouse.move(last.x + last.width - .2, last.y, { steps: 12 });
            await page.mouse.up();
            assert.equal(await page.evaluate(() => getSelection().toString()), afterLink);
            await page.keyboard.press('Enter');
          }
          const directQuote = page.locator('#reader[open] #writing-body');
          await directQuote.waitFor();
          assert.equal((await directQuote.inputValue()).split('\n')[0], '> ' + afterLink);
          row.directQuote = { ...dimensions, text: afterLink, plainClosed: true };
          for (const family of ['unifrakturmaguntia', 'playfair-display', 'caveat', 'dm-serif-display']) {
            assert.ok(row.requests.some(name => name.includes('/' + family + '/')), family + ' was served locally');
          }
          record = null;
          const restored = await visit(topics[0]);
          assert.equal(await restored.locator('.designed-card').count(), 0);
          assert.equal(await exact(restored), body);

          if (colorScheme === 'light') {
            record = design;
            const { incoming, own } = activityTopics[width];
            const incomingCard = await visit(incoming);
            const top = incomingCard.locator('.broadsheet-masthead');
            const light = locator => phone ? locator.tap({ position: { x: 6, y: 8 } }) :
              locator.hover({ position: { x: 6, y: 8 } });
            const tools = page.getByRole('toolbar', { name: 'This message' });
            await light(top);
            await activate(phone ? incomingCard.locator('.message-reactions button[data-react=thumb]') :
              tools.getByRole('button', { name: 'Thumbs up', exact: true }));
            const reaction = incomingCard.locator('.message-reactions .reaction-count[aria-pressed=true]');
            await reaction.waitFor();
            assert.equal(await reaction.locator('.reaction-number').textContent(), '1');
            await light(top);
            await activate(tools.getByRole('button', { name: 'Reply', exact: true }));
            const reply = page.locator(`#reply-${roots[incoming.id]}-writing-body`);
            await reply.fill(replyWords);
            await reply.press('Meta+Enter');
            const replyCard = page.locator('#messages .message-card').filter({ has: page.getByText(replyWords, { exact: true }) });
            await replyCard.waitFor();
            assert.equal(await replyCard.locator('.designed-card').count(), 0);
            // A fold saved on another device lands through the real Core act.
            const fold = async folded => {
              const result = await control({ method: 'stack_act', sender: actor, kind: 'message.fold',
                message_id: roots[incoming.id], operation_id: `${incoming.id}-fold-${folded}`, args: { folded } });
              assert.equal(result.status, 'committed', JSON.stringify(result));
              return visit(incoming);
            };
            const folded = await fold(true);
            assert.equal(await folded.locator('.designed-card').isVisible(), false);
            assert.equal(await folded.locator('.designed-card-toggle').isVisible(), false);
            const unfolded = await fold(false);
            await unfolded.locator('.designed-card').waitFor();

            const ownCard = await visit(own);
            const ownFrame = ownCard.locator('.designed-card');
            await ownFrame.waitFor();
            const styling = el => el.evaluate(frame => [frame.dataset.family, frame.dataset.face, frame.dataset.crop,
              ...['--design-ground', '--design-ink', '--design-accent'].map(name => frame.style.getPropertyValue(name))]);
            const before = await styling(ownFrame);
            await ownFrame.locator('.broadsheet-headline').click({ button: 'right' });
            await activate(page.getByRole('menuitem', { name: 'Edit', exact: true }));
            const edit = ownCard.locator('textarea.message-edit-field');
            assert.equal(await edit.inputValue(), body);
            await edit.fill(newWords);
            await activate(ownCard.getByRole('button', { name: 'Save the edit', exact: true }));
            await ownFrame.locator('.broadsheet-prose').getByText(newWords, { exact: true }).waitFor();
            assert.deepEqual(await styling(ownFrame), before);
            assert.equal(await exact(ownCard), newWords);
            await ownCard.locator('.message-edited').filter({ hasText: /revised/ }).waitFor();
            await ownCard.getByRole('button', { name: 'Changes', exact: true }).waitFor();
            const agentRead = await control({ method: 'agent_view', actor: agent, name: 'source',
              args: { source_ref: { kind: 'message', id: roots[own.id] } } });
            assert.equal(agentRead.body, newWords);
            assert.equal(Object.hasOwn(agentRead, 'design'), false);
            row.activity = { reacted: true, plainReply: true, foldedHead: true,
              originalInEdit: true, preservedStyle: before, revised: true, agentSource: agentRead.source_ref };
            await ownCard.screenshot({ path: join(directory, label + '-revised.png') });
          }
          record = design;
          const openingForReader = await visit(topics[3]);
          const heading = openingForReader.locator('.broadsheet-headline');
          await heading.waitFor();
          const beforeWarm = namedCardReads.length;
          await heading.click({ button: 'right' });
          await page.getByRole('menuitem', { name: 'Open in Reader', exact: true }).press('Enter');
          const fullReader = page.locator('#reader[open]:not([data-card-reply])');
          const readerSource = fullReader.locator('#source-body');
          const readerDesign = readerSource.locator(':scope > .designed-card');
          const readerWords = readerSource.locator(':scope > [data-start]').first();
          await readerDesign.waitFor();
          if (colorScheme === 'light') {
            const opening = await readerSource.evaluate(async article => {
              await document.fonts.ready;
              const bounds = article.getBoundingClientRect();
              const masthead = article.querySelector('.broadsheet-masthead').getBoundingClientRect();
              const date = article.querySelector('.broadsheet-masthead time').getBoundingClientRect();
              const rule = article.querySelector('.broadsheet-rule').getBoundingClientRect();
              return { scrollTop: article.scrollTop, mastheadVisible: masthead.top >= bounds.top && masthead.bottom <= bounds.bottom,
                dateVisible: date.top >= bounds.top && date.bottom <= bounds.bottom, ruleVisible: rule.bottom <= bounds.bottom };
            });
            assert.deepEqual(opening, { scrollTop: 0, mastheadVisible: true, dateVisible: true, ruleVisible: true });
            await page.screenshot({ path: join(directory, label + '-reader-opening.png') });
            row.readerOpening = opening;
          }
          assert.ok(namedCardReads.slice(beforeWarm).every(ids => !ids.includes(roots[topics[3].id])),
            'the warm Reader uses the already-loaded design');
          assert.equal(await readerWords.isVisible(), false);
          if (phone) await fullReader.getByRole('button', { name: 'See the plain message' }).tap();
          else await fullReader.getByRole('button', { name: 'See the plain message' }).click();
          await readerWords.waitFor();
          const readText = await readerSource.evaluate(async article => (await import('/message-format.mjs')).drawnText(article));
          assert.equal(readText, readerBody);
          await activate(fullReader.getByRole('button', { name: 'Hide the plain message' }));
          assert.equal(await readerWords.isVisible(), false);
          await readerDesign.screenshot({ path: join(directory, label + '-reader-design.png') });
          if (colorScheme === 'light') {
            await readerSource.focus();
            await readerDesign.locator('.broadsheet-prose').evaluate(prose => {
              const range = document.createRange();
              range.selectNodeContents(prose);
              getSelection().removeAllRanges();
              getSelection().addRange(range);
            });
            const proseSelection = await page.evaluate(() => getSelection().toString());
            assert.match(proseSelection, /^Two lines of commentary[\s\S]*Here are the words after the link\./);
            assert.doesNotMatch(proseSelection, /BBC News/);
            if (!phone) {
              await page.evaluate(() => navigator.clipboard.writeText('Clipboard before copying across the link'));
              await page.keyboard.press('Meta+c');
              assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Clipboard before copying across the link');
            }
            await page.keyboard.press('Enter');
            assert.equal(await fullReader.locator('#writing-body').inputValue(), '');
            await page.evaluate(() => getSelection().removeAllRanges());
            row.proseAcrossRelocatedLinkDeclined = true;
          }
          if (!phone && colorScheme === 'light') {
            const authoredPoint = await readerDesign.locator('.broadsheet-prose').evaluate(words => {
              words.scrollIntoView({ block: 'nearest' });
              const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
              const text = walker.nextNode();
              const range = document.createRange();
              range.setStart(text, 2);
              range.setEnd(text, 7);
              const box = range.getBoundingClientRect();
              return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
            });
            await readerSource.focus();
            await page.mouse.move(authoredPoint.x, authoredPoint.y);
            assert.equal(await page.evaluate(() => CSS.highlights.get('reader-designed-passage')?.size), 1);
            const writing = fullReader.locator('#writing-body');
            await page.keyboard.press('Enter');
            assert.match(await writing.inputValue(), /^> Two lines of commentary/);
            await writing.fill('');
            row.readerHoverQuote = true;
            await readerSource.focus();
            await readerDesign.locator('.broadsheet-name').evaluate(masthead => {
              const range = document.createRange();
              range.selectNodeContents(masthead);
              getSelection().removeAllRanges();
              getSelection().addRange(range);
            });
            await page.evaluate(() => navigator.clipboard.writeText('Clipboard before copying'));
            await page.keyboard.press('Meta+c');
            assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Clipboard before copying');
            await readerDesign.evaluate(frame => {
              const prose = frame.querySelector('.broadsheet-prose'), link = frame.querySelector('a.design-story-link');
              const range = document.createRange();
              range.setStart(prose, 0);
              range.setEndAfter(link);
              getSelection().removeAllRanges();
              getSelection().addRange(range);
            });
            assert.match(await page.evaluate(() => getSelection().toString()), /Here are the words after the link\.[\s\S]*BBC News/);
            await page.keyboard.press('Meta+c');
            assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Clipboard before copying');
            await page.keyboard.press('Enter');
            assert.equal(await writing.inputValue(), '');
            row.mixedDesignSelectionDeclined = true;
            await readerSource.focus();
            await page.keyboard.press('Meta+a');
            const selection = await page.evaluate(() => getSelection().toString());
            assert.match(selection, /^Two lines of commentary/);
            assert.ok(selection.endsWith(afterLink));
            assert.doesNotMatch(selection, /The Evening|See the plain message/i);
            await page.keyboard.press('Meta+c');
            assert.equal(await page.evaluate(() => navigator.clipboard.readText()), readerBody);
            await page.keyboard.press('Enter');
            assert.match(await fullReader.locator('#writing-body').inputValue(), /^> Two lines of commentary/);
            row.readerSelectAll = true;
          }
          await activate(fullReader.getByRole('button', { name: 'Close reader' }));
          await fullReader.waitFor({ state: 'hidden' });
          row.readerDesign = true;
          if (!phone) {
            await visit(topics[5]);
            const root = roots[topics[5].id];
            await page.locator(`[data-cover-window-source="${root}"]`).getByRole('button', { name: 'Pop out cover' }).press('Enter');
            const coverWindow = page.locator(`.message-window[data-window-cover="${root}"]`);
            const opening = coverWindow.locator(`.message-card[data-id="${root}"]`);
            await opening.locator('.designed-card').waitFor();
            assert.equal(coverPreview, true);
            await opening.locator('.designed-card .broadsheet-prose').getByText(/The last note from the opening/).waitFor();
            if (colorScheme === 'light') await page.screenshot({ path: join(directory, label + '-cover-window.png') });
            await opening.getByRole('button', { name: 'See the plain message' }).press('Enter');
            assert.equal(await exact(opening), coverBody);
            await opening.getByRole('button', { name: 'Hide the plain message' }).press('Enter');
            await coverWindow.getByRole('button', { name: 'Close (Esc)', exact: true }).press('Enter');
            row.coverWindowDesign = true;
          }
          if (colorScheme === 'light') {
            const beforeCold = namedCardReads.length;
            const releaseDesign = Promise.withResolvers();
            holdCold = releaseDesign;
            try {
              leaving = true;
              await page.goto(origin + '/?topic=' + topics[4].id + '&message=' + coldRoot);
              await page.locator('body[data-ready=true]').waitFor();
              leaving = false;
              await readerWords.waitFor();
              const selected = await readerWords.evaluate(words => {
                const range = document.createRange();
                range.selectNodeContents(words);
                getSelection().removeAllRanges();
                getSelection().addRange(range);
                return getSelection().toString();
              });
              const response = page.waitForResponse(result => result.url().endsWith('/api/view') &&
                result.request().postDataJSON()?.args?.message_ids?.includes(coldRoot));
              releaseDesign.resolve();
              await (await response).finished();
              await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
              assert.equal(await readerDesign.count(), 0, 'the optional design lets the active source selection finish');
              assert.equal(await page.evaluate(() => getSelection().toString()), selected);
              await page.evaluate(() => getSelection().removeAllRanges());
            } finally {
              releaseDesign.resolve();
              holdCold = null;
            }
            await readerDesign.waitFor();
            assert.equal(coldInOpening, false, 'the earlier opener was outside the initial feed');
            const requested = namedCardReads.slice(beforeCold).filter(ids => ids.includes(coldRoot));
            assert.deepEqual(requested, [[coldRoot]], 'the cold Reader reads only its exact opening message');
            assert.equal(await readerWords.isVisible(), false);
            await activate(fullReader.getByRole('button', { name: 'See the plain message' }));
            await readerWords.waitFor();
            assert.equal(await readerSource.evaluate(async article => (await import('/message-format.mjs')).drawnText(article)), body);
            await activate(fullReader.getByRole('button', { name: 'Close reader' }));
            row.coldReaderDesign = true;
            row.coldReaderDesignAfterSelection = true;
            denyCold = true;
            leaving = true;
            const denied = page.waitForResponse(response => response.status() === 403 &&
              response.request().postDataJSON()?.args?.message_ids?.includes(coldRoot));
            await page.goto(origin + '/?topic=' + topics[4].id + '&message=' + coldRoot);
            await page.locator('body[data-ready=true]').waitFor();
            leaving = false;
            await denied;
            await readerWords.waitFor();
            assert.equal(await readerDesign.count(), 0);
            assert.equal(await readerSource.evaluate(async article => (await import('/message-format.mjs')).drawnText(article)), body);
            row.coldReaderDenial = true;
            await activate(fullReader.getByRole('button', { name: 'Close reader' }));

            const asking = await visit(topics[6]);
            await asking.locator('.designed-card').waitFor();
            leaving = true;
            await page.goto(origin + '/?topic=' + topics[6].id + '&land=dossier&message=' + neighbor.result.message_id);
            await page.locator('body[data-ready=true]').waitFor();
            leaving = false;
            if (!phone) {
              await page.locator(`#things [data-open-dossier="${neighbor.result.message_id}"][aria-current=true]`).waitFor();
            }
            let forYou;
            if (phone) {
              await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
              forYou = page.locator('#for-you-sheet[open]');
            } else {
              forYou = page.locator('.for-you-window');
              await page.locator('.topic-header-wait').click();
            }
            const waiting = forYou.locator(`.for-you-list-row[data-dossier="${roots[topics[6].id]}"]`);
            await waiting.waitFor();
            assert.match(await waiting.textContent(), /Observatory approval requested/);
            assert.equal(await waiting.locator('.designed-card, .designed-card-toggle').count(), 0);
            row.forYouPlain = true;

            await visit(topics[6]);
            await page.locator('#inline-writing-body').press('Alt+s');
            const search = page.locator('#new-message-sheet[open]');
            await search.getByRole('combobox', { name: 'Search this outcome' }).fill('Observatory');
            const result = search.getByRole('option').filter({ hasText: 'Observatory approval requested' }).first();
            await result.waitFor();
            assert.equal(await result.locator('mark').first().textContent(), 'Observatory');
            assert.equal(await result.locator('.designed-card, .designed-card-toggle').count(), 0);
            row.searchPlain = true;
          }
          assert.deepEqual(row.pageErrors, []);
        } catch (error) {
          row.failure = error.stack;
          await page.screenshot({ path: join(directory, label + '-failure.png') });
          throw error;
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(directory, 'report.json'), JSON.stringify(results, null, 2) + '\n');
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  assert.equal(errors(), '');
}
