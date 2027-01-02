import { isBusy } from '../../web/api.mjs';

// One backoff for the painted topic and outline in this tab. Each owner
// still checks its own cursors and folds arrivals into one follow-up pass.
// Rotate after a refusal so neither owner can starve the other.
export function refreshQueue(api) {
  const pending = new Set();
  let running, sleeping = false;
  async function drain() {
    sleeping = false;
    for (const turn of pending) {
      let answer, failed = false;
      try { answer = await turn.dispatch(); }
      catch (error) { answer = error; failed = true; }
      if (!pending.delete(turn)) continue; // navigation during dispatch
      if (isBusy(answer)) {
        pending.add(turn);
        turn.refused(answer);
        sleeping = true;
        return answer;
      }
      turn.finish(failed, answer);
    }
  }
  async function run() {
    if (running || !pending.size) return;
    running = new AbortController();
    const { signal } = running;
    try {
      await api.retryBusy(drain, signal, null, { read: true, current: () => pending.size > 0 });
    } catch (error) {
      if (!signal.aborted) {
        for (const turn of pending) turn.finish(true, error);
        pending.clear();
      }
    } finally {
      running = null;
      if (pending.size) void run();
    }
  }
  function enqueue(dispatch, signal, refused) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const turn = { dispatch, signal, refused, finish(failed, value) {
        signal.removeEventListener('abort', cancel);
        if (failed) reject(value);
        else resolve(value);
      } };
      function cancel() {
        pending.delete(turn);
        turn.finish(true, signal.reason);
        if (!pending.size) running?.abort();
      }
      signal.addEventListener('abort', cancel, { once: true });
      pending.add(turn);
      void run();
    });
  }
  return {
    owner(signal, warn) {
      // One deadline spans all the reads needed to confirm this refresh,
      // including continuations, a fresh opening and held messages.
      let timer;
      function refused(answer) {
        timer ??= setTimeout(() => warn(answer), 30000);
      }
      function finish() {
        clearTimeout(timer);
        timer = undefined;
      }
      signal.addEventListener('abort', finish, { once: true });
      // Only the shared loop owns the delay. Dispatch still goes through
      // the API's session check, background admission and transport bound.
      // A folder press can preempt transport without confirming the
      // outstanding list cursors. Keep the deadline with the owner.
      const forPass = pass => ({ signal: pass, readClass: 'background', quietBusy: true, retryBusy: false,
        whileBusy: () => !pass.aborted, readTurn: dispatch => enqueue(dispatch, pass, refused) });
      return { options: forPass(signal), forPass, finish };
    },
    retry(signal) {
      const turn = [...pending].find(row => row.signal === signal);
      if (!turn) return false;
      if (sleeping) {
        // Wake the same work, without cancelling any active transport.
        for (const other of [...pending]) {
          if (other !== turn) { pending.delete(other); pending.add(other); }
        }
        running.abort();
      }
      return true;
    },
  };
}
