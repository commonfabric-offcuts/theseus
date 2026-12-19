import { glyph } from './glyphs.mjs';
import { RailMenuCommands } from './rail-menu-commands.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';

const commands = new RailMenuCommands();
// Concurrent presses share one receipt, including its one opportunity to undo.
const announced = new WeakSet();
// Retain revision information only while a command or its Undo is live.
const pending = new Map();
const keyOf = (bootstrap, star) => JSON.stringify([bootstrap.instance_id, bootstrap.actor,
  bootstrap.authority.authority_id, bootstrap.authority.authority_epoch, star.topic_id, star.source_ref.id, star.attachment_id]);

export function observePictureStar(bootstrap, star) {
  if (!pending.size || !bootstrap?.authority) return;
  const entry = pending.get(keyOf(bootstrap, star));
  if (!entry || entry.revision > star.star_revision) return;
  if (entry.revision < star.star_revision || star.removal) entry.dismiss?.();
  entry.revision = star.star_revision;
  entry.removed = Boolean(star.removal);
}

export function pictureStar(source, attachment) {
  const state = source.image_stars?.find(item => item.attachment_id === attachment.id);
  if (!state || !Number.isSafeInteger(state.star_revision) || typeof state.starred !== 'boolean') return null;
  return { ...state, topic_id: source.topic_id, source_ref: source.source_ref, attachment };
}

const label = star => star.starred ? 'Unstar picture' : 'Star picture';

export function pictureStarItem(doc, handles, star, current, notice, paint) {
  const { instance_id, authority, actor } = handles.bootstrap;
  const { authority_id, authority_epoch } = authority;
  const target = { topic_id: star.topic_id, message_id: star.source_ref.id, attachment_id: star.attachment_id };
  const key = keyOf(handles.bootstrap, star);
  observePictureStar(handles.bootstrap, star);
  const valid = () => handles.current?.() !== false && handles.readable?.() !== false &&
    handles.bootstrap.instance_id === instance_id && handles.bootstrap.actor === actor &&
    handles.bootstrap.authority.authority_epoch === authority_epoch && handles.bootstrap.authority.authority_id === authority_id;
  async function change(before, undo = false) {
    if (!valid() || !undo && !current()) return;
    const starred = !before.starred;
    const publish = handles.captureImageStar?.(target.topic_id);
    const request = {
      v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'image.star', target,
      expected: { authority: { authority_id, authority_epoch }, star_revision: before.star_revision }, args: { starred },
    };
    const entry = pending.get(key) ?? { revision: before.star_revision, flights: 0 };
    pending.set(key, entry);
    entry.flights++;
    const release = () => {
      if (!entry.flights && !entry.dismiss && pending.get(key) === entry) pending.delete(key);
    };
    try {
      const { result } = await commands.send(handles, request);
      if (!valid()) return;
      if (result?.starred !== request.args.starred || !Number.isSafeInteger(result.star_revision) ||
          Object.keys(target).some(key => result[key] !== target[key])) throw Error('The picture star could not be confirmed.');
      const next = { ...star, ...result, star: result.star_revision };
      if (entry.revision > next.star_revision || entry.removed && !star.removal) return;
      if (paint && (!current() || paint(next) === false)) return;
      if (announced.has(result)) return;
      announced.add(result);
      publish?.(next);
      observePictureStar(handles.bootstrap, next);
      if (undo || !result.changed || entry.dismiss) return;
      entry.dismiss = showDossierUndo(doc, result.starred ? 'Starred picture' : 'Unstarred picture',
        star.removal ? null : () => change(next, true), undefined, 'Undo', {
          removed: () => { entry.dismiss = null; release(); },
        });
    } catch (error) {
      if (valid()) notice(error.message);
    } finally {
      entry.flights--;
      release();
    }
  }
  return { label: label(star), glyph: 'star', act: () => change(star) };
}

// A window and a picture page can both step to another attachment in place.
// Bind each press and its completion to the particular picture it displayed.
export function paintPictureStar(button, handles, media, current, notice, page = false) {
  const star = media && pictureStar(media.source, media.attachment);
  button.hidden = !star;
  if (!star) { button.onclick = button.pictureStar = null; return; }
  const doc = button.ownerDocument;
  const paint = state => {
    const previous = button.pictureStar;
    if (previous && previous.topic_id === state.topic_id && previous.attachment_id === state.attachment_id &&
        previous.source_ref.id === state.source_ref.id && previous.star_revision > state.star_revision) return false;
    button.pictureStar = state;
    button.title = label(state);
    button.setAttribute('aria-label', label(state));
    button.setAttribute('aria-pressed', String(state.starred));
    button.replaceChildren(page ? state.starred ? '★ Starred' : '☆ Star' : state.starred ? '★' : glyph('star', doc, 15));
    const item = pictureStarItem(doc, handles, state, current, notice, paint);
    button.onclick = item.act;
  };
  paint(star);
}
