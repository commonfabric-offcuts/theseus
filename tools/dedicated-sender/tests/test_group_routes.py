from __future__ import annotations

"""Execute the production dispatch logic with offline stubs and no Messages target."""
from pathlib import Path
import subprocess
import unittest

SOURCE = (Path(__file__).resolve().parents[1] / "Deliver.applescript").read_text()
PURE, REST = SOURCE.split("-- Messages boundary.", 1)
HANDLER = "on deliverpayload(argv)" + REST.split("on deliverpayload(argv)", 1)[1]

STUBS = '''
property actions : {}
property failOn : 0
property checked : 0
property matches : {"chat1"}
on locateGroup(sourceAccount, requested)
    return my uniqueKey(matches)
end locateGroup
on checkedGroup(chatKey, accountKey, requested)
    set checked to checked + 1
    set pair to {"a@example.invalid", "b@example.invalid"}
    if checked is failOn then set end of pair to "third@example.invalid"
    if not my samePair(requested, pair) then error "membership changed"
    return chatKey
end checkedGroup
on recordAction(kindName, chatKey)
    set end of actions to kindName & "@" & chatKey
end recordAction
'''


def run_fixture(setup, arguments):
    script = HANDLER
    changes = {
        'tell application id "com.apple.MobileSMS"': 'tell me',
        'set senderAccount to first account whose service type is iMessage': 'set senderAccount to "account"',
        'set accountKey to get id of senderAccount': 'set accountKey to "account"',
        'set targetRef to participant destination of senderAccount': 'set targetRef to destination',
        'send messageText to targetRef': 'my recordAction("text", targetRef)',
        'send imageToSend to targetRef': 'my recordAction("image", targetRef)',
    }
    for before, after in changes.items():
        if script.count(before) != 1:
            raise AssertionError("Check updated script boundaries")
        script = script.replace(before, after)
    source = PURE + STUBS + script + '''
on run
    %s
    try
        my deliverpayload(%s)
    on error
        set end of actions to "stopped"
    end try
    return actions
end run
''' % (setup, arguments)
    if any(token in source.lower() for token in ("tell application", " send ", "mobilesms", "do shell")):
        raise AssertionError("Fixture must be fully offline")
    return subprocess.check_output(["/usr/bin/osascript", "-"], text=True, input=source, timeout=10).strip()


class Routes(unittest.TestCase):
    args = '{"#group-v1", "b@example.invalid", "a@example.invalid", "sample", "/tmp/fixture.png"}'

    def test_group_text_and_file_share_one_chat(self):
        self.assertEqual(run_fixture("", self.args), "text@chat1, image@chat1")

    def test_changed_before_caption(self):
        self.assertEqual(run_fixture("set failOn to 1", self.args), "stopped")

    def test_changed_before_picture(self):
        self.assertEqual(run_fixture("set failOn to 2", self.args), "text@chat1, stopped")

    def test_missing_or_ambiguous(self):
        for choices in ("{}", '{"chat1", "chat2"}'):
            self.assertEqual(run_fixture("set matches to " + choices, self.args), "stopped")

    def test_direct_stays_direct(self):
        self.assertEqual(run_fixture("", '{"one@example.invalid", "sample"}'), "text@one@example.invalid")


if __name__ == "__main__":
    unittest.main()
