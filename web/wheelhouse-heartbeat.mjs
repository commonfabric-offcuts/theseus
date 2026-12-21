import { glyph } from './glyphs.mjs';
import { clock, timeNode } from './times.mjs';

const choices = [
  ['hand', 'By hand', 'Only when someone presses Update now'],
  ['after_activity', 'After activity', 'Rewrites once something new has happened, at most hourly'],
  ['morning', 'Every morning', 'A fresh one at 7 AM, if anything moved'],
];

export function nextUpdate(node, doc, heartbeat) {
  const line = node('span', 'wh-next');
  if (heartbeat?.cadence === 'hand') line.textContent = 'Updates by hand';
  else if (heartbeat?.cadence === 'morning') line.textContent = 'Next update at 7 AM Pacific if anything moved';
  else {
    const due = heartbeat?.next_due_ms;
    if (due && due > clock.now()) line.append('Next update after new activity, not before ', timeNode(due, doc));
    else line.textContent = 'Next update after new activity…';
  }
  return line;
}

export function heartbeatControl(node, doc, top, heartbeat, context) {
  const { cadence, can_change, writer_id, coordinator } = heartbeat;
  const selected = choices.findIndex(([value]) => value === cadence);
  if (selected < 0) return;
  const label = choices[selected][1] + (cadence === 'after_activity' ? ' · hourly' : '');
  if (!context.workspaceId && can_change === false) {
    top.append(node('span', 'wh-cadence-label', label));
    return;
  }
  const topic = Boolean(context.topicId);
  const chip = node('button', 'wh-heartbeat');
  chip.type = 'button';
  chip.dataset.whFocus = 'heartbeat';
  chip.setAttribute('aria-haspopup', 'menu');
  chip.setAttribute('aria-expanded', 'false');
  const setSaving = saving => {
    chip.setAttribute('aria-disabled', String(saving));
    chip.setAttribute('aria-busy', String(saving));
    const description = topic ? (saving ? 'Saving summary schedule…' : 'Summary updates · ' + label)
      : (saving ? 'Saving Wheelhouse schedule…' : 'Wheelhouse updates · ' + label);
    chip.setAttribute('aria-label', description);
  };
  setSaving(context.savingCadence);
  chip.append(glyph('heartbeat', doc, 15), node('span', 'wh-heartbeat-label', label));
  top.append(chip);

  const close = (focus = false) => {
    if (!menu) return;
    listeners.abort();
    menu.remove();
    menu = null;
    chip.setAttribute('aria-expanded', 'false');
    if (focus) chip.focus({ preventScroll: true });
  };
  let menu, listeners;
  const open = (index = selected) => {
    if (menu || !chip.isConnected || !context.current() || chip.getAttribute('aria-disabled') === 'true') return;
    listeners = new AbortController();
    chip.setAttribute('aria-expanded', 'true');
    const heading = topic ? 'Keep this summary current' : 'Keep this Wheelhouse current';
    menu = node('div', 'wh-heartbeat-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', heading);
    menu.append(node('div', 'wh-label', heading));
    const buttons = choices.map(([value, name, detail], i) => {
      const button = node('button', 'wh-cadence');
      button.type = 'button';
      button.tabIndex = -1;
      button.dataset.whFocus = 'cadence-' + value;
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(i === selected));
      button.setAttribute('aria-disabled', String(!can_change));
      const check = node('span', 'wh-check', i === selected ? '✓' : '');
      check.setAttribute('aria-hidden', 'true');
      const text = node('span', '', name);
      text.append(node('small', '', detail));
      button.append(check, text);
      button.onclick = () => {
        if (!button.isConnected || !can_change || !context.current()) return;
        close(true);
        if (i !== selected || (topic && heartbeat.revision === 0)) context.setCadence(value);
      };
      menu.append(button);
      return button;
    });
    const writer = node('div', 'wh-writer', writer_id ? 'Writer: ' + context.nameOf(writer_id) : 'No writer available');
    if (writer_id) writer.append(node('small', '', coordinator ? "The outcome’s coordinator" :
      topic ? 'Wrote the latest summary' : 'Wrote the latest Wheelhouse'));
    menu.append(writer);
    menu.onkeydown = event => {
      const i = buttons.indexOf(doc.activeElement);
      const at = { ArrowDown: (i + 1) % buttons.length, ArrowUp: (i + buttons.length - 1) % buttons.length,
        Home: 0, End: buttons.length - 1 };
      if (event.key === 'Escape') close(true);
      else if (Object.hasOwn(at, event.key)) buttons[at[event.key]].focus();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const outside = event => {
      if (!chip.contains(event.target) && !menu.contains(event.target)) close();
    };
    for (const type of ['pointerdown', 'focusin']) doc.addEventListener(type, outside,
      { capture: true, signal: listeners.signal });
    top.append(menu);
    buttons[index].focus({ preventScroll: true });
    menu.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  chip.onclick = () => menu ? close(true) : open();
  chip.onkeydown = event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    open(event.key === 'ArrowDown' ? 0 : choices.length - 1);
  };
  return { close, setSaving, restore(key) {
    const index = choices.findIndex(([value]) => key === 'cadence-' + value);
    if (index >= 0) open(index);
  } };
}
