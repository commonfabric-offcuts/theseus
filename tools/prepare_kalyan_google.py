#!/usr/bin/python3 -I
from __future__ import annotations

"""Render Kalyan's restricted Google server tables into a new private Codex config."""

import argparse
import json
import os
from pathlib import Path
import stat
import tempfile

GOOGLE_SCOPE = 'https://www.googleapis.com/auth/'
SERVERS = {
    'kalyan_gmail': {
        'url': 'https://gmailmcp.googleapis.com/mcp/v1self',
        'scopes': ['gmail.readonly', 'gmail.drafts.create'],
        'enabled_tools': ['search_threads', 'get_thread', 'get_message', 'create_draft', 'get_draft'],
    },
    'kalyan_calendar': {
        'url': 'https://calendarmcp.googleapis.com/mcp/v1self',
        'scopes': ['calendar.readonly'],
        'enabled_tools': ['list_calendars', 'list_events', 'search_events', 'get_event'],
    },
    'kalyan_drive': {
        'url': 'https://drivemcp.googleapis.com/mcp/v1self',
        'scopes': ['drive.readonly'],
        'enabled_tools': ['search_files', 'get_file_metadata', 'read_file_content'],
    },
}


def desktop_client(source):
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, encoding='utf-8') as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o077 or info.st_size > 65536):
            raise ValueError('Use the private owner-only Desktop OAuth client JSON.')
        value = json.load(stream)
    installed = value.get('installed') if isinstance(value, dict) else None
    if not isinstance(installed, dict):
        raise ValueError('The OAuth client JSON must contain a Desktop app client.')
    values = [installed.get(key) for key in ('client_id', 'client_secret')]
    if any(not isinstance(value, str) or not value.strip() for value in values):
        raise ValueError('The Desktop app client must contain its client ID and secret.')
    return values


def project_toml(client_id, secret):
    lines = []
    for name, config in SERVERS.items():
        scopes = [GOOGLE_SCOPE + scope for scope in config['scopes']]
        lines.extend([
            f'[mcp_servers.{name}]',
            f'url = {json.dumps(config["url"])}',
            f'scopes = {json.dumps(scopes)}',
            f'enabled_tools = {json.dumps(config["enabled_tools"])}',
            f'[mcp_servers.{name}.oauth]',
            f'client_id = {json.dumps(client_id)}',
            f'client_secret = {json.dumps(secret)}',
            '',
        ])
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--client-json', type=Path)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--route-map', action='store_true', help='Print only the public URL map.')
    args = parser.parse_args()
    if args.route_map:
        print(json.dumps({name: {'url': config['url']} for name, config in SERVERS.items()}, indent=2))
        return
    if args.client_json is None or args.out is None:
        parser.error('Specify --client-json and --out to render the private config.')
    try:
        contents = project_toml(*desktop_client(args.client_json))
    except (OSError, UnicodeError, json.JSONDecodeError):
        parser.exit(2, 'Could not read the private Desktop OAuth client JSON.\n')
    except ValueError as error:
        parser.exit(2, str(error) + '\n')
    try:
        folder = args.out.parent
        info = folder.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077):
            parser.exit(2, 'Create a private owner-only destination directory before rendering.\n')
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=folder) as stream:
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
            os.link(stream.name, args.out)
    except FileExistsError:
        parser.exit(2, 'The output already exists. Render a new private file before merging existing settings.\n')
    except OSError:
        parser.exit(2, 'Could not write the private Codex config.\n')


if __name__ == '__main__':
    main()
