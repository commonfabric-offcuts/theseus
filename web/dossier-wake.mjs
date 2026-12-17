import { broadcasts } from './at-names.mjs';

export function wakeScope(composer, editor) {
  return composer.callbacks.dossierWakeScope?.(editor.context.topicId);
}

export function broadcastWriting(draft) {
  if (broadcasts(draft.body)) return {};
  const prefix = draft.body ? '@everyone\n\n' : '@everyone ';
  const caret = draft.caret ?? { start: 0, end: 0 };
  return { body: prefix + draft.body,
    caret: { ...caret, start: caret.start + prefix.length, end: caret.end + prefix.length } };
}

// Read the complete dossier, including cards outside the loaded window.
// A late response cannot replace the audience of another draft.
export function wakeAudience(composer, editor, source, draft, names) {
  const scope = wakeScope(composer, editor);
  if (!scope?.enabled) {
    composer.dossierWakeRead = null;
    return null;
  }
  const topic_id = editor.context.topicId;
  const reply_to = draft.reply_to ?? (!source?.whisper && source?.topic_id === topic_id && editor.sourceRef?.kind === 'message'
    ? editor.sourceRef.id : undefined);
  // The audience of a new dossier depends on the roster. A reply also
  // follows changes to public history, including joins and edited asks.
  const key = JSON.stringify([topic_id, reply_to, scope.rosterRevision ?? scope.revision,
    reply_to ? scope.revision : null, names]);
  if (composer.dossierWakeRead?.key !== key || composer.dossierWakeRead.editor !== editor) {
    const request = { key, editor, value: null };
    composer.dossierWakeRead = request;
    const current = () => !composer.disposed && composer.editor === editor && composer.dossierWakeRead === request;
    void scope.read({ topic_id, addressees: names, ...(reply_to ? { reply_to } : {}) }, current).then(value => {
      if (!current()) return;
      request.value = value;
      composer.paintChoice();
      if (composer.input?.mentions?.open) composer.input.mentions.update();
    }).catch(() => {
      if (current()) {
        request.value = { enabled: true };
        composer.paintChoice();
      }
    });
  }
  const value = composer.dossierWakeRead.value ?? { enabled: true };
  return value.enabled ? { ...value, broadcast: broadcasts(draft.body) } : null;
}

export function broadcastChoice(composer) {
  const editor = composer.editor;
  if (!editor || editor.draft.whisper === true || !wakeScope(composer, editor)?.enabled) return null;
  const wake = composer.dossierWakeRead?.value;
  return wake?.enabled && composer.dossierWakeRead.editor === editor ? { count: wake.everyone } : null;
}
