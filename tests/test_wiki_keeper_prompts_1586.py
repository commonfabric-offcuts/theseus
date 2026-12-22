"""Shipped keeper guidance must leave ordinary sourced facts on the direct path."""

import re
import unittest

from tests.test_tools_ci_known_reds import tracked_files


# Review each special case at its use site. Consume a single occurrence, never
# a whole file or a window around an approval keyword. Include the gate for
# instructions, and the identifying wording for non-instructional references.
REVIEWED = {
    'docs/agent-guide.md': (
        "Recording: ask first means offer even the owner's facts with know propose WIKI TOPIC.",
        "Offer what nobody knows yet as an open question with know propose --question.",
        "For approval use aim-next know propose WIKI TOPIC --note ITEM",
    ),
    'aim_next/wiki_authoring.py': (
        "Ask before recording is on. Use know propose even for facts the owner supplied.",
        "an offer requiring review, such as an open question. know propose WIKI TOPIC --message MESSAGE",
        "Check the returned state after know propose.",
        "For approval, quote a unique exact passage from the saved entry. know propose WIKI TOPIC --note ITEM",
        "In a Wiki that asks before recording, use know propose",
    ),
    'aim_next/research_wikis.py': (
        'if wiki["approve_first"]: record = (f"Offer the answer with know propose',
    ),
    'aim_next/cli_knowledge.py': (
        'if wiki["approve_first"]: self.out.plain(f"Recording: ask first · Offer with know propose',
    ),
    'aim_next/wiki_recording.py': (
        'next_step = "Offer it with know propose WIKI TOPIC …." '
        'raise Refusal("FORBIDDEN", "This wiki asks before recording. " + next_step)',
    ),
    'docs/agent-cli.md': (
        "For Recording: ask first or an offer requiring approval, use know propose WIKI TOPIC",
        "know propose accepts the same date flag or --date-ms.",
        "When approval is required, use know propose WIKI TOPIC --note ITEM",
        "know propose WIKI TOPIC --why REASON (--message MESSAGE | --note ITEM --quote QUOTE) "
        "[--operation ID] ... offers a change for a person to review.",
    ),
    'docs/knowledge.md': (
        "When a Wiki has Ask before recording enabled (approve_first), an agent uses aim-next know propose",
        "Recording: ask first Use know propose even when the owner supplied the fact.",
        "the offer needs approval, such as a speculative suggestion, an open question or an explicit "
        "request for review. sh aim-next know propose WIKI TOPIC",
        "Check the state returned by know propose.",
        "When approval is required, offer the answer with know propose",
    ),
}


def normalized(text):
    return ' '.join(text.casefold().replace('`', '').replace('**', '').split())


def check_guidance(path, source):
    if path.endswith('.py'):
        # Adjacent Python literals can wrap a single instruction across lines.
        source = source.replace('\\n', ' ')
        source = re.sub(r"""['"]\s+[fr]*['"]""", '', source)
    text = normalized(source)
    if 'you only offer' in text:
        raise AssertionError(f'{path}: obsolete keeper instruction "you only offer"')
    if 'know propose' not in text:
        return
    for context in REVIEWED.get(path, ()):
        text = text.replace(normalized(context), ' ', 1)
    text = re.sub(
        r'\b(?:when|if) (?:ask[- ]before[- ]recording|approve_first) is (?:on|enabled(?: by a person)?), '
        r'use (?:aim-next )?know propose\b|'
        r'\buse know propose --task for work (?:that needs approval|the person needs to approve)\.',
        ' ', text)
    first = text.find('know propose')
    if first >= 0:
        excerpt = text[max(0, first - 65):first + 77]
        raise AssertionError(f'{path}: expected an explicit approval gate for "know propose" near {excerpt!r}')


class KeeperPrompts(unittest.TestCase):
    def test_shipped_guidance(self):
        # Include nested seats, extensionless templates and future config files.
        files = tracked_files(':!tests', ':!.github')
        for path in ('docs/seats/coder.md', 'docs/agent-guide.md', 'aim_next/wiki_authoring.py',
                     'aim_next/agent_roles.py', 'aim_next/hosted_seats.py'):
            self.assertTrue(files.get(path), f'missing shipped guidance: {path}')
        for path, data in files.items():
            if b'\0' not in data:
                with self.subTest(path=path):
                    check_guidance(path, data.decode('utf-8-sig'))

    def test_rejects_obsolete_and_default_instructions(self):
        for bad, reason in (
            ('As keeper, YOU only\noffer changes.', 'you only offer'),
            ('"You only "\n"offer changes."', 'you only offer'),
            ('Use `know propose` for ordinary recording.', 'know propose'),
            ('"By default use know " "propose."', 'know propose'),
            (r'Use know\npropose for sourced facts.', 'know propose'),
            ('If approve_first is off, use KNOW\nPROPOSE.', 'know propose'),
            ('When Ask before recording is on, use know propose. Always use know propose.', 'know propose'),
            ('Ask before recording is on. By default, use know propose --task.', 'know propose'),
        ):
            with self.subTest(bad=bad), self.assertRaisesRegex(AssertionError, reason):
                check_guidance('synthetic.py', bad)

    def test_removing_a_gate_in_a_reviewed_prompt_fails(self):
        conditional = 'Ask before recording is on. Use know propose even for facts the owner supplied.'
        path = 'aim_next/wiki_authoring.py'
        check_guidance(path, conditional)
        with self.assertRaisesRegex(AssertionError, 'know propose'):
            check_guidance(path, conditional.replace('is on', 'is off'))

    def test_allows_direct_recording_and_explicit_approval(self):
        check_guidance('synthetic.md', """
            File sourced facts with know add and fact place.
            When Ask before recording is on, use `know propose`.
            If approve_first is enabled by a person, use aim-next know propose WIKI TOPIC.
            Use know propose --task for work that needs approval.
        """)
