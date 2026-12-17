from __future__ import annotations

"""Explicit outcome Links editing through the existing Core service (1102)."""

import re
from urllib.parse import urlsplit

from .contract import LIMITS
from .workspace_links import canonical_url


def register(verb):
    internal = verb("link")
    internal.add_argument("target")
    internal.add_argument("--url-only", action="store_true")
    for name in ('link-add', 'link-rename', 'link-remove'):
        parser = verb(name)
        parser.add_argument('outcome')
        parser.add_argument('url')
        if name == 'link-add':
            parser.add_argument('--title')
        elif name == 'link-rename':
            parser.add_argument('title')


class LinkVerbs:
    def do_link(self):
        target = self.options.target
        prefix, separator, _ = target.partition("-")
        kinds = {"m": "message", "t": "topic", "n": "page", "wiki": "wiki", "kp": "wiki_page", "k": "fact"}
        kind = kinds.get(prefix) if separator else None
        if kind is None:
            self.refuse("INVALID_ARGUMENT", "Give a message, topic, Notebook page, Wiki, Wiki page, or fact ID")
        self.print_internal_link(kind, target)

    def print_internal_link(self, kind, ident, *, revision=None, origin=None):
        if origin is not None:
            try:
                parts = urlsplit(origin)
                valid = (parts.scheme in ("http", "https") and parts.hostname
                         and parts.path in ("", "/") and not parts.query and not parts.fragment
                         and "@" not in parts.netloc and not any(char.isspace() or ord(char) < 32 for char in origin))
                _ = parts.port
            except ValueError:
                valid = False
            if not valid:
                self.refuse("INVALID_ARGUMENT", "--origin is the instance's address alone, such as https://NAME.ts.net:PORT")
            origin = "%s://%s" % (parts.scheme, parts.netloc)
        args = {"kind": kind, "id": ident}
        if revision is not None:
            args["revision"] = revision
        destination = self.view("internal_link", args, lambda value: {"link": value["link"], "title": value["title"]})
        link = (origin + "/" if origin else "") + destination["link"]
        title = " ".join(destination["title"].split()) or "Open in Theseus"
        label = re.sub(r"([\\\[\]*_`~<>])", r"\\\1", title)
        markdown = "[%s](%s)" % (label, link)
        self.out.raw({"link": link} if kind == "page" else {"link": link, "title": title, "markdown": markdown})
        self.out.plain(link if self.options.url_only else markdown)

    def _link_row(self, url, recorded=False):
        args = {'workspace_id': self.options.outcome, 'limit': LIMITS['page_max']}
        while True:
            if recorded:
                page = self.read_back('workspace_links', args, {
                    'what': 'the Link change in %s was recorded' % self.options.outcome,
                    'kind': 'workspace.link_set', 'it': 'the Link change'},
                    'read workspace_links for %s; retry the saved operation only to recover its receipt' % self.options.outcome)
            else:
                page = self.view('workspace_links', args)
            found = next((row for row in page['items'] if row['url'] == url), None)
            if found is not None or page.get('next_cursor') is None:
                return found
            args['cursor'] = page['next_cursor']

    def _set_link(self, action):
        url = canonical_url(self.options.url)
        row = self._link_row(url)
        if action != 'add' and (row is None or action == 'rename' and row['removed']):
            self.refuse('LINK_NOT_FOUND', 'No kept Link at that address; use link-add to keep it first')
        if action == 'remove':
            title = row['title']
        else:
            title = self.options.title
            if title is None:
                host = urlsplit(url).hostname
                title = '[' + host + ']' if ':' in host else host
        self.command('workspace.link_set', {'workspace_id': self.options.outcome},
                     {'url': url, 'title': title, 'removed': action == 'remove'},
                     {'link_revision': row['revision'] if row else 0})
        current = self._link_row(url, recorded=True)
        if current is None:
            # Rows are retained on removal. Absence is an unconfirmed read,
            # never a reason to submit a second write with a new operation.
            from .cli import Failed, _diagnostic
            _diagnostic(self.out.stderr, 'READ_BACK_UNCONFIRMED: workspace.link_set was recorded '
                        '(operation %s), but workspace_links did not return the Link; do not send '
                        'the Link change again; recover its saved receipt with retry %s.' %
                        (self.operation, self.operation))
            raise Failed(1, recorded=True)
        self.out.plain('%s Link in %s: %s  %s (revision %d; operation %s recorded; read back)' % (
            'Removed' if current['removed'] else 'Kept', self.options.outcome,
            current['title'], current['url'], current['revision'], self.operation))

    def do_link_add(self):
        self._set_link('add')

    def do_link_rename(self):
        self._set_link('rename')

    def do_link_remove(self):
        self._set_link('remove')
