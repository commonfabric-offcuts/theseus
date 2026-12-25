// Only for positive native setups. Refusal tests use the raw fixture control.
// ui_http sends a draft from the first message by default. Its whole_topic
// path posts post_args directly, without copying draft fields.
const person = id => id === 'person' || id === 'fixture-person' || id === 'fixture-other-person' ||
  /^p-[0-9a-f]{32}$/.test(id);

export function seedMessage(control, request) {
  const { sender, whole_topic, post_args = {} } = request;
  if (person(sender) || request.refusable || request.unsent) return control(request);
  const fields = whole_topic ? post_args : request;
  // The implicit source is the first message in t1. In a different
  // destination Core treats that draft as the start of a new subject.
  const implicit = !whole_topic && request.source !== 'topic' && (request.topic_id ?? 't1') === 't1';
  const reply = fields.reply_to || implicit;
  const basis = reply
    ? ('reply_passage' in fields ? {} : { reply_without_quote: 'Responding to the entire message.' })
    : { divergence_reason: 'Separate subject for this browser fixture.' };
  // Keep long geometry samples intact. Only message.post accepts a length
  // reason here. Never replace a draft carrying media or a selected passage.
  const long = request.body.length > 600 && fields.addressees?.some(person);
  const longFields = long ? { long_reason: 'The browser check measures long, clipped text.' } : {};
  // Explicit fields (including invalid ones) always win.
  if (whole_topic) return control({ ...request, post_args: { ...basis, ...longFields, ...fields } });
  if (long && !request.attachments && !request.whisper && !request.design && !request.legacy_reason_1025 &&
      !['reply_passage', 'exchange', 'no_exchange', 'continues', 'ask_wait', 'go_ahead', 'blocks', 'subjects']
        .some(key => key in request) && (!reply || request.reply_to)) {
    const { addressees, intent = 'tell', reply_to, reply_without_quote, divergence_reason, ...rest } = { ...basis, ...request };
    return control({ ...rest, whole_topic: true, post_args: { ...longFields, addressees, intent,
      reply_to, reply_without_quote, divergence_reason } });
  }
  return control({ ...basis, ...request });
}

export function question(actor, text, options, root_id = null) {
  return { intent: 'ask', addressees: [actor], ask_wait: { root_id, cover_revision: 0, questions: [
    { actor_id: actor, text, options, default: options[0], reason: null }
  ] } };
}

// A new Ask on a fresh dossier, or the first Ask replying to its root.
// Use message.post so the choices travel with the actual Ask.
export function seedAsk(control, { operation_id, topic_id, sender, member, body, reply_to, blocks }, actor, options) {
  return seedMessage(control, { method: 'agent_message', operation_id, topic_id, sender, member, body, whole_topic: true,
    post_args: { ...question(actor, body.split('\n')[0], options, reply_to), reply_to, blocks } });
}

// Keep the original incoming-message order, then let the fixture seed its
// Notebook and unrelated changes. The Python batch accepts no post fields.
let batch = 0;
export async function seedIncoming(control, { messages, ...rest }) {
  const prefix = `native-incoming-${++batch}`;
  const message_ids = [];
  for (let n = 0; n < messages; n++) {
    const sent = await seedMessage(control, { method: 'agent_message', operation_id: `${prefix}-${n}`,
      topic_id: rest.topic_id, source: rest.source, body: `Incoming fixture message ${n}` });
    message_ids.push(sent.result.message_id);
  }
  return { ...await control(rest), message_ids };
}

// Use the isolated fixture's public command endpoint for setup that needs a
// specific revision or read range. Preserve the same authority as the page.
export async function fixtureCommand(facts, operation_id, kind, target, args, expected = {}) {
  const headers = { Authorization: `Bearer ${facts.token}`, Origin: facts.origin, 'Content-Type': 'application/json' };
  const { instance_id, authority: { authority_id, authority_epoch } } =
    await (await fetch(facts.origin + '/api/bootstrap', { headers })).json();
  const receipt = await (await fetch(facts.origin + '/api/command', { method: 'POST', headers,
    body: JSON.stringify({ v: 1, instance_id, operation_id, kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } } }) })).json();
  if (receipt.status !== 'committed') throw new Error(JSON.stringify(receipt));
  return receipt.result;
}

// The default t1 was opened by a person. A piece needs an agent's topic.
// Make the fixture agent a team member even when the case runs alone.
export async function pieceTopic(control, facts, id, title) {
  const target = { workspace_id: 'w1' };
  const { workspace } = await control({ method: 'agent_view', actor: facts.actor, name: 'workspace', args: target });
  await fixtureCommand(facts, id + '-team', 'workspace.member_set', target,
    { actor_id: facts.agent, present: true }, { workspace_revision: workspace.version });
  await control({ method: 'navigation_topics', topics: [{ id, title, sender: facts.agent, participants: [facts.actor] }] });
  return id;
}
