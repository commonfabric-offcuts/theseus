// Only expanded lines may fetch older replies. Use the mounted cover's
// source checks and edit/removal subscriptions for these as for the latest run.
import { linkNode } from './links.mjs';
import { clock, dayStart } from './times.mjs';

const skipReasons = new Map([
  ['said skip', 'you said skip'], ['skip next', 'you pressed Skip next'], ['running', 'already running'],
  ['paused', 'paused'], ['not confirmed', 'not confirmed'], ['unavailable', 'unavailable'],
]);

function stamp(ms) {
  const date = new Date(ms), today = dayStart(clock.now());
  const distance = Math.round((today - dayStart(ms)) / 86400000);
  const day = distance === 0 ? 'Today' : date.toLocaleDateString('en-US', distance > 0 && distance < 7
    ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
  return day + ' ' + date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function attribution(run, ctx) {
  if (run.credit?.standing_id) {
    const person = run.credit.approved_by;
    return 'Ran without asking · ' + (person === ctx.viewer ? 'your standing approval' : 'approved by ' + ctx.nameOf(person));
  }
  const by = run.credit?.confirmed_by ?? run.credit?.by ?? run.by;
  if (!by) return run.credit === 'scheduled' ? 'Scheduled' : '';
  return (run.credit?.confirmed_by ? 'Confirmed by ' : 'Run by ') + (by === ctx.viewer ? 'you' : ctx.nameOf(by));
}

export function runHistory(doc, row, make, showReply, openRun) {
  const toggle = make('button', 'cover-history-toggle');
  const panel = make('div', 'cover-history');
  const fewer = make('button', 'cover-history-fewer', 'Show fewer');
  let key, runs, ctx, owner;
  const failures = new Map();

  function line(run) {
    const entry = make('div', 'cover-history-line');
    const time = make('time', '', stamp(run.at_ms));
    time.dateTime = new Date(run.at_ms).toISOString();
    const result = make('div', 'cover-history-result');
    entry.append(time, make('span', 'cover-history-credit', attribution(run, ctx)), result);
    panel.append(entry);
    if (run.outcome === 'done' && run.reply_message_id && run.reply_source) {
      const link = linkNode(doc, '', {
        route: { kind: 'topic', id: ctx.topicId, message: run.reply_message_id }, written: true,
      });
      link.classList.add('cover-action-reply');
      result.append('✓ ', link);
      showReply(link, run);
    } else if (run.outcome === 'failed' && run.reply_message_id && run.reply_source && run.run_message_id) {
      const why = make('button', 'cover-action-why', 'Show why');
      why.setAttribute('aria-expanded', 'false');
      const detail = make('div', 'cover-action-detail');
      function expand(open) {
        if (entry.contains(detail) === open) return;
        why.setAttribute('aria-expanded', String(open));
        why.textContent = open ? 'Hide why' : 'Show why';
        if (!open) { detail.remove(); return; }
        const reply = make('span', 'cover-action-reply'), credit = make('strong', '');
        detail.replaceChildren(credit, reply, openRun(run));
        result.append(detail);
        showReply(reply, run, credit);
      }
      why.onclick = event => { event.stopPropagation(); expand(!entry.contains(detail)); };
      failures.set(run.reply_message_id, () => { expand(true); return why; });
      result.append(make('span', 'cover-action-failed', '✗ Failed'), ' · ', why);
    } else if (run.outcome === 'approval_revoked') {
      result.textContent = 'Standing approval revoked';
    } else if (run.outcome === 'approval_cleared') {
      result.textContent = 'Approval cleared · the action changed';
    } else if (run.outcome === 'skipped') {
      result.textContent = 'Skipped · ' + (skipReasons.get(run.reason) ?? 'unavailable');
    } else if (run.outcome === 'no_result') {
      result.textContent = 'No result · ' + owner + " didn't reply within an hour";
    } else result.textContent = 'Reply unavailable';
  }

  function display(open) {
    failures.clear();
    toggle.setAttribute('aria-expanded', String(open));
    if (!open) {
      panel.remove();
      panel.replaceChildren();
      return;
    }
    // Api checks whileBusy synchronously, even before its first request.
    // Attach each host before starting its read.
    panel.replaceChildren(make('strong', 'cover-actions-heading', 'LAST 10 RUNS'));
    row.append(panel);
    runs.forEach(line);
    panel.append(fewer);
  }
  toggle.onclick = event => { event.stopPropagation(); display(!row.contains(panel)); };
  fewer.onclick = event => {
    event.stopPropagation();
    display(false);
    toggle.focus({ preventScroll: true });
  };

  // Follow the notice to its result even when a newer run is now first.
  function showFailure(reply) {
    if (!runs.some(run => run.outcome === 'failed' && run.reply_message_id === reply && run.reply_source)) return null;
    if (!row.contains(panel)) display(true);
    return failures.get(reply)?.();
  }

  function update(action, context, status, marks, time) {
    runs = action.history;
    ctx = context;
    owner = ctx.nameOf(action.owner);
    if (!runs.length) { display(false); return; }
    toggle.replaceChildren();
    if (marks) {
      for (const result of action.runs.slice(0, 3).reverse()) {
        const failed = result.outcome === 'failed';
        const mark = make('span', 'cover-action-mark' + (failed ? ' cover-action-failed' : ''), failed ? '✗' : '✓');
        mark.setAttribute('aria-label', failed ? 'Failed' : 'Done');
        toggle.append(mark);
      }
      const recent = make('span', 'cover-action-recent');
      recent.append('last run ', time);
      toggle.append(' · ', recent);
    } else toggle.append('Run history');
    status.append(' · ', toggle);
    const next = JSON.stringify([runs, ctx.viewer, ctx.topicId, owner]);
    if (next !== key) display(row.contains(panel));
    key = next;
  }
  return { update, showFailure };
}
