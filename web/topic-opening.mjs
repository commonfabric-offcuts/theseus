import { checkedView, readFailure, scopedChangesPage, supportsAdmission } from './freshness.mjs';
import { actionReporter } from './action-timing.mjs';
import { attemptOf, isReadCancellation, sessionRefused } from './api.mjs';
import { topicLinkNeedsLookup } from './topic-link-route.mjs';
import { displayView } from './read-notices.mjs';

const OPENING_DOSSIERS = 8;
// Core includes a root, up to two recent replies, and one moved reply per dossier.
const OPENING_CARDS = OPENING_DOSSIERS * 4;

export function openingTopic(route, confirmedTopicId = null) {
  if (route?.kind !== 'topic' || topicLinkNeedsLookup(route, confirmedTopicId)) return null;
  const keys = Object.keys(route);
  if (keys.includes('message')) return typeof route.message === 'string' && route.message &&
    [undefined, true, 'dossier', 'ask', 'waiting', 'preview', 'question', 'cover'].includes(route.land) &&
    keys.every(key => ['kind', 'id', 'message', 'land'].includes(key)) ? route.id : null;
  // These two actions run after admission on the ordinary topic page.
  // Neither can be combined with a page, landing address, or menu choice.
  if (keys.includes('act')) return ['topic-write', 'topic-rename'].includes(route.act) &&
    keys.every(key => ['kind', 'id', 'act'].includes(key)) ? route.id : null;
  return keys.every(key => ['kind', 'id', 'at', 'page'].includes(key)) ? route.id : null;
}

export function answerDismissalArgs(bootstrap, dismissals) {
  const key = JSON.stringify([bootstrap.instance_id, bootstrap.actor, bootstrap.authority]);
  return dismissals?.key === key && dismissals.answers?.size
    ? { dismissed_answers: Object.fromEntries(dismissals.answers) } : {};
}

export async function readTopicOpening(api, bootstrap, topicId, options, dismissals, messageId = null, rememberedIds) {
  if (!topicId || !supportsAdmission(bootstrap)) return null;
  let answer;
  try {
    const args = { topic_id: topicId, ...answerDismissalArgs(bootstrap, dismissals) };
    if (messageId !== null) args.message_id = messageId;
    if (rememberedIds?.length) args.remembered_message_ids = rememberedIds;
    answer = checkedView(await displayView(api, 'topic_opening', args, options), bootstrap.instance_id);
    // A reader with its own recovery policy must see refusals before
    // confirmation turns an unusable snapshot into a plain null.
    if (options?.propagateOpeningErrors) {
      for (const part of [answer.header, answer.feed, answer.topic_changes, answer.actor_changes, answer.landing]) {
        if (part?.error) checkedView(part, bootstrap.instance_id);
      }
    }
  } catch (error) {
    if (options?.propagateOpeningErrors) throw error;
    // An earlier server or full page can still open
    // through the ordinary reads. An access refusal follows the page's guard.
    const code = error.details?.error?.code ?? error.code;
    if (code === 'DATABASE_BUSY') {
      api.openingTiming?.busyFallback?.();
      return null;
    }
    if (['UNKNOWN_VIEW', 'INVALID_ARGUMENT', 'VIEW_TOO_LARGE', 'INVALID_FRESHNESS_VIEW'].includes(code)) return null;
    throw error;
  }
  const opening = confirmTopicOpening(answer, bootstrap, topicId, messageId);
  if (opening && rememberedIds?.length && answer.remembered) opening.remembered = answer.remembered;
  return opening;
}

// Record only authenticated terminal attempts. The refused destination is
// deliberately absent, so the observation belongs solely to this reader.
export function reportFailedOpening(timing, api, bootstrap, error, current, shell) {
  const attempt = attemptOf(error);
  if (!timing?.reads.some(read => read.transport?.tries) || !api || !bootstrap?.actor || !bootstrap.authority ||
      api.signedOut || !current() || sessionRefused(attempt) || attempt?.cancelled ||
      isReadCancellation(error) || isReadCancellation(attempt?.cause)) return;
  const status = attempt?.status;
  const failure = readFailure(error);
  if (['authority', 'reconnect', 'superseded'].includes(failure.kind)) return;
  const outcome = failure.kind === 'forbidden' || status >= 400 && status < 500 ? 'refused' : 'failed';
  const report = actionReporter({
    instanceId: bootstrap.instance_id,
    send: envelope => api.command(envelope),
    authority: () => bootstrap.authority,
  });
  timing.finish({ outcome, build: bootstrap.build ?? 'unversioned',
    serverBuild: bootstrap.build, confirmedBuild: () => shell?.build === bootstrap.build ? shell?.confirmedBuild : null,
    current: () => !api.signedOut && current(), send: row => report([row], row.id) });
}

function openingPipeline(row, instance, workspace) {
  if (!row || row.error || row.instance_id !== instance || row.workspace_id !== workspace) return null;
  const pipeline = row.pipeline;
  return pipeline === null || (typeof pipeline?.title === 'string' && Number.isSafeInteger(pipeline.asks) && pipeline.asks >= 0 &&
    (pipeline.work === null || typeof pipeline.work?.observed === 'boolean')) ? row : null;
}

export function confirmTopicOpening(answer, bootstrap, topicId, messageId = null) {
  try {
    checkedView(answer, bootstrap.instance_id);
    const header = checkedView(answer.header, bootstrap.instance_id);
    const feed = checkedView(answer.feed, bootstrap.instance_id);
    const checkpoint = scopedChangesPage(answer.topic_changes, bootstrap, { kind: 'topic', id: topicId });
    const actor = scopedChangesPage(answer.actor_changes, bootstrap, { kind: 'actor', id: bootstrap.actor });
    if (answer.topic_id !== topicId || header.topic?.id !== topicId || !['topic', 'conversation'].includes(header.topic.kind) ||
        typeof header.topic.workspace_id !== 'string' || header.summary?.topic_id !== topicId ||
        !Array.isArray(header.participants) || feed.topic_id !== topicId ||
        !Array.isArray(feed.dossiers) || feed.dossiers.length > OPENING_DOSSIERS ||
        !Array.isArray(feed.items) || feed.items.length > OPENING_CARDS ||
        feed.items.some(item => item?.topic_id !== topicId) ||
        header.topic.version !== checkpoint.covered_versions.topic ||
        header.topic.version !== feed.relevant_versions?.topic || checkpoint.checkpoint.after_seq !== actor.checkpoint.after_seq) return null;
    const landing = answer.landing;
    if (messageId !== null) {
      checkedView(landing, bootstrap.instance_id);
      if (!Number.isSafeInteger(answer.commit_seq) || answer.commit_seq < 0 ||
          landing.topic_id !== topicId || landing.source_ref?.kind !== 'message' || landing.source_ref.id !== messageId ||
          !Number.isSafeInteger(landing.seq) || landing.seq < 1 ||
          typeof landing.dossier?.root_id !== 'string' || !landing.dossier.root_id) return null;
    }
    const editor = answer.editor;
    if (editor !== null && (editor?.instance_id !== bootstrap.instance_id || editor.source_ref?.kind !== 'topic' ||
        editor.source_ref.id !== topicId || editor.destination?.topic_id !== topicId)) return null;
    return { header, feed, landing: messageId === null ? null : landing, checkpoint: checkpoint.checkpoint, actorCheckpoint: actor.checkpoint,
      notebookVersion: checkpoint.covered_versions.notebook, commit: answer.commit_seq, editor, replyEditor: answer.reply_editor,
      marks: answer.marks, // Marks validates this page just like a standalone read.
      pipelineRow: openingPipeline(answer.pipeline_row, bootstrap.instance_id, header.topic.workspace_id) };
  } catch {
    return null;
  }
}
