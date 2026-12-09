from __future__ import annotations

from urllib.parse import quote, urlencode


def query_link(params):
    """Build an authored link that opens inside the current instance."""
    return "?" + urlencode(params, quote_via=quote)
