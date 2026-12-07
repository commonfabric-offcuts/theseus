from __future__ import annotations

import json
from pathlib import Path
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


TOOL = Path(__file__).resolve().parents[1] / 'tools' / 'prepare_kalyan_google.py'


class KalyanGoogleConfig(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.private = Path(temporary.name)
        self.client = self.private / 'desktop.json'
        self.output = self.private / 'config.toml'
        self.write_client('installed')

    def write_client(self, kind):
        self.client.write_text(json.dumps({kind: {'client_id': 'fixture-id', 'client_secret': 'fixture-secret'}}))
        self.client.chmod(0o600)

    def run_tool(self, *args):
        return subprocess.run([sys.executable, '-I', str(TOOL), *args], capture_output=True, text=True)

    def render(self):
        return self.run_tool('--client-json', str(self.client), '--out', str(self.output))

    def test_public_route_map_has_only_the_three_self_mode_urls(self):
        result = self.run_tool('--route-map')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {
            'kalyan_gmail': {'url': 'https://gmailmcp.googleapis.com/mcp/v1self'},
            'kalyan_calendar': {'url': 'https://calendarmcp.googleapis.com/mcp/v1self'},
            'kalyan_drive': {'url': 'https://drivemcp.googleapis.com/mcp/v1self'},
        })

    def test_private_config_uses_the_approved_tools_and_scopes(self):
        result = self.render()
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, '', ''))
        self.assertEqual(stat.S_IMODE(self.output.stat().st_mode), 0o600)
        value = self.output.read_text()
        expected = {
            'kalyan_gmail': (['gmail.readonly', 'gmail.drafts.create'],
                            ['search_threads', 'get_thread', 'get_message', 'create_draft', 'get_draft']),
            'kalyan_calendar': (['calendar.readonly'], ['list_calendars', 'list_events', 'search_events', 'get_event']),
            'kalyan_drive': (['drive.readonly'], ['search_files', 'get_file_metadata', 'read_file_content']),
        }
        for name, (scopes, tools) in expected.items():
            start = value.index(f'[mcp_servers.{name}]\n')
            end = value.index(f'[mcp_servers.{name}.oauth]\n', start)
            table = dict(line.split(' = ', 1) for line in value[start:end].splitlines()[1:])
            self.assertEqual(json.loads(table['scopes']), ['https://www.googleapis.com/auth/' + scope for scope in scopes])
            self.assertEqual(json.loads(table['enabled_tools']), tools)
        self.assertEqual(value.count('client_secret = "fixture-secret"'), 3)

    def test_existing_config_is_preserved(self):
        self.output.write_text('operator settings')
        result = self.render()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.output.read_text(), 'operator settings')
        self.assertNotIn('fixture-secret', result.stderr)

    def test_non_desktop_or_shared_client_is_refused(self):
        self.write_client('web')
        self.assertEqual(self.render().returncode, 2)
        self.assertFalse(self.output.exists())
        self.write_client('installed')
        self.client.chmod(0o644)
        self.assertEqual(self.render().returncode, 2)
        self.assertFalse(self.output.exists())
