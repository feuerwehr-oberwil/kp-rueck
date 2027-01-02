"""Application configuration using pydantic-settings."""

import logging
import os
from typing import Literal
from urllib.parse import urlsplit

import httpx
from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from . import live_link
from .offsite_store import PUBLIC_KEY
from .telemetry.dsn import UPSTREAM_DSN

logger = logging.getLogger(__name__)


# Machine credentials that stop a production boot when they are set and shorter than 32
# characters (`Settings.check_token_length`).
REFUSED_WHEN_SHORT = frozenset(
    {"STANDBY_SYNC_TOKEN", "PRINT_AGENT_TOKEN", "ALARM_WEBHOOK_SECRET", "INCIDENT_EXPORT_TOKEN"}
)


def _check_kp_front_pair(url_var: tuple[str, str], secret_var: tuple[str, str], *, switches: str, example: str) -> None:
    """Refuse one half of an address + secret pair, or an address the secret must not travel to.

    https, or plain http to this machine (a test stub). The two stacks share no compose
    network (docs/RUNNING-BOTH.md), so KP Front is reached at its https address; plain http
    anywhere else would send the secret and the data readable across the network. The URL
    is parsed as the sender will (httpx), so a bad port stops the boot, not the first request.
    """
    (url_name, url), (secret_name, secret) = url_var, secret_var
    if bool(url) != bool(secret):
        missing = secret_name if url else url_name
        raise ValueError(
            f"{url_name} and {secret_name} belong together – {missing} is empty. "
            f"Set both to switch {switches} on, or clear both to switch it off."
        )
    if not url:
        return
    try:
        parsed = httpx.URL(url)
    except httpx.InvalidURL as exc:
        raise ValueError(f"{url_name} is no valid address ({exc}): {url!r}") from exc
    if parsed.port is not None and not 0 < parsed.port < 65536:
        raise ValueError(f"{url_name} has no valid port ({parsed.port}): {url!r}")
    if parsed.scheme not in ("http", "https") or not parsed.host:
        raise ValueError(f"{url_name} must be an http(s) address, e.g. {example} (got {url!r})")
    if parsed.scheme == "http" and parsed.host not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError(f"{url_name} must be https for {parsed.host} – plain http is for this machine only")


class Settings(BaseSettings):
    """Application settings."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        # A refused boot prints the validation error. Without this, pydantic prints the input
        # beside it: the short token itself, and the start of SECRET_KEY.
        hide_input_in_errors=True,
    )

    # Database
    database_url: str = "postgresql+asyncpg://kprueck:kprueck@localhost:5433/kprueck"

    @field_validator("database_url", mode="before")
    @classmethod
    def convert_postgres_url(cls, v: str) -> str:
        """Convert postgresql:// to postgresql+asyncpg:// for Railway compatibility."""
        if v.startswith("postgresql://") and not v.startswith("postgresql+asyncpg://"):
            return v.replace("postgresql://", "postgresql+asyncpg://", 1)
        return v

    # CORS
    # PUBLIC_URL is the name this had until 0.2. Three documents promise the old name still
    # works, and until now that was true only of the compose file, which maps it in a shell
    # substitution – a Railway station (variables set on the service, no compose file) that
    # followed the "an existing installation needs no change" advice fell back to the
    # localhost defaults below and lost every API call. Accepting it here makes the promise
    # true everywhere. CORS_ORIGINS wins when both are set.
    cors_origins: list[str] | str = Field(
        default=["http://localhost:3000", "http://localhost:3001"],
        validation_alias=AliasChoices("CORS_ORIGINS", "PUBLIC_URL"),
    )

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: str | list[str]) -> list[str]:
        """Parse CORS origins from comma-separated string or list."""
        if isinstance(v, str):
            return [origin.strip() for origin in v.split(",")]
        return v

    # Origins Railway and a split deployment add to CORS_ORIGINS (`allowed_origins`).
    railway_public_domain: str = ""  # the frontend's domain, without a scheme
    railway_static_url: str = ""  # the backend's domain, without a scheme
    frontend_url: str = ""  # a full origin

    @property
    def allowed_origins(self) -> list[str]:
        """The browser origins both REST CORS (main.py) and Socket.IO (websocket_manager.py) accept.

        An explicit list, never a wildcard: a wildcard would let any other Railway deployment
        call the API, or hijack the board's socket (Cross-Site WebSocket Hijacking). Blanks and
        duplicates dropped, order kept.
        """
        origins = [
            *self.cors_origins,
            f"https://{self.railway_public_domain}" if self.railway_public_domain else "",
            f"https://{self.railway_static_url}" if self.railway_static_url else "",
            self.frontend_url,
        ]
        return list(dict.fromkeys(origin for origin in origins if origin))

    # Caddy's site address on the compose stack. Non-empty = this deployment is served over
    # public HTTPS; empty = plain HTTP on a trusted LAN. The backend does not route anything
    # with it – it is read solely so the cookie policy has a TLS signal that does not depend
    # on CORS_ORIGINS being right (app/auth/config.py). Same `.env`, same value Caddy uses,
    # reaching us through the `env_file:` pass-through in docker-compose.yml. Without a field
    # here `extra="ignore"` would swallow it: not an error, just permanently invisible.
    domain: str = ""

    # API
    api_v1_prefix: str = "/api"
    project_name: str = "KP Rück API"
    version: str = "0.10.0"
    description: str = "API for firefighting operations dashboard"

    # Build stamp: which commit this image was built from. The image workflows pass GIT_SHA as
    # a build arg; Railway passes RAILWAY_GIT_COMMIT_SHA to the declared ARG (backend/Dockerfile).
    # Empty in a plain `uv run` dev process, where the checkout in front of you is the answer.
    git_sha: str = ""

    # Uvicorn
    # Binds all interfaces on purpose: the process only ever listens inside its container, and
    # the only thing that reaches it is Caddy on the compose network. Binding 127.0.0.1 instead
    # would make the container unreachable from the proxy – the service would simply not work.
    # What is actually exposed to the host is decided by `ports:` in docker-compose.yml, and the
    # backend publishes none. nosec B104: the finding does not apply to a containerised service.
    host: str = "0.0.0.0"  # noqa: S104 – the container network is the boundary, not the process  # nosec B104
    port: int = 8000

    # Security - MUST be set via environment variable
    secret_key: str = ""  # Auto-generated in dev, required via env var in production

    @field_validator("secret_key", mode="before")
    @classmethod
    def generate_or_validate_secret_key(cls, v: str | None) -> str:
        """
        Generate secure key for development or validate production key.

        In development: Auto-generates secure random key if not set.
        In production: Requires explicit strong key via env var.
        """
        import secrets

        from app.environment import is_production_environment

        is_production = is_production_environment()

        # If no key provided
        if not v:
            if is_production:
                raise ValueError(
                    "SECRET_KEY environment variable is required in production. "
                    "Generate a strong key with: openssl rand -hex 32"
                )
            else:
                # Auto-generate secure key for local development
                generated_key = secrets.token_hex(32)  # 256-bit key
                logger.warning("Generated a development SECRET_KEY (sessions end on restart)")
                return generated_key

        # Validate provided key
        # List of weak default patterns that must be rejected
        weak_defaults = [
            "dev-secret-key",
            "change-in-production",
            "change_this",
            "secret",
            "password",
            "test",
            "demo",
        ]

        # Check if key contains any weak patterns (case-insensitive)
        v_lower = v.lower()
        for weak_pattern in weak_defaults:
            if weak_pattern in v_lower:
                # In production, reject weak keys entirely
                if is_production:
                    raise ValueError(
                        f"SECRET_KEY contains weak pattern '{weak_pattern}'. "
                        "You MUST set a strong SECRET_KEY environment variable in production. "
                        "Generate one with: openssl rand -hex 32"
                    )
                # In development, warn but allow (for local testing)
                logger.warning("SECRET_KEY contains weak pattern %r – acceptable in development only", weak_pattern)

        # Enforce minimum length (256 bits = 32 bytes = 64 hex chars recommended)
        if len(v) < 32:
            raise ValueError(
                f"SECRET_KEY must be at least 32 characters long (current: {len(v)}). "
                "Generate a strong key with: openssl rand -hex 32"
            )

        return v

    # Demo Mode
    demo_mode: bool = False  # Set DEMO_MODE=true for public demo deployment
    demo_reset_hours: int = 2  # How often to reset demo data (hours)

    # Audit Log Retention
    # 0 = keep everything, and that is the default. The audit log is what the README calls a
    # defensible record; deleting it on a timer nobody was told about is the opposite of that.
    # It used to default to 90 days, so a deployment more than three months old had already
    # lost the trail for its earliest operations without anything saying so.
    #
    # Keeping everything is only affordable because the log now grows with ACTIVITY rather
    # than with traffic: middleware/audit.py records mutations only. While reads were logged
    # too, the ~5 s board poll meant two idle wall displays wrote on the order of a gigabyte a
    # year against this same "keep forever" default – a full disk, reached without anybody
    # doing anything. Mutations alone are a few hundred thousand rows a year for a busy
    # station, which keeps indefinitely on any disk. If reads are ever logged again, this
    # default has to be revisited in the same change.
    # Set a positive number of days to prune (demo mode caps at 7 regardless).
    audit_retention_days: int = 0
    audit_cleanup_interval_hours: int = 24  # How often the cleanup job runs (hours)

    # Login throttling
    # A command post NATs every tablet and wall display behind ONE public IP,
    # so a per-IP limit that counts every attempt locks out the whole crew as
    # soon as a few people sign in within the same minute. Brute-force
    # protection therefore lives in the per-username FAILURE throttle below;
    # this per-IP ceiling only exists to blunt username spraying from a single
    # host and is set well above legitimate command-post traffic.
    login_rate_limit_per_ip: str = "30/minute"
    # Consecutive FAILED logins for one username from one IP before that pair
    # is locked out. Successful logins never consume budget and clear the
    # counter, so honest operators can never lock each other out.
    login_max_failed_attempts: int = 5
    login_failed_lockout_seconds: int = 300  # Lockout duration after the cap
    login_failed_window_seconds: int = 900  # Failures older than this are forgotten
    # Wrong Feld-Codes against ONE Ereignis from every phone and address together
    # (crud/feld/access.py). At this many within an hour the door takes no new code unlocks
    # until that hour is over or the KP makes a new code; bound phones and an editor's session
    # keep working, and the bell tells the KP. 0 = no Ereignis-wide budget.
    feld_code_event_failures_per_hour: int = 50

    # First-run setup: the Einrichtungscode an UNCLAIMED board asks for (auth/setup_token.py).
    # SETUP_TOKEN = use this value instead of a generated one (never printed to the log).
    # SETUP_TOKEN_REQUIRED = true/false decides outright; empty = required when the deployment
    # looks internet-facing (production with a DOMAIN, on Railway, or an https CORS origin),
    # not on a LAN or in development. A claimed board ignores both.
    setup_token: str = ""
    setup_token_required: bool | None = None

    @field_validator("setup_token_required", mode="before")
    @classmethod
    def _blank_setup_token_required_is_auto(cls, v: object) -> object:
        # `SETUP_TOKEN_REQUIRED=` copied blank out of .env.example means "decide for me", not a
        # boot-stopping bool parse error.
        if isinstance(v, str) and v.strip() == "":
            return None
        return v

    # SSO provisioning
    # Comma-separated emails (case-insensitive) that get role=editor on first
    # Microsoft login. Everyone else gets `pending` (no right until an admin gives a role):
    # any tenant member can reach the login, so every right must be an explicit grant.
    sso_editor_allowlist: str = ""
    # Comma-separated Entra object IDs (the user's «Object ID» in the Entra portal) of guest
    # or external accounts that may sign in. Every other guest is refused: a guest is in the
    # tenant because somebody shared a file or a team with them, not because they belong to
    # the station. The object ID, not the e-mail: a guest's e-mail is set by their home tenant.
    sso_guest_allowlist: str = ""
    # Refuse a Microsoft token that does not say whether its user is a member or a guest (the
    # optional ID-token claim `acct`). Off by default: until the app registration sends `acct`,
    # no token has it, and «on» would lock every member out. Switch it on AFTER you added the
    # claim in Entra and a member has signed in: then a guest account that was created inside
    # your own tenant, which no other claim gives away, cannot pass as a member.
    sso_require_acct_claim: bool = False

    # Alarm intake
    # Shared secret for POST /api/alarms and the Divera webhook. Set here it WINS over the
    # value in the settings table, so a deployment can be provisioned entirely from .env
    # instead of reading the auto-generated one back out of the database with SQL. Empty =
    # fall back to the DB value (auto-generated on first boot), which stays the default.
    alarm_webhook_secret: str = ""

    # Print Agent
    # Shared token for the print agent endpoints. Fail CLOSED: empty means the four agent
    # endpoints answer 403 for everyone, not that they are open. Setting it is the
    # deployment's opt-in to printing – see api/print.py::require_print_agent.
    print_agent_token: str = ""

    # Token of `GET /api/stats/incidents` (api/incident_export.py), the closed Einsätze for another
    # system of the station. Empty = 403.
    incident_export_token: str = ""

    # Dead-man's switch: if set to a healthchecks.io / cron-monitor ping URL, a 60 s scheduler
    # job GETs it while the database takes a write – the monitor alerts if the pings ever stop (app
    # or event loop silently dead, Postgres down). Unset → the heartbeat job isn't scheduled.
    # Same name, cadence and rule as kp-front, so both deployments configure identically. See
    # background/heartbeat.py.
    healthcheck_ping_url: str = ""

    # --- Nightly encrypted off-site backup (background/offsite_backup.py, docs/DEPLOYMENT.md §6) ---
    # Off while all six are empty; a half-set group stops the start. The Entra app may open the one
    # folder only, and this server holds the PUBLIC key only: it cannot read its own backups.
    offsite_backup_tenant_id: str = ""
    offsite_backup_client_id: str = ""
    offsite_backup_client_secret: str = ""
    offsite_backup_drive_id: str = ""
    offsite_backup_folder_id: str = ""
    offsite_backup_age_recipient: str = ""

    @model_validator(mode="after")
    def _offsite_backup_complete(self) -> "Settings":
        names = [name for name in type(self).model_fields if name.startswith("offsite_backup_")]
        empty = [name.upper() for name in names if not getattr(self, name).strip()]
        if empty and len(empty) < len(names):
            raise ValueError(f"The off-site backup is half set. Missing: {', '.join(empty)}.")
        if not empty and not PUBLIC_KEY.fullmatch(self.offsite_backup_age_recipient):
            # the value is not repeated: it could be the private key
            raise ValueError("OFFSITE_BACKUP_AGE_RECIPIENT must be a public age key (age1…).")
        return self

    # Weather layer on the map (app/services/weather/): MeteoSwiss precipitation radar every
    # 5 min, MeteoSwiss warnings (via MeteoAlarm) and Alertswiss every 10 min, for the station
    # coordinates in Settings. Open federal data, no key. The sources cover Switzerland only, so
    # a station elsewhere – or one whose IT forbids outbound traffic – sets WEATHER_ENABLED=false:
    # no job is scheduled, nothing is fetched, and the map offers no «Wetter» layer.
    weather_enabled: bool = True

    @field_validator("weather_enabled", mode="before")
    @classmethod
    def _blank_weather_flag_is_default(cls, v: object) -> object:
        # compose passes an unset variable through as "" – that means «leave the default».
        if isinstance(v, str) and v.strip() == "":
            return True
        return v

    # WebSocket
    # Reject connects that carry no valid access_token cookie. Default ON.
    #
    # It defaulted to False through "Phase 1", which meant anything that could reach
    # /socket.io could join the operations room and receive live incident broadcasts –
    # addresses, crew assignments – without logging in. Only the admin room was role-gated,
    # and the Socket.IO CORS whitelist is not a control here: CORS is enforced by browsers,
    # and a script that omits or spoofs Origin is not a browser.
    #
    # Nothing legitimate connects anonymously: the client sends withCredentials, the
    # /display/* pages gate on isAuthenticated, and the public share-link board polls over
    # HTTP instead of using the socket. If some client of yours genuinely cannot log in, set
    # WS_REQUIRE_AUTH=false – the board degrades to ~5s polling rather than going blank.
    ws_require_auth: bool = True

    # Geocoding
    # Online address suggestions are mediated by the backend; no public Nominatim autocomplete.
    geocoding_provider: Literal["disabled", "swisstopo", "nominatim"] = "swisstopo"
    geocoding_nominatim_url: str = ""

    @field_validator("geocoding_nominatim_url")
    @classmethod
    def validate_geocoder_url(cls, value: str) -> str:
        value = value.strip().rstrip("/")
        if not value:
            return value
        parsed = urlsplit(value)
        host = (parsed.hostname or "").lower().rstrip(".")
        if (
            parsed.scheme not in {"http", "https"}
            or not host
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or host == "nominatim.openstreetmap.org"
            or host.endswith(".nominatim.openstreetmap.org")
        ):
            raise ValueError("Configure a self-hosted or permitted Nominatim base URL without credentials or query")
        return value

    # Photo Storage
    photos_dir: str = "data/photos"  # Directory for photo uploads (use /mnt/data/photos on Railway)
    # The standby box's key to `POST /api/standby/sync` on the hosted board (docs/STANDBY.md): the
    # same value on both. Empty: the hosted board accepts no standby writes at all.
    standby_sync_token: str = ""
    max_photo_size_mb: int = 10  # Maximum file size in megabytes
    max_photos_per_report: int = 20  # Maximum photos per Reko report
    allowed_photo_extensions: list[str] = [".jpg", ".jpeg", ".png", ".webp"]
    max_excel_import_mb: int = 25  # Maximum size for Excel data imports

    # How many reverse proxies sit in front of this app. Decides which X-Forwarded-For
    # entry is trustworthy (see middleware/rate_limit.client_ip): the caller writes the
    # left of that header, our own proxies append to the right. 1 covers both reference
    # deployments – Caddy in the compose stack, Railway's edge on Railway. Set 0 when the
    # app is exposed directly, which makes the header be ignored entirely.
    trusted_proxy_count: int = 1
    # Shared with the frontend service (the same variable there): its `/backend-api` proxy
    # sends the caller's address with this secret, and only then is it believed
    # (middleware/rate_limit.client_ip_and_source). Needed where the proxy reaches the backend
    # through a public edge (Railway); empty = the header is never trusted.
    client_address_secret: str = ""

    # «An KP Front übergeben» (services/kp_front_handoff.py): an Einsatz is POSTed to KP Front's
    # generic alarm intake. The URL is that endpoint in full (https://<kp-front>/api/alarms), the
    # secret is KP Front's alarm webhook secret (sent as X-Webhook-Secret). Both empty = the action
    # does not exist; one without the other stops the boot.
    kp_front_alarm_url: str = ""
    kp_front_alarm_secret: str = ""

    # The live link (services/kp_front_link.py, docs/LIVE-LINK.md): two connected Einsätze follow each
    # other. The value is the link's own secret, the same as KP_RUECK_LINK in KP Front, and the switch.
    # Off until set: names and the Rapport travel with it.
    kp_front_link: str = ""

    @property
    def kp_front_handoff_configured(self) -> bool:
        """Both halves of the KP Front hand-over are set (the validator refuses one alone)."""
        return bool(self.kp_front_alarm_url.strip() and self.kp_front_alarm_secret.strip())

    @model_validator(mode="after")
    def validate_kp_front_handoff(self) -> "Settings":
        """Refuse one half of the KP Front pair, or a URL the secret must not travel to."""
        _check_kp_front_pair(
            ("KP_FRONT_ALARM_URL", self.kp_front_alarm_url.strip()),
            ("KP_FRONT_ALARM_SECRET", self.kp_front_alarm_secret.strip()),
            switches="«An KP Front übergeben»",
            example="https://front.example.org/api/alarms",
        )
        return self

    # Map layers and the offline map from KP Front (services/map_layers.py): the full address of its
    # `/api/integrations/map-layers` and its read key for them (credential
    # `map_layers_read_key` there). Both empty = the map has no such layers.
    kp_front_layers_url: str = ""
    kp_front_layers_key: str = ""
    # Where the copies lie. Not in PHOTOS_DIR: they are no part of the backup and come again by themselves.
    map_layers_dir: str = "data/map-layers"

    @property
    def kp_front_layers_configured(self) -> bool:
        """Both halves are set. Never in the demo: its visitors have no station's layers."""
        return bool(self.kp_front_layers_url.strip() and self.kp_front_layers_key.strip()) and not self.demo_mode

    @model_validator(mode="after")
    def validate_kp_front_layers(self) -> "Settings":
        """Refuse one half of the pair, or an address the key must not travel to."""
        _check_kp_front_pair(
            ("KP_FRONT_LAYERS_URL", self.kp_front_layers_url.strip()),
            ("KP_FRONT_LAYERS_KEY", self.kp_front_layers_key.strip()),
            switches="the map layers from KP Front",
            example="https://front.example.org/api/integrations/map-layers",
        )
        return self

    @model_validator(mode="after")
    def read_kp_front_link(self) -> "Settings":
        """A value that cannot be the link's secret switches the link off with a warning. It never
        stops the boot: the board works without the link."""
        key = self.kp_front_link.strip()
        problem = live_link.key_problem(key, self.alarm_webhook_secret.strip(), self.kp_front_alarm_secret.strip())
        if problem:
            logger.warning("The live link to KP Front is off: KP_FRONT_LINK – %s", problem)
        self.kp_front_link = "" if problem or key.casefold() == "false" else key
        return self

    # Traccar GPS Integration
    traccar_url: str = ""  # Traccar server URL (e.g., https://gps.example.com)
    traccar_email: str = ""  # Traccar account email for authentication
    traccar_password: str = ""  # Traccar account password for authentication

    # --- Passwordless local login (off by default; see auth/local_autologin.py) ---
    # The station machine that runs the stack opens straight into the board, while every
    # LAN/Tailscale client still signs in normally. Both empty = the feature does not exist:
    # POST /api/auth/local-login answers 404 and no second listener is published.
    #
    # LOCAL_AUTOLOGIN_USER is an EXISTING username, and must not be an admin – a browser on
    # the station desk is not a credential for user management, and the boot refuses an admin
    # outright (verify_account_on_boot). LOCAL_AUTOLOGIN_SECRET is the shared secret Caddy's
    # loopback-only listener stamps onto upstream requests (openssl rand -hex 32); the public
    # site strips the same header, so a LAN client cannot inject it.
    local_autologin_user: str = ""
    local_autologin_secret: str = ""

    @model_validator(mode="after")
    def validate_local_autologin(self) -> "Settings":
        """Both of the local-autologin settings, or neither – and a real secret when on.

        Half-configured is the dangerous shape: with only the user set the station would
        silently keep asking for a password (harmless but baffling), and with only the secret
        set the endpoint would be enabled with nobody to log in as. Fail at startup instead,
        while someone is still looking at the terminal.
        """
        user = self.local_autologin_user.strip()
        secret = self.local_autologin_secret.strip()

        if bool(user) != bool(secret):
            missing = "LOCAL_AUTOLOGIN_SECRET" if user else "LOCAL_AUTOLOGIN_USER"
            raise ValueError(
                f"LOCAL_AUTOLOGIN_USER and LOCAL_AUTOLOGIN_SECRET belong together – {missing} is "
                "empty. Set both to switch passwordless local login on, or clear both to switch "
                "it off."
            )

        # Same floor as SECRET_KEY: this value is the whole proof that a request came from the
        # loopback listener, so a short one is not worth having.
        if secret and len(secret) < 32:
            raise ValueError(
                f"LOCAL_AUTOLOGIN_SECRET must be at least 32 characters long (current: "
                f"{len(secret)}). Generate one with: openssl rand -hex 32"
            )

        return self

    @model_validator(mode="after")
    def check_token_length(self) -> "Settings":
        """Stop a machine credential that is short enough to guess: under 32 characters.

        In production those in `REFUSED_WHEN_SHORT` stop the boot, the same rule as
        SECRET_KEY: each of them alone opens the board to a caller (sync a whole Ereignis, read
        the print queue, raise an alarm, read the Einsätze). Everywhere else, and for the rest, it is a warning.
        """
        from app.environment import is_production_environment

        for name, value in (
            ("STANDBY_SYNC_TOKEN", self.standby_sync_token),
            ("PRINT_AGENT_TOKEN", self.print_agent_token),
            ("INCIDENT_EXPORT_TOKEN", self.incident_export_token),
            ("ALARM_WEBHOOK_SECRET", self.alarm_webhook_secret),
            # KP Front's values, not ours to lengthen – a warning only.
            ("KP_FRONT_ALARM_SECRET", self.kp_front_alarm_secret),
            ("KP_FRONT_LAYERS_KEY", self.kp_front_layers_key),
        ):
            # The value counts as it is stored, like SECRET_KEY. Set it without spaces around it.
            if value and len(value) < 32 and name in REFUSED_WHEN_SHORT and is_production_environment():
                raise ValueError(
                    f"{name} must be at least 32 characters long in production (current: "
                    f"{len(value)}). Generate one with: openssl rand -hex 32"
                )
            if value and len(value.strip()) < 32:
                logger.warning(
                    "%s is only %d characters long. Replace it with a long random value: openssl rand -hex 32",
                    name,
                    len(value.strip()),
                )
        return self

    # Microsoft Entra ID (optional - if set, enables "Login with Microsoft")
    microsoft_client_id: str = ""  # Azure App Registration client ID
    microsoft_tenant_id: str = ""  # Azure Directory (tenant) ID
    microsoft_client_secret: str = ""  # Azure client secret VALUE (not the secret ID!)
    microsoft_redirect_uri: str = ""  # Must match Azure redirect URI exactly

    @property
    def microsoft_auth_enabled(self) -> bool:
        """Check if Microsoft Entra ID auth is configured."""
        return bool(
            self.microsoft_client_id
            and self.microsoft_tenant_id
            and self.microsoft_client_secret
            and self.microsoft_redirect_uri
        )

    # Divera API Integration (for polling as webhook fallback)
    divera_access_key: str = ""  # Divera247 API access key (empty = polling disabled)
    divera_api_url: str = "https://app.divera247.com/api/v2"  # Divera API base URL
    divera_poll_interval_seconds: int = 30  # How often to poll when users are connected
    # Most unknown alarms one poll tries to take in (newest first); known ones don't count.
    # At least 1: 0 or less would silently stop the intake while the poll reports success.
    divera_poll_max_alarms: int = Field(default=50, ge=1)

    # Station index (optional — docs/ROSTER-SNAPSHOT.md «Station index», app/station_index.py):
    # ONE address for all the station's published data, an index.json listing the files by kind
    # with checksums. When it lists a roster, that roster is read and ROSTER_SNAPSHOT_SOURCE below
    # is only the fallback. Empty = nothing fetched.
    station_index_source: str = ""
    station_index_token: str = ""  # bearer token, sent only over https (index + same-host siblings)

    # Roster snapshot (optional — see docs/ROSTER-SNAPSHOT.md and app/services/roster_snapshot_sync.py)
    # Where the station's published `roster-snapshot/1` file lives: an https:// address or an
    # absolute path. Empty = nothing is fetched and the Divera roster sync is untouched.
    roster_snapshot_source: str = ""
    roster_snapshot_token: str = ""  # bearer token, sent only over https
    roster_snapshot_interval_minutes: int = Field(default=60, ge=5, le=1440)
    # More than this share of the available people deactivated in one run is held for an admin.
    roster_snapshot_max_deactivate_pct: int = Field(default=20, ge=0, le=100)

    # --- Telemetry (opt-in; see app/telemetry/) ---
    # The DEPLOYER's half of the switch, above whatever an admin later clicks in the UI:
    # KP_TELEMETRY_ENABLED=0 (or a blank DSN) compiles the forwarder out of this process, so
    # a station whose IT policy forbids outbound traffic can enforce that in the compose file
    # rather than trusting that nobody ticks a box. Consent is the SECOND gate, not the first.
    # These three are the ONLY settings read under a KP_ prefix. Settings has no env_prefix, so
    # every other field binds to its bare upper-cased name; without the explicit alias below,
    # KP_TELEMETRY_ENABLED would bind to nothing and the deployer veto documented in PRIVACY.md
    # would silently do nothing. The bare names stay accepted so existing .env files keep working.
    # test_telemetry_env_veto.py pins both spellings – do not collapse these to plain fields.
    telemetry_enabled: bool = Field(
        default=True,
        validation_alias=AliasChoices("KP_TELEMETRY_ENABLED", "TELEMETRY_ENABLED"),
    )
    # Empty by default: there is no upstream ingest any more, and diagnostics stop in this
    # deployment's own log and outbox (app/telemetry/dsn.py). Set it to your own GlitchTip
    # and the same machinery starts delivering there.
    telemetry_dsn: str = Field(
        default=UPSTREAM_DSN,
        validation_alias=AliasChoices("KP_TELEMETRY_DSN", "TELEMETRY_DSN"),
    )
    # Minutes between flush attempts. Nothing waits on this; it exists so an offline station
    # drains its queue eventually, not so a crash reaches us quickly.
    telemetry_flush_minutes: int = Field(
        default=5,
        validation_alias=AliasChoices("KP_TELEMETRY_FLUSH_MINUTES", "TELEMETRY_FLUSH_MINUTES"),
    )

    @field_validator("telemetry_enabled", mode="before")
    @classmethod
    def _empty_telemetry_flag_is_false(cls, v: object) -> object:
        # compose passes an unset variable through as "" – the safe reading of "unset" here is
        # "don't send", not "crash the boot on a pydantic bool parse".
        if isinstance(v, str) and v.strip() == "":
            return False
        return v

    @property
    def commit(self) -> str:
        """The commit `/health` reports, 'dev' when unknown. When the image has no GIT_SHA,
        Railway's runtime RAILWAY_GIT_COMMIT_SHA is the fallback (as kp-front)."""
        return (self.git_sha or os.getenv("RAILWAY_GIT_COMMIT_SHA") or "").strip() or "dev"

    @property
    def is_production(self) -> bool:
        """Check if we're serving a real deployment (see app.environment)."""
        from app.environment import is_production_environment

        return is_production_environment()


settings = Settings()


def get_settings() -> Settings:
    """Get application settings (for dependency injection)."""
    return settings
