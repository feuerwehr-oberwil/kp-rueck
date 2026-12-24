"""User + Microsoft auth schemas."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .fields import reject_null


class MicrosoftLoginRequest(BaseModel):
    """Schema for Microsoft login callback."""

    code: str = Field(min_length=1, max_length=8192)
    state: str = Field(min_length=43, max_length=43, pattern=r"^[A-Za-z0-9_-]+$")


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


# CHECK `valid_user_role`. `viewer` is the read-only login.
UserRole = Literal["admin", "editor", "viewer"]


class UserBase(BaseModel):
    """Base user schema."""

    username: str
    role: UserRole
    display_name: str = ""


class UserCreate(UserBase):
    """Schema for creating user (admin only)."""

    password: str


class UserUpdate(BaseModel):
    """Schema for updating user (admin only)."""

    username: str | None = None
    role: UserRole | None = None
    display_name: str | None = None
    is_active: bool | None = None

    _not_null = field_validator("username", "role", "display_name", "is_active")(reject_null)


class UserPasswordReset(BaseModel):
    """Schema for resetting user password (admin only)."""

    new_password: str


class User(UserBase):
    """Full user schema with database fields."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    is_active: bool = True
    created_at: datetime
    last_login: datetime | None = None


# Alias for API responses (matches task specification)
UserResponse = User
