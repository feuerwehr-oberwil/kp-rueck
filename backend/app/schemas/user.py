"""User + Microsoft auth schemas."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from ..auth.config import auth_settings
from .fields import STATES_NOT_NULL, StatedText50, StatedText100, reject_null


class MicrosoftLoginRequest(BaseModel):
    """Schema for Microsoft login callback."""

    code: str = Field(min_length=1, max_length=8192)
    state: str = Field(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]+$")


class MicrosoftLoginStartRequest(BaseModel):
    """How the Microsoft login starts."""

    #: Microsoft shows its list of accounts instead of taking the one it knows.
    select_account: bool = False


class MicrosoftLoginStartResponse(BaseModel):
    """The server-generated authorization URL; browser proof stays in an HttpOnly cookie."""

    authorization_url: str


class MicrosoftAuthConfig(BaseModel):
    """Schema for exposing Microsoft auth config to frontend."""

    enabled: bool
    client_id: str = ""
    tenant_id: str = ""
    redirect_uri: str = ""


class WsTokenResponse(BaseModel):
    """A short-lived Socket.IO connect token (sweep 27 §P3.4).

    Fetched same-origin (the session cookie authenticates the request) right
    before `io(...)` and passed in the Socket.IO `auth` payload — the cookie
    itself never reaches the backend on a split-origin deployment.
    """

    token: str
    #: Seconds until the token expires. Informational — the client fetches a
    #: fresh one per connection attempt anyway.
    expires_in: int


# What an administrator gives. `viewer` is the read-only login.
GrantedRole = Literal["admin", "editor", "viewer"]

# CHECK `valid_user_role`. `pending`: a first Microsoft sign-in, no right until an administrator
# gives one.
UserRole = Literal["admin", "editor", "viewer", "pending"]

#: The rules of `auth/security.py::hash_password`, stated only: a password that breaks one is a
#: 400 that does not repeat it.
NewPassword = Annotated[
    str,
    Field(
        description="At most 72 bytes in UTF-8.",
        json_schema_extra={
            "minLength": auth_settings.MIN_PASSWORD_LENGTH,
            "maxLength": auth_settings.MAX_PASSWORD_LENGTH,
        },
    ),
]


#: Not blank (`api/users.py::_refuse_blank_username` says it in a sentence).
NewUsername = Annotated[str, Field(json_schema_extra={"minLength": 1, "maxLength": 50, "pattern": r"\S"})]


class UserBase(BaseModel):
    """Base user schema."""

    username: StatedText50
    role: UserRole
    display_name: StatedText100 = ""


class UserCreate(UserBase):
    """Schema for creating user (admin only)."""

    username: NewUsername
    role: GrantedRole
    password: NewPassword


class UserUpdate(BaseModel):
    """Schema for updating user (admin only)."""

    model_config = STATES_NOT_NULL

    username: NewUsername | None = None
    role: GrantedRole | None = None
    display_name: StatedText100 | None = None
    is_active: bool | None = None

    _not_null = field_validator("username", "role", "display_name", "is_active")(reject_null)


class UserPasswordReset(BaseModel):
    """Schema for resetting user password (admin only)."""

    new_password: NewPassword


class User(UserBase):
    """Full user schema with database fields."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    is_active: bool = True
    created_at: datetime
    last_login: datetime | None = None


# Alias for API responses (matches task specification)
UserResponse = User


class StationDeviceCreate(BaseModel):
    """Mark this browser as «Stations-PC» for one account (admin only)."""

    user_id: UUID
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]


class StationDeviceResponse(BaseModel):
    """A marked device as the settings list it."""

    id: UUID
    label: str
    user_id: UUID
    user_name: str
    marked_by: str
    created_at: datetime
    #: The last login or renewal on it.
    last_used_at: datetime | None
    #: None while nobody is signed in on it.
    signed_in_until: datetime | None
    #: The browser that asks.
    is_this_device: bool
