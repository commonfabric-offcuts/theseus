import { CardDesignPicker } from './card-design-picker.mjs';

export function openCardRedesign(opener, item, context, save) {
  const doc = opener.ownerDocument;
  const make = (tag, className, words) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  };
  const dialog = make('dialog', 'card-redesign');
  const title = make('h2', '', 'Redesign this card');
  const mobile = make('div', 'design-picker-mobile');
  const panel = make('div', 'design-picker');
  const preview = make('div', 'design-picker-beside');
  const options = make('section', 'card-redesign-options');
  const controls = make('footer', 'compose-actions');
  const notice = make('p');
  const cancel = make('button', 'compose-send', 'Cancel');
  const apply = make('button', 'primary compose-send', 'Use design');
  title.id = 'card-redesign-title';
  dialog.setAttribute('aria-labelledby', title.id);
  notice.setAttribute('role', 'status');
  controls.append(cancel, apply);
  options.append(title, mobile, panel, notice, controls);
  dialog.append(options, preview);
  doc.body.append(dialog);
  const picker = new CardDesignPicker({ panel, mobile, preview });
  picker.update({ item, context, readOnly: false });
  let writing = false;
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (writing) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    picker.dispose();
    dialog.remove();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }, { once: true });
  apply.addEventListener('click', async () => {
    if (writing) return;
    writing = true;
    cancel.disabled = apply.disabled = true;
    const saveDesign = picker.selected;
    picker.update({ item, context, readOnly: true });
    try {
      await save(saveDesign);
      dialog.close();
    } catch (error) {
      notice.textContent = error.message;
      picker.update({ item, context, readOnly: false });
      cancel.disabled = apply.disabled = false;
    } finally { writing = false; }
  });
  dialog.showModal();
  return dialog;
}
