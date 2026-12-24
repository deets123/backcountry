"""Web search behind one small interface (contract section 3), so the service can be swapped.

Tavily now: a basic search is 1 credit (1,000 free a month). The key goes only in the Authorization header: never in
a URL, a log line or an error message. Only the standard library is used (urllib, with certifi as nps.py does), so
this adds no dependency. Redirects are not followed, so the key never travels anywhere else.
"""
from __future__ import annotations

import json
import ssl
import urllib.request
from typing import Callable, Protocol

import certifi

HOST = "https://api.tavily.com/search"
TIMEOUT_S = 60.0
MAX_BYTES = 4_000_000
MAX_RESULTS = 5
OFFICIAL_DOMAINS = (".gov",)  # plus the state park agencies on web_notices.OFFICIAL_SITES


class SearchError(RuntimeError):
    """The search failed. The message never contains the key or the query."""


class SearchClient(Protocol):
    def search(self, query: str, official: bool) -> list[dict]:
        """Results as {"url", "title", "raw_content", "published_date"}; `official` limits them to official sites,
        otherwise they are news."""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _post(url: str, body: dict, headers: dict) -> dict:
    request = urllib.request.Request(url, data=json.dumps(body).encode(),
                                     headers={**headers, "Content-Type": "application/json"})
    context = ssl.create_default_context(cafile=certifi.where())
    opener = urllib.request.build_opener(_NoRedirect(), urllib.request.HTTPSHandler(context=context))
    with opener.open(request, timeout=TIMEOUT_S) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("response too big")
    return json.loads(data)


class Tavily:
    def __init__(self, key: str, official_sites: tuple[str, ...] = (), post: Callable = _post):
        self._key, self._sites, self._post = key, official_sites, post

    def search(self, query: str, official: bool) -> list[dict]:
        body = {"query": query, "search_depth": "basic", "max_results": MAX_RESULTS, "include_raw_content": "text"}
        if official:
            body["include_domains"] = [*OFFICIAL_DOMAINS, *self._sites]
        else:
            body["topic"] = "news"
        try:
            doc = self._post(HOST, body, {"Authorization": f"Bearer {self._key}"})
        except Exception as e:  # its text could hold anything: say only what kind of failure it was
            raise SearchError(f"The web search failed ({type(e).__name__}).") from None
        results = doc.get("results") if isinstance(doc, dict) else None
        return [r for r in results if isinstance(r, dict)] if isinstance(results, list) else []
