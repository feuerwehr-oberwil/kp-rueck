"""The credentials a caller can send, as the API description names them (`docs/openapi.json`).

`auto_error=False` on each: a scheme only says where the credential is read. The route or its
dependency checks it and says why it refuses.

`Security(session_cookie)` reads the session (`SessionToken` is the parameter type). A route
that reads its own `token` parameter names the scheme beside it, `Security(link_token)`: the
parameter stays, because a missing one is a 422 there. Two schemes on one operation mean
«one of them».
"""

from typing import Annotated, Any

from fastapi import Security
from fastapi.security import APIKeyCookie, APIKeyHeader, APIKeyQuery

session_cookie = APIKeyCookie(
    name="access_token",
    scheme_name="SessionCookie",
    description="The session of a signed-in board user. A sign-in sets it.",
    auto_error=False,
)
#: The session cookie as a route parameter; None when the caller sends none.
SessionToken = Annotated[str | None, Security(session_cookie)]

refresh_cookie = APIKeyCookie(
    name="refresh_token",
    scheme_name="RefreshCookie",
    description="Renews the session. A sign-in sets it.",
    auto_error=False,
)
link_token = APIKeyQuery(
    name="token",
    scheme_name="LinkToken",
    description="The token of a share link: field crews, check-in, alarm intake, wall display or Reko form.",
    auto_error=False,
)
reko_header = APIKeyHeader(
    name="X-Reko-Token",
    scheme_name="RekoFormHeader",
    description="The token of a Reko form link, in a header.",
    auto_error=False,
)
reko_query = APIKeyQuery(
    name="reko_token",
    scheme_name="RekoFormQuery",
    description="The token of a Reko form link, for a photo.",
    auto_error=False,
)
agent_header = APIKeyHeader(
    name="X-Agent-Token",
    scheme_name="PrintAgentHeader",
    description="The shared token of the print agent (PRINT_AGENT_TOKEN).",
    auto_error=False,
)
export_header = APIKeyHeader(
    name="X-Stats-Token",
    scheme_name="IncidentExportHeader",
    description="The token of the system that reads the closed Einsätze (INCIDENT_EXPORT_TOKEN).",
    auto_error=False,
)
webhook_header = APIKeyHeader(
    name="X-Webhook-Secret",
    scheme_name="AlarmSecretHeader",
    description="The station's shared alarm secret.",
    auto_error=False,
)
webhook_query = APIKeyQuery(
    name="secret",
    scheme_name="AlarmSecretQuery",
    description="The station's shared alarm secret, for a sender that cannot set a header. It is read before the header.",
    auto_error=False,
)

#: `openapi_extra=` of a route that also answers without any of its schemes (`logout`), or
#: that takes a token in its body (the Reko report).
NO_LOGIN_NEEDED: dict[str, Any] = {"security": [{}]}
