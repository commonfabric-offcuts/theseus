from __future__ import annotations

from contextlib import closing
import sqlite3
import unittest

from aim_next.contract import Refusal
from aim_next.search_query import SEARCH_TOKENIZER, marked_excerpt, match_expression, tag_filter


class SearchQuery(unittest.TestCase):
    def matches(self, query):
        with closing(sqlite3.connect(':memory:')) as db:
            # The tokenizer is code-owned. Match text is always a parameter.
            tokenizer = SEARCH_TOKENIZER.replace("'", "''")
            db.execute(f"CREATE VIRTUAL TABLE docs USING fts5(words, tokenize='{tokenizer}')")
            db.executemany('INSERT INTO docs VALUES (?)', [(row,) for row in (
                'Open the garden gate', 'Garden gates open', 'Garden opens', 'Open garden gate',
                'Green or blue', 'Green item', 'Blue item', 'CAFÉ garden', 'cafe garden',
            )])
            return db.execute('SELECT rowid FROM docs WHERE docs MATCH ? ORDER BY rowid',
                              (match_expression(query),)).fetchall()

    def test_words_are_case_insensitive_and_required_with_a_last_word_prefix(self):
        self.assertEqual(self.matches('GARDEN gat'), [(1,), (2,), (4,)])
        self.assertEqual(self.matches('gat garden'), [])

    def test_quoted_phrase_keeps_order_and_full_words(self):
        self.assertEqual(self.matches('"open garden" ga'), [(4,)])
        self.assertEqual(self.matches('"garden gate"'), [(1,), (4,)])
        self.assertEqual(self.matches('garden "gat"'), [])

    def test_boolean_words_are_literal_search_terms(self):
        self.assertEqual(self.matches('green OR blu'), [(5,)])
        self.assertEqual(match_expression('title:green -(blu*)'), '"title" AND "green" AND "blu"*')

    def test_tag_filter_preserves_quoted_words_and_reads_a_quoted_name(self):
        self.assertEqual(tag_filter('"tag:violet" garden'), (None, '"tag:violet" garden'))
        self.assertEqual(tag_filter('TAG:"Seed orders" garden'), ('Seed orders', 'garden'))
        self.assertEqual(tag_filter('"green orchid" tag:Garden'), ('Garden', '"green orchid"'))
        for words in ('tag:"Garden', 'tag:"Garden"orchid', 'tag:iris tag:orchid'):
            with self.subTest(words=words), self.assertRaises(Refusal):
                tag_filter(words)

    def test_unicode_words_match_without_stripping_accents(self):
        self.assertEqual(self.matches('café gard'), [(8,)])
        self.assertEqual(self.matches('cafe gard'), [(9,)])

    def test_rejects_empty_unclosed_and_oversized_searches(self):
        for text in ('', '...', '""', '"open', 'a' * 257, 'word ' * 25, '\ud800'):
            with self.subTest(text=text), self.assertRaises(Refusal) as caught:
                match_expression(text)
            self.assertEqual(caught.exception.code, 'INVALID_ARGUMENT')

    def test_excerpt_retains_unicode_match_and_counts_ellipses_in_the_limit(self):
        excerpt = marked_excerpt('🌱' * 250 + 'café' + 'x' * 250, 250, 254)
        self.assertEqual(len(excerpt['text']), 160)
        self.assertEqual(excerpt['text'][excerpt['start']:excerpt['end']], 'café')
        self.assertTrue(excerpt['text'].startswith('…'))
        self.assertTrue(excerpt['text'].endswith('…'))

    def test_excerpt_keeps_short_words_and_clips_an_overlong_match(self):
        self.assertEqual(marked_excerpt('red garden', 4, 10), dict(text='red garden', start=4, end=10))
        excerpt = marked_excerpt('x' * 200, 0, 200)
        self.assertEqual(excerpt['text'][excerpt['start']:excerpt['end']], 'x' * 159)


if __name__ == '__main__':
    unittest.main()
