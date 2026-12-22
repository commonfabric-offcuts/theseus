"""Shipped keeper guidance must leave ordinary sourced facts on the direct path."""

import re
import unittest

from tests.test_tools_ci_known_reds import tracked_files


# Review complete instructions at the use site. For multi-sentence examples,
# include the sentence that limits the command to an approval workflow.
PLACEMENT = "--subject SUBJECT --words WORDS --page PAGE --section SECTION --field FIELD --why REASON"
NOTE = "know propose WIKI TOPIC --note ITEM --quote QUOTE " + PLACEMENT
REVIEWED = {
    'docs/agent-guide.md': (
        "For Ask before recording, use the original message’s topic in aim-next "
        "know propose WIKI TOPIC --message MESSAGE " + PLACEMENT + ".",
        "Recording: ask first means offer even the owner's facts with know propose WIKI TOPIC.",
        "Offer what nobody knows yet as an open question with know propose --question.",
        "For approval use aim-next " + NOTE + ".",
    ),
    'aim_next/wiki_authoring.py': (
        "Recording: ask first Ask before recording is on. Use know propose even for facts the owner supplied.",
        "Also use it for a shared page that asks first or an offer requiring review, such as an open question. "
        "know propose WIKI TOPIC --message MESSAGE " + PLACEMENT,
        "Check the returned state after know propose.",
        "For approval, quote a unique exact passage from the saved entry. " + NOTE,
        "In a Wiki that asks before recording, use know propose with the same field, date and a readable source.",
    ),
    'docs/agent-cli.md': (
        "For Recording: ask first or an offer requiring approval, use know propose WIKI TOPIC "
        "and check the returned state.",
        "know propose accepts the same date flag or --date-ms.",
        "When approval is required, use " + NOTE + ".",
        "know propose WIKI TOPIC --why REASON (--message MESSAGE | --note ITEM --quote QUOTE) "
        "[--operation ID] ... offers a change for a person to review.",
    ),
    'docs/knowledge.md': (
        "When a Wiki has Ask before recording enabled, an agent uses aim-next know propose "
        "WIKI TOPIC and checks the returned state.",
        "When a Wiki has Ask before recording enabled (approve_first), an agent uses aim-next know propose "
        "WIKI TOPIC and checks the returned state.",
        "Recording: ask first Use know propose even when the owner supplied the fact.",
        "Also use this path when another Wiki sharing the page asks first or the offer needs approval, "
        "such as a speculative suggestion, an open question or an explicit request for review. "
        "sh aim-next know propose WIKI TOPIC --why REASON --subject SUBJECT --message MESSAGE "
        "--words WORDS --page PAGE --section SECTION --field FIELD",
        "Check the state returned by know propose.",
        "When approval is required, offer the answer with know propose and --answers QUESTION.",
    ),
}

# These prompts are gated by the enclosing Python statement.
REVIEWED_CODE = {
    'aim_next/research_wikis.py':
        """if wiki["approve_first"]: record = (f"Offer the answer with know propose {wiki['id']} TOPIC """
        """--answers {question['id']} …. Use this Find out topic and cite your findings reply. """
        """The person can record the offer.")""",
    'aim_next/cli_knowledge.py':
        """if wiki["approve_first"]: self.out.plain(f"Recording: ask first · Offer with know propose """
        """{wiki['id']} {wiki['topic_id']} …. If proposed, a person records the offer.")""",
    'aim_next/wiki_recording.py':
        'next_step = "Offer it with know propose WIKI TOPIC …." '
        'raise Refusal("FORBIDDEN", "This wiki asks before recording. " + next_step)',
}

# A single newline can wrap an "ordinary facts or when ..." instruction.
# Only a new paragraph, list item or sentence can start an approval rule.
START = r'(?:\A\s*|(?<=[.!?])\s+|\n\s*\n\s*|^[ \t]*[-*]\s+)'
APPROVAL = re.compile(
    r'(?:(?:when|if) (?:ask[- ]before[- ]recording|approve_first) is (?:on|enabled(?: by a person)?), '
    r'use (?:aim-next )?know propose(?: wiki topic)?|'
    r'use know propose --task for work (?:that needs approval|the person needs to approve))\.'
)


def check_guidance(path, source):
    if path.endswith('.py'):
        # Adjacent Python literals can wrap a single instruction across lines.
        source = source.replace('\\n', ' ')
        source = re.sub(r"""['"]\s+[fr]*['"]""", '', source)
    text = source.casefold().replace('`', '').replace('**', '')
    if re.search(r'you\s+only\s+offer', text):
        raise AssertionError(f'{path}: obsolete keeper instruction "you only offer"')
    if not re.search(r'know\s+propose', text):
        return

    # Preserve line boundaries until complete statements have been checked.
    # Consume each reviewed example once. A second use needs its own gate.
    def literal(example):
        return r'\s+'.join(map(re.escape, example.casefold().split()))

    if path in REVIEWED_CODE:
        statement = r'^[ \t]*' + literal(REVIEWED_CODE[path]) + r'[ \t]*$'
        text = re.sub(statement, '', text, count=1, flags=re.M)
    for instruction in REVIEWED.get(path, ()):
        # Standalone CLI examples end at the end of the command line.
        end = r'(?=\s|$)' if instruction.endswith('.') else r'[ \t]*$'
        text = re.sub(START + literal(instruction) + end, '.', text, count=1, flags=re.M)
    text = re.sub(r'know\s+propose', 'know propose', text)
    for part in re.split(START, text, flags=re.M):
        instruction = ' '.join(part.split())
        first = instruction.find('know propose')
        if first >= 0 and not APPROVAL.fullmatch(instruction):
            excerpt = instruction[max(0, first - 65):first + 77]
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
        conditional = ('Recording: ask first\n'
                       'Ask before recording is on. Use know propose even for facts the owner supplied.')
        path = 'aim_next/wiki_authoring.py'
        check_guidance(path, conditional)
        with self.assertRaisesRegex(AssertionError, 'know propose'):
            check_guidance(path, conditional.replace('is on', 'is off'))

    def test_approval_cannot_be_one_of_several_recording_modes(self):
        guide = 'aim_next/wiki_authoring.py'
        seat = 'docs/seats/new.md'
        for path, text in (
            (guide, 'In a Wiki that records directly or in a Wiki that asks before recording, '
                    'use know propose with the same field, date and a readable source.'),
            (seat, 'For ordinary sourced facts or when Ask before recording is on, use `know propose`.'),
            (seat, 'For ordinary sourced facts or\nif approve_first is enabled, use know propose.'),
            (seat, 'When Ask before recording is on, use know propose even when it is off.'),
            (seat, 'For ordinary facts, use know propose --task for work that needs approval.'),
            (guide, 'In a Wiki that asks before recording, use know propose for every fact regardless of mode.'),
        ):
            with self.subTest(text=text), self.assertRaisesRegex(AssertionError, 'know propose'):
                check_guidance(path, text)

    def test_approval_examples_must_remain_conditional(self):
        for path, example in (
            ('docs/agent-guide.md',
             'For **Ask before recording**, use the original message’s topic in\n'
             '`aim-next know propose WIKI TOPIC --message MESSAGE --subject SUBJECT --words WORDS '
             '--page PAGE --section SECTION --field FIELD --why REASON`.'),
            ('docs/knowledge.md',
             'When a Wiki has **Ask before recording** enabled, an agent\n'
             'uses `aim-next know propose WIKI TOPIC` and checks the returned state.'),
        ):
            with self.subTest(path=path):
                check_guidance(path, example)
                with self.assertRaisesRegex(AssertionError, 'know propose'):
                    check_guidance(path, 'For ordinary facts or ' + example)

    def test_allows_direct_recording_and_explicit_approval(self):
        check_guidance('synthetic.md', """
            File sourced facts with know add and fact place.
            When Ask before recording is on, use `know propose`.
            If approve_first is enabled by a person, use aim-next know propose WIKI TOPIC.
            Use know propose --task for work that needs approval.
        """)
