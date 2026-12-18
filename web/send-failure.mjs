import { shownTime } from './times.mjs';
import { webLinks, writtenLink } from './links.mjs';

export function notSentLabel(item, count = 1) {
  const times = count > 1 ? ` ×${count}` : '';
  const kept = item.restoredWriting ? 'back in the box' : 'kept here';
  return `Not sent${times} — your words are ${kept}`;
}

function refusalMessage(error) {
  if (typeof error?.message !== 'string') return '';
  const message = error.code === 'LINK_UNOPENABLE' ? error.message.split(' Use ?topic=TOPIC', 1)[0] : error.message;
  // Some receipts repeat the code in the message. Keep the explanation after
  // a prefix or before a suffix, but don't guess at a sentence containing a code.
  const isCode = word => word === error.code || word.includes('_') || ['FORBIDDEN', 'TIMEOUT', 'OFFLINE'].includes(word);
  const words = message.trim()
    .replace(/^([A-Z][A-Z0-9_]+):\s*/, (match, word) => isCode(word) ? '' : match)
    .replace(/\s*\(([A-Z][A-Z0-9_]+)\)(?=[.!?]?$)/, (match, word) => isCode(word) ? '' : match);
  if (!/[\p{L}\p{N}]/u.test(words) || words.match(/\b[A-Z][A-Z0-9_]*\b/g)?.some(isCode)) return '';
  return words;
}

export function sendFailureDetail(error, reason = sendFailureReason(error)) {
  // Permission refusals already translate or quote the explanation in the reason.
  if (error?.code === 'FORBIDDEN') return '';
  const detail = refusalMessage(error);
  return detail.replace(/[.!?]$/, '') === reason.replace(/[.!?]$/, '') ? '' : detail;
}

// The refusal does not identify a destination. Only name one when the
// composer has one possible link and it is to a topic.
function singleTopicLink(body) {
  const markers = [...body.matchAll(/\]\(\s*<?(?:https?:\/\/)?|https?:\/\//gi)];
  if (markers.length !== 1) return null;
  const marker = markers[0], start = marker.index;
  const written = /^\]\(\s*<?([^>\s)]+)/.exec(body.slice(start));
  const route = written ? writtenLink(written[1])?.route : webLinks(body).find(link => link.start === start)?.route;
  return route?.kind === 'topic' && !route.page && !route.message ? route.id : null;
}

export function sendFailureReason(error, { body = '', topicName = () => null, actorName = () => null } = {}) {
  switch (error?.code) {
    case 'REVISION_CONFLICT':
      return 'This draft changed on another device.';
    case 'FORBIDDEN': {
      const detail = refusalMessage(error);
      if (detail === 'No permission for this topic') return "You can't post here any more.";
      if (detail === 'No private draft for this actor') return "Theseus couldn't open this draft.";
      if (detail === 'This agent is no longer addressable from the topic') return "You can't address this agent from this topic.";
      return detail ? detail.replace(/[.!?]?$/, '.') : "You don't have permission to send this message.";
    }
    case 'INVALID_ARGUMENT':
      return 'Check the message and its recipients.';
    case 'NOT_FOUND':
      return 'Something this message refers to is missing.';
    case 'DATABASE_BUSY':
      return 'Theseus is busy. Try again in a moment.';
    case 'INTERNAL_ERROR':
      return 'Something went wrong in Theseus. Try again.';
    case 'TOPIC_NOT_FOUND':
      return "You can't post here any more.";
    case 'OFFLINE':
    case 'TIMEOUT':
    case 'REQUEST_TIMEOUT':
      return 'No connection.';
    case 'LINK_UNOPENABLE': {
      const detail = refusalMessage(error);
      const recipient = /^Recipient (\S+) cannot open the destination\.$/.exec(detail)?.[1];
      if (!recipient) return 'This link cannot be opened. Remove the link, or use one everyone here can open.';
      const target = singleTopicLink(body);
      const name = target ? topicName(target) : null;
      const link = name ? `the link to ${name}` : 'a link in this message';
      const nameOfRecipient = actorName(recipient) || recipient;
      return `${nameOfRecipient} can't open ${link}. Remove the link, or use one everyone here can open.`;
    }
    default:
      return "Theseus couldn't send this message.";
  }
}

export const sendAttemptTime = item => Number.isFinite(item.attemptedMs)
  ? shownTime(item.attemptedMs).replace(/(\d) ([AP]M)\b/, '$1\u00a0$2') : '';

export function sendFailureKey(item, error) {
  if (!error?.code) return null;
  const words = item.snapshot;
  return JSON.stringify([error.code, error.message, words.body, words.attachments, words.quotes,
    words.addressees, words.whisper, words.intent, words.reply_to, words.exchange_id, item.authority, item.design]);
}
