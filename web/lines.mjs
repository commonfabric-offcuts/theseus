import { unreached, unanswered, answeredAfter, refreshedAfter, attemptOf, heard, isBusy, isReadCancellation, readMessage } from './api.mjs';
import { finishPageNotice, reportScriptFault } from './page-notices.mjs';

// The lines the page writes what went wrong into: its status line, the
// Reader's notice, the composer's and the navigation line. A writer hands a
// line the failure itself (an error, or a receipt's error), words of the
// page's own (a string), or a list of these, with at most a control the line
// offers. A writer that puts a failure into words of its own makes them an
// error whose cause is the failure.
//
// A connection line is one whose every failure was about reaching Theseus
// (api.mjs unreached), with no control of its own. Whether it shows is worked
// out here, from what the page knows now (api.mjs contact), never by its
// writer and never from when the page last reconnected: it shows only while
// the page is not connected and nothing has answered since its latest failure
// (api.mjs unanswered). One hidden while the page is connected shows again if
// the connection goes before anything answers; once something has answered
// since its failure it is gone for good. Words beside such a failure say what
// it stopped, and the page does that again or the person asks again. Words
// with no failure or a control the line offers stay as written. The rail
// also reports failed refreshes in Connection until a read succeeds, even
// when Theseus answered the failed read and the feed is still live.
const parts = what => [what].flat().filter(part => part !== '' && part !== null && part !== undefined);
const failure = part => typeof part?.message === 'string';
const words = part => typeof part === 'string' || failure(part);

export const lineText = what => [...new Set(parts(what).filter(words).map(part => {
  if (part.code === 'REQUEST_UNCONFIRMED' || part.details?.error?.code === 'REQUEST_UNCONFIRMED')
    return part.view ? readMessage(part.view) : 'Theseus couldn’t confirm the request.';
  if (isBusy(part) && (!part.cause || part.message === part.cause.message)) return 'Try again in a moment.';
  return failure(part) ? part.message : part;
}))].join(' ');

// Each connection line until something answers after its latest failure: what
// it says, and when that failure was.
const connection = new Map();
const connectionRows = new WeakMap();

// Registered rail lines and composer notices can hand a failed refresh to Connection.
// Commands, access refusals and notices with actions stay with their owner.
export function failedRefresh(error) {
  const at = attemptOf(error);
  return Boolean(at?.view) && at.status !== 401 && at.status !== 403 &&
    (at.status >= 500 || at.details?.error?.code === 'REQUEST_UNCONFIRMED' || isBusy(at));
}
export function connectionRow(element, write, local) {
  if (!write) { connectionRows.delete(element); connection.delete(element); return; }
  connectionRows.set(element, { write, local });
  if (connection.has(element)) settle(element, connection.get(element));
}
// A line with persistent status text and controls can repaint its own
// contents while sharing the visibility and dismissal of the other lines.
export function showLineVisibility(element, visible, { dismissible = true } = {}) {
  element.hidden = !visible;
  if (dismissible) finishPageNotice(element);
}

const paint = (element, given) => {
  const controls = given.filter(part => !words(part));
  element.textContent = lineText(given);
  if (controls.length) element.append(' ', ...controls);
  showLineVisibility(element, given.length > 0);
};
const settle = (element, { given, at, refresh }) => {
  const row = connectionRows.get(element);
  if (refresh) {
    const cleared = refreshedAfter(at);
    if (cleared) connection.delete(element);
    // No local paint here. A previous save notice may still own the line.
    row.write(cleared ? '' : refresh, 'refresh');
    return;
  }
  if (answeredAfter(at)) connection.delete(element);
  const shows = unanswered(at);
  if (row) {
    row.write(shows ? lineText(given) : '');
    // A transient warning never owns a blocking banner on this page.
    if (!row.local) paint(element, []);
    return;
  }
  paint(element, shows ? given : []);
  if (shows) element.dataset.unreached = ''; else delete element.dataset.unreached;
};
heard(() => { for (const [element, line] of connection) settle(element, line); });

// Reader, inline and cloned reply composers share a single refresh warning.
// Key it by document so a late answer never retains a detached composer or
// clears an independent send refusal. Leave actions and real refusals local.
function composerFeedback(doc, given) {
  let latest;
  const local = given.filter(part => {
    if (!failure(part)) return true;
    const attempt = attemptOf(part);
    if (attempt?.cancelled || isReadCancellation(part)) return false;
    const read = attempt?.view || attempt?.timedOut;
    if (!read || !unreached(part) && !failedRefresh(part)) return true;
    if (!latest || latest.at < attempt.at) latest = attempt;
    return false;
  });
  if (latest && !refreshedAfter(latest.at) && latest.at >= (connection.get(doc)?.at ?? 0)) {
    const line = { at: latest.at, refresh: readMessage(latest.view) };
    connection.set(doc, line);
    settle(doc, line);
  }
  return local;
}

export function showLine(element, what, { inline, tone, owner } = {}) {
  let given = parts(what);
  if (given.length && element.parentElement?.id === 'page-notices') {
    given = given.filter(part => !attemptOf(part)?.cancelled);
    given = given.filter(part => !attemptOf(part)?.checking && !reportScriptFault(part));
    // A background script fault should leave any current notice alone.
    if (!given.length) return;
  }
  const doc = element.ownerDocument;
  if (given.some(failure) && connectionRows.has(doc) && element.matches?.('.composer > .notice')) {
    given = composerFeedback(doc, given);
    if (!given.some(failure) && given.every(words)) return;
    // The remaining failures belong to the action. A live feed cannot
    // confirm a write or upload, so it must not hide its local explanation.
    connection.delete(element);
    delete element.dataset.unreached;
    paint(element, given);
    return;
  }
  const failures = given.filter(failure);
  const refreshes = connectionRows.has(element) ? failures.filter(failedRefresh) : [];
  if (failures.length && given.every(words) && failures.every(error => unreached(error) || refreshes.includes(error))) {
    const line = { given, at: Math.max(...failures.map(part => attemptOf(part).at)) };
    if (refreshes.length) {
      // A delayed handler must not displace a newer warning.
      if (refreshedAfter(line.at) || connection.get(element)?.at > line.at) return;
      line.refresh = lineText(refreshes.map(error => readMessage(attemptOf(error).view)));
    }
    connection.set(element, line);
    settle(element, line);
  } else {
    const row = connectionRows.get(element);
    // A toast and its dismissal say nothing about whether a read recovered.
    // Leave this row with Connection until it hears back from Theseus.
    if (row?.local && !inline && given.every(words)) {
      row.local(lineText(given), { tone, owner, given });
      return;
    }
    connection.delete(element);
    row?.write('');
    paint(element, given);
    delete element.dataset.unreached;
  }
}
