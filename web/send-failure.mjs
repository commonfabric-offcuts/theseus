import { shownTime } from './times.mjs';
import { webLinks, writtenLink } from './links.mjs';

export function notSentLabel(item, count = 1) {
  const times = count > 1 ? ` ×${count}` : '';
  const kept = item.restoredWriting ? 'back in the box' : 'kept here';
  return `Not sent${times} — your words are ${kept}`;
}

export function sendFailureDetail(error) {
  const message = error?.message?.trim();
  if (!message) return '';
  return error.code === 'LINK_UNOPENABLE' ? message.split(' Use ?topic=TOPIC', 1)[0] : message;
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

export function sendFailureReason(error, { body = '', restored = false, topicName = () => null,
  actorName = () => null } = {}) {
  const kept = restored ? 'Your words are back in the box.' : 'Your attempted words are kept here.';
  switch (error?.code) {
    case 'REVISION_CONFLICT':
      return `Not sent: this draft changed on another device. ${kept}`;
    case 'FORBIDDEN': {
      const detail = sendFailureDetail(error);
      if (detail === 'No permission for this topic') return "Not sent: you can't post here any more.";
      if (detail === 'No private draft for this actor') return `Not sent: Theseus couldn't open this draft. ${kept}`;
      if (detail === 'This agent is no longer addressable from the topic') {
        return `Not sent: you can't address this agent from this topic. ${kept}`;
      }
      return detail ? `Not sent: ${detail.replace(/[.!?]?$/, '.')} ${kept}` : `Not sent: Theseus refused it (FORBIDDEN). ${kept}`;
    }
    case 'TOPIC_NOT_FOUND':
      return "Not sent: you can't post here any more.";
    case 'OFFLINE':
    case 'TIMEOUT':
    case 'REQUEST_TIMEOUT':
      return `Not sent: no connection. ${kept}`;
    case 'LINK_UNOPENABLE': {
      const detail = sendFailureDetail(error);
      const recipient = /^Recipient (\S+) cannot open the destination\.$/.exec(detail)?.[1];
      if (!recipient) return 'Not sent: this link cannot be opened. Remove the link, or use one everyone here can open.';
      const target = singleTopicLink(body);
      const name = target ? topicName(target) : null;
      const link = name ? `the link to ${name}` : 'a link in this message';
      const nameOfRecipient = actorName(recipient) || recipient;
      return `Not sent: ${nameOfRecipient} can't open ${link}. Remove the link, or use one everyone here can open.`;
    }
    default:
      return error?.code ? `Not sent: Theseus refused it (${error.code}). ${kept}` : 'Not sent: Theseus refused this attempt.';
  }
}

export const sendAttemptTime = item => Number.isFinite(item.attemptedMs) ? shownTime(item.attemptedMs) : '';

export function sendFailureKey(item, error) {
  if (!error?.code) return null;
  const words = item.snapshot;
  return JSON.stringify([error.code, error.message, words.body, words.attachments, words.quotes,
    words.addressees, words.whisper, words.intent, words.reply_to, words.exchange_id, item.authority, item.design]);
}
