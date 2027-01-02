import { OpeningVisibility, TopicOpeningTiming, actionReporter } from '../../web/action-timing.mjs';
import { reportFailedOpening } from '../../web/topic-opening.mjs';

// Use the running module's immutable URL. The original page has its own
// stamp at /api/build, which says nothing about this module.
export const build = new URL(import.meta.url).pathname.match(/^\/b\/([0-9a-f]{20})\/app\.mjs$/)?.[1];

export function observeVisibility(doc, win, signal) {
  const visibility = new OpeningVisibility(doc, win);
  doc.addEventListener('visibilitychange', event => {
    visibility.record(event.timeStamp ?? win.performance.now(), doc.visibilityState);
  }, { signal });
  return visibility;
}

export class ClewOpening extends TopicOpeningTiming {
  constructor(kind, visibility) {
    super(kind, { doc: document, visibility });
    this.modulesRan(kind === 'cold' ? import.meta.url : null);
  }

  // Include failed attempts without disclosing a refused destination.
  // The shared recorder gives up if a later session changes the build.
  finish({ send, ...options }) {
    super.finish({ ...options, build, send: row => send({ ...row, page: 'clew' }) });
  }

  report({ api, bootstrap, confirmedBuild }, signal, opening, error) {
    const current = () => api.openingTiming === this && !signal.aborted && !api.signedOut && !api.peopleChecking &&
      Boolean(build) && build === bootstrap.clew_build && build === confirmedBuild();
    if (!current() || this.finished) return;
    if (error) {
      const shell = { build, get confirmedBuild() { return confirmedBuild(); } };
      return reportFailedOpening(this, api, { ...bootstrap, build }, error, current, shell);
    }
    const report = actionReporter({ instanceId: bootstrap.instance_id,
      send: envelope => api.command(envelope), authority: () => bootstrap.authority });
    this.finish({ topicId: opening.header.topic.id, messageCount: opening.header.summary.message_count,
      serverBuild: bootstrap.clew_build, confirmedBuild, current, send: row => report([row], row.id) });
  }
}
