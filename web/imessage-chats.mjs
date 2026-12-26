// The ordinary Ask carries no addresses. Fetch its private details only for
// the signed-in recipient, and let Core fence every press on digest and seq.
const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function when(ms) {
  const date = new Date(ms);
  return date.toDateString() === new Date().toDateString() ? clock(ms) + ' today'
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const firstSeen = chat => new Date(chat.first_seen_ms).toLocaleString([], {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const guests = chat => chat.members.filter(m => !m.owner).map(m => m.label).join(', ');
const namedGuest = chat => chat.display_name ? ' · with ' + guests(chat) : '';
const tooMany = agent => `${agent} reads chats with you and one other person for now.`;
const pending = chat => ['approved', 'stopping'].includes(chat.state) || chat.greeting === 'sending';
const retryable = chat => chat.state === 'failed' && ['reader_not_ready', 'write_failed'].includes(chat.error);
const canStart = chat => retryable(chat) || ['asked', 'declined', 'stopped'].includes(chat.state);
const blocked = chat => Boolean(chat.lookalike && canStart(chat));
const chatName = chat => chat.display_name || 'Chat with ' + guests(chat);

export function question(chat, agent) {
  if (chat.members.length !== 2) return tooMany(agent);
  if (chat.changed) return `Members changed in ${chatName(chat)}. Read this chat?`;
  const group = chat.display_name ? ' · ' + chat.display_name : ' with ' + guests(chat);
  return `${agent} was added to a group chat${group}`;
}

export function statusWords(chat, agent, settings = false) {
  const guest = settings ? namedGuest(chat) : '';
  const seen = settings ? ' · first seen ' + firstSeen(chat) : '';
  if (blocked(chat) && (settings || chat.state !== 'declined')) {
    const reason = {
      reading: "Looks the same as a chat " + agent + " already reads, so reading can't start. Stop that one in Settings › Group chats.",
      candidate: "Looks the same as another chat, so reading can't start. To choose one, remove " + agent + " from the other in Messages.",
      absent: "This chat is no longer available.",
    }[chat.lookalike];
    if (!settings) return reason;
    const state = { stopped: 'Stopped', failed: "Couldn't start reading" }[chat.state] || 'Not now';
    return state + guest + seen + '. ' + reason;
  }
  if (chat.state === 'applied') {
    const time = clock(chat.applied_ms);
    if (settings) return 'Reading' + guest + ' · since ' + time + seen;
    const greeting = {
      uncertain: 'The hello may not have sent. Check Messages.',
      refused: "Couldn't say hello.",
      ambiguous: "Couldn't say hello: two chats with the same people",
    }[chat.greeting];
    return 'Reading since ' + time + (greeting ? ' · ' + greeting : '');
  }
  if (chat.state === 'failed') {
    const reason = {
      candidate_gone: `the chat changed or ${agent} left it.`,
      digest_mismatch: 'the members changed. A new request is coming.',
      not_enrolled: `${agent} isn't set up to text you yet.`,
      too_many_members: tooMany(agent),
      reader_not_ready: "the Mac reader isn't running. Try again in a minute.",
      write_failed: "the Mac couldn't save the change. Try again.",
    }[chat.error];
    return "Couldn't start reading" + guest + seen + (settings ? ' · ' : ': ') + reason;
  }
  if (pending(chat)) return 'Setting up…' + guest + seen;
  if (chat.state === 'stopped') return 'Stopped' + guest + ' · stopped ' + when(chat.at_ms) + seen;
  if (settings) return 'Not now' + guest + seen;
  if (chat.state === 'asked') return '';
  return chat.members.length === 2
    ? 'Not now. Nothing was read or sent. You can change this in Settings › Group chats.'
    : 'Not now';
}

function node(doc, tag, className, words = '') {
  const el = doc.createElement(tag);
  el.className = className;
  el.textContent = words;
  return el;
}

async function read(owner, args) {
  const result = await owner.api.view('imessage_chats', args, { readClass: 'foreground' });
  if (result?.instance_id !== owner.instanceId || !Array.isArray(result.chats)) throw Error('Couldn’t load group chats.');
  return result;
}

async function change(owner, { alias, digest, seq }, action, greet = false) {
  const key = JSON.stringify(['chat', alias, seq, action, greet]);
  return owner.review(key, 'imessage_chat.change', { alias, digest }, { action, greet }, { chat_seq: seq },
    receipt => receipt.result?.seq === seq + 1);
}

function stateLine(line, chat, agent, settings) {
  line.textContent = statusWords(chat, agent, settings);
  line.classList.toggle('chat-reading', chat.state === 'applied');
}

export async function bindChatAsk(group, row, owner, current, buttons, card) {
  const doc = group.ownerDocument;
  const body = node(doc, 'div', 'chat-consent'), line = node(doc, 'span', 'chat-state', 'Loading group chat…');
  line.setAttribute('role', 'status');
  group.prepend(body);
  group.append(line);
  const [primary, decline] = buttons;
  let chat, agent, busy = false, hello;
  const live = () => owner.current() && current() && group.isConnected;
  function finish() {
    card?.hold?.(false);
    if (live()) card?.finish?.();
  }
  function details() {
    const checked = hello?.checked ?? true;
    hello = null;
    body.replaceChildren();
    primary.querySelector('.ask-choice-label').textContent = chat.members.length === 2 ? 'Read this chat' : 'Dismiss';
    const title = question(chat, agent);
    group.setAttribute('aria-label', title);
    if (card) card.heading.textContent = title;
    else body.append(node(doc, 'strong', 'chat-title', title));
    if (chat.members.length !== 2) return;
    for (const member of chat.members) {
      const name = node(doc, 'div', 'chat-member');
      name.append(node(doc, 'strong', '', member.owner ? 'You' : member.label));
      if (!member.owner) name.append(' · not in Theseus, no access');
      body.append(name);
    }
    body.append(node(doc, 'div', 'chat-seen', 'First seen ' + firstSeen(chat)),
      node(doc, 'div', 'chat-terms', 'Reads only texts sent after reading starts, nothing earlier. Answers only when asked. Says only what everyone here may see.'));
    if (blocked(chat)) return;
    if (chat.ambiguous) {
      body.append(node(doc, 'div', 'chat-terms', `Same people as another chat. ${agent} can read it but can't reply until only one is left.`));
    } else if (chat.state === 'asked') {
      const label = node(doc, 'label', 'chat-hello');
      hello = doc.createElement('input');
      hello.type = 'checkbox';
      hello.checked = checked;
      hello.onchange = () => {
        primary.querySelector('.ask-choice-label').textContent = hello.checked ? 'Read and say hello' : 'Read this chat';
      };
      hello.onchange();
      label.append(hello, 'Say hello in the chat');
      body.append(label, node(doc, 'em', 'chat-quote', `“${agent} is reading this chat from now on.”`));
    }
  }
  async function load(conflict = false) {
    try {
      const result = await read(owner, { ask_id: row.ask_id });
      // Phone rows are built before their sheet is opened. Fill a detached
      // row for this owner, but require the attached, current row for presses.
      if (!owner.current() || (chat && !live())) return;
      const [next] = result.chats;
      if (!next || next.ask_id !== row.ask_id || (chat && chat.digest !== next.digest)) throw Error();
      const redraw = !chat || chat.lookalike !== next.lookalike || (conflict && next.state === 'asked' && next.seq !== chat.seq);
      chat = next;
      agent = result.agent;
      if (redraw) details();
      stateLine(line, chat, agent, false);
      const waiting = chat.state === 'asked';
      if (conflict && redraw && waiting && !blocked(chat)) line.textContent = 'This chat changed. Check it and choose again.';
      for (const chip of group.querySelectorAll('button')) chip.disabled = !waiting;
      primary.hidden = blocked(chat);
      if (primary.hidden) primary.disabled = true;
      if (hello) hello.disabled = !waiting;
      if (pending(chat)) doc.defaultView.setTimeout(() => { if (live()) void load(); }, 1500);
      else if (retryable(chat) && !blocked(chat)) {
        primary.querySelector('.ask-choice-label').textContent = 'Try again';
        primary.querySelector('.ask-choice-suffix').textContent = '';
        primary.disabled = false;
        if (decline) decline.hidden = true;
      } else if (!waiting) doc.defaultView.setTimeout(finish, chat.error || chat.greeting && chat.greeting !== 'sent' ? 15000 : 5000);
    } catch {
      line.textContent = 'Couldn’t check this chat. Open Group chats in Settings.';
      card?.hold?.(false);
    }
  }
  async function press(event, action) {
    event.stopPropagation();
    if (!chat || busy || !live() || (action === 'approve' && blocked(chat))) return;
    busy = true;
    card?.hold?.(true);
    for (const chip of group.querySelectorAll('button')) chip.disabled = true;
    if (hello) hello.disabled = true;
    line.textContent = action === 'decline' ? 'Saving…' : 'Setting up…';
    try {
      await change(owner, chat, action, action === 'approve' && Boolean(hello?.checked));
      if (live()) await load();
    } catch (error) {
      card?.hold?.(false);
      if (error?.code === 'REVISION_CONFLICT' && live()) await load(true);
      else line.textContent = 'Couldn’t confirm the change. Check Group chats in Settings.';
    } finally { busy = false; }
  }
  primary.onclick = event => press(event, decline ? 'approve' : 'decline');
  if (decline) decline.onclick = event => press(event, 'decline');
  await load();
}

const pages = new WeakMap();
export async function showGroupChats(page, owner, visible) {
  const doc = page.ownerDocument, token = {};
  pages.set(page, token);
  const live = () => pages.get(page) === token && visible() && owner.current();
  const intro = node(doc, 'div', 'chat-intro', 'Loading group chats…');
  page.replaceChildren(intro);
  async function load() {
    const chats = [];
    let after, agent;
    try {
      do {
        const result = await read(owner, after ? { after } : {});
        if (!live()) return;
        chats.push(...result.chats);
        after = result.after;
        agent = result.agent;
      } while (after);
    } catch {
      if (live()) intro.textContent = 'Couldn’t load group chats. Open Settings to try again.';
      return;
    }
    intro.textContent = agent ? `Group chats ${agent} is in. ${agent} reads a chat only after you say so here or in For you.`
      : 'No group chats are set up for this account.';
    const rows = chats.filter(chat => chat.members.length === 2).sort((a, b) => b.first_seen_ms - a.first_seen_ms);
    const entries = rows.map(chat => {
      const entry = node(doc, 'div', 'chat-setting');
      entry.append(node(doc, 'strong', '', chatName(chat)));
      const line = node(doc, 'span', 'chat-state');
      line.setAttribute('role', 'status');
      stateLine(line, chat, agent, true);
      const stop = chat.state === 'applied';
      if (stop || (canStart(chat) && !blocked(chat))) {
        const button = node(doc, 'button', 'chat-action', stop ? 'Stop reading' : retryable(chat) ? 'Try again' : 'Read this chat');
        button.type = 'button';
        button.onclick = async () => {
          if (!live() || button.disabled) return;
          button.disabled = true;
          line.textContent = 'Setting up…' + namedGuest(chat) + ' · first seen ' + firstSeen(chat);
          try {
            await change(owner, chat, stop ? 'stop' : 'approve');
            if (live()) await showGroupChats(page, owner, visible);
          } catch (error) {
            if (error?.code === 'REVISION_CONFLICT' && live()) await showGroupChats(page, owner, visible);
            else line.textContent = 'Couldn’t confirm the change. Reopen Group chats to check.' + namedGuest(chat);
          }
        };
        entry.append(button);
      }
      entry.append(line);
      return entry;
    });
    page.replaceChildren(intro, ...entries);
    if (rows.some(pending)) doc.defaultView.setTimeout(() => { if (live()) void load(); }, 1500);
  }
  await load();
}
