import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', only, mode] = process.argv.slice(2);
const browserType = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, errors, exit } = fixtureControl(fixture);
const stackFor = id => `#messages > .reply-stack[data-stack="${id}"]`;
const frame = ':scope .stack-head:not(.stack-tab-details)';
await mkdir(output, { recursive: true });
let browser, secondOrigin, secondReader;
const report = [];

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async command => {
    const receipt = await control(command);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390, 320]) for (const look of ['black', 'paper']) for (const scheme of ['dark', 'light']) {
    for (const author of [true, false]) {
      const who = author ? 'sender' : 'reader';
      const label = `${width}-${look}-${scheme}-${who}`;
      if (only && label !== only) continue;
      const topic = `single-${engine}-${label}`, phone = width <= 760, reduced = scheme === 'light';
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor schedules' }] });
      let serial = 0;
      const post = async (body, { sender = 'person', replyTo, attachments = [], join: participating = false } = {}) => {
        const result = await commit({ method: 'agent_message', operation_id: `${topic}-${++serial}`,
          topic_id: topic, sender, source: 'topic', join: participating, body, attachments,
          ...(replyTo ? { reply_to: replyTo, ...(sender === agent ? { reply_without_quote: 'Fixture reply.' } : {}) }
            : { divergence_reason: 'A distinct fixture dossier.' }),
        });
        return result.message_id;
      };
      const name = (id, title) => commit({ method: 'stack_act', kind: 'stack.name', sender: actor,
        message_id: id, operation_id: `${topic}-name`, args: { name: title } });
      const cover = id => commit({ method: 'stack_act', kind: 'stack.cover', sender: agent,
        message_id: id, operation_id: `${topic}-cover`, args: { nature: 'Tracking', stands: 'The ferry is running.' } });
      const addReader = async () => {
        secondReader = await control({ method: 'emoji_reactor', topic_id: topic, register: !secondReader });
        secondOrigin ??= (await control({ method: 'second_reader', actor_id: secondReader, workspace_id: 'w1' })).origin;
      };
      if (!author) await addReader();
      const paper = await post([
        'The berth beside the harbor office remains open.',
        ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
          .map(day => `The crew posts the ${day} schedule at the ticket office.`),
      ].join('\n\n'));
      const named = await post('A separate berth with a title.');
      const covered = await post('A separate berth with a cover.');
      const oldNeighbor = await post('The old harbor master keeps a paper schedule.');
      const opening = await post('The ferry leaves East Harbor at 7:10 AM and runs on the holiday schedule.', {
        attachments: [{ name: 'ferry.png', png: [900, 360] }],
      });
      const recentNeighbor = await post('Check which dock the next boat uses.');
      if (mode === '--neighbor') {
        for (const time of ['7:00', '7:20', '7:40', '8:00']) await post(`Dock office check at ${time}.`);
      }
      const wordlessPicture = mode === '--agent-picture-reply' ? { png: [900, 360] } : { image: 'screen.png' };
      const wordless = await post('', { attachments: [{ name: 'picture.png', ...wordlessPicture }] });
      const agentRoot = await post('Agent has a full dossier before its first reply.', { sender: agent, join: true });
      if (mode === '--popout-badge') await name(named, 'The East Dock');

      const context = await browser.newContext({ viewport: { width, height: 816 }, hasTouch: phone, isMobile: phone,
        colorScheme: scheme, reducedMotion: reduced ? 'reduce' : 'no-preference' });
      const page = await context.newPage(), faults = [];
      try {
        await context.addInitScript(({ look, opening }) => {
          localStorage.setItem('theseus-look', look);
          window.frameAnimations = [];
          const animate = Element.prototype.animate;
          Element.prototype.animate = function (frames, options) {
            const animation = animate.call(this, frames, options);
            if (this.closest('.reply-stack')?.dataset.stack === opening &&
                ['stack-head', 'stack-replies', 'stack-toggle'].some(className => this.classList.contains(className))) {
              animation.pause();
              animation.currentTime = 120;
              window.frameAnimations.push(animation);
            }
            return animation;
          };
        }, { look, opening });
        page.setDefaultTimeout(8000);
        let reloading = false;
        const reloadErrors = [], cancelledEndpoints = new Set();
        page.on('requestfailed', request => {
          if (!reloading || engine !== 'webkit' || request.failure()?.errorText !== 'cancelled') return;
          const url = new URL(request.url());
          if (url.origin === origin) cancelledEndpoints.add(url.pathname);
        });
        page.on('pageerror', error => {
          const endpoint = ['/api/view', '/api/command'].find(path =>
            error.message === `/${new URL(origin).host}${path} due to access control checks.`);
          if (reloading && engine === 'webkit' && endpoint) reloadErrors.push(endpoint);
          else faults.push(error.message);
        });
        await page.goto(`${author ? origin : secondOrigin}/?topic=${topic}`);
        await page.locator('body[data-ready=true]').waitFor();
        const stack = id => page.locator(stackFor(id));
        const card = id => stack(id).locator(`.message-card[data-id="${id}"]`);
        if (mode === '--popout-badge') {
          assert.ok(author && !phone, 'The author opens a floating dossier on desktop.');
          const feedBadge = card(named).locator('.no-agent-notified');
          const window = page.locator(`#message-windows > .message-window[data-window-dossier="${named}"]`);
          const floatingBadge = window.locator(`.message-card[data-id="${named}"] .no-agent-notified`);
          const popOut = async () => {
            await stack(named).locator(frame).hover();
            await stack(named).getByRole('button', { name: 'More for this dossier', exact: true }).click();
            await page.getByRole('menuitem', { name: 'Floating window', exact: true }).click();
            await window.waitFor();
            await floatingBadge.waitFor({ state: 'attached' });
          };
          await feedBadge.waitFor();
          await popOut();
          await floatingBadge.waitFor();
          const otherBadge = card(opening).locator('.no-agent-notified');
          await otherBadge.waitFor({ state: 'attached' });
          await addReader();
          await otherBadge.waitFor({ state: 'hidden' });
          assert.equal(await floatingBadge.isVisible(), false, 'A person joining also hides the badge in the open window.');
          await window.locator('.message-window-close').click();
          await window.waitFor({ state: 'hidden' });
          await feedBadge.waitFor({ state: 'attached' });
          assert.equal(await feedBadge.isVisible(), false);
          await popOut();
          assert.equal(await floatingBadge.isVisible(), false, 'Popping out a dossier in a two-person topic keeps the badge hidden.');
          await page.screenshot({ path: join(output, `${label}-floating-badge.png`) });
          await commit({ method: 'topic_participation', topic_id: topic, member: secondReader, present: false,
            operation_id: `${topic}-reader-leaves` });
          await floatingBadge.waitFor();
          assert.deepEqual(faults, []);
          report.push({ label, solo: 'shown', joinedWhileOpen: 'hidden', reopenedWithTwoPeople: 'hidden', soloAgain: 'shown' });
          console.log(label, 'the floating badge follows the topic participants');
          continue;
        }
        const text = card(opening).locator('.message-preview .md-block').first();
        const picture = card(opening).locator('.card-image img.image-thumb:not([hidden])').first();
        const position = (block = text) => block.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const { x, y } = range.getClientRects()[0];
          return { x, y };
        });
        await card(opening).scrollIntoViewIfNeeded();
        const standalone = mode === '--neighbor' ? [opening, recentNeighbor] :
          [paper, named, covered, wordless, oldNeighbor, opening, recentNeighbor];
        for (const id of standalone) {
          assert.equal(await stack(id).getAttribute('data-unframed'), 'true');
          assert.ok(!(await stack(id).locator(frame).isVisible()));
        }
        assert.ok(await stack(agentRoot).locator(frame).isVisible());
        const badge = card(opening).locator('.no-agent-notified');
        if (author) {
          await badge.waitFor();
          await addReader();
          await badge.waitFor({ state: 'hidden' });
        } else assert.equal(await badge.isVisible(), false);
        assert.equal(await card(opening).locator('.message-card-tools [data-card-tool=pop]').isVisible(), false);
        const adjacent = await stack(opening).evaluate(node => {
          const neighbor = node.nextElementSibling;
          const distance = neighbor?.getBoundingClientRect().top - node.getBoundingClientRect().bottom;
          return neighbor?.dataset.unframed === 'true' ? distance : null;
        });
        if (adjacent !== null) assert.ok(Math.abs(adjacent - 20) <= 1, `Single messages have a 20px gap, saw ${adjacent}`);
        const reply = stack(opening).locator(':scope > .stack-tools > [data-tool=reply]');
        const more = stack(opening).locator(':scope > .stack-tools > [data-tool=menu]');
        const thumb = stack(opening).locator(':scope > .stack-tools > [data-tool=thumb]');
        const press = target => phone ? target.tap() : target.click();
        for (const button of [reply, more]) {
          const rect = await button.boundingBox();
          assert.ok(rect && (!phone || rect.width >= 44 && rect.height >= 44), JSON.stringify(rect));
        }
        assert.equal(await stack(opening).locator(':scope > .stack-tools > [data-tool=reply]').count(), 1);
        const checkPhoneMenu = async (id, capture = false) => {
          const more = stack(id).locator(':scope > .stack-tools > [data-tool=menu]');
          await press(more);
          const menu = page.getByRole('menu', { name: 'This dossier' });
          await menu.getByRole('menuitemcheckbox', { name: 'Star for me', exact: true }).waitFor();
          for (const label of ['Rename', 'Tab', 'Ask for a cover', 'Close · stays in Dossiers']) {
            await menu.getByRole('menuitem', { name: label, exact: true }).waitFor();
          }
          if (capture) {
            await menu.evaluate(node => { node.scrollTop = 0; });
            await page.screenshot({ path: join(output, `${label}-menu.png`) });
          }
          const [popout] = await Promise.all([context.waitForEvent('page'), press(menu.getByRole('menuitem', { name: 'Tab' }))]);
          await popout.waitForLoadState();
          assert.equal(new URL(popout.url()).searchParams.get('message'), id);
          await popout.close();
        };
        if (mode === '--agent-picture-reply' || mode === '--author-picture-reply') {
          assert.equal(author, true, 'The page belongs to the person who sent the picture.');
          const agentAnswers = mode === '--agent-picture-reply';
          const root = agentAnswers ? wordless : opening;
          const body = agentAnswers ? 'The agent answers the picture.' : 'The author adds a note about the picture.';
          const photo = card(root).locator('.card-image[data-picture-loaded] img.image-thumb:not([hidden])');
          const inspect = async () => {
            await card(root).scrollIntoViewIfNeeded();
            assert.notEqual(await card(root).getAttribute('data-folded'), 'true', 'The opening picture stays open.');
            await photo.waitFor();
            const size = await photo.evaluate(image => ({
              width: image.naturalWidth, height: image.naturalHeight, fit: getComputedStyle(image).objectFit,
            }));
            assert.deepEqual(size, { width: 900, height: 360, fit: 'contain' });
            return size;
          };
          await inspect();
          let id;
          if (agentAnswers) {
            id = await post(body, { sender: agent, replyTo: root });
          } else {
            await press(stack(root).locator(':scope > .stack-tools > [data-tool=reply]'));
            const composer = card(root).locator('.card-reply-composer');
            await composer.getByRole('textbox', { name: 'Reply', exact: true }).fill(body);
            const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
              response.request().postDataJSON()?.kind === 'message.send');
            await press(composer.locator('button[id$="-send"]'));
            const receipt = await (await sent).json();
            assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
            id = receipt.result.message_id;
          }
          const landed = () => stack(root).locator(`.message-card[data-id="${id}"] .message-preview`).getByText(body, { exact: true });
          await landed().waitFor({ state: 'attached' });
          const shown = await inspect();
          await page.screenshot({ path: join(output, `${label}-reply.png`) });
          reloading = true;
          try { await page.reload(); }
          finally { reloading = false; }
          await page.locator('body[data-ready=true]').waitFor();
          await landed().waitFor({ state: 'attached' });
          const reloaded = await inspect();
          await page.screenshot({ path: join(output, `${label}-reload.png`) });
          for (const endpoint of reloadErrors) {
            assert.ok(cancelledEndpoints.has(endpoint), `The page departure cancelled ${endpoint}.`);
          }
          assert.deepEqual(faults, []);
          report.push({ label, sender: agentAnswers ? 'agent' : 'author', shown, reloaded });
          console.log(label, JSON.stringify(report.at(-1)));
          continue;
        }
        if (mode === '--controls') {
          assert.equal(await thumb.isVisible(), false, 'The unopened byline has no thumbs-up.');
          await card(opening).focus();
          await text.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
          assert.equal(await page.locator('.message-bar:visible').count(), 0);
          const thumbMark = thumb.locator('.reaction-ungiven-emoji');
          const thumbFilter = () => thumbMark.evaluate(node => getComputedStyle(node).filter);
          if (phone) assert.equal(await thumb.isVisible(), false, 'A focused phone byline has no thumbs-up.');
          else if (!author) {
            await thumb.waitFor();
            assert.match(await thumbFilter(), /grayscale\(1\)/);
          }
          await page.screenshot({ path: join(output, `${label}-single.png`) });
          if (phone) await checkPhoneMenu(opening, true);
          if (phone && !author) {
            await press(card(opening).getByRole('button', { name: 'Add emoji reaction' }));
            const picker = page.getByRole('dialog', { name: 'Add emoji reaction' });
            await press(picker.getByRole('button', { name: 'Search emoji' }));
            await picker.getByRole('searchbox').fill('thumbs up');
            await press(picker.getByRole('button', { name: 'Add 👍 (thumbs up)', exact: true }));
            const acknowledgement = card(opening).locator('.message-reactions > [data-react=thumb][aria-pressed=true]');
            await acknowledgement.waitFor();
            await press(acknowledgement);
            await acknowledgement.waitFor({ state: 'hidden' });
          } else if (!author) {
            await press(thumb);
            await thumb.and(stack(opening).locator('[aria-pressed=true]')).waitFor();
            assert.equal(await thumbFilter(), 'none');
          }
          await press(reply);
          await card(opening).locator('.card-reply-composer:visible').waitFor();
          assert.deepEqual(faults, []);
          report.push({ label, adjacent, controls: true });
          console.log(label, 'single byline and menu passed');
          continue;
        }
        if (mode === '--neighbor') {
          const neighborText = card(recentNeighbor).locator('.message-preview .md-block').first();
          const nearby = async () => ({
            point: await position(neighborText),
            layout: await stack(recentNeighbor).evaluate(node => {
              const list = node.parentElement;
              return { y: window.scrollY,
                dividerTop: list.querySelector(':scope > .new-line')?.getBoundingClientRect().top,
                padding: getComputedStyle(list).paddingTop,
                order: [...list.querySelectorAll(':scope > .reply-stack')].map(row => row.dataset.stack) };
            }),
          });
          await text.evaluate(node => window.scrollBy({
            top: node.getBoundingClientRect().top - innerHeight + 18, behavior: 'instant',
          }));
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
          const edge = await page.evaluate(() => innerHeight);
          const peeking = await position();
          assert.ok(peeking.y > edge - 24 && peeking.y < edge, JSON.stringify(peeking));
          const before = await nearby();
          await post('The last ferry returns before five.', { sender: author ? secondReader : 'person', replyTo: opening });
          await page.locator(`${stackFor(opening)}[data-unframed=false]`).waitFor({ state: 'attached' });
          const after = await nearby();
          assert.ok(Math.abs(after.point.y - before.point.y) <= 1 && Math.abs(after.point.x - before.point.x) <= 1,
            `A peeking reply shifted the reading position. ${JSON.stringify({ before, after })}`);
          const line = before.layout.dividerTop;
          if (line >= 0 && line < edge) {
            assert.ok(Math.abs(after.layout.dividerTop - line) <= 1, 'Keep the visible New divider in place.');
          }
          assert.deepEqual(after.layout.order, before.layout.order);
          assert.equal(after.layout.padding, before.layout.padding);
          assert.deepEqual(faults, []);
          report.push({ label, neighbor: true, before, after });
          console.log(label, 'peeking dossier kept the feed order and reading anchor');
          continue;
        }
        const checkFrame = async (id, arrive, shown) => {
          const target = card(id), words = target.locator('.message-preview .md-block').first();
          await words.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
          assert.equal(await target.evaluate(node => {
            const box = node.getBoundingClientRect();
            const padding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
            const middle = (innerHeight + padding) / 2;
            return box.top <= middle && box.bottom >= middle;
          }), true, 'The reader is centered on the message acquiring a name or cover.');
          const before = await words.boundingBox();
          await arrive();
          await shown.waitFor();
          assert.equal(await stack(id).getAttribute('data-unframed'), 'false');
          const after = await words.boundingBox();
          assert.ok(before && after && Math.abs(before.y - after.y) <= 1 && Math.abs(before.x - after.x) <= 1,
            `Frame moved opening words. ${JSON.stringify({ before, after })}`);
        };
        // Settle any picture above the name/cover targets before measuring their positions.
        await card(opening).locator('.card-image[data-picture-loaded]').waitFor();
        await checkFrame(named, () => name(named, 'The East Dock'), stack(named).locator(frame).getByText('The East Dock'));
        await checkFrame(covered, () => cover(covered), stack(covered).locator(':scope > .dossier-cover'));

        await text.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await card(opening).locator('.card-image[data-picture-loaded]').waitFor();
        await picture.waitFor();
        await picture.evaluate(image => image.decode());
        const pictureLayout = () => picture.evaluate(image => {
          const box = image.getBoundingClientRect();
          return {
            aspect: image.naturalWidth / image.naturalHeight,
            shown: box.width / box.height,
            fit: getComputedStyle(image).objectFit,
          };
        });
        const checkWholePicture = async () => {
          const image = await pictureLayout();
          assert.equal(image.aspect, 2.5, 'The opening picture is the landscape fixture.');
          assert.equal(image.fit, 'contain', 'The opening picture is uncropped.');
          assert.ok(Math.abs(image.shown - image.aspect) < .03, JSON.stringify(image));
          return image;
        };
        const openingPicture = await checkWholePicture();
        const layout = () => stack(opening).evaluate(node => {
          const list = node.parentElement;
          const order = [...list.querySelectorAll(':scope > .reply-stack')].map(row => row.dataset.stack);
          const room = parseFloat(getComputedStyle(list).paddingTop);
          return { order, room };
        });
        const held = !author && !phone;
        if (held) {
          const at = await position();
          await page.mouse.move(at.x + 1, at.y + 1);
          await page.mouse.down();
        }
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const before = await position();
        const initial = await layout();
        const evidence = only || label === '1280-black-dark-reader' || label === '390-paper-light-sender';
        const dividerTop = () => page.evaluate(() =>
          document.querySelector('#messages > [data-line="new"]:not([inert])')?.getBoundingClientRect().top ?? null);
        const dividerBefore = await dividerTop();
        if (evidence) await page.screenshot({ path: join(output, `${label}-before.png`) });
        const adding = post('The last ferry returns before five.', { sender: author ? secondReader : 'person', replyTo: opening });
        if (held) {
          await adding;
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await stack(opening).getAttribute('data-unframed'), 'true', 'Hold a frame change until the press ends.');
          assert.deepEqual(await position(), before);
          await page.evaluate(() => document.addEventListener('click', event => {
            event.preventDefault();
            event.stopImmediatePropagation();
          }, { capture: true, once: true }));
          await page.mouse.up();
        }
        const replyId = await adding;
        await page.locator(`${stackFor(opening)}[data-unframed=false]`).waitFor();
        const during = await position();
        await checkWholePicture();
        const animated = await page.evaluate(() => window.frameAnimations.length);
        assert.equal(animated > 0, !reduced, 'Reveal the frame with the fold motion only when motion is allowed.');
        if (evidence) await page.screenshot({ path: join(output, `${label}-during.png`) });
        await page.evaluate(() => { for (const animation of window.frameAnimations) animation.finish(); });
        await stack(opening).locator(`.message-card[data-id="${replyId}"]`).waitFor();
        const after = await position();
        const dividerAfter = await dividerTop();
        assert.deepEqual(await layout(), initial, 'A visible dossier keeps its order without extra room above it.');
        for (const actual of [during, after]) {
          assert.ok(Math.abs(actual.y - before.y) <= 1 && Math.abs(actual.x - before.x) <= 1,
            `Reading place moved. ${JSON.stringify({ before, actual })}`);
        }
        if (evidence) await page.screenshot({ path: join(output, `${label}-after.png`) });
        if (phone) await checkPhoneMenu(paper);
        await press(stack(paper).locator(':scope > .stack-tools > [data-tool=reply]'));
        await card(paper).locator('.card-reply-composer:visible').waitFor();
        assert.deepEqual(faults, []);
        report.push({ label, animated, held, adjacent, before, during, after, openingPicture, dividerBefore, dividerAfter });
        console.log(label, JSON.stringify(report.at(-1)));
      } catch (error) {
        console.error(label, faults);
        await page.screenshot({ path: join(output, `${label}-failure.png`) });
        console.error(await page.getByRole('menu').allTextContents());
        throw error;
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'native.json'), JSON.stringify({ engine, cases: report }, null, 2));
}
