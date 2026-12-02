"""Stand-in for Google sign-in. Only the token exchange is replaced: sign-in links are built for real."""
import base64
import json
import time

from google_auth_oauthlib.flow import Flow
from oauthlib.oauth2.rfc6749.errors import InvalidGrantError

# Google gives each person who signs in a different code.
ACCOUNTS = {
    "asha-code": {"sub": "101", "email": "asha@example.com", "name": "Asha Rao", "picture": "https://example.com/asha.png"},
    "ben-code": {"sub": "102", "email": "ben@example.com", "name": "Ben Shah", "picture": "https://example.com/ben.png"},
}


def _encode(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")


class FakeFlow(Flow):
    def fetch_token(self, code, **kwargs):
        if code not in ACCOUNTS:
            raise InvalidGrantError("Bad Request")
        # Google returns a refresh token for any sign-in that was started with offline access.
        self.oauth2session.token = {
            "access_token": f"{code}-access",
            "refresh_token": f"{code}-refresh",
            "id_token": f"{_encode({'alg': 'RS256'})}.{_encode(ACCOUNTS[code])}.signature",
            "scope": self.oauth2session.scope,
            "token_type": "Bearer",
            "expires_in": 3599,
            "expires_at": time.time() + 3599,
        }
        return self.oauth2session.token
