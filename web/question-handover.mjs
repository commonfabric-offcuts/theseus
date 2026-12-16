import { actorChoice } from './actor-names.mjs';

export function questionHandover(preview, instance, id) {
  const { agents, waiting_count: count, coordinator_id: coordinator } = preview ?? {};
  if (preview?.instance_id !== instance || preview.workspace_id !== id ||
      !Number.isSafeInteger(preview.unfollow_revision) || preview.unfollow_revision < 0 ||
      !Number.isSafeInteger(count) || count < 0 || !Array.isArray(agents) ||
      !agents.every(agent => typeof agent?.id === 'string' && agent.id))
    throw Error('Who can take these questions could not be confirmed.');

  const current = preview.stand_in;
  const choices = agents.map(agent => ({
    id: agent.id, name: actorChoice(agent, agents), coordinator: agent.id === coordinator,
  }));
  const selected = [current, preview.last_stand_in, coordinator].find(key => choices.some(agent => agent.id === key));
  return { choices, current, selected, count };
}

export function waitingQuestions(count, name) {
  if (!count || !name) return '';
  return count === 1 ? `1 question already waits on you here. ${name} will see it.` :
    `${count} questions already wait on you here. ${name} will see them.`;
}

export function fallbackWords(agent, coordinator) {
  if (!agent) return '';
  if (coordinator && coordinator.id !== agent.id) return `Questions ${agent.name} asks you go to ${coordinator.name}.`;
  return `Questions ${agent.name} asks you itself still reach you.`;
}

// A disclosure of real buttons lets even one long unbroken name wrap on phones.
export function handoverSheet(doc, title, changing, { choices, current, selected, count }) {
  const dialog = doc.createElement('dialog');
  dialog.className = 'question-handover';
  dialog.setAttribute('aria-labelledby', 'handover-heading');
  dialog.innerHTML = `<h2 id="handover-heading"></h2>
    <p>Questions to you in <strong></strong> go to</p>
    <details><summary></summary><div role="group" aria-label="Who gets questions"></div></details>
    <p role="status"></p><p class="handover-fallback"></p>
    <footer><button type="button" class="quiet">Cancel</button><button type="button" class="primary"></button></footer>`;
  dialog.querySelector('h2').textContent = changing ? 'Change who gets questions' : 'Unfollow';
  dialog.querySelector('strong').textContent = title;
  dialog.querySelector('p').hidden = !choices.length;
  const fallback = dialog.querySelector('.handover-fallback');
  const coordinator = choices.find(agent => agent.coordinator);
  const picker = dialog.querySelector('details'), summary = picker.querySelector('summary');
  const list = picker.querySelector('div'), status = dialog.querySelector('[role=status]');
  const submit = dialog.querySelector('.primary');
  submit.textContent = changing ? 'Save' : 'Unfollow';
  const label = agent => agent.name + (agent.coordinator ? ' (coordinator)' : '');
  const choose = id => {
    const agent = choices.find(choice => choice.id === id);
    selected = agent?.id;
    summary.textContent = agent ? label(agent) : 'Choose an agent';
    for (const button of list.children) button.setAttribute('aria-pressed', String(button.value === selected));
    status.textContent = choices.length ? waitingQuestions(count, agent?.name) : 'No agent here can take your questions, so they still reach you.';
    fallback.textContent = fallbackWords(agent, coordinator);
    picker.hidden = !choices.length;
    submit.disabled = choices.length ? !selected || (changing && selected === current) : changing;
  };
  for (const agent of choices) {
    const button = doc.createElement('button');
    button.type = 'button'; button.value = agent.id; button.textContent = label(agent);
    button.onclick = () => { choose(agent.id); picker.open = false; summary.focus(); };
    list.append(button);
  }
  choose(selected);
  // Escape belongs to this modal even when the phone rail is open behind it.
  dialog.onkeydown = event => { if (event.key === 'Escape') event.stopPropagation(); };
  const choice = new Promise(resolve => {
    dialog.querySelector('.quiet').onclick = () => dialog.close();
    submit.onclick = () => dialog.close('save');
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue === 'save' ? { selected } : null); };
  });
  doc.body.append(dialog);
  dialog.showModal();
  return { dialog, choice };
}
