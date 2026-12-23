from __future__ import annotations

import unittest

from aim_next.topic_preview import opening


class BareURLPreviews(unittest.TestCase):
    def test_address_punctuation_survives_emphasis_cleanup(self):
        for url in ("https://e.test/West_(tide)", "http://e.test/a_b_c", "HTTPS://e.test/__a__/x_*_z",
                    "https://e.test/~team/a**b?ids[]=_one_&q=*two*#_end", "https://e.test/a_(b_(c))"):
            for mark in ("", "_", "__", "*", "**", "~~", "`"):
                with self.subTest(url=url, mark=mark):
                    line = f"**See** {mark}{url}{mark}, then _return_."
                    self.assertEqual(opening(line), (f"See {url}, then return.", False))

    def test_boundaries_do_not_protect_neighboring_markdown(self):
        line = '(__https://e.test/a_(b)__), “https://e.test/c*d”**now**…_later_'
        self.assertEqual(opening(line), ('(https://e.test/a_(b)), “https://e.test/c*d”now…later', False))
        self.assertEqual(opening("xhttps://e.test/*plain* [**Plan_A**](https://e.test/hidden_a)"),
                         ("xhttps://e.test/plain Plan_A", False))
        self.assertEqual(opening("See *https://e.test/a_b* and __notes__ (https://e.test/_a)."),
                         ("See https://e.test/a_b and notes (https://e.test/_a).", False))
        self.assertEqual(opening("~~See https://e.test/a_b*c~~ and https://e.test/q?url=https://a.test/_x."),
                         ("See https://e.test/a_b*c and https://e.test/q?url=https://a.test/_x.", False))

    def test_word_before_address_is_not_the_end_of_a_line(self):
        for prefix in ("foo_", "foo__", "café_"):
            line = prefix + "https://e.test/a_b"
            self.assertEqual(opening(line), (line, False))

    def test_malformed_addresses_are_still_prose(self):
        self.assertEqual(opening("https://host:bad/*words* and https://[invalid]/_words_"),
                         ("https://host:bad/words and https://[invalid]/words", False))
        self.assertEqual(opening("https://*host*/path"), ("https://*host*/path", False))

    def test_dossier_and_team_titles_keep_the_same_address(self):
        from aim_next.dossier_feed import dossier_title
        from aim_next.team import card_first_line

        body = "> Quoted text\n**Read** https://e.test/West_(tide)?q=*now*here\nMore"
        expected = "Read https://e.test/West_(tide)?q=*now*here"
        self.assertEqual(dossier_title("root", 1, "", body), expected)
        self.assertEqual(card_first_line(body), (expected, False))

    def test_first_line_and_truncation_count_preserved_characters(self):
        url = "https://e.test/a__b*cd"
        text = f"> Quote\n| **Link** | {url} |\nMore"
        self.assertEqual(opening(text, first_line=True), ("Link " + url, False))
        self.assertEqual(opening(text, limit=24), (("Link " + url)[:24], True))
