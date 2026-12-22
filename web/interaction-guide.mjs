// How Theseus answers the pointer, the keyboard and a finger, on one short
// page (docs/interaction.md holds the same rules and the checks that keep
// them). Each rule says the pointer's way, the keys' and the phone's. It opens
// quietly: the ? key anywhere outside writing, or the ? beside your
// account at the foot of the side rail (on a phone, the end of its drawer or of the page).
import { closeOnOutsideClick } from './dismiss.mjs';

export const TITLE = 'Pointer, keys and taps';
export const RULES = [
  ['Light a message', 'Point at it, or Tab or ↑ ↓ to it; on a phone, tap it. Its corner shows Pin and ⋯, plus ✅ 🚫 for a go-ahead, Ask for update when available, Show full message on clipped cards and ✕ on a dossier opening with replies. Tab reaches the ☆ in the header, the bar and the controls on the card. Pointing at it or clicking in it also puts the keys there, so ↑ ↓ and Return go on from it, without scrolling and never out of your writing. Click it once it is lit to open it in the Reader; on a phone, tap it again, or tap anywhere else to let the light go.'],
  ['Reply', 'Return replies to the message or dossier showing its strong outline, using the same reply bar as its Reply arrow. With nothing outlined, Return opens New message on the current page without navigating. Hovering a rail topic is not selecting it. A button or link showing its focus ring keeps its activation, and writing keeps Return. Return quotes the passage lit under the pointer, as in the Reader: a sentence, a list item or a block of the message lights as you point at it, and Shift grows the light. Light off at the rail’s foot turns pointer passage lighting off on this device; keyboard outlines and selected text keep working. To quote part of it, select that part on the card or in the Reader and press Return, or the ❝ Quote that shows. To start a new message, press New dossier in the Dossiers heading or press ⌘Return outside writing.'],
  ['The reply', 'While you read, the reply is one line under the message: +, the field, and 👍. Tap or Tab into the field to write. Above it the chip says what Send does and who sees it, such as "Ask fable · everyone here"; press it to choose Ask, Tell or Whisper and who it goes to, then Done. + holds Add file, your private note and Quote. A press on the message, or Escape, puts a panel away; your writing stays. Moving to another message keeps the reply you began, and says so. On a phone ↑ Previous and ↓ Next sit at the end of the message, ⤢ makes the field taller, and a panel takes the keyboard\'s place.'],
  ['Pencil sheet keys', 'Option-D opens Dossier in the pencil sheet. Option-N opens Note. Option-S opens Search. Option-C opens Conversation. Option-M also opens Dossier. An outcome’s home pencil has Search and Conversation. On that page Option-C, Option-D and Option-M open Conversation. The shortcuts keep your writing and selection while you switch modes. If a mode change is held, its shortcut still does not type into the pencil’s own field. Tab and Shift-Tab switch modes from the writing box after its pickers and from the search box. Search keeps its own query when you choose Search everywhere. Up and Down select a result, Return opens it here, and ⌘Return opens it in a new tab. Up at the start of the draft goes to the selected tab. Down at the end goes to the controls below. After clicking Dossier, Note or Conversation, Return and ⌘Return use the Send guards from the tab. In text, Return makes a new line and ⌘Return sends. Conversation clears the draft when the post is confirmed. The Conversation link, page pickers and naming dialogs keep their own Return. A phone has no Option key.'],
  ['Naming someone', 'On a laptop, To in the chip\'s panel shows the topic\'s people: click one to name them, or type any name and press Return, Done or Escape. On a phone, To shows who is named, each with ×, and + Someone, which opens Name someone over the screen: tap people, or type a name and press Return. Done, ← or Escape brings you back with your writing as it was, and names anyone you typed. A name you typed and did not name stays in To with that reply, and Send waits on it until you name them or clear it. Or start what you write with @ and a name, as in "@auditor can you look?": it goes to the people you named that way and no one else by name, even as a reply to someone else, and the line under the chip says "To auditor" as you type. An @word that is nobody here stays as words, and the message goes where it would have.'],
  ['👍', 'Read and understood, said without writing anything. It is never "do it". It marks that message read at once, here and wherever you are signed in; taking it back leaves it read. Press or tap it again to take it back. A message\'s 👍 count names who: point at it, or on a phone tap the message. In the Reader it sits on the reply\'s line and beside Send; pressed there, it closes the Reader as Send does, and whatever you wrote is kept.'],
  ['Copy a message', 'With a message lit (pointed at, or reached with the keys) and no words selected, ⌘C copies its words as written, or exactly the passage lit under the pointer; off a Mac, Ctrl-C. In the Reader ⇧⌘C copies the message shown. With words selected, or in writing, ⌘C copies as it always does.'],
  ['⋯', 'The message\'s menu: mark icons for Star, Read/Unread, Archive and Copy link, then its actions and grouped keys. Start new offers separate Topic and Dossier buttons when both are available; Edit appears on a message of your own. Rename uses the dossier pencil. Joined | Broken out is at the left rail\'s foot; Wide/Stacked stays in the Reader\'s menu. On a laptop a right-click on the message opens it too, where the pointer is; on a phone the Reader\'s ⋯ opens from the bottom.'],
  ['Edit a message', 'Edit in a message\'s ⋯, on a message of your own, opens a field in the card or Reader. Fix the words and choose Save or press ⌘ Return. Escape keeps your draft for the next Edit, as does Cancel in a card. Everyone sees the new words, marked Edited. If it was edited elsewhere meanwhile, choose Save mine or Use saved. While you edit, ⌘↑ and ⌘↓ do not move to another message.'],
  ['✅ and 🚫', 'An agent asking for a go-ahead offers them on the message and on its buttons, one tap each. Your answer is kept on the message and reaches the agent as your reply.'],
  ['A message that is cut off', 'Rest the pointer on it and scroll it where it is with the wheel or trackpad; on a phone, tap it, then drag inside it with a finger. Drag outside it to scroll the page.'],
  ['Images while writing', 'Paste an image into the writing, or press Add file for an image or other file. Type #img to pick one of this topic\'s recent images from a short list: ↑ ↓ and Return, or tap one. When the browser can tell your clipboard holds an image, the + panel also offers Paste image. An image that needs a choice says so where Saved sits; pressing Send then opens its choices. On an iPhone or iPad, press and hold in the writing and tap Paste.'],
  ['Moving through the panes', 'On a topic or a Conversation, ↑ and ↓ move through the outline\'s outcomes and topics, and Return on a row showing its focus ring opens it: an outcome opens its page with its topics, without folding other outcomes. On that page, Return on its name folds or unfolds its topics. ⌘→ and ⌘← open and fold an outcome, and ⇧⌘→ and ⇧⌘← every outcome, including those loaded later; later individual folds are kept as exceptions. → and ← open or fold, then move between the outline, the messages and the right rail, each keeping its place: → on a folded outcome opens it, the next → lands on its pencil, and the next goes on to the messages. Return on an outcome\'s pencil opens a new topic\'s title line there; ↑ from the first outcome reaches New outcome, the + after the last initial or the pencil beside Outcomes. Return opens the title field. On a laptop the pencils show where the pointer or the keys are; on a phone they always show. In the messages ↑ and ↓ move the light, and ↑ from the top message reaches the buttons above it, such as Topic settings and Rename topic: ← and → move along them, Return or Space presses one, ↓ selects the first card or stack in the feed. In the right rail ↑ and ↓ move through its sections, which → and ← open and fold as in the outline (⌘→ and ⌘← too). ⌘Return starts a new message in the topic the keys are on, or in an outcome\'s Conversation; in writing it sends. ⌘↑ and ⌘↓ move an outcome, or a topic within its outcome, up or down: your order is kept wherever you sign in, and ⌘Z puts the last move back. Everywhere else, on every page and in a pop-up, an arrow moves to the nearest button or link that way, so the arrows reach whatever a click does: ↑ from the outline\'s top (the Outcomes pencil) goes on to the rail\'s chips and the logo, and ↓ past the last message to People, the Notebook and the reply. None of these keys act in writing. Find the full list in Settings under Keyboard shortcuts.'],
  ['Write to a topic', '⇧⌘-click a topic or Conversation balloon to write to it in the pencil sheet. You can also hover over it and press ⇧⌘Return.'],
  ['Dim the left rail', 'Option-click a topic or outcome name in the left rail to dim or undim it. Option-Shift-click keeps only that topic and its outcome, or the clicked outcome’s branch, bright. On a folder, either gesture dims or undims that row without folding it or dimming its children. Command-click opens the link in a new tab.'],
  ['Reply stacks', 'Replies gather under the message they answer, oldest first as a chat reads, with that message on top as one row: who began it, its short name, who replied and how many are new. Press the row to show the message whole. Double-click or double-tap the title, or press its pencil, to rename it for everyone. In the title field, Return saves and Escape cancels. A line stands for each run of replies folded away, with how many are new in red; press it to open them. Reply on a message’s bar, or Return on the visibly outlined message or dossier, opens its reply composer. On a message, ⌘↑ and ⌘↓ move its stack up and down in your own order; ⌘→ closes the selected dossier into Dossiers for you alone (a selected message closes its containing dossier), → shows every message, then goes to the visible right rail. The first ← focuses the current topic in the visible left rail and keeps the dossier open. With the rail hidden, ← folds to latest and unread. The chevron folds in either layout. ⇧⌘↑ and ⇧⌘↓ open a choice naming both dossiers; explicitly confirm Join to combine them for everyone, after which every message of both reads oldest first as one stack and a new reply lands at the bottom (Split back out takes it out again), and ⌘Z puts the last back. ⋯ holds the same, and Star for me, which keeps a message in view and in the right rail\'s Starred, for you alone. Fold on ⋯, or x on the selected message, makes a message one line, who wrote it and its first words, for you alone, on every device, in every state of its stack, until you unfold it: press or tap that line, Unfold on ⋯ or x again, and ⌘Z undoes a fold you just made. A reply or a 👍 of yours folds the message for you too, and ⌘Z leaves that fold; its line keeps its 👍. A starred message is not folded. Your own replies leave a dossier archived. A new reply from someone else brings it back. Archived (n) shows the archived dossiers. Archive and Bring back are also in ⋯, and in the Reader as the archive button beside the star, which says how many messages go; ⌘Z undoes a move. On a laptop, two fingers swiped right on the trackpad fold other messages, and swiped left over a folded line unfold it. On a phone ⋯ opens from the bottom, with Move or join… for the stack\'s moves; a message swiped right folds, and its line swiped left unfolds.'],
  ['Dossier shortcuts', 'Press New dossier in the Dossiers heading or use ⌘N to start one. ⌘→ closes a dossier into Dossiers. Press ⌘→ again on its closed row in Dossiers to archive it. ⌘⌫ moves it to Trash. In the Feed, these keys work from the dossier’s chevron, a message card or a folded message row. A reply uses its containing dossier. For a selection in Dossiers, the first press closes any open rows and the next archives the closed selection. Hold ⇧ and move over rows to select from the last row you clicked. ⌘↑ and ⌘↓ move the dossier up or down, as in the feed. To join two dossiers, drag one row in Dossiers onto another. On a touch screen, drag from the folder icon. ⇧⌘↑ or ⇧⌘↓ chooses the row above or below. Check both names before you confirm the Join for everyone. After clicking or tapping a row in Dossiers in the right rail, press ⇧↓ on its feed title to select that row and the next. ⌘Z undoes the last action from the feed or a focused rail row, including Archive, Trash or a move. Writing and Decks keep their own keys.'],
  ['Swipe a dossier', 'On a laptop, swipe right with two fingers on a dossier’s feed title, at least 80 pixels across. On a phone, swipe the title at least 80 pixels to the right and lift. The dossier closes into Dossiers. Hold ⌘ while swiping to archive it or ⇧⌘ to move it to Trash. Swiping right on a starred message also closes its dossier. Swiping right on a closed row in Dossiers flashes that row. Other messages still swipe to fold or unfold.'],
  ['Moving lines', 'In writing, ⌥↑ and ⌥↓ move the line, list item or paragraph you are on, or those selected, above or below its neighbour; ⌘Z puts it back. A phone has no such key.'],
  ['Escape', 'Closes what is open, keeping your writing; so does ✕. A click or tap outside a pop-up closes it too.'],
  ['?', 'The ? key opens this page, and so does the ? tile next to your account. Keyboard shortcuts opens the full list in Settings.'],
];

export class InteractionGuide {
  constructor(doc = document, shortcuts) { this.doc = doc; this.shortcuts = shortcuts; this.dialog = null; }
  build() {
    const doc = this.doc, dialog = doc.createElement('dialog');
    dialog.className = 'interaction-guide'; dialog.setAttribute('aria-labelledby', 'interaction-guide-title');
    const header = doc.createElement('header'), title = doc.createElement('h2'), close = doc.createElement('button');
    title.id = 'interaction-guide-title'; title.textContent = TITLE;
    close.type = 'button'; close.textContent = '✕'; close.setAttribute('aria-label', 'Close'); close.onclick = () => dialog.close();
    header.append(title, close);
    const list = doc.createElement('dl');
    for (const [term, words] of RULES) {
      const dt = doc.createElement('dt'), dd = doc.createElement('dd');
      dt.textContent = term; dd.textContent = words; list.append(dt, dd);
    }
    dialog.append(header);
    if (this.shortcuts) {
      const link = doc.createElement('button');
      link.type = 'button';
      link.className = 'guide-shortcuts';
      link.textContent = 'Keyboard shortcuts';
      link.setAttribute('aria-haspopup', 'dialog');
      link.setAttribute('aria-controls', 'settings-dialog');
      link.onclick = () => { dialog.close(); this.shortcuts(this.opener); };
      dialog.append(link);
    }
    dialog.append(list);
    closeOnOutsideClick(dialog, () => dialog.close(), doc.defaultView);
    doc.body.append(dialog);
    return dialog;
  }
  open(from = this.doc.activeElement) {
    this.dialog ??= this.build();
    if (this.dialog.open) return;
    this.opener = from && from !== this.doc.body ? from : this.button;
    this.dialog.showModal();
  }
  // Keep the guide between the account and Settings across in-place moves.
  // One the page before drew, put back with the rail's foot by a move in place
  // (in-place-navigation.mjs), gives its place to this one.
  offer(label) {
    const there = label?.parentElement.querySelector('.guide-open');
    if (!label || (there && there === this.button)) return;
    const button = this.button = this.doc.createElement('button');
    button.type = 'button'; button.className = 'guide-open rail-tile';
    button.dataset.tip = TITLE;
    button.setAttribute('aria-haspopup', 'dialog');
    const face = this.doc.createElement('span');
    face.textContent = '?';
    button.append(face);
    button.setAttribute('aria-label', 'How Theseus answers the pointer, keys and taps');
    button.onclick = () => this.open(button);
    if (there) there.replaceWith(button); else label.after(button);
  }
}

// Whether a key press is the ? that opens the guide: not while writing or in a pop-up.
export function asksForGuide(event, doc = document) {
  if (event.key !== '?' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
  const at = doc.activeElement;
  if (at && (at.matches?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'))) return false;
  return !doc.querySelector('dialog[open]');
}
