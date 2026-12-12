import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sample, sampleTeamReads, sampleWindowSpeed } from './release_speed_probe.mjs';

const fixtureScript = fileURLToPath(new URL('./release_speed_fixture.py', import.meta.url));
const [chrome, playwright, evidence, base, candidate, quick] = process.argv.slice(2);
const repetitions = quick ? 1 : 3;
async function fixture(checkout, name) {
  const tempLease = process.env.AIM_SPEED_TEMP_LEASE;
  if (tempLease !== undefined) assert.match(tempLease, /^(?:[3-9]|[1-9]\d+)$/);
  const fixtureStdio = ['pipe', 'pipe', 'pipe', ...(tempLease === undefined ? [] : [Number(tempLease)])];
  const child = spawn('/usr/bin/python3', ['-B', fixtureScript, checkout, join(evidence, name), '--routine', ...(quick ? ['--quick'] : [])], { stdio: fixtureStdio });
  const stopped = once(child, 'close');
  child.stderr.pipe(process.stderr, { end: false });
  const lines = createInterface({ input: child.stdout });
  const read = async () => {
    const [line] = await Promise.race([
      once(lines, 'line'),
      stopped.then(([code]) => { throw Error(`The ${name} fixture ended before answering (exit ${code}).`); }),
    ]);
    return JSON.parse(line);
  };
  try {
    return {
      ...await read(),
      async commitWindowEdit() {
        const answer = read();
        child.stdin.write('window commit\n');
        return answer;
      },
      async prepareTeamReads() {
        const answer = read();
        child.stdin.write('prepare team reads\n');
        return answer;
      },
      async close() {
        child.stdin.end();
        assert.deepEqual(await stopped, [0, null], `The ${name} fixture must close cleanly.`);
      },
    };
  } catch (error) {
    child.stdin.end();
    await stopped;
    throw error;
  }
}

await mkdir(evidence, { recursive: true });
const report = { fixture: null, version: null, repetitions, base: [], candidate: [] };
const servers = {};
let browser;
try {
  const { chromium } = await import(pathToFileURL(join(playwright, 'index.mjs')));
  servers.base = await fixture(base, 'base-fixture');
  servers.candidate = base === candidate ? servers.base : await fixture(candidate, 'candidate-fixture');
  const shape = ({ messages, dossiers, topics, notebooks, stars, notebook_stars, large_messages, medium_messages, agent_activity }) =>
    ({ messages, dossiers, topics, notebooks, stars, notebook_stars, large_messages, medium_messages, agent_activity });
  report.fixture = shape(servers.base);
  assert.deepEqual(shape(servers.candidate), report.fixture);
  browser = await chromium.launch({ executablePath: chrome });
  report.version = browser.version();
  for (let round = 0; round < repetitions; round++) {
    for (const side of round % 2 ? ['candidate', 'base'] : ['base', 'candidate']) {
      const ordinary = await sample(browser, servers[side]);
      const delayed = await sample(browser, servers[side], true);
      report[side].push({ ...ordinary, delayed });
    }
  }
  // The live updates edit fixture messages. Finish the existing samples first
  // so those eleven observations continue to use the pristine history.
  for (let round = 0; round < repetitions; round++) {
    for (const side of round % 2 ? ['candidate', 'base'] : ['base', 'candidate']) {
      report[side][round].windowSpeed = await sampleWindowSpeed(browser, servers[side]);
    }
  }
  // The archive and roster extension is for the HTTP reads alone. Finish the
  // earlier browser measurements and close their streams before adding it.
  await browser.close();
  browser = null;
  const baseTeam = await servers.base.prepareTeamReads();
  const candidateTeam = servers.base === servers.candidate ? baseTeam : await servers.candidate.prepareTeamReads();
  report.team_fixture = { base: baseTeam, candidate: candidateTeam };
  for (const [side, server] of Object.entries(servers)) {
    await sampleTeamReads(server, report.team_fixture[side]);
    await sampleTeamReads(server, report.team_fixture[side]);
  }
  for (let round = 0; round < repetitions; round++) {
    for (const side of round % 2 ? ['candidate', 'base'] : ['base', 'candidate']) {
      report[side][round].teamViews = await sampleTeamReads(servers[side], report.team_fixture[side]);
    }
  }
} finally {
  let browserClosed = false;
  try { await browser?.close(); browserClosed = true; }
  finally {
    const closed = await Promise.allSettled([...new Set(Object.values(servers))].map(value => value.close()));
    await writeFile(join(evidence, 'speed.json'), JSON.stringify(report, null, 2) + '\n');
    if (browserClosed) await writeFile(join(evidence, 'closed'), '1\n');
    for (const result of closed) if (result.status === 'rejected') throw result.reason;
  }
}
