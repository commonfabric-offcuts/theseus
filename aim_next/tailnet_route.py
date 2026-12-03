from __future__ import annotations

"""Observe the local Tailscale Serve configuration before opening the people door."""

import json
from pathlib import Path
import shutil
import subprocess
from urllib.parse import urlsplit


MAC_TAILSCALE = Path('/Applications/Tailscale.app/Contents/MacOS/Tailscale')


def _mapping(value):
    if not isinstance(value, dict):
        raise ValueError('Tailscale returned an invalid Serve configuration')
    return value


def _routes(config, name):
    return _mapping(config.get(name, {}))


def _unique(pairs):
    decoded = dict(pairs)
    if len(decoded) != len(pairs):
        raise ValueError('ambiguous Serve configuration')
    return decoded


def _backend_port(value):
    if not isinstance(value, str):
        return None
    if value.isascii() and value.isdecimal():
        return int(value)
    if value.startswith('unix:'):
        return None
    return urlsplit(value if '://' in value else '//' + value).port


def check_serve_config(value, origin, local_port, people_port):
    config = _mapping(value)
    external = urlsplit(origin)
    https_port = str(external.port or 443)
    web_key = f'{external.hostname}:{https_port}'
    expected_proxy = f'http://127.0.0.1:{people_port}'
    selected = _mapping(_routes(config, 'Web').get(web_key))
    port = _mapping(_routes(config, 'TCP').get(https_port))
    if _routes(selected, 'Handlers') != {'/': {'Proxy': expected_proxy}} or port.get('HTTPS') is not True or set(port) != {'HTTPS'}:
        raise ValueError('Tailscale Serve must route the configured HTTPS origin only to the people port')

    foreground = [_mapping(scope) for scope in _routes(config, 'Foreground').values()]
    if any(https_port in _routes(scope, 'TCP') for scope in foreground):
        raise ValueError('A foreground Tailscale route takes precedence over the configured people port')
    scopes = [config, *foreground, *_routes(config, 'Services').values()]
    for scope in scopes:
        scope = _mapping(scope)
        funnel = _routes(scope, 'AllowFunnel')
        if funnel.get(web_key, False) is not False:
            raise ValueError('Tailscale Funnel must be off for the people origin')
        if scope is not config and web_key in _routes(scope, 'Web'):
            raise ValueError('A second Tailscale route uses the configured people origin')
        for route, entry in _routes(scope, 'Web').items():
            for mount, handler in _routes(_mapping(entry), 'Handlers').items():
                backend = _backend_port(_mapping(handler).get('Proxy'))
                if backend in (local_port, people_port) and not (scope is config and route == web_key and mount == '/'):
                    raise ValueError('A second Tailscale route points to a Theseus listener')
        for handler in _routes(scope, 'TCP').values():
            if _backend_port(_mapping(handler).get('TCPForward')) in (local_port, people_port):
                raise ValueError('A raw Tailscale forward points to a Theseus listener')


def verify_tailnet_route(origin, local_port, people_port):
    binary = shutil.which('tailscale')
    if binary is None and MAC_TAILSCALE.is_file():
        binary = str(MAC_TAILSCALE)
    if binary is None:
        raise ValueError('Tailscale is required when starting a people listener')
    try:
        result = subprocess.run([binary, 'serve', 'status', '--json'], capture_output=True, timeout=4, check=True)
        if len(result.stdout) > 256 * 1024:
            raise ValueError('oversized Serve configuration')
        status = json.loads(result.stdout, object_pairs_hook=_unique)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise ValueError('The Tailscale Serve route could not be verified') from error
    check_serve_config(status, origin, local_port, people_port)
