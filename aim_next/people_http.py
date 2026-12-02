from __future__ import annotations

from dataclasses import dataclass
import hmac
import re
from threading import Lock
from time import monotonic
from urllib.parse import parse_qsl, urlencode

from .passkey_setup import encoded, token_parts


COOKIE_NAME = '__Host-theseus-session'
AUTH_REQUEST_BYTES = 64 * 1024
AUTH_FIELDS = {
    '/api/auth/setup/options': {'setup_token'},
    '/api/auth/setup/verify': {'setup_token', 'challenge_id', 'credential'},
    '/api/auth/sign-in/options': set(),
    '/api/auth/sign-in/verify': {'challenge_ticket', 'credential', 'return'},
}


@dataclass(frozen=True)
class PersonRequest:
    person_id: str
    session_id: str
    cookie: str
    expires_ms: int


class CeremonyLimits:
    """A bounded listener-wide budget, independent of caller-supplied forwarding headers."""

    def __init__(self, clock=monotonic, count=24):
        self.clock = clock
        self.count = count
        self.lock = Lock()
        self.windows = {}

    def take(self, path):
        with self.lock:
            now = self.clock()
            reset, used = self.windows.get(path, (0, 0))
            if now >= reset:
                reset, used = now + 60, 0
            if used >= self.count:
                return False
            self.windows[path] = reset, used + 1
            return True


def cookie_token(headers):
    matches = []
    for line in headers.get_all('Cookie', []):
        for item in line.split(';'):
            name, separator, value = item.strip().partition('=')
            if name == COOKIE_NAME:
                matches.append(value if separator else '')
    if len(matches) != 1:
        return None
    try:
        token_parts(matches[0])
    except ValueError:
        return None
    return matches[0]


def bearer(key, session_id):
    return encoded(hmac.digest(key, b'theseus people bearer v1\0' + session_id.encode('ascii'), 'sha256'))


def session_cookie(token, max_age):
    if max_age != 0 or token:
        token_parts(token)
    return f'{COOKIE_NAME}={token}; Path=/; Max-Age={max_age}; Secure; HttpOnly; SameSite=Lax'


def return_path(value):
    """Keep only a topic and its optional message from a root-relative query."""
    if not isinstance(value, str) or not value.startswith('/?') or len(value) > 256:
        return '/'
    try:
        pairs = parse_qsl(value[2:], keep_blank_values=True, strict_parsing=True, max_num_fields=2)
    except ValueError:
        return '/'
    args = dict(pairs)
    if (len(args) != len(pairs) or not args.keys() <= {'topic', 'message'}
            or not re.fullmatch(r't-[0-9a-f]{32}', args.get('topic', ''))
            or ('message' in args and not re.fullmatch(r'm-[0-9a-f]{32}', args['message']))):
        return '/'
    return '/?' + urlencode({key: args[key] for key in ('topic', 'message') if key in args})
