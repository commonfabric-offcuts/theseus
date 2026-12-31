// No page has a header bar or a Refresh button, and nothing the page says
// asks the person to Refresh (apart from item 738's exact cover rewrite words): each message that did now reads again on its
// own and says what it found (topic state, people and openings have their own
// checks beside their modules).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const web = new URL('../web/', import.meta.url);
const sources = readdirSync(web).filter(name => name.endsWith('.mjs') || name.endsWith('.html')).map(name => [name, readFileSync(new URL(name, web), 'utf8')]);
const source = name => sources.find(([file]) => file === name)[1];
// Every quoted string on a line of a module: '…', "…" and `…`, escapes kept
// inside; a line comment's apostrophe pairs with nothing on its line.
const quoted = text => text.split('\n').flatMap(line => [...line.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*?)\1/g)].map(match => match[2]));

test('only the approved cover rewrite strings may say refresh; other pages reread themselves', () => {
  const said = sources.flatMap(([name, text]) => quoted(text).filter(words => /\brefresh/i.test(words)).map(words => `${name}: ${words}`));
  const coverHelp = [
    "dossier-cover.mjs: Ask the writer to refresh the cover when the status, open asks, or payload changes.",
    "dossier-cover.mjs: Edits revise a message in place. Refresh the cover separately if its summary needs to change.",
  ];
  assert.deepEqual(said.filter(words => coverHelp.includes(words)), coverHelp);
  // Health reports overdue requests. Its labels do not ask the reader to reload.
  const healthReport = [
    'health.mjs: refresh_requests',
    "health.mjs: hasn't refreshed the cover",
    'health.mjs: refresh-requests',
    'health.mjs: Refresh requests',
    "health.mjs: ${row.kind === 'cover_refresh' ? 'Cover refresh' : 'Message update'} in ${row.topic_title}",
    'health.mjs: More refresh requests are waiting.',
  ];
  assert.deepEqual(said.filter(words => healthReport.includes(words)), healthReport);
  // Item 1351 names a failed view and offers Try again. Keep this wording exact.
  const failedView = 'api.mjs: Couldn’t refresh ';
  assert.deepEqual(said.filter(words => words === failedView), [failedView]);
  // Item 1682 reports a failed read. The action is Try now. Check the
  // two approved labels and the warning kind at each producer and consumer.
  const railRead = [
    'connection-panel.mjs: refresh failed',
    'lines.mjs: refresh',
    'read-notices.mjs: refresh',
    'release-toasts.mjs: refresh',
    'release-toasts.mjs: A refresh didn’t finish',
  ];
  assert.deepEqual(said.filter(words => railRead.includes(words)), railRead);
  // Item 1381 reuses the cover's eligibility check and refresh glyph in
  // the header and menu. The user-facing action is Ask for update.
  const imageActions = ['image-update.mjs: ./cover-refresh.mjs', 'image-windows.mjs: refresh', 'image-windows.mjs: refresh'];
  assert.deepEqual(said.filter(words => imageActions.includes(words)), imageActions);
  // Item 1528 uses the same request owner in the open pin panel.
  const pinImport = 'topic-pins.mjs: ./cover-refresh.mjs';
  assert.deepEqual(said.filter(words => words === pinImport), [pinImport]);
  // Item 1299 uses the same glyph once. Its button says Update now.
  const wheelhouseGlyph = 'wheelhouse.mjs: refresh';
  assert.deepEqual(said.filter(words => words === wheelhouseGlyph), [wheelhouseGlyph]);
  // The selected dossier menu shares one icon between Update N covers and its pending state.
  const coversGlyph = 'dossier-set-menu.mjs: refresh';
  assert.deepEqual(said.filter(words => words === coversGlyph), [coversGlyph]);
  // Covers and messages share a request owner. The templates also match
  // references to its refresh object, including when the action says Update.
  // Keep selectors, imports, storage keys and visible words exact.
  assert.deepEqual(said.filter(words => words !== failedView && words !== coversGlyph && words !== wheelhouseGlyph && words !== pinImport &&
    !railRead.includes(words) && !imageActions.includes(words) && !coverHelp.includes(words) && !healthReport.includes(words)), [
    "app.mjs: ./cover-refresh.mjs",
    "app.mjs: ./outcome-refresh.mjs",
    "app.mjs: ./recorded-refresh.mjs",
    'app.mjs: a, button, input, textarea, select, img, [contenteditable], [role="button"], .image-thumb, .feed-fence-copy, .message-bar, .stack-head, .fold-line, .replied-mark, .note-corner, .cover-refresh-glyph, .stack-new-action',
    "cover-refresh.mjs: aim-next-${target.type === 'cover' ? 'cover' : 'message'}-refresh:${JSON.stringify([binding.instance_id, binding.actor, target.id])}",
    "cover-refresh.mjs: message.refresh",
    "cover-refresh.mjs: [data-cover-refresh]",
    "cover-refresh.mjs: refresh-request-line",
    "cover-refresh.mjs: ${name(refresh.completed_by)} ${cover ? 'refreshed the cover' : 'updated this message'}",
    "cover-refresh.mjs: ${name(refresh.by)} asked ${name(refresh.recipient)} to ${cover ? (target.first ? 'write a cover' : 'refresh the cover') : 'update this message'}",
    "cover-refresh.mjs: cover-refresh",
    "cover-refresh.mjs: Asked ${context.nameOf(refresh.recipient)} to write a cover${open}",
    "cover-refresh.mjs: Awaiting ${context.nameOf(refresh.recipient)}’s new cover${open}",
    "cover-refresh.mjs: Asked ${context.nameOf(refresh.recipient)} to update this message${open}",
    "cover-refresh.mjs: Ask the writer to refresh this cover",
    "cover-refresh.mjs: cover-refresh-glyph",
    "cover-refresh.mjs: refresh",
    "cover-refresh.mjs: cover-refresh-status",
    "cover-refresh.mjs: refresh",
    "dossier-cover.mjs: ./cover-refresh.mjs",
    "dossier-cover.mjs: ${context.nameOf(cover.by)} refreshed the cover · ",
    "message-menu.mjs: a, .message-preview, .card-reply-composer, .fold-line, .image-thumb, .note-corner, .cover-refresh-glyph, .waiting-silence, .stack-new-action, .stack-star",
    "message-palette.mjs: cover-refresh",
    "outline-rail.mjs: ./sidebar-refresh.mjs",
    "reader.mjs: ./cover-refresh.mjs",
    "reply-stacks.mjs: ./cover-refresh.mjs",
    "reply-stacks.mjs: .cover-refresh-glyph",
    "stack-feed.mjs: ./cover-refresh.mjs",
    "stack-menu-items.mjs: cover-refresh"
  ]);
  assert.doesNotMatch(source('index.html').replace(/<[^>]*>/g, ' '), /\brefresh/i, 'no Refresh in the page\'s own text');
  // The words that took Refresh's place are there.
  for (const [name, words] of [['app.mjs', 'Automatic updates need the updated server. Reload this page to see newer messages.'],
    ['freshness.mjs', 'Automatic updates need the updated server. Reload this page to see newer messages.'],
    ['people.mjs', 'The change was not confirmed. Here now: '], ['people.mjs', 'The change was not confirmed, and reading who is here again failed too.'],
    ['topic-state.mjs', 'The change was not confirmed. It stands as: '], ['topic-state.mjs', 'The change was not confirmed, and reading where the topic stands again failed too.'],
    ['opening.mjs', ' It now reads: '], ['creation.mjs', 'This outcome form is being started in another tab. It opens here when that tab closes.'],
    ['creation-view.mjs', 'Open in another tab — read-only until that tab closes'], ['creation-view.mjs', 'Try saving again'], ['app.mjs', 'Reload this page']]) {
    assert.ok(source(name).includes(words), `${name} says: ${words}`);
  }
});

test('the page has no header bar and no Refresh button; the logo block tops the rail, and the rail\'s foot ends it', () => {
  const html = source('index.html');
  assert.doesNotMatch(html, /<header class="app-header"/);
  assert.doesNotMatch(html, /id="refresh"/);
  const rail = html.match(/<nav\b[^>]*\bclass="rail"[^>]*>\s*([\s\S]*?)<\/nav>/)[1];
  assert.match(rail, /^<div class="brand">\s*<span class="connection-brand">\s*<a class="wordmark" data-href="\/" role="link" tabindex="0" aria-label="Theseus Outcomes">Theseus<\/a>\s*<\/span>\s*<button id="rail-close" type="button" aria-label="Close">✕<\/button>\s*<\/div>/,
    'the wordmark beside its connection control and phone Close top the rail');
  assert.match(rail, /<section id="skills-navigation"[\s\S]*?<\/section>\s*<div class="rail-foot">\s*<button [^>]*id="settings-open"[^>]*>\s*<span class="person-initial"[^>]*><\/span>\s*<\/button>\s*<\/div>\s*$/,
    'the account monogram is the only Settings opener at the foot after Skills and tools');
  assert.doesNotMatch(rail, /id="notify"|id="health-link"|rail-prefs/);
  assert.match(html, /<dialog id="settings-dialog"[^>]*>[\s\S]*?id="health-link"[^>]*href="\?health"[\s\S]*?id="notify"[\s\S]*?<\/dialog>/);
  assert.equal(html.match(/id="settings-open"|id="health-link"/g).length, 2, 'each once');
  const after = rail.slice(rail.indexOf('</div>') + 6);
  assert.match(after, /^\s*<div id="page-notices" class="page-notices">\s*<div id="app-status"[^>]*><\/div>\s*<div id="wakes-status"[^>]*><\/div>\s*<div id="updates-status"[^]*?<\/div>\s*<div id="topic-navigation-status"[^>]*><\/div>\s*<\/div>\s*<a id="outcomes-home"/,
    'the notices directly under it, one group (item 547), then "← Outcomes"');
  assert.equal(html.match(/class="brand"/g).length, 1, 'one logo block');
  const lookups = sources.filter(([, text]) => /\$\(\s*['"]refresh['"]\s*\)|getElementById\(\s*['"]refresh['"]\s*\)/.test(text)).map(([name]) => name);
  assert.deepEqual(lookups, [], 'no module looks for a Refresh button');
  const css = readFileSync(new URL('aim.css', web), 'utf8');
  assert.doesNotMatch(css, /\.app-header/, 'no header rules');
  assert.match(css, /\.workspace-layout\{[^}]*min-height:100dvh/, 'the layout fills the window, with no header to subtract');
});
