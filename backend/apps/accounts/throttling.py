from rest_framework.request import Request
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView


class LoginRateThrottle(ScopedRateThrottle):
    """One limit for every login attempt, whoever sends it.

    DRF's default key is the client address, and behind Cloudflare and the Next.js proxy that
    is the whole X-Forwarded-For header, whose first part the client writes itself: changing it
    on every attempt would dodge a per-client limit. There is a single user, so a global limit
    costs nothing and can't be dodged. The cache it counts in is shared by the gunicorn
    workers (settings.CACHES), so the limit is the real total.
    """

    def get_cache_key(self, request: Request, view: APIView) -> str:
        return self.cache_format % {"scope": self.scope, "ident": "all-clients"}
