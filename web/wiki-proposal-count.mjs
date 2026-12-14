export function newPageCount(facts) {
  const pages = new Set();
  for (const fact of facts) {
    if (fact.page_id == null && fact.new_page) {
      pages.add(JSON.stringify([fact.new_page.name_key, fact.new_page.kind]));
    }
  }
  return pages.size;
}

export function newPageSuffix(count) {
  return count > 0 ? ` · ${count.toLocaleString()} new page${count === 1 ? '' : 's'}` : '';
}
