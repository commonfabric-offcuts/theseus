import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const installation = app.slice(app.indexOf("  const coverQuoteHost = $('reader-cover');"),
  app.indexOf('  new DossierSelectionQuote(', app.indexOf("  const coverQuoteHost = $('reader-cover');")));

function readerCover({ loaded = false, removeOnClose = false } = {}) {
  const calls = [], topic = { id: 'topic' }, source = { source_ref: { id: 'root' }, topic_id: topic.id };
  const readerHost = {}, entry = {}, messageEntries = new Map(loaded ? [['root', entry]] : []);
  const presentation = { source };
  const registry = { current: { source }, isCurrent: candidate => candidate === presentation };
  const reader = { coverDossier: 'root', dialog: { open: true }, close: async () => {
    calls.push('close');
    reader.dialog.open = false;
    registry.current = null;
    if (removeOnClose) messageEntries.delete('root');
  } };
  const bindings = {
    $: id => id === 'reader-cover' ? readerHost : {},
    installCoverQuote: options => options, reader, registry, topic, messageEntries,
    coverActionAvailable: id => id === topic.id, run: work => work(),
    landOnMessage: async (id, _serial, current, dossier) => {
      assert.equal(id, 'root');
      assert.ok(current());
      assert.equal(dossier, true);
      calls.push('fetch root');
      messageEntries.set(id, entry);
      return true;
    },
    cardIn: item => item,
    replyInCard: (id, item) => {
      assert.equal(id, 'root');
      assert.equal(item, entry);
      calls.push('reply');
      return presentation;
    },
    cardReplies: { surface: candidate => {
      assert.equal(candidate, presentation);
      return { appendQuote: quote => calls.push(quote.excerpt) };
    } },
  };
  const capture = new Function(...Object.keys(bindings), `
    let listAccessEpoch = 1, opening = 1, landingSerial = 0;
    ${installation.replace('  installCoverQuote(', '  return installCoverQuote(')}
  `)(...Object.values(bindings));
  return { calls, reader, quote: fromReturn => capture.quote({ source: { id: 'root' }, excerpt: 'The authored passage.' },
    { fromReader: true, fromReturn }) };
}

test('a Reader chart button leaves a missing root alone', async () => {
  const setup = readerCover();
  await setup.quote(false);
  assert.equal(setup.reader.dialog.open, true);
  assert.deepEqual(setup.calls, []);
});

test('a Reader chart button quotes to a root already in the feed', async () => {
  const setup = readerCover({ loaded: true });
  await setup.quote(false);
  assert.deepEqual(setup.calls, ['close', 'reply', 'The authored passage.']);
});

test('a Reader chart button does not fetch a root lost while Reader closes', async () => {
  const setup = readerCover({ loaded: true, removeOnClose: true });
  await setup.quote(false);
  assert.deepEqual(setup.calls, ['close']);
});

test('Return from Reader can fetch the missing root and quote there', async () => {
  const setup = readerCover();
  await setup.quote(true);
  assert.deepEqual(setup.calls, ['close', 'fetch root', 'reply', 'The authored passage.']);
});
