export function discussionMark(doc) {
  const mark = doc.createElement('span');
  mark.className = 'discussion-unread';
  mark.hidden = true;
  return mark;
}

export function paintDiscussionMark(mark, unread) {
  const words = unread > 0 ? `${unread.toLocaleString()} new` : '';
  if (mark.textContent !== words) mark.textContent = words;
  mark.hidden = !words;
  return words;
}

// Pagination and freshness can return out of order for different rows.
// A zero at a newer commit clears only the checked row.
export function receiveDiscussionMarks(previous, answer, refs) {
  const at = answer.unread_commit_seq ?? 0;
  const counts = Object.assign(Object.create(null), previous?.counts);
  const versions = new Map(previous?.versions);
  for (const ref of refs) {
    if (!ref || at < (versions.get(ref) ?? -1)) continue;
    versions.set(ref, at);
    if (Object.hasOwn(answer.unread_counts ?? {}, ref)) counts[ref] = answer.unread_counts[ref];
    else delete counts[ref];
  }
  return { counts, versions };
}

export async function* readDiscussionMarks(read, name, args, refs, batchSize = 50) {
  const distinct = [...new Set(refs.filter(Boolean))];
  for (let start = 0; start < distinct.length; start += batchSize) {
    const batch = distinct.slice(start, start + batchSize);
    const answer = await read(name, { ...args, unread_refs: batch });
    yield { answer, refs: batch };
  }
}
