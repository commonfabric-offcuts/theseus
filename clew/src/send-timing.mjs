import { ActionTimings, actionReporter, timingCall } from '../../web/action-timing.mjs';

// A trace follows one press. Even a queued report must still belong to
// this reader and to the copy of Clew which accepted the press.
export function sendClock({ api, bootstrap, confirmedBuild }, signal, build) {
  const current = () => !signal.aborted && !api.signedOut && !api.peopleChecking &&
    build && build === bootstrap.clew_build && build === confirmedBuild();
  let actions;
  return {
    begin() {
      if (!current()) return;
      if (!actions) {
        const instanceId = bootstrap.instance_id;
        const report = actionReporter({ instanceId, authority: () => bootstrap.authority,
          send: envelope => current() && api.command(envelope) });
        actions = new ActionTimings({ instanceId, build, report });
        signal.addEventListener('abort', () => actions.dispose({ departing: true }), { once: true });
      }
      const trace = actions.begin('send');
      // Correlate requests only within this 4 KB row. Repeating UUIDs
      // can evict the receipt when an opening also reads held messages.
      // Keep normal API URLs and leave operation and submission IDs out.
      let serial = 0;
      const mark = requestMarks(trace);
      return {
        requestId: () => 'r' + ++serial,
        wantsResourceTag: () => false,
        mark,
        count: name => trace.count(name),
        span: name => trace.span(name),
        paint: visible => confirmPaint(trace, actions, visible),
        finish: (...args) => trace.finish(...args),
        watch(owner) {
          trace.releaseObserver();
          if (trace.retired || trace.terminalAt !== undefined || !owner) return;
          const retire = () => trace.finish('incomplete', 'retired');
          if (owner.aborted) return retire();
          owner.addEventListener('abort', retire, { once: true });
          trace.onEnd = () => owner.removeEventListener('abort', retire);
        },
      };
    },
  };
}

// The 32-phase limit leaves room for five detailed requests. Keep the
// latest attempt per call so a busy response cannot displace its retry.
// Count all requests and retries, including additional pages of history.
function requestMarks(trace) {
  const latest = new Map([['submission.prepare', null], ['message.send', null], ['topic_opening', null]]);
  let read;
  return (name, fields = {}) => {
    if (trace.retired || trace.terminalAt !== undefined) return;
    const { request, call } = fields;
    // The API marks a read immediately before naming it at dispatch.
    if (name === 'followup_read') { read = request; return; }
    if (name === 'fetch_dispatch' && (latest.has(call) || latest.size < 5)) {
      const previous = latest.get(call);
      if (previous) trace.change(() => {
        const { phases } = trace.row;
        trace.row.phases = phases.filter(phase => phase.request !== previous);
        trace.row.dropped_phases += phases.length - trace.row.phases.length;
      });
      latest.set(call, request);
      if (request === read) trace.mark('followup_read', { request });
    }
    if (request && ![...latest.values()].includes(request)) {
      trace.change(() => { trace.row.dropped_phases += name === 'fetch_dispatch' && request === read ? 2 : 1; });
      return;
    }
    trace.mark(name, { ...fields, operation: null });
  };
}

// Begin before waiting for a prerequisite. A canceled wait never enters
// EditorSession, which normally accounts for failures after preparation.
export async function timeSend(clock, signal, send) {
  const timing = timingCall(clock, 'begin');
  timingCall(timing, 'watch', signal);
  try {
    const item = await send(timing);
    if (!item) timingCall(timing, 'finish', 'incomplete', 'cancelled');
    else if (item.status !== 'confirmed') timingCall(timing, 'finish', 'failed', 'refused');
    return item;
  } catch (error) {
    timingCall(timing, 'finish', 'failed', 'unknown');
    throw error;
  }
}

// The shared endpoint records its DOM mark immediately. Here a dialog
// can cover the message between layout and the next paint. Save the
// observation times and commit the marks only after seeing both frames.
function confirmPaint(trace, actions, visible) {
  const request = 'send_canonical_dom', times = [];
  function sample() {
    if (trace.retired || trace.terminalAt !== undefined) return;
    try {
      if (actions.frame && visible()) {
        times.push(actions.now());
        if (times.length < 3) return actions.frame(sample);
        trace.observedMark(request, times[0]);
        trace.observedMark('frame1', times[1], { request });
        trace.observedMark('frame2', times[2], { request });
        return trace.finish();
      }
    } catch { /* A missing observation cannot fail a read. */ }
    trace.finish('incomplete', 'unknown');
  }
  sample();
}

// Hit-test the message contents. The article also includes its margin,
// byline and unread divider, and may still exist after a retraction.
function onScreen(body, doc) {
  if (!body?.isConnected || doc.hidden || body.closest('[hidden]')) return false;
  const view = doc.defaultView, viewport = view.visualViewport;
  const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
  const box = body.getBoundingClientRect();
  const left = Math.max(x, box.left), right = Math.min(x + (viewport?.width ?? view.innerWidth), box.right);
  const top = Math.max(y, box.top), bottom = Math.min(y + (viewport?.height ?? view.innerHeight), box.bottom);
  // Match readingPlace's visible line. A strip of bubble padding can
  // pass the hit test even when every word or picture is out of view.
  if (bottom - top < Math.min(24, box.height) || right - left < Math.min(24, box.width)) return false;
  return right > left && bottom > top && body.contains(doc.elementFromPoint((left + right) / 2, (top + bottom) / 2));
}

export function sentCard(messages, sent, current) {
  if (!sent) return;
  const { timing, id } = sent;
  timingCall(timing, 'paint', () => {
    const item = id && current()?.get(id);
    if (!item || item.removal || item.withheld) return false;
    const card = messages.querySelector('.message-card[data-id="' + CSS.escape(id) + '"]');
    return onScreen(card?.querySelector('.message-words'), messages.ownerDocument);
  });
}
