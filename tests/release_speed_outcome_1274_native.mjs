import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sampleOutcomeOpening } from '../tools/release_speed_probe.mjs';

const [out, predecessor, candidate] = process.argv.slice(2);
assert.ok(out && predecessor && candidate);
const fixtureScript = fileURLToPath(new URL('../tools/release_speed_fixture.py', import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const result = {};

async function withFixture(checkout, name, run) {
  const child = spawn('/usr/bin/python3', ['-B', fixtureScript, checkout, join(out, name), '--routine', '--quick'],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const stopped = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await Promise.race([
      once(lines, 'line'),
      stopped.then(([code]) => { throw Error(`The ${name} fixture exited before serving (exit ${code}).`); }),
    ]);
    await run(JSON.parse(line));
  } finally {
    child.stdin.end();
    assert.deepEqual(await stopped, [0, null]);
  }
}

const hiddenCards = {
  async newContext(options) {
    const context = await browser.newContext(options);
    // Leave the actual markup present so a probe that counts an attached but
    // invisible card cannot pass. Both supported surfaces are hidden.
    await context.route('**/aim.css', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()) +
        '\n#main #messages .message-card, #main .outcome-topic-cards a.outcome-topic-card { display: none !important; }' });
    });
    return context;
  },
};

try {
  for (const [name, checkout, surface] of [
    ['predecessor', predecessor, 'topic-card'],
    ['candidate', candidate, 'feed-dossier'],
  ]) {
    await withFixture(checkout, name, async server => {
      const opening = await sampleOutcomeOpening(browser, server);
      assert.equal(opening.firstCardSurface, surface);
      const marks = ['titlePainted', 'cardsAttached', 'navigationShown', 'firstCard', 'ready'];
      assert.ok(marks.every(mark => Number.isFinite(opening[mark])), 'all cold Outcome marks are present');
      assert.ok(opening.reads.length, 'the timed read inventory is present');
      let withoutVisibleCard;
      await assert.rejects(sampleOutcomeOpening(hiddenCards, server), error => {
        const prefix = 'Opening was incomplete: ';
        assert.ok(error.message.startsWith(prefix), error.message);
        withoutVisibleCard = JSON.parse(error.message.slice(prefix.length)).endpoint;
        assert.ok(Number.isFinite(withoutVisibleCard.titlePainted));
        assert.ok(Number.isFinite(withoutVisibleCard.cardsAttached));
        assert.ok(Number.isFinite(withoutVisibleCard.navigationShown));
        assert.ok(Number.isFinite(withoutVisibleCard.ready));
        assert.equal(withoutVisibleCard.firstCard, null);
        assert.equal(withoutVisibleCard.firstCardSurface, null);
        return true;
      });
      result[name] = { opening, withoutVisibleCard };
    });
  }
} finally {
  await browser.close();
  await writeFile(join(out, 'outcomes.json'), JSON.stringify(result, null, 2) + '\n');
}
