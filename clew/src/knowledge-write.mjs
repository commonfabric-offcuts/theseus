import { fileAttachmentType, imageTypes } from '../../web/upload-state.mjs';
import { fileDigest } from '../../web/uploads.mjs';
import { webAddress } from './knowledge-data.mjs';

// Retain unconfirmed operations in the signed-in session even across Back.
// Reopening a topic can check the exact operation, never post a second copy.
const attempts = new WeakMap();
export function additions({ api, bootstrap, topicId, workspaceId, signal }, current) {
  const { authority_id, authority_epoch } = bootstrap.authority;
  const { instance_id, actor, limits } = bootstrap;
  const scope = JSON.stringify([instance_id, actor, authority_id, authority_epoch, workspaceId, topicId]);
  if (!attempts.has(api)) attempts.set(api, new Map());
  const pending = attempts.get(api);
  const target = { topic_id: topicId };
  const envelope = (kind, target, args, expected = {}, operation_id = crypto.randomUUID()) =>
    ({ v: 1, instance_id, operation_id, kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } } });
  function prepare(kind, value) {
    switch (kind) {
      case 'Page':
        return envelope('memory.create', { item_id: 'n-' + crypto.randomUUID().replaceAll('-', ''),
          owner_scope: { kind: 'topic', id: topicId } },
        { title: value.title, body: value.body, attachments: [], references: [] }, { item_revision: 0 });
      case 'Wiki':
        return envelope('wiki.create', target, { name: value.name, purpose: 'keeps', keeps: value.keeps,
          keeper_id: null, cadence: 'nightly', approve_first: false });
      case 'Fact':
        return envelope('knowledge.field_add', { page_id: value.page },
          { field: value.field, section: value.section, subject: value.subject, words: value.words, sources: [] });
      case 'Ask':
        return envelope('message.post', target,
          { body: value.body, intent: 'ask', addressees: [value.keeper], go_ahead: false });
      case 'Link': {
        const url = webAddress(value.url);
        if (!url) throw Error('Enter an http or https link without sign-in details.');
        return envelope('workspace.link_set', { workspace_id: workspaceId },
          { url: url.href, title: value.title, removed: false }, { link_revision: 0 });
      }
      case 'File': {
        const file = value.file;
        if (!file?.name || new TextEncoder().encode(file.name).length > limits.media_name_utf8_bytes ||
            !file.size || file.size > (imageTypes.has(file.type) ? limits.image_bytes : limits.media_file_bytes))
          throw Error('Choose a nonempty file within the attachment limits.');
        return envelope('message.post', target,
          { body: 'Added 1 file.', attachments: [{ id: crypto.randomUUID() }] });
      }
      default: throw Error('Unknown action.');
    }
  }
  function allowed() {
    if (!current() || bootstrap.actor !== actor || bootstrap.authority.authority_epoch !== authority_epoch ||
        bootstrap.authority.authority_id !== authority_id) throw Error('The session changed.');
  }
  async function send(attempt, command, file) {
    allowed();
    const opts = { signal, whileBusy: current };
    attempt.sent = true;
    const answer = file ? await api.upload(command, file, opts) : await api.command(command, opts);
    allowed();
    if (answer?.instance_id === instance_id && answer.operation_id === command.operation_id &&
        answer.kind === command.kind && answer.recorded === true) {
      if (answer.status === 'committed') return answer.result;
      if (answer.status === 'rejected') {
        pending.delete(scope);
        throw Error(answer.error?.message || 'This change was refused.');
      }
    }
    throw Error('Unconfirmed response.');
  }
  async function upload(attempt) {
    const { file, command } = attempt;
    const media_id = command.args.attachments[0].id, type = fileAttachmentType(file);
    if (!attempt.begin) {
      const sha256 = await fileDigest(file);
      const publish = envelope('media.publish', { media_id }, {}, { media_revision: 1 });
      attempt.begin = envelope('media.begin', { media_id },
        { name: file.name, content_type: type, size_bytes: file.size, sha256,
          publish_operation_id: publish.operation_id }, { media_revision: 0 });
      attempt.publish = publish;
    }
    if (!attempt.begun) {
      const result = await send(attempt, attempt.begin);
      if (result?.media_id !== media_id || result.media_revision !== 1 || result.state !== 'pending')
        throw Error('File preparation not confirmed.');
      attempt.begun = true;
    }
    const result = await send(attempt, attempt.publish, file.slice(0, file.size, type));
    if (result?.media_id !== media_id || result.media_revision !== 2 || result.state !== 'ready' ||
        result.name !== file.name || result.size_bytes !== file.size || result.content_type !== type ||
        result.sha256 !== attempt.begin.args.sha256) throw Error('Upload not confirmed.');
    attempt.ready = true;
  }
  async function submit(kind, value, draft) {
    allowed();
    const attempt = pending.get(scope) ?? { kind, command: prepare(kind, value), file: value.file, draft };
    if (attempt.kind !== kind || attempt.sending) throw Error('Resolve the earlier change first.');
    pending.set(scope, attempt);
    attempt.sending = true;
    try {
      if (attempt.file && !attempt.ready) await upload(attempt);
      const result = await send(attempt, attempt.command);
      const valid = kind === 'Page' ? result?.item_id === attempt.command.target.item_id && result.revision === 1 &&
        result.owner_scope?.kind === 'topic' && result.owner_scope.id === topicId :
        kind === 'Link' ? result?.workspace_id === workspaceId && result.link?.revision === 1 &&
          result.link.removed === false && webAddress(result.link.url)?.href === attempt.command.args.url :
        kind === 'Wiki' ? result?.wiki_id :
        kind === 'Fact' ? result?.fact_id && result.fact_revision === 1 :
        result?.topic?.id === topicId && result.message_id;
      if (typeof valid !== 'string' && valid !== true || !valid) throw Error('Result not confirmed.');
      pending.delete(scope);
      return result;
    } finally {
      // Lock during the file read. Only a request that may have gone out needs a retry.
      if (!attempt.sent) pending.delete(scope);
      attempt.sending = false;
    }
  }
  return { submit, pending: () => pending.get(scope) };
}
