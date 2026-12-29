from __future__ import annotations

import re
import unicodedata

from .contract import Refusal


SEARCH_TOKENIZER = "unicode61 remove_diacritics 0 categories 'L* N* Co M*'"
MAX_QUERY_CHARACTERS = 256
MAX_QUERY_WORDS = 24
MAX_EXCERPT_CHARACTERS = 160
QUERY_PARTS = re.compile(r'"([^"]*)"|([^\s"]+)|(")')
TAG_PARTS = re.compile(r'"[^"]*"|(?<!\S)(?i:tag:)(?:"((?:\\.|[^"\\])*)"|([^\s"]*))|[^\s"]+|"')


def _words(text):
    word = []
    for character in text:
        category = unicodedata.category(character)
        if category[0] in 'LNM' or category == 'Co':
            word.append(character)
        elif word:
            yield ''.join(word)
            word.clear()
    if word:
        yield ''.join(word)


def _validate_length(query):
    if (not isinstance(query, str) or len(query) > MAX_QUERY_CHARACTERS
            or any(unicodedata.category(char) == 'Cs' for char in query)):
        raise Refusal('INVALID_ARGUMENT', f'Use a search query of up to {MAX_QUERY_CHARACTERS} characters')


def match_expression(query):
    """Compile the public word/phrase grammar as a literal, parameter-bound FTS5 string."""
    _validate_length(query)
    clauses = []
    count = 0
    prefix_last = False
    for phrase, bare, unclosed in QUERY_PARTS.findall(query):
        if unclosed:
            raise Refusal('INVALID_ARGUMENT', 'Close the quoted search phrase')
        words = list(_words(phrase or bare))
        if not words:
            if not bare:
                raise Refusal('INVALID_ARGUMENT', 'A quoted search phrase needs at least one word')
            continue
        count += len(words)
        prefix_last = bool(bare)
        if prefix_last:
            clauses.extend(f'"{word}"' for word in words)
        else:
            clauses.append('"' + ' '.join(words) + '"')

    if not clauses or count > MAX_QUERY_WORDS:
        raise Refusal('INVALID_ARGUMENT', f'Use one to {MAX_QUERY_WORDS} search words')
    if prefix_last:
        clauses[-1] += '*'
    return ' AND '.join(clauses)


def tag_filter(query):
    """Separate one place filter from the words, leaving quoted search phrases intact."""
    _validate_length(query)
    for part in TAG_PARTS.finditer(query):
        if part.group() == '"':
            raise Refusal('INVALID_ARGUMENT', 'Close the quoted search phrase')
        phrase, bare = part.groups()
        if phrase is None and bare is None:
            continue
        end = part.end()
        if end < len(query) and not query[end].isspace():
            if bare == '' and query[end] == '"':
                raise Refusal('INVALID_ARGUMENT', 'Close the quoted search phrase')
            raise Refusal('INVALID_ARGUMENT', 'Put a space after the place name')
        words = ' '.join(piece for piece in (query[:part.start()].rstrip(), query[end:].lstrip()) if piece)
        if any(other.lastindex is not None for other in TAG_PARTS.finditer(words)):
            raise Refusal('INVALID_ARGUMENT', 'Search for one place at a time')
        name = re.sub(r'\\(["\\])', r'\1', phrase) if phrase is not None else bare
        return name, words
    return None, query


def marked_excerpt(text, start, end):
    """Return bounded plain text and zero-based offsets for the visible match."""
    if not 0 <= start < end <= len(text):
        raise ValueError('Search match is outside its text')
    left = max(0, start - 48)
    leading = '…' if left else ''
    right = min(len(text), left + MAX_EXCERPT_CHARACTERS - len(leading))
    trailing = '…' if right < len(text) else ''
    right -= len(trailing)
    return {
        'text': leading + text[left:right] + trailing,
        'start': len(leading) + start - left,
        'end': len(leading) + min(end, right) - left,
    }
