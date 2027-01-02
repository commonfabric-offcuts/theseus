from __future__ import annotations

from pathlib import Path
import unittest


DOCS = Path(__file__).resolve().parents[1] / 'docs'


class AgentReplyGuidanceCase(unittest.TestCase):
    def sections(self):
        guide = (DOCS / 'agent-guide.md').read_text(encoding='utf-8')
        deployment = (DOCS / 'seats/working-with-tony.md').read_text(encoding='utf-8')
        return ((guide.split('## Answering the requester\n', 1)[1].split('\n## ', 1)[0]),
                (deployment.split('## Reply in the request’s stack\n', 1)[1].split('\n## Requests and decisions for Tony', 1)[0]))

    def test_requester_reply_stays_in_its_stack_and_escalation_is_separate(self):
        for section in self.sections():
            words = ' '.join(section.split())
            self.assertIn('Answer the person who asked in their existing reply stack.', words)
            self.assertIn('existing private channel', words)
            self.assertRegex(words, r'private escalation (?:to Tony separate|route separately)')

    def test_prompt_history_keeps_the_import_and_has_one_operator(self):
        for section in self.sections():
            words = ' '.join(section.split())
            self.assertRegex(words, r'Hosted seats keep (?:their imported prompt|the prompt they imported)\.')
            self.assertIn('Tony, or tony-hands acting on his behalf,', words)
            self.assertRegex(words, r'Tony edits (?:the Mac agents\x27 home files|the home files for agents running on the Mac)')
