"""Database models for KP Rück system."""

import hashlib
import json
import secrets
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Literal, NotRequired, Optional, TypedDict
from uuid import UUID, uuid4

if TYPE_CHECKING:
    from .schemas import KeptElsewhere
    from .schemas.incidents import KpFrontStatus

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    FetchedValue,
    Float,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    or_,
)
from sqlalchemy import event as sa_event
from sqlalchemy import text as sa_text
from sqlalchemy.dialects.postgresql import INET, JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql.elements import ColumnElement

from .database import Base
from .json_columns import (
    CostSnapshotEntry,
    RapportExtraMaterialEntry,
    RapportExtraPersonnelEntry,
    RapportMaterialEntry,
    RapportPersonnelEntry,
    RapportVehicleEntry,
    RekoDangers,
    RekoEffort,
)

# ============================================
# USERS & AUTHENTICATION
# ============================================


class User(Base):
    """User model for authentication and authorization.

    Roles:
        - admin: Full access including user management
        - editor: Full operational access (incidents, events, resources)
        - viewer: Read-only access (login + cookie, no mutations) for shared/kiosk PCs;
          running Ereignisse only (app/archive_scope.py)
        - pending: no right yet – a first Microsoft sign-in that nobody allowed. The session
          works, every route but the account's own refuses it (auth/dependencies.py)

    Note: A public, login-free viewer is also available via signed link tokens.
    """

    __tablename__ = "users"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    username: Mapped[str] = mapped_column(String(50), unique=True, nullable=False, index=True)
    email: Mapped[str | None] = mapped_column(String(255), unique=True, nullable=True)
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    role: Mapped[Literal["admin", "editor", "viewer", "pending"]] = mapped_column(String(20), nullable=False)
    display_name: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    session_version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_login: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The Microsoft Entra identity this account belongs to: tenant id + object id, both
    # immutable. The Microsoft login finds the account by this pair and stores it on the first
    # login (api/auth.py `microsoft_login`). NULL = a local account, or one that has not signed
    # in with Microsoft since the columns exist.
    microsoft_tid: Mapped[str | None] = mapped_column(String(36), nullable=True)
    microsoft_oid: Mapped[str | None] = mapped_column(String(36), nullable=True)

    # Relationships
    created_incidents: Mapped[list["Incident"]] = relationship(
        "Incident", back_populates="creator", foreign_keys="Incident.created_by"
    )
    assignments: Mapped[list["IncidentAssignment"]] = relationship("IncidentAssignment", back_populates="assigner")
    status_transitions: Mapped[list["StatusTransition"]] = relationship("StatusTransition", back_populates="user")
    audit_logs: Mapped[list["AuditLog"]] = relationship("AuditLog", back_populates="user")
    setting_updates: Mapped[list["Setting"]] = relationship("Setting", back_populates="updater")

    __table_args__ = (
        CheckConstraint("role IN ('admin', 'editor', 'viewer', 'pending')", name="valid_user_role"),
        UniqueConstraint("microsoft_tid", "microsoft_oid", name="uq_users_microsoft_identity"),
    )


class MicrosoftLoginTransaction(Base):
    """One-use browser-bound OAuth exchanges, shared across application instances."""

    __tablename__ = "microsoft_login_transactions"

    state_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    browser_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    code_verifier: Mapped[str] = mapped_column(String(128), nullable=False)
    nonce: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)


class FeldUnlockClaim(Base):
    """Short-lived, one-use permission to bind a field device after entering its code."""

    __tablename__ = "feld_unlock_claims"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class FeldCodeAttempt(Base):
    """Wrong Feld-Codes from one phone or one address against one Ereignis (crud/feld/access.py).

    `subject` is `device:<id>` (the phone's own random id) or `ip:<address>` (what the rate
    limiter takes for the caller). In the database rather than in memory, so a restart or a
    deploy gives a guesser no fresh budget. Each system's own: the standby sync skips it.
    """

    __tablename__ = "feld_code_attempts"

    event_id: Mapped[UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), primary_key=True)
    subject: Mapped[str] = mapped_column(String(80), primary_key=True)
    failures: Mapped[int] = mapped_column(Integer, nullable=False)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class GeocodingDispatch(Base):
    """One shared upstream request budget; contains no address or coordinate data."""

    __tablename__ = "geocoding_dispatch"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    next_request_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    __table_args__ = (CheckConstraint("id = 1", name="geocoding_dispatch_singleton"),)


class RevokedToken(Base):
    """Persisted JWT blocklist: a logged-out / rotated token's ``jti`` stays revoked
    across restarts and instances until its own ``expires_at`` passes (then it's pruned).

    This replaced an in-memory dict, which meant a logout silently un-did itself on the
    next container restart. Kept byte-compatible with kp-front's table of the same name —
    the two auth stacks are forks of each other and drift here is expensive.

    Generic column types only (no JSONB/postgres UUID) so the auth hot path's table is
    portable — it also stands up on SQLite for the test suite.
    """

    __tablename__ = "revoked_tokens"

    jti: Mapped[str] = mapped_column(String(64), primary_key=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    revoked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class StationDevice(Base):
    """A browser marked as «Stations-PC» for one account, and the one login it holds.

    The rules are in app/auth/station_devices.py. No column opens anything: the login's id is
    worth nothing without the signed token, and the secret is kept as SHA-256.
    """

    __tablename__ = "station_devices"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(60), nullable=False)
    secret_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # The administrator's name at that moment, not a key: the list only says it.
    marked_by: Mapped[str] = mapped_column(String(100), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The login: its family id (the blocklist's key), its fixed end, and the account's
    # `session_version` it was made with. All NULL while nobody is signed in on the device.
    session_jti: Mapped[str | None] = mapped_column(String(64), nullable=True, unique=True)
    session_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    session_user_version: Mapped[int | None] = mapped_column(Integer, nullable=True)


# ============================================
# MASTER LISTS
# ============================================


class Vehicle(Base):
    """Vehicle model."""

    __tablename__ = "vehicles"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    type: Mapped[str] = mapped_column(String(50), nullable=False)
    display_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Legacy mirror of `out_of_service_since`, kept in lockstep by crud/vehicles.py.
    # Readers that only need "einsatzbereit ja/nein" (print slips, exports, seed)
    # keep working; `out_of_service_since` is the source of truth.
    status: Mapped[Literal["available", "unavailable"]] = mapped_column(String(20), nullable=False)
    radio_call_sign: Mapped[str] = mapped_column(String(100), nullable=False, default="")

    # «Nicht einsatzbereit» — defect, service, missing. NULL = einsatzbereit.
    # A timestamp rather than a bool so the board can say "seit 19.08." without a
    # second column and without misreading updated_at, which any edit bumps.
    # Deliberately carries no reason and no cause taxonomy: set or not set.
    out_of_service_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Lifecycle, NOT readiness. "Delete" used to mean status='unavailable' while the
    # list endpoints kept serving the row, so a deleted vehicle stayed on the board,
    # green and assignable. Archived rows leave every list unless asked for
    # (?include_archived=true) and can be restored or purged from the archive.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    @property
    def out_of_service(self) -> bool:
        """True while the vehicle is flagged «Nicht einsatzbereit»."""
        return self.out_of_service_since is not None

    @property
    def archived(self) -> bool:
        """True once archived — hidden from every list unless explicitly requested."""
        return self.archived_at is not None

    __table_args__ = (
        CheckConstraint("status IN ('available', 'unavailable')", name="valid_vehicle_status"),
        Index("idx_vehicles_status", "status"),
        Index("idx_vehicles_display_order", "display_order"),
        Index("idx_vehicles_archived_at", "archived_at"),
    )


class Personnel(Base):
    """Personnel model."""

    __tablename__ = "personnel"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # Tells two people of the same name apart (Jahrgang, Personal-Nr., …); the board shows it
    # only when a name is shared. Name + Kennung is unique among the roster, enforced by the
    # writers (`crud.personnel.find_name_clash`, the Excel import) – no index, because
    # stations already hold such pairs without one (migration bff3241e12af).
    kennung: Mapped[str | None] = mapped_column(String(20), nullable=True)
    role: Mapped[str | None] = mapped_column(String(50), nullable=True)
    role_sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[Literal["available", "unavailable"]] = mapped_column(String(20), nullable=False)
    tags: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True, default=list)
    # Set = a GUEST of that Ereignis («Person hinzufügen» in the Appell, on the check-in link,
    # in the Fahrer picker), not a roster member: listed for that Ereignis only, never in the
    # roster or another Ereignis (`crud.personnel.in_scope`). The row stays for the rapport
    # and history and goes with its Ereignis. NULL = the station's roster.
    guest_event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("events.id", ondelete="CASCADE", name="fk_personnel_guest_event_id_events"),
        nullable=True,
    )

    # Provider identity (e.g. the Divera user id) lives in
    # PersonnelExternalIdentity, never as a vendor column here. The deprecated
    # `divera_user_id` dual-write was dropped in migration b7c2e5a1d4f8.

    # Check-in tracking lives in `event_attendance`, NOT here. This table used to carry
    # checked_in / checked_in_at / checked_out_at; they were superseded one day after they
    # landed and never written again, but `schemas.Personnel` kept reading them through
    # `from_attributes`, so the roster answered "nobody is checked in" for an event full of
    # people. Dropped in migration c7e4a1b9f082 rather than commented — a column that only
    # ever returns false is worse than no column, because it answers.

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        CheckConstraint(
            "status IN ('available', 'unavailable')",
            name="valid_personnel_status",
        ),
        Index("idx_personnel_status", "status"),
        Index("idx_personnel_role_sort_order", "role_sort_order"),
        Index("idx_personnel_guest_event_id", "guest_event_id"),
    )

    @classmethod
    def in_scope(cls, event_id: UUID | None) -> ColumnElement[bool]:
        """The people a list shows: the roster, plus the guests of ``event_id`` when one is named.

        Every list of people goes through this – the roster (Settings, sync, export) passes
        ``None`` and never sees a guest; an Ereignis's lists see its own guests and nobody
        else's. Lookups by id need no scope: a guest's name still resolves everywhere.
        """
        if event_id is None:
            return cls.guest_event_id.is_(None)
        return or_(cls.guest_event_id.is_(None), cls.guest_event_id == event_id)


class PersonnelExternalIdentity(Base):
    """Provider-neutral link between a local person and their id in an external system.

    Providers (Divera, Alamos, …) attach identity to canonical local personnel
    instead of vendor columns on the personnel table. One row per person per
    provider; ``external_id`` is opaque (Divera: user_cluster_relation id).
    Disconnecting a provider deletes rows here, never local personnel.
    """

    __tablename__ = "personnel_external_identities"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    personnel_id: Mapped[UUID] = mapped_column(
        ForeignKey("personnel.id", ondelete="CASCADE"), nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    external_id: Mapped[str] = mapped_column(Text, nullable=False)
    metadata_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        UniqueConstraint("provider", "external_id", name="uq_personnel_ext_provider_external_id"),
        UniqueConstraint("personnel_id", "provider", name="uq_personnel_ext_personnel_provider"),
    )


class MaterialGroup(Base):
    """Material group/block model. Groups materials into logical units (e.g., 'Modul 1')."""

    __tablename__ = "material_groups"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    location: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    location_sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    materials: Mapped[list["Material"]] = relationship("Material", back_populates="group")


class Material(Base):
    """Material model."""

    __tablename__ = "materials"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    type: Mapped[str] = mapped_column(String(50), nullable=False, default="Sonstiges")
    location: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    location_sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Legacy mirror of `out_of_service_since`, kept in lockstep by crud/materials.py.
    # Readers that only need "einsatzbereit ja/nein" (print slips, exports, seed)
    # keep working; `out_of_service_since` is the source of truth.
    status: Mapped[Literal["available", "unavailable"]] = mapped_column(String(20), nullable=False, default="available")
    consumable: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, server_default="false")

    # «Nicht einsatzbereit» — defect, service, missing. NULL = einsatzbereit.
    # A timestamp rather than a bool so the board can say "seit 19.08." without a
    # second column and without misreading updated_at, which any edit bumps.
    # Deliberately carries no reason and no cause taxonomy: set or not set.
    out_of_service_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Lifecycle, NOT readiness. "Delete" used to mean status='unavailable' while the
    # list endpoints kept serving the row, so a deleted pump stayed on the board,
    # green and assignable. Archived rows leave every list unless asked for
    # (?include_archived=true) and can be restored or purged from the archive.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    group_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("material_groups.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    group: Mapped["MaterialGroup | None"] = relationship("MaterialGroup", back_populates="materials")

    @property
    def out_of_service(self) -> bool:
        """True while the item is flagged «Nicht einsatzbereit»."""
        return self.out_of_service_since is not None

    @property
    def archived(self) -> bool:
        """True once archived — hidden from every list unless explicitly requested."""
        return self.archived_at is not None

    __table_args__ = (
        CheckConstraint("status IN ('available', 'unavailable')", name="valid_material_status"),
        Index("idx_materials_status", "status"),
        Index("idx_materials_location_sort_order", "location_sort_order"),
        Index("idx_materials_group_id", "group_id"),
        Index("idx_materials_archived_at", "archived_at"),
    )


# ============================================
# EVENTS
# ============================================


#: How many digits a new Feld-Code has. Six (12.2026): a guesser within the hourly budget of
#: wrong codes (`crud/feld/access.py`) needs about a year instead of days. An Ereignis whose
#: code is older keeps its four digits until the KP makes a new one, so the door asks for as
#: many digits as the Ereignis's code has (`FeldContextResponse.code_length`).
FELD_CODE_DIGITS = 6


def new_feld_code() -> str:
    """A new Feld-Code: `FELD_CODE_DIGITS` uniformly random digits, leading zeros kept.

    ``secrets`` rather than ``random`` – this is a credential, however short. Used as the
    column default of a new Ereignis and by «Neu» (`crud/feld/access.py`).
    """
    return f"{secrets.randbelow(10**FELD_CODE_DIGITS):0{FELD_CODE_DIGITS}d}"


class Event(Base):
    """Event (Ereignis) - High-level container for emergency scenarios."""

    __tablename__ = "events"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    training_flag: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    auto_attach_divera: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # The digits under the QR poster (plan 26, decision 22): six since 12.2026 (`new_feld_code`).
    # A code from before keeps its four until «Neu» – its posters and slips stay valid. It does not
    # prove who somebody is — it proves they are at THIS Ereignis right now,
    # which is the whole threat model: the brigade is trusted, a link that has
    # been forwarded or left on a dashboard for three weeks is not.
    #
    # Regenerating it closes the door on a leaked code WITHOUT disturbing anyone
    # already in the field: devices hold their own bound token and keep working
    # (decision 30). Throwing people out is the separate, deliberate act of
    # revoking the claims below.
    feld_code: Mapped[str] = mapped_column(String(FELD_CODE_DIGITS), nullable=False, default=new_feld_code)
    # The generation of each share link (services/share_links.py). A link carries the number
    # it was issued with and opens the Ereignis only while the two are equal. «Link neu erzeugen»
    # moves it on: every link of that kind issued before stops working, and the next one issued
    # carries the new number. A link from before these columns carries none and counts as 0.
    # The number is two counters, hosted board and standby box (standby_sync `LINK_REVOKE_STEP`).
    checkin_link_generation: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    viewer_link_generation: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    alarm_link_generation: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # The public demo's login session that owns this Ereignis (app/demo_scope.py). Only a
    # demo deployment writes it; everywhere else it stays NULL.
    demo_session: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # An alarm opened this Ereignis, no person (services/alarm_event.py). One that nobody touches
    # is archived by itself.
    opened_by_alarm: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # «Später» on the board's start panel, for every screen.
    start_panel_closed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # What somebody types when the Einsatztagebuch is made (`schemas.events.REPORT_FIELDS`). The
    # paper prints a typed value; an empty one is a line for the pen.
    einsatzleiter: Mapped[str | None] = mapped_column(String(100), nullable=True)
    rueckmeldung_elz: Mapped[str | None] = mapped_column(String(255), nullable=True)
    partner: Mapped[str | None] = mapped_column(String(255), nullable=True)
    kurzbericht: Mapped[str | None] = mapped_column(Text, nullable=True)
    # When the work of the station ended, typed for the Einsatztagebuch: the last Einsatz is
    # closed before the cleaning up is done. Printed only; nothing counts hours from it.
    einsatzende: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Timestamps
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Who archived it, as the board names them («Meier Hans hat archiviert»): the user's name at
    # that moment, not a key – the strip on another desk says it, and it never changes after.
    archived_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Relationships
    incidents: Mapped[list["Incident"]] = relationship("Incident", back_populates="event", cascade="all, delete-orphan")
    incident_groups: Mapped[list["IncidentGroup"]] = relationship(
        "IncidentGroup", back_populates="event", cascade="all, delete-orphan"
    )
    attendance_records: Mapped[list["EventAttendance"]] = relationship(
        "EventAttendance", back_populates="event", cascade="all, delete-orphan"
    )

    def __repr__(self) -> str:
        return f"<Event {self.name} (training={self.training_flag})>"


class EventAttendance(Base):
    """Event-specific personnel attendance tracking."""

    __tablename__ = "event_attendance"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), nullable=False)
    personnel_id: Mapped[UUID] = mapped_column(ForeignKey("personnel.id", ondelete="CASCADE"), nullable=False)
    checked_in: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    checked_in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    checked_out_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Provenance: which channel wrote this row. A user FK means an operator ticked the name on
    # the board ("Funkmeldung"); NULL means it came in through the login-less check-in link,
    # which carries no identity at all. Never inferred in either direction — the personnel side
    # and the user side are separate columns on purpose (plan 26 decision 6).
    checked_in_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    checked_out_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # The PLAN, beside the record: «kommt um 20:00» / «geht um 22:00» (feedback 19.11.2026, #3 –
    # KP Front's Schicht, one block per person). Written by the Appell and by the person
    # themselves (check-in link, /feld) through `crud.personnel_checkin.set_attendance_plan`;
    # never by check-in/out, which record what DID happen. A row may exist for the plan alone
    # (checked_in False, both stamps NULL) – that reads «nicht anwesend», like no row.
    planned_from: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    planned_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Stints that ended before the current one: a member who leaves and comes back to the same
    # Ereignis keeps the first stint's hours (Astra hunt 2026-12-12, kp-rueck-7). [arrival,
    # departure] as ISO strings, oldest first; written by check-in, read through `stints()`.
    earlier_stints: Mapped[list[list[str]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=sa_text("'[]'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    # Relationships
    event: Mapped["Event"] = relationship("Event", back_populates="attendance_records")

    def stints(self) -> list[tuple[datetime, datetime | None]]:
        """Every stint, oldest first: the earlier ones, then the current one (no departure while
        the person is still here). Empty for a row without an arrival."""
        # None on a row built in memory and not yet flushed: the default applies on INSERT.
        stored = self.earlier_stints or []
        earlier = [(datetime.fromisoformat(start), datetime.fromisoformat(end)) for start, end in stored]
        current = [(self.checked_in_at, self.checked_out_at)] if self.checked_in_at is not None else []
        return earlier + current

    __table_args__ = (
        UniqueConstraint("event_id", "personnel_id", name="unique_event_personnel_attendance"),
        Index("idx_event_attendance_event", "event_id"),
        Index("idx_event_attendance_personnel", "personnel_id"),
        Index("idx_event_attendance_checked_in", "event_id", "checked_in"),
    )


class FeldDeviceClaim(Base):
    """One phone that entered the Feld-Code and said who it belongs to.

    A `/feld` token is a JWT and therefore cannot be taken back — so the claim it
    was minted against is recorded here and checked on every request. That buys
    the two things a stateless token could not:

    * **"Alle Geräte abmelden"** (decision 30): the emergency brake for a lost
      phone. Revoking marks the rows, and every bound token pointing at one dies
      on its next request. Note this is NOT what regenerating the code does —
      that only changes what *new* devices unlock with, and confusing the two is
      how the brake gets pulled by accident on a storm night.
    * **the device count on the board** (decision 28): wide sharing of the code
      becomes visible to the KP instead of being silently blocked, because
      blocking real firefighters mid-storm is the worse failure.

    Deliberately holds no user agent, no IP and no device fingerprint: the count
    is what the KP needs, and this table sits on the one surface of kp-rueck that
    touches citizen PII (§9).
    """

    __tablename__ = "feld_device_claims"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="CASCADE"), nullable=False
    )
    personnel_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="CASCADE"), nullable=False
    )
    claimed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index("idx_feld_device_claims_event", "event_id"),
        # Every bound request checks its own claim by id, then whether it is
        # still live — so the partial index is the one that matters in traffic.
        Index(
            "idx_feld_device_claims_live",
            "event_id",
            unique=False,
            postgresql_where=sa_text("revoked_at IS NULL"),
        ),
    )


class SpecialFunctionType(Base):
    """The roles a person can hold for an Ereignis — data, not a CHECK constraint.

    Pinned in the schema until plan 26 (decision 5), so a fourth role meant a
    migration: exactly the sprawl "beyond reko and magazin" was asking to end.

    **Only the values live here.** What a role *does* — which sections `/feld`
    shows it, whether it owes a Rapport — stays in code, because a visibility
    rule expressed as configuration is a far harder thing to keep correct than
    a list of names. This table lets a station name a Verkehrsdienst; it does
    not let it invent an authorization model.
    """

    __tablename__ = "special_function_types"

    key: Mapped[str] = mapped_column(String(32), primary_key=True)
    label_de: Mapped[str] = mapped_column(String(64), nullable=False)
    label_fr: Mapped[str | None] = mapped_column(String(64), nullable=True)
    #: UI only — the per-row ``driver_requires_vehicle`` CHECK is what enforces it.
    requires_vehicle: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class EventSpecialFunction(Base):
    """Event-specific special function assignments for personnel (drivers, Reko, Magazin)."""

    __tablename__ = "event_special_functions"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), nullable=False)
    personnel_id: Mapped[UUID] = mapped_column(ForeignKey("personnel.id", ondelete="CASCADE"), nullable=False)
    # RESTRICT: deleting a function type with active assignments must fail loudly,
    # not quietly strip the Ereignis of its Reko (mirrors fk_special_function_type).
    function_type: Mapped[str] = mapped_column(
        String(20),
        ForeignKey("special_function_types.key", ondelete="RESTRICT", name="fk_special_function_type"),
        nullable=False,
    )

    # For driver assignments: which vehicle they drive
    vehicle_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("vehicles.id", ondelete="CASCADE"), nullable=True, index=True
    )

    assigned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    assigned_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)

    __table_args__ = (
        # Driver assignments require a vehicle
        CheckConstraint(
            "(function_type != 'driver') OR (function_type = 'driver' AND vehicle_id IS NOT NULL)",
            name="driver_requires_vehicle",
        ),
        # For drivers: one driver per vehicle per event (unique)
        # For reko/magazin: same person can have the function multiple times if needed (no vehicle_id)
        UniqueConstraint("event_id", "vehicle_id", name="unique_event_vehicle_driver"),
        # Also ensure one person can only drive one vehicle per event
        UniqueConstraint(
            "event_id", "personnel_id", "function_type", "vehicle_id", name="unique_personnel_function_assignment"
        ),
        Index("idx_event_special_functions_event", "event_id"),
        Index("idx_event_special_functions_personnel", "personnel_id"),
        Index("idx_event_special_functions_function_type", "event_id", "function_type"),
    )


# ============================================
# INCIDENTS
# ============================================


class AddressOffer(TypedDict):
    """`incidents.address_offer`: one address the alarm was corrected to, with all that belongs to it."""

    address: str
    # Its own place, if one is known. The card's point is another one until «Ändern».
    lat: float | None
    lng: float | None
    revision: int | None  # the alarm's `ts_update` that named it; None: the delivery carried none
    # withdrawn: the alarm went back to the card's address.
    answer: Literal["taken", "refused", "withdrawn"] | None
    # KP Front moved the pin of the card's own address (services/kp_front_link_fields).
    pin: NotRequired[bool]
    # It is KP Front's, and taken as it stands there.
    front: NotRequired[bool]
    # It was refused, and the link knows it.
    kept: NotRequired[bool]


class Incident(Base):
    """Incident (Einsatz) - Individual emergency card on kanban board."""

    __tablename__ = "incidents"

    # Transient, NOT columns: the list/board queries attach these to each row so one batched
    # query answers what would otherwise be N per-incident lookups, and the API layer reads them
    # straight off the object. They were only ever set ad-hoc (and read back with
    # `getattr(..., default)`); declaring them here gives them names and types without changing
    # behaviour. None of them is persisted.
    #
    # `__allow_unmapped__` is required for exactly this: without it the declarative scan rejects
    # any annotated attribute that is not `Mapped[...]`. Every real column below uses `Mapped[]`,
    # so nothing about the mapping changes — this only permits the five plain attributes here.
    __allow_unmapped__ = True

    # Annotations WITHOUT defaults on purpose: this declares the type without creating a
    # class-level object, so the attribute still simply does not exist until something sets it
    # — exactly today's behaviour, and the readers that need to cope with that already use
    # `getattr(..., default)`. A shared `= []` default would be a classic cross-instance leak.
    group_resources_released: bool
    # What a reopen out of «Abgeschlossen» left elsewhere (`_undo_completion_release`); the
    # status and edit routes hand it to the caller only.
    kept_elsewhere: "list[KeptElsewhere]"
    status_changed_at: datetime | None
    assigned_vehicles: list[Any]
    has_completed_reko: bool
    reko_arrived_at: datetime | None
    # Which channel reported that arrival: True when an operator logged it from a
    # radio message (`arrived_reported_by_user_id` set), False when the crew tapped
    # "Ich bin vor Ort" on `/reko`. Batched onto the incident the same way the
    # timestamp is, because the detail's Feldmeldungen row is the ONE place the
    # arrival is shown (decision 15) and it must say which channel it came through
    # without a second round trip.
    reko_arrived_by_kp: bool
    has_schadenplatz_rapport: bool
    # The same query's other answer: a rapport row exists but is still a draft.
    # Kept as its own flag rather than derived, because "nobody filed" and
    # "somebody started and walked away" are different states on the board.
    has_schadenplatz_rapport_draft: bool
    # Has this incident ever been disponiert (reached `enroute` or anything past
    # it)? Answered from `status_transitions`, batched for the whole board — see
    # `services.incident_dispatch`. It is what decides whether the
    # Schadenplatz-Rapport exists for this card at all: a Schadenplatz nobody
    # was ever sent to has nothing to report on.
    has_been_dispatched: bool
    # "Angekommen" from /feld. It lives on schadenplatz_reports (one row per incident),
    # so the board's list query batches it onto the incident the same way reko_arrived_at
    # is batched — the detail's "Feldmeldungen" row needs it without a second round trip.
    field_arrived_at: datetime | None
    # Who reported the arrival — NULL when the KP took it over the radio, which is
    # the provenance rule itself and not a missing lookup (decision 28).
    field_arrived_by: UUID | None
    # …or NULL because the GPS automation stamped it (§18.24). A third
    # provenance, carried as its own flag rather than folded into the NULL: the
    # board must not word a machine's inference as "im KP erfasst".
    field_arrived_by_automation: bool
    # The effective Einsatzleiter's name (services.incident_leader): the active
    # `is_leader` assignment when one exists, `leader_personnel_id` otherwise.
    # Batched on so a completed incident — whose assignments were released —
    # can still say who to call about it.
    leader_name: str | None
    # That same person's id – the board identifies people by id, never by name.
    effective_leader_id: UUID | None
    # The field's open + «in Arbeit» requests (R13), batched on by the board
    # query (`crud.feld.open_requests_for_incidents`) so the card can show what
    # is still owed without a request per card.
    # FieldRequest rows. `Any`, not the class: SQLAlchemy resolves these
    # annotations at mapping time, and FieldRequest is defined further down.
    field_requests: list[Any]
    # What KP Front says about this Einsatz (services/kp_front_link.attach).
    kp_front_link: Any
    kp_front_question: Any

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)

    # Event relationship
    event_id: Mapped[UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), nullable=False, index=True)
    event: Mapped["Event"] = relationship("Event", back_populates="incidents")

    # The incident's number within its Ereignis – «14» on the card, what an
    # operator types into ⌘K («14 tlf meier») and says on the radio. Assigned by
    # the database on INSERT (trigger `incidents_assign_number`, see
    # INCIDENT_NUMBER_TRIGGER_SQL below) so every creation path – board, intake,
    # Feld, alarm webhook, training generator, seed – gets one without knowing
    # about it. Never reused within an Ereignis: soft-deleted incidents keep
    # theirs. Nullable only so a row inserted with an explicit NULL is not
    # refused; the trigger fills NULL.
    number: Mapped[int | None] = mapped_column(Integer, nullable=True, server_default=FetchedValue())

    title: Mapped[str] = mapped_column(String(255), nullable=False)
    type: Mapped[str] = mapped_column(String(50), nullable=False)
    priority: Mapped[str] = mapped_column(String(20), nullable=False)
    location_address: Mapped[str | None] = mapped_column(Text, nullable=True)
    location_lat: Mapped[Decimal | None] = mapped_column(Numeric(10, 8), nullable=True)
    location_lng: Mapped[Decimal | None] = mapped_column(Numeric(11, 8), nullable=True)
    # The address a repeat of this card's alarm named, and the answer to it
    # (services/new_address.py). Assign a new dict: a change inside it is not seen.
    address_offer: Mapped[AddressOffer | None] = mapped_column(JSONB(none_as_null=True), nullable=True)

    @property
    def new_address(self) -> str | None:
        """The offered address nobody answered, on an open card only: a closed, deleted or merged
        one asks nothing."""
        if self.status == "complete" or self.deleted_at is not None or self.merged_into_id is not None:
            return None
        return self.address_offer["address"] if self.address_offer and self.address_offer["answer"] is None else None

    @property
    def new_address_pin(self) -> bool:
        """Whether `new_address` is the card's own, and only its position is another one."""
        return self.new_address is not None and bool(self.address_offer and self.address_offer.get("pin"))

    @property
    def new_address_rev(self) -> str | None:
        """Names KP Front's `new_address` with its position: the answer says which one was seen."""
        offer = self.address_offer
        if self.new_address is None or offer is None or not offer.get("front"):
            return None
        return hashlib.sha256(f"{offer['address']}|{offer['lat']}|{offer['lng']}".encode()).hexdigest()[:16]

    status: Mapped[str] = mapped_column(String(50), nullable=False, default="incoming")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    contact: Mapped[str | None] = mapped_column(Text, nullable=True)  # Reporter/contact info (Melder/Anrufer)
    contact_phone: Mapped[str | None] = mapped_column(String(50), nullable=True)  # Direct phone number for the reporter
    nachbarhilfe: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)  # Neighboring station assistance
    nachbarhilfe_note: Mapped[str | None] = mapped_column(Text, nullable=True)  # Note for nachbarhilfe
    am_warten: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)  # Delayed/waiting emergency
    am_warten_note: Mapped[str | None] = mapped_column(Text, nullable=True)  # Note for am_warten
    zu_fuss: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )  # Personnel go by foot (not by vehicle)
    # The Einsatzabschnitt («Nord», «Dorf») the Einsatzleiter put this Einsatz in – free short text,
    # NULL for none. The Abschnitte of an Ereignis are the labels its Einsätze carry; the board
    # shows the label on the card and filters by it (`INCIDENT_ABSCHNITT_MAX` in schemas).
    abschnitt: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # Where the alarm originated: "operator" (created in the dashboard by a logged-in user),
    # "intake" (public token-gated alarm form), "divera", or the source slug of a
    # generic-webhook sender. source_ref is the alarm's id in that system (pool
    # source_id), set when an incident is created from a pool alarm.
    source: Mapped[str] = mapped_column(String(20), nullable=False, default="operator", server_default="operator")
    source_ref: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The client's own id for this report: a repeat after a lost answer finds it (`crud/repeats.py`).
    client_request_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True, index=True)
    # Who reported it from `/feld` — the firefighter who stood in front of it, or
    # the Telefondienst who took the call. NULL for everything the KP created.
    #
    # `created_by` cannot carry this: it is a FK to `users`, and a field reporter
    # has no login by design. The name used to live only in the audit row, which
    # is fine for "who was that" and useless for the thing it is needed for —
    # showing somebody the Meldungen they made, so a wrong house number can be
    # corrected by the person who typed it instead of over the radio.
    # SET NULL: deleting a person off the roster must not delete their Meldung.
    reported_by_personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Manual sort order within a status column (lower = higher on the board). Operators
    # reorder cards to prioritize alarms; this is the persisted, shared order.
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Auftrag (incident group) membership. An incident may be a "stop" in one
    # ordered route (IncidentGroup). SET NULL so deleting an Auftrag leaves its
    # stops on the board, ungrouped. group_position mirrors `position` exactly:
    # order of the stop within its Auftrag.
    group_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incident_groups.id", ondelete="SET NULL"), nullable=True, index=True
    )
    group_position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    created_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Set when the field crew reports the incident finished ("Einsatz beendet").
    # Purely informational: it surfaces a badge on the card so the operator can
    # decide to close the incident — it does NOT change status on its own.
    field_complete_reported_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Who reported "Einsatz beendet" from the field. The timestamp column
    # (field_complete_reported_at) already existed but had no writer outside the
    # training simulator; /feld is its first real one.
    field_complete_reported_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )

    # «An KP Front übergeben» (services/kp_front_handoff.py): when KP Front confirmed that it
    # has this Einsatz. Set once, on its first answer, or carried over from a card merged into this
    # one (services/duplicates.py); the card shows «an KP Front hh:mm».
    kp_front_handoff_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The preview fingerprint of the version KP Front opened; null when it kept an earlier one.
    kp_front_handoff_fingerprint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # That version itself: the alarm payload KP Front opened its Einsatz from.
    kp_front_handoff_sent: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # The last payload KP Front answered without opening an Einsatz (`created: false`): a correction,
    # or a hand-over of an Einsatz it had already. KP Front does not say what became of it.
    kp_front_handoff_unconfirmed: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # The payload of a send under this card's reference that KP Front has not answered: it may have
    # opened an Einsatz from it, or offer its address as a correction. Stays on this card when it is
    # merged.
    kp_front_handoff_started: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # «Per Funk abgeglichen»: when the KP last read the card out to KP Front, and the fingerprint of
    # the version it read. A time without a fingerprint: taken back, or another version was sent
    # since – KP Front may still have what it heard then.
    kp_front_radio_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    kp_front_radio_fingerprint: Mapped[str | None] = mapped_column(String(64), nullable=True)

    @property
    def kp_front_status(self) -> "KpFrontStatus | None":
        """How the card stands to KP Front (services/kp_front_handoff.handoff_status)."""
        from .services.kp_front_handoff import handoff_status  # the service imports this module

        return handoff_status(self)

    # "Abholung nötig": the crew is finished and cannot get back on its own —
    # zu Fuss, or the vehicle drove on. Shaped after am_warten / nachbarhilfe
    # (bool + note), with provenance added because at 02:00 the operationally
    # decisive fact is *how long* they have been waiting.
    # NOT a status, and deliberately NOT cleared by completing the incident:
    # crud/incidents.py releases the personnel on `complete` while they are
    # still standing at the address, which is precisely when this must survive.
    pickup_needed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, server_default="false")
    pickup_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    pickup_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    pickup_requested_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )

    # True once a human has picked the Einsatzleiter here. Until then the board
    # keeps the role on the highest-ranking person present and re-picks whenever
    # the crew changes; one manual choice stops that for good, because an
    # operator's decision must not be silently overwritten by the next arrival.
    leader_manual: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    # Leader OF RECORD: who led this Schadenplatz, kept beyond the crew's
    # release. `is_leader` lives on the assignment row and is cleared when that
    # row is released — and completing an incident releases the crew ONE AT A
    # TIME, each release promoting the next person (crud/assignments.py), so
    # once an incident is done the assignment rows can no longer answer "who was
    # Einsatzleiter here". That is exactly the state an incident is in when a
    # crew opens /feld to file its rapport, when the event report PDF is built
    # and when the Lageblatt is printed.
    #
    # Written only when a leader is genuinely CHOSEN (manual pick, or the
    # automatic pick on a crew change), and frozen from the then-active leader
    # right before the completion cascade starts. Never written by the
    # promotions that cascade produces, and never cleared by a release.
    # Read through `services.incident_leader` — active `is_leader` assignment
    # first, this column as the fallback.
    leader_personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )

    # Duplicate reports (services/duplicates.py). A second call about the same
    # Schadenplatz is a Nachtrag to the first card, not a second card.
    #
    # `possible_duplicate_of_id`: an AUTOMATIC door (webhook, poller, the public
    # /alarm form, a bulk attach) found an open card of the same Ereignis within
    # 50 m or at the same address. Those doors never merge on their own — they
    # create the card and leave this flag, and the card offers the one-click merge.
    # Cleared by «Kein Duplikat» or by the merge itself.
    #
    # `merged_into_id`: this report was folded into that card. The row stays
    # (soft-deleted, `deleted_at` set) because it IS the report – its source,
    # source_ref, Melder and text – and because keeping it is what makes the merge
    # undoable: «Trennen» restores it as its own card.
    #
    # SET NULL both ways: deleting either card must never delete the other.
    possible_duplicate_of_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True
    )
    merged_into_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True, index=True
    )

    # Relationships
    creator: Mapped[Optional["User"]] = relationship(
        "User", back_populates="created_incidents", foreign_keys=[created_by]
    )
    assignments: Mapped[list["IncidentAssignment"]] = relationship(
        "IncidentAssignment", back_populates="incident", cascade="all, delete-orphan"
    )
    reko_reports: Mapped[list["RekoReport"]] = relationship(
        "RekoReport", back_populates="incident", cascade="all, delete-orphan"
    )
    status_transitions: Mapped[list["StatusTransition"]] = relationship(
        "StatusTransition", back_populates="incident", cascade="all, delete-orphan"
    )
    schadenplatz_report: Mapped[Optional["SchadenplatzReport"]] = relationship(
        "SchadenplatzReport", back_populates="incident", cascade="all, delete-orphan", uselist=False
    )

    __table_args__ = (
        CheckConstraint(
            "type IN ("
            "'brandbekaempfung', 'elementarereignis', 'strassenrettung', "
            "'technische_hilfeleistung', 'oelwehr', 'chemiewehr', 'strahlenwehr', "
            "'einsatz_bahnanlagen', 'bma_unechte_alarme', 'dienstleistungen', "
            "'diverse_einsaetze', 'gerettete_menschen', 'gerettete_tiere'"
            ")",
            name="valid_incident_type",
        ),
        CheckConstraint("priority IN ('low', 'medium', 'high')", name="valid_priority"),
        CheckConstraint(
            "status IN ('incoming', 'reko', 'reko_done', 'enroute', 'active', 'returning', 'complete')",
            name="valid_status",
        ),
        CheckConstraint(
            "(location_lat IS NULL AND location_lng IS NULL) OR "
            "(location_lat IS NOT NULL AND location_lng IS NOT NULL)",
            name="valid_location",
        ),
        Index("idx_incidents_status", "status"),
        # Composite index for common query pattern (event_id, status, deleted_at)
        Index("idx_incidents_event_status_deleted", "event_id", "status", "deleted_at"),
        Index("idx_incidents_priority", "priority"),
        Index("idx_incidents_created_at", "created_at"),
        # Supports ORDER BY position within an event's status column.
        Index("idx_incidents_event_status_position", "event_id", "status", "position"),
        # Supports ORDER BY group_position within an Auftrag (incident group).
        Index("idx_incidents_group_position", "group_id", "group_position"),
        # MAX(number) per Ereignis for the numbering trigger, and the ⌘K lookup.
        Index("idx_incidents_event_number", "event_id", "number"),
        Index(
            "uq_incidents_group_position_active",
            "group_id",
            "group_position",
            unique=True,
            postgresql_where=sa_text("group_id IS NOT NULL AND deleted_at IS NULL"),
        ),
    )


# The per-Ereignis incident number (`Incident.number`). One trigger rather than
# a line in each of the seven places that create an incident: a creation path
# added later cannot forget it. The advisory lock serialises the MAX()+1 of
# concurrent inserts into the same Ereignis (an alarm webhook burst) until the
# inserting transaction ends; other Ereignisse are not blocked. A row inserted
# with an explicit number (a restore) keeps it. Installed by `create_all` (the
# test schema) from here; the migration `d9a4c2e7b1f3` carries a frozen copy —
# changing this means a new migration too.
INCIDENT_NUMBER_TRIGGER_SQL = (
    """
CREATE OR REPLACE FUNCTION incidents_assign_number() RETURNS trigger AS $$
BEGIN
    IF NEW.number IS NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('incident_number:' || NEW.event_id::text));
        SELECT COALESCE(MAX(number), 0) + 1 INTO NEW.number
          FROM incidents WHERE event_id = NEW.event_id;
    END IF;
    RETURN NEW;
END
$$ LANGUAGE plpgsql
""",
    """
CREATE TRIGGER incidents_assign_number
    BEFORE INSERT ON incidents
    FOR EACH ROW EXECUTE FUNCTION incidents_assign_number()
""",
)


def _install_incident_number_trigger(_table: Any, connection: Connection, **_kw: Any) -> None:
    for statement in INCIDENT_NUMBER_TRIGGER_SQL:
        connection.exec_driver_sql(statement)


sa_event.listen(Incident.__table__, "after_create", _install_incident_number_trigger)


# ============================================
# INCIDENT GROUPS (Aufträge — multi-stop routes)
# ============================================


class KpFrontLink(Base):
    """One Einsatz of KP Front that knows this board (services/kp_front_link.py, docs/LIVE-LINK.md)."""

    __tablename__ = "kp_front_links"

    #: KP Front's own id of its Einsatz: it belongs to one card at most.
    front_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    #: The card it was connected to first; a merge moves nothing here (`merge_links`). None: no card yet.
    incident_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("incidents.id", ondelete="CASCADE"), nullable=True, index=True
    )
    #: The card that is asked «Gleicher Einsatz?».
    candidate_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True, index=True
    )
    #: Two Einsätze of KP Front on one merged card: the card this one was chosen for.
    chosen_card: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    #: The decision about the connection (live_link.Decision): its steps, and what follows from them.
    released: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, server_default="false")
    withdrawn: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, server_default="false")
    steps: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False, server_default="[]")
    #: KP Front holds exactly this decision (live_link.heard).
    told: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False, server_default="true")
    #: What KP Front said about itself before the two were connected (live_link.Place).
    place: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    #: What people answered here, so no question comes twice (services/kp_front_link.Answers).
    answers: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False, server_default="{}")

    in_state: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    in_version: Mapped[int] = mapped_column(Integer, default=0, nullable=False, server_default="0")
    in_digest: Mapped[str] = mapped_column(String(64), default="", nullable=False, server_default="")
    in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: What the boards were last told about the connection, to redraw them when it breaks.
    told_silent: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, server_default="false")

    out_version: Mapped[int] = mapped_column(Integer, default=0, nullable=False, server_default="0")
    #: The state KP Front confirmed last (live_link.digest).
    sent_digest: Mapped[str | None] = mapped_column(String(64), nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False, server_default="0")
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class KpFrontPhoto(Base):
    """A photo the live link read from KP Front; the file lies with the card's other photos."""

    __tablename__ = "kp_front_photos"

    photo_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    # The name of the file, a new one each time the photo is read: removing an old file never hits a new one.
    file_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    front_id: Mapped[UUID] = mapped_column(
        ForeignKey("kp_front_links.front_id", ondelete="CASCADE"), nullable=False, index=True
    )
    incident_id: Mapped[UUID] = mapped_column(ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False)
    taken_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class IncidentGroup(Base):
    """Auftrag - an ordered, lightweight container grouping incidents into a route.

    User-facing term is "Auftrag" (plural "Aufträge"). An Auftrag is a checklist
    over real incidents: each member incident (a "stop") stays a first-class
    Incident with its own status/reko/priority/print/GPS. The group itself has no
    lifecycle of its own — its "state" is the derived roll-up of its stops'
    statuses. Mirrors the Incident conventions (UUID PK, event scope, soft delete,
    `position`).
    """

    __tablename__ = "incident_groups"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)

    # Event relationship (event-scoped like incidents; cascade-deleted with the event)
    event_id: Mapped[UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), nullable=False, index=True)
    event: Mapped["Event"] = relationship("Event", back_populates="incident_groups")

    name: Mapped[str] = mapped_column(String(255), nullable=False)
    color: Mapped[str | None] = mapped_column(String(20), nullable=True)  # hex/token for map+board tint
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Order among Aufträge in the event (mirrors Incident.position).
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    # Same contract as Incident.leader_manual, one level up: the route owns the
    # people, so it owns the choice of who leads them.
    leader_manual: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # ── Last Funkdurchsage (radio announcement) ─────────────────────────────
    # The first stop of an Auftrag that reaches «Disponiert» gets the FULL
    # announcement (crew + vehicles + material + the numbered stop list); every
    # later stop only gets the short "weiter mit Stop N" form — unless the route
    # picked up crew/vehicles/material in the meantime, which makes it full
    # again. Deciding that needs to know what was last announced, and it has to
    # survive a reload and be the same on the second device and the wall screen,
    # so it lives here rather than in a browser.
    #
    # `last_announced_fingerprint` is an opaque, stable digest of the route's
    # resources at announcement time (built by the client) — compared for
    # equality only, never parsed.
    last_announced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_announced_fingerprint: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Which stop the last announcement was about, and whether it was the full
    # form — together they let «Wiederholen» repeat what was actually said.
    last_announced_stop_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    last_announced_full: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")

    # Relationships
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by])
    # Member stops. The FK lives on incidents.group_id. viewonly + no cascade so
    # deleting a group never deletes its incidents (they stay on the board).
    incidents: Mapped[list["Incident"]] = relationship(
        "Incident",
        primaryjoin="IncidentGroup.id == Incident.group_id",
        order_by="Incident.group_position",
        viewonly=True,
    )
    # Route-level resource assignments (shared across all stops; can exist even
    # when the Auftrag has zero stops). Cascade-deleted with the group.
    group_assignments: Mapped[list["IncidentGroupAssignment"]] = relationship(
        "IncidentGroupAssignment", back_populates="group", cascade="all, delete-orphan"
    )

    __table_args__ = (Index("idx_incident_groups_event_position", "event_id", "position"),)

    def __repr__(self) -> str:
        return f"<IncidentGroup {self.name}>"


class AuftragTemplate(Base):
    """A station's recurring Auftrag — «Sturmholz», «Absperren», «TLF-Backup».

    Station configuration, NOT event data: a template outlives every Lage and is
    edited in Einstellungen. ``auto_create`` decides whether creating an event
    materialises this template as an empty ``IncidentGroup`` right away; the rest
    stay in the Aufträge-Slide-up as one-click Vorlagen. The instantiated Auftrag
    is a plain Auftrag afterwards — editing or deleting it never touches the
    template, and editing the template never reaches back into a running Lage.
    """

    __tablename__ = "auftrag_templates"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    # Same contract as IncidentGroup.color — the instantiated Auftrag inherits it,
    # so «Sturmholz» is the same colour on board and map at every Lage.
    color: Mapped[str | None] = mapped_column(String(20), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Create this Auftrag automatically with every new event.
    auto_create: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # Order in the settings list, and the order the auto-created Aufträge get on
    # the board (mirrors IncidentGroup.position).
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    resources: Mapped[list["AuftragTemplateResource"]] = relationship(
        "AuftragTemplateResource",
        back_populates="template",
        cascade="all, delete-orphan",
        order_by="AuftragTemplateResource.position",
    )

    __table_args__ = (Index("idx_auftrag_templates_position", "position"),)

    def __repr__(self) -> str:
        return f"<AuftragTemplate {self.name}>"


class AuftragTemplateResource(Base):
    """A vehicle or material an Auftrag template brings along by default.

    Deliberately no ``personnel``: who is on a squad is decided per Lage from who
    actually showed up, so a template naming people would be wrong more often
    than right. Like every other resource link in this schema, ``resource_id`` is
    polymorphic and carries no FK — a deleted vehicle simply stops materialising
    (see ``instantiate_auto_templates``).
    """

    __tablename__ = "auftrag_template_resources"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    template_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("auftrag_templates.id", ondelete="CASCADE"), nullable=False, index=True
    )
    resource_type: Mapped[str] = mapped_column(String(20), nullable=False)
    resource_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")

    template: Mapped["AuftragTemplate"] = relationship("AuftragTemplate", back_populates="resources")

    __table_args__ = (
        CheckConstraint("resource_type IN ('vehicle', 'material')", name="valid_template_resource_type"),
        # One row per resource per template — the settings UI has no concept of
        # "the same TLF twice".
        Index("uq_template_resource", "template_id", "resource_type", "resource_id", unique=True),
    )

    def __repr__(self) -> str:
        return f"<AuftragTemplateResource {self.resource_type}:{self.resource_id}>"


# ============================================
# ASSIGNMENTS (Many-to-Many Junction)
# ============================================


class IncidentAssignment(Base):
    """Junction table for incident resource assignments."""

    __tablename__ = "incident_assignments"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    incident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False
    )
    resource_type: Mapped[str] = mapped_column(String(20), nullable=False)
    resource_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    assigned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    assigned_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    unassigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    driver_stay: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)  # Driver+car stays on scene
    # Einsatzleiter for THIS incident — answers "who do I call about this one".
    # Lives on the assignment, not on the incident, so it cannot name someone who
    # is not actually on the incident, and so releasing them clears the role for
    # free. At most one active personnel assignment per incident carries it
    # (enforced by the partial unique index below).
    is_leader: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # WHY this person is on this Schadenplatz — reconnoitring it, or working it.
    #
    # Until now the two were the same row: a Reko trupp is assigned exactly like
    # a crew, and only `event_special_functions` said the person was "a Reko
    # person" *for the event*. That is a statement about the person, not about
    # this Schadenplatz, so nothing could tell the two apart per incident — and
    # `rapport_applies` therefore asked a Reko trupp for a Schadenplatz-Rapport
    # on a place it had only looked at.
    #
    # Set by the path the assignment came in through, never inferred afterwards.
    # Meaningless for vehicles and material, which are never "reko"; they keep
    # the default rather than carrying a NULL nobody would know how to read.
    purpose: Mapped[str] = mapped_column(String(20), nullable=False, default="crew", server_default="crew")
    # Where this Reko stands in its Reko person's order for the Ereignis (0 = first) – the
    # number in the map pin and the order of their /feld list. Set on Reko rows only, the
    # next free number when one is assigned (``reko_assignment.next_reko_position``);
    # rearranged by ``reorder_reko_assignments``. NULL everywhere else, and it sorts last.
    reko_position: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Relationships
    incident: Mapped["Incident"] = relationship("Incident", back_populates="assignments")
    assigner: Mapped[Optional["User"]] = relationship("User", back_populates="assignments")

    # Add relationship to vehicle for eager loading
    vehicle: Mapped[Optional["Vehicle"]] = relationship(
        "Vehicle",
        primaryjoin="and_(IncidentAssignment.resource_id == Vehicle.id, IncidentAssignment.resource_type == 'vehicle')",
        foreign_keys=[resource_id],
        viewonly=True,
    )

    __table_args__ = (
        CheckConstraint("resource_type IN ('personnel', 'vehicle', 'material')", name="valid_resource_type"),
        CheckConstraint("purpose IN ('crew', 'reko')", name="valid_assignment_purpose"),
        # One ACTIVE assignment per resource per incident. This used to be a plain
        # UniqueConstraint over (incident_id, resource_type, resource_id, unassigned_at),
        # which enforced nothing where it mattered: active rows carry unassigned_at = NULL,
        # and in SQL NULL != NULL, so any number of active duplicates satisfied it. A double
        # click — or two editors on the same resource — inserted the person twice and the
        # board showed them twice on one incident. `assign_resource` takes SELECT ... FOR
        # UPDATE first, but that locks the rows it finds, and on the first assignment there
        # are none to lock, so both transactions saw an empty result and both inserted.
        # Partial unique index over the active rows only, exactly as the group twin below.
        Index(
            "uq_assignments_active_resource",
            "incident_id",
            "resource_type",
            "resource_id",
            unique=True,
            postgresql_where=sa_text("unassigned_at IS NULL"),
        ),
        Index("idx_assignments_incident", "incident_id"),
        Index("idx_assignments_resource", "resource_type", "resource_id"),
        Index("idx_assignments_resource_id", "resource_id"),
        Index("idx_assignments_unassigned", "unassigned_at"),
        # Compound index for active assignment queries: finding all active resources for an incident
        Index("idx_assignments_incident_active", "incident_id", "resource_type", "unassigned_at"),
        # Every /feld visibility query filters personnel rows by purpose, so the
        # index carries it alongside the columns those queries already use.
        Index("idx_assignments_personnel_purpose", "resource_id", "resource_type", "purpose"),
        # One Einsatzleiter per incident, enforced in the database rather than by
        # convention: two concurrent editors each promoting someone would
        # otherwise leave the board showing two leaders and no way to tell which
        # one the radio meant.
        Index(
            "uq_assignments_single_leader",
            "incident_id",
            unique=True,
            postgresql_where=sa_text("is_leader AND unassigned_at IS NULL"),
        ),
    )


class IncidentGroupAssignment(Base):
    """Junction table for Auftrag (incident group)-level resource assignments.

    Resources belong to the Auftrag itself and are shared across ALL of its stops
    — even when the Auftrag has zero stops. Mirrors ``IncidentAssignment``
    conventions: soft release via ``unassigned_at``, polymorphic ``resource_id``
    with no FK, active-row uniqueness scoped on ``unassigned_at``.
    """

    __tablename__ = "incident_group_assignments"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    incident_group_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incident_groups.id", ondelete="CASCADE"), nullable=False
    )
    resource_type: Mapped[str] = mapped_column(String(20), nullable=False)
    resource_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    assigned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    assigned_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    unassigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    driver_stay: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)  # Driver+car stays on scene
    # Einsatzleiter for the whole route. A stop owns no resources, so a stop that
    # belongs to an Auftrag takes its leader from here rather than from its own
    # (empty) assignment list — one squad working a route has one leader, not
    # one per tree it clears.
    is_leader: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    # Relationships
    group: Mapped["IncidentGroup"] = relationship("IncidentGroup", back_populates="group_assignments")

    # Add relationship to vehicle for eager loading (mirrors IncidentAssignment.vehicle)
    vehicle: Mapped[Optional["Vehicle"]] = relationship(
        "Vehicle",
        primaryjoin=(
            "and_(IncidentGroupAssignment.resource_id == Vehicle.id, "
            "IncidentGroupAssignment.resource_type == 'vehicle')"
        ),
        foreign_keys=[resource_id],
        viewonly=True,
    )

    __table_args__ = (
        CheckConstraint("resource_type IN ('personnel', 'vehicle', 'material')", name="valid_resource_type"),
        Index(
            "uq_group_assignments_active_resource",
            "incident_group_id",
            "resource_type",
            "resource_id",
            unique=True,
            postgresql_where=sa_text("unassigned_at IS NULL"),
        ),
        Index("idx_group_assignments_group", "incident_group_id"),
        Index("idx_group_assignments_resource", "resource_type", "resource_id"),
        Index("idx_group_assignments_resource_id", "resource_id"),
        Index("idx_group_assignments_unassigned", "unassigned_at"),
        # Compound index for active assignment queries: all active resources for a group
        Index("idx_group_assignments_group_active", "incident_group_id", "resource_type", "unassigned_at"),
        # One Einsatzleiter per route — same reasoning as on IncidentAssignment.
        Index(
            "uq_group_assignments_single_leader",
            "incident_group_id",
            unique=True,
            postgresql_where=sa_text("is_leader AND unassigned_at IS NULL"),
        ),
    )


class PlannedAssignment(Base):
    """A «Danach»: a resource planned for an Einsatz or an Auftrag after its current work.

    Owner pick 1B (24.11.2026): an assignment is either Jetzt (an ``IncidentAssignment`` /
    ``IncidentGroupAssignment`` row) or Danach (a row here). Its own table on purpose: every
    reader of active assignments – /feld, the Rapport, GPS, exports, the leader sync – keeps
    reading only what is really there, and a plan can never be counted as crew by mistake.

    A resource may have several Danach: a queue, ordered by ``planned_at`` (owner pick 3, a
    new one goes to the end). Exactly one holder: ``incident_id`` or ``incident_group_id``.
    The row is deleted when the plan ends – promoted to Jetzt (``crud.planned_assignments``),
    removed by hand, or its holder closed; the audit log keeps the history.

    ``dismissed_at``: the operator's «Verwerfen» of the «Danach frei» to-do. The plan stays,
    only the to-do leaves the amber count (owner pick 6).
    """

    __tablename__ = "planned_assignments"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="CASCADE"), nullable=False
    )
    incident_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=True
    )
    incident_group_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incident_groups.id", ondelete="CASCADE"), nullable=True
    )
    resource_type: Mapped[str] = mapped_column(String(20), nullable=False)
    resource_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    planned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    planned_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint("resource_type IN ('personnel', 'vehicle', 'material')", name="valid_resource_type"),
        CheckConstraint("(incident_id IS NULL) <> (incident_group_id IS NULL)", name="planned_one_holder"),
        # One plan per resource per holder; NULL holders never collide, so each index guards its own kind.
        UniqueConstraint("incident_id", "resource_type", "resource_id", name="uq_planned_incident_resource"),
        UniqueConstraint("incident_group_id", "resource_type", "resource_id", name="uq_planned_group_resource"),
        # A resource's queue, in order.
        Index("idx_planned_resource_queue", "resource_type", "resource_id", "planned_at"),
        Index("idx_planned_event", "event_id"),
    )


# ============================================
# SPERRUNGEN (closures on the Lagekarte)
# ============================================


class Closure(Base):
    """A «Sperrung / Gefahr» on the Lagekarte: one point with a short text, per Ereignis.

    Owner pick 31 C (04.12.2026): «Hauptstrasse gesperrt – Baum» or «Unterführung überflutet»
    is information for every crew's route, so it stands on the map and in the map's side list
    instead of only in a Verlauf line. A point only – no line, no polygon, no symbol library
    (that is KP Front's job). The row is deleted on «Entfernen»; the audit log keeps who did it.
    """

    __tablename__ = "closures"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="CASCADE"), nullable=False
    )
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    text: Mapped[str] = mapped_column(String(120), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    __table_args__ = (
        CheckConstraint("latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180", name="closure_on_earth"),
        Index("idx_closures_event", "event_id"),
    )


# ============================================
# REKO FIELD REPORTS
# ============================================


class RekoReport(Base):
    """THE Reko report of an incident – one live row per Einsatz (owner pick 23.11.2026, #6).

    The field (any valid form link of the incident) and the KP edit the same row; every
    change of a field saved after the filing is a `RekoReportChange` row, shown in the
    incident's Chronik (the filing itself is the journal's one «Reko-Bericht eingegangen»).
    The first draft → filed step is the one «Reko-Meldung» (bell, Reko → Reko abgeschlossen).
    ``incident_id`` is unique: a merge keeps the loser's report on the loser when the
    surviving card has one (`services/merge_work.py`).
    """

    __tablename__ = "reko_reports"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    incident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False
    )
    # The form token the row was created with. Kept because it is NOT NULL and the old
    # tokens are still in the field; a lookup goes by incident, never by token.
    token: Mapped[str] = mapped_column(String(1024), nullable=False)
    arrived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    # Form fields
    is_relevant: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    dangers_json: Mapped[RekoDangers | None] = mapped_column(JSONB, nullable=True)
    effort_json: Mapped[RekoEffort | None] = mapped_column(JSONB, nullable=True)
    power_supply: Mapped[str | None] = mapped_column(String(50), nullable=True)
    photos_json: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)  # filenames
    summary_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    additional_notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Metadata
    submitted_by_token: Mapped[str | None] = mapped_column(String(255), nullable=True)
    submitted_by_personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )
    is_draft: Mapped[bool] = mapped_column(Boolean, default=False)

    # --- Provenance (plan 26 §5.3) ---
    # `submitted_by_personnel_id` above stays the field-side answer and is never
    # written by the board. These three are the KP side: the operator who typed a
    # dictated Reko report, amended a crew's, or logged "Reko meldet: vor Ort" off
    # the radio. Exactly one side of a pair is populated per write — a User is
    # never guessed to be a Personnel (decision 6) — and a mixed report (crew
    # filed, KP amended) legitimately carries both, which is why the amendment
    # gets its own column rather than overwriting the creator.
    created_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # When `updated_by_user_id` last wrote. `updated_at` moves with every write, the
    # field's too, so «Ergänzt im KP durch … um …» needs the KP's own time.
    updated_by_user_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The operator whose save filed the report (draft → filed), NULL when a form link filed
    # it. Whoever opened the draft is not who filed it: one report serves the incident, so
    # «Erfasst im KP durch …» names this one (Sol review G round 2, S4).
    submitted_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # The arrival's OWN author, for the same reason the Schadenplatz-Rapport keeps
    # `arrived_by_user_id` apart from its created_by pair: the KP can now create a
    # report before anybody is on site, so reading the arrival off the creator
    # would render a crew's later "vor Ort" as a radio message. Clearing the
    # arrival clears this too — "nobody has reported it" is not a KP report.
    arrived_reported_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    # Relationships
    incident: Mapped["Incident"] = relationship("Incident", back_populates="reko_reports")
    submitted_by_personnel: Mapped[Optional["Personnel"]] = relationship("Personnel")

    __table_args__ = (
        Index("uq_reko_reports_incident", "incident_id", unique=True),
        Index("idx_reko_token", "token"),
    )


class RekoReportChange(Base):
    """One change of one Reko field after the filing – a row of the incident's Chronik (#6).

    Written by `services/reko_history.record_changes` only. An autosave burst of one author
    on one field is ONE row: within `reko_history.COALESCE_WINDOW` the newest row is moved
    on (`new_value`, `changed_at`) instead of adding another, and dropped when the field is
    back where it started. Values are the raw ones (`reko_history.TRACKED_FIELDS`); the
    client words them in the operator's language.
    """

    __tablename__ = "reko_report_changes"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    report_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("reko_reports.id", ondelete="CASCADE"), nullable=False
    )
    field: Mapped[str] = mapped_column(String(40), nullable=False)
    old_value: Mapped[Any] = mapped_column(JSONB(none_as_null=True), nullable=True)
    new_value: Mapped[Any] = mapped_column(JSONB(none_as_null=True), nullable=True)
    # 'feld' (a form link) or 'kp' (the board's session). The person or user behind it,
    # when known – a plain /reko link names nobody.
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )
    user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    __table_args__ = (Index("idx_reko_changes_report_field", "report_id", "field", "changed_at"),)


class RekoReportFolded(Base):
    """The Reko rows the one-report migration (`c4f1a7e2d9b3`) folded – nothing reads it.

    Before 23.11.2026 every form link filed its own report. The migration kept the newest
    filed one per incident and parked the full rows of every incident it touched here
    (`row_json`, the kept one with `kept=True` and its values before the fold), so its
    downgrade can put them back and a fold can be checked after the fact.
    """

    __tablename__ = "reko_reports_folded"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    incident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kept: Mapped[bool] = mapped_column(Boolean, nullable=False)
    row_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    folded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


# ============================================
# SCHADENPLATZ REPORTS
# ============================================


class SchadenplatzReport(Base):
    """Field report for one Schadenplatz — the digital fahrzeugrapport.pdf.

    Exactly one row per incident (see the unique constraint): several crews on one
    Schadenplatz amend the same report rather than filing competing ones. Who last
    touched it is recorded and surfaced everywhere the report is shown.
    """

    __tablename__ = "schadenplatz_reports"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    incident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False
    )

    # --- Einsatzdaten ---
    # There is deliberately no Beginn/Ende Tätigkeit here. The two timestamps were
    # asked of the crew and then never disagreed with the board: the window is
    # already implied by the arrival, the status transitions and the field's
    # "beendet" message, so every output derives it instead
    # (`services.rapport_rows.rapport_work_windows`). Typing in the rain what
    # the board already knows is the one cost a field form must not have.
    # Material checklist. One entry per material unit that was assigned to this
    # incident, carried over from incident_assignments on first open:
    #   {"assignment_id": ..., "material_id": ..., "name": "Tauchpumpe TP-4",
    #    "used": true, "left_on_site": false}
    # `used` is a plain bool, **defaulting to true** (§18.32): the unit was sent to
    # this Schadenplatz, so "it was used" is the common case and the crew only
    # unticks the exceptions — exactly how the vehicle list works. It used to be
    # three-state (`null` = keine Angabe); a tri-state control was too fiddly for a
    # thumb in the rain, and reading the answer twice ("nein" vs "nichts gesagt")
    # was worth less than a tick that is actually hit correctly. Legacy nulls were
    # rewritten to true by migration `f2a7c4d1e903`.
    materials_json: Mapped[list[RapportMaterialEntry] | None] = mapped_column(JSONB, nullable=True)
    # Material that was never on the board — improvised or borrowed. One entry per
    # item, **names never ids** (decision 18): the catalogue is offered as a
    # multi-select so the crew does not spell "Tauchpumpe TP-4" from memory, but
    # picking a name is not picking a unit and `/feld` never writes an assignment.
    #   [{"name": "Tauchpumpe vom Werkhof", "left_on_site": true}, ...]
    # There is no `used` flag here and there must not be one (§18.35): naming
    # something on this list already means it was used. The one question nothing
    # else answers is whether it is still standing at the address, and that answer
    # has to be per entry — which is why this stopped being the comma-separated
    # `extra_material_note` and became a list. Migration `b4f1c07a92de` carried the
    # old strings over, every entry `left_on_site=false`, the state they implicitly
    # had. Free text stays: an entry whose name is in no catalogue is still valid.
    extra_materials_json: Mapped[list[RapportExtraMaterialEntry] | None] = mapped_column(JSONB, nullable=True)

    # --- Kurzbericht (one box; the paper's Lage/Tätigkeit/Geräte are its hint) ---
    kurzbericht: Mapped[str | None] = mapped_column(Text, nullable=True)
    handed_over_to: Mapped[str | None] = mapped_column(Text, nullable=True)

    # --- Eigentümer-/Halterdaten (citizen PII) ---
    # Name and phone, the two fields the incident already carries for the Melder
    # (§18.31). §18.10 collapsed five paper columns into one free-text box, and
    # the box was right about four of them (Strasse, Ort, Kennzeichen, Typ) and
    # wrong about the fifth: a phone number written inside a paragraph cannot be
    # dialled. These are deliberately the SAME two shapes as
    # ``Incident.contact`` / ``Incident.contact_phone`` — same nullability, same
    # column types, same "the phone is its own field so it can be a tel: link"
    # reasoning. Everything else about the property still belongs in the
    # Kurzbericht, which is where a crew was already writing it.
    owner_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    owner_phone: Mapped[str | None] = mapped_column(String(50), nullable=True)

    # --- Mannschaft und Fahrzeuge, as the crew confirms them ---
    # Both are checklists the crew ticks, the same shape as the material one.
    #
    # `personnel_count` is DERIVED from `personnel_json` + `extra_personnel_json`
    # since the crew stopped typing it: a number answered neither "war jemand
    # dabei, den niemand aufgeboten hat?" nor "ist jemand früher gegangen?", and
    # every output that prints it wanted the names anyway. The column stays
    # because five outputs and a billing workflow read it, and it can now never
    # disagree with the list it comes from. `personnel_count_corrected` still says
    # the crew's answer differs from the board's.
    personnel_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    personnel_count_corrected: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Crew checklist over the people checked in at this Ereignis, keyed on the
    # person (same reasoning as the vehicles — somebody who came along was never
    # assigned, so an assignment id cannot be the identity of the row):
    #   {"personnel_id": ..., "name": "Meier Andrea", "present": true}
    # The people the board has on this incident arrive ticked, the rest unticked.
    personnel_json: Mapped[list[RapportPersonnelEntry] | None] = mapped_column(JSONB, nullable=True)
    # People who are on no roster of this station — a neighbouring brigade's crew,
    # somebody from the Werkhof. **Names never ids** (same rule as the extra
    # material): the check-in list is not a place to invent personnel rows, and
    # `/feld` writes no attendance.
    #   [{"name": "Bräm Urs", "note": "FW Allschwil, ab 21:00"}, ...]
    # The note is deliberately free text rather than an "Einheit" field: it also
    # has to carry "kam später", "nur Verkehrsdienst" and whatever else the crew
    # needs to say about somebody the board never knew.
    extra_personnel_json: Mapped[list[RapportExtraPersonnelEntry] | None] = mapped_column(JSONB, nullable=True)
    # Vehicle checklist over the WHOLE fleet (§18.33), keyed on the vehicle rather
    # than on an assignment, because a vehicle that came along without ever being
    # on the board has no assignment to key on:
    #   {"vehicle_id": ..., "name": "TLF 1", "present": true}
    # The vehicles the board has assigned arrive ticked, the rest unticked; the
    # crew ticks what also drove and unticks what did not.
    vehicles_json: Mapped[list[RapportVehicleEntry] | None] = mapped_column(JSONB, nullable=True)
    # Frozen at submit: [{"kind": "personnel", "name": ..., "from": ..., "to": ...}, ...]
    cost_snapshot_json: Mapped[list[CostSnapshotEntry] | None] = mapped_column(JSONB, nullable=True)

    # --- Field actions that predate the form ---
    # Set by "Angekommen" on /feld. Independent of RekoReport.arrived_at, which
    # belongs to the reconnaissance flow and answers a different question.
    arrived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The arrival's OWN author. Phase 1 read this off the created_by pair, which
    # was exact only while an arrival was the only thing that could create the
    # row; the KP can now create a rapport first, and a crew arriving afterwards
    # would then be rendered as "im KP erfasst". Same rule as every other pair
    # here: exactly one side per write, never guess a Personnel from a User.
    arrived_by_personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )
    arrived_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    photos_json: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)  # filenames

    # --- Provenance ---
    created_by_personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )
    updated_by_personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )
    # Set instead of the personnel columns when an editor filed or amended the report
    # from the board — the radio-message case. Exactly one side of the pair is
    # populated per write, and every output says which: "(Feld)" vs "(Funkmeldung)".
    # Never guess a Personnel row from a User; they are different people often enough
    # that a wrong attribution on a billing document is worse than no attribution.
    created_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # Defaults to True, the opposite of RekoReport.is_draft: a row is created the
    # moment someone taps "Angekommen" — before any form exists — so the row's
    # default state must be "not yet filed".
    is_draft: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    incident: Mapped["Incident"] = relationship("Incident", back_populates="schadenplatz_report")

    __table_args__ = (UniqueConstraint("incident_id", name="uq_schadenplatz_report_incident"),)


class IncidentFieldMessage(Base):
    """A short free-text message from the KP to the squad at one Schadenplatz (sweep 27 §P3.2).

    The mirror of the crew's «Meldung vom Feld» — which needs no table because it
    becomes a notification (how the KP sees it now) plus an audit entry (how it
    survives). The KP has neither: `/feld` reads no notifications and no audit
    log, so a message going the other way needs a row the assignments payload can
    carry. Deliberately not a chat: one direction, no threads, no read receipts —
    a timestamped sentence with the sender's display name, exactly what a radio
    message is.

    ``author_name`` is denormalised at write time on purpose: `/feld` is a
    login-less door and must not join against ``users`` to render a name, and the
    name as it was when the message was sent is the honest record anyway.
    """

    __tablename__ = "incident_field_messages"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    incident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False
    )
    message: Mapped[str] = mapped_column(Text, nullable=False)
    author_name: Mapped[str] = mapped_column(String(100), nullable=False)
    # The client's own id for this message: a repeat after a lost answer finds it (`crud/repeats.py`).
    client_request_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True, index=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (Index("idx_incident_field_messages_incident", "incident_id"),)


def field_request_label(kind: str, item: str | None, quantity: int | None, text: str | None) -> str:
    """«Material: Tauchpumpe Gr. ×2 – in den Keller» — one request as one line.

    German on purpose: it is the backend's sentence (bell, audit, PDF), and the
    clients render their own localised label from the structured columns.
    """
    note = (text or "").strip()
    if kind == "material":
        what = (item or "").strip()
        head = "Material" + (f": {what}" if what else "")
        if quantity:
            head += f" ×{quantity}" if what else f": {quantity}"
    elif kind == "personnel":
        head = "Verstärkung"
        parts = [f"{quantity} {'Person' if quantity == 1 else 'Personen'}" if quantity else "", (item or "").strip()]
        detail = " ".join(part for part in parts if part)
        if detail:
            head += f": {detail}"
    elif kind == "pickup":
        head = "Abholung"
    else:
        return note
    return f"{head} – {note}" if note else head


class FieldRequest(Base):
    """One thing the field asked the KP for — a WORKABLE item, not a sentence (R13).

    Every Meldung from `/feld` used to become a bell entry plus an audit row and
    nothing else: dismissing the bell was the only "handling" there was, and it
    erased the request from every surface except the thread in the detail. A row
    here is what the card, the detail and the notification sidebar all read, and
    its ``status`` is the one answer to «hat das jemand erledigt?»:

    ``open`` → ``in_progress`` (optional) → ``done``, with who/when on ``done``.
    ``seen_at`` is separate on purpose — dismissing the notification is the KP
    saying «gesehen», which the crew is told, but it is NOT handling it.

    Four kinds:

    * ``message`` — a chip or a typed sentence (``text``).
    * ``material`` — «Material nötig», structured: ``item`` (a material name off
      the station's inventory, or free text) × ``quantity``, ``text`` = note.
    * ``personnel`` — «Verstärkung nötig»: ``quantity`` people, ``item`` = what
      kind (optional), ``text`` = note.
    * ``pickup`` — mirrors ``Incident.pickup_needed`` (decision 24). The flag
      stays the truth the map, Restliste and PDF read; this row is its work item
      and is opened/closed only by ``crud.feld.record_pickup``.

    Names are denormalised at write time like ``IncidentFieldMessage``: `/feld`
    is a login-less door and must not join against ``users``.
    """

    __tablename__ = "field_requests"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    incident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="open", server_default="open")
    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    item: Mapped[str | None] = mapped_column(String(120), nullable=True)
    quantity: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Provenance (decision 28): a crew tap carries the person, a KP entry the user.
    created_by_personnel_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )
    created_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    # The bell entry announcing it — so dismissing it can stamp «gesehen», and
    # handling the request can take the bell entry away with it.
    notification_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("notifications.id", ondelete="SET NULL"), nullable=True
    )

    seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    in_progress_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    in_progress_by_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    done_by_user_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    done_by_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # How an Abholung was answered: the crew's «Wir fahren selbst» (True) or a lift (False).
    # Stored, because who closed it does not say: the Übung simulates the crew's answer under
    # the KP user, and a lift under a simulated crew member (Sol review A2 round 2, S2).
    self_drive: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    # The phone's own id for this request. «Nochmals senden» after a lost answer
    # repeats it, and a repeat is a no-op instead of a second work item.
    client_request_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True, unique=True)

    @property
    def label(self) -> str:
        """The German one-liner the bell, the audit log and the PDF carry."""
        return field_request_label(self.kind, self.item, self.quantity, self.text)

    @property
    def from_field(self) -> bool:
        """A crew tapped it (True) or the KP took it over the radio (False)."""
        return self.created_by_user_id is None

    @property
    def done_in_field(self) -> bool:
        """An Abholung the crew answered with «Wir fahren selbst» (``self_drive``), not a lift."""
        return self.status == "done" and self.self_drive

    __table_args__ = (
        CheckConstraint("kind IN ('message', 'material', 'personnel', 'pickup')", name="valid_field_request_kind"),
        CheckConstraint("status IN ('open', 'in_progress', 'done')", name="valid_field_request_status"),
        Index("idx_field_requests_incident", "incident_id"),
        Index("idx_field_requests_status", "status"),
        # At most ONE open Abholung work item per incident — two crews tapping
        # at once must not leave a second open row behind the flag.
        Index(
            "uq_field_requests_open_pickup",
            "incident_id",
            unique=True,
            postgresql_where=sa_text("kind = 'pickup' AND status IN ('open', 'in_progress')"),
        ),
    )


# ============================================
# EINSATZTAGEBUCH (journal)
# ============================================


class JournalEntry(Base):
    """One line of an Ereignis' Einsatztagebuch — append-only (idea R8, 08.10.2026).

    Two kinds of writer, one log:

    * the board itself. ``services/journal.py`` watches every flush and turns the facts
      worth keeping — a status change, a resource (un)assigned, a Meldung from or to the
      field, a Reko report, a Divera alarm, an Einsatz created/deleted/restored, the field
      notifications that report something HAPPENED (arrived, done, pickup) — into rows
      here, in the same transaction as the fact. No call site has to remember it.
    * the operator: a manual line that belongs to no card («Gemeindepräsident
      informiert», «Strom Quartier X aus»), optionally linked to one Einsatz.

    Rows are never updated or deleted by the app. A wrong manual line is corrected by a
    NEW row whose ``corrects_id`` points at it — the screen and the PDF show the newest
    text and say «korrigiert», the original stays readable. Same idea as KP Front's
    Verlauf (`journal_entries`, row_json): one log, written once.

    Derived rows keep a German-free shape: ``kind`` + structured ``data`` (status keys,
    resource name as it was at the time). The app renders them per locale, the PDF in
    German. ``text`` holds only what a person wrote (manual line, Meldung) or a server
    sentence that is already German everywhere (a field notification).

    Kept apart from ``audit_log`` on purpose: the audit log is swept after
    ``AUDIT_RETENTION_DAYS`` and is about who pressed which button; this is the record of
    the Ereignis and lives as long as the Ereignis does.
    """

    __tablename__ = "journal_entries"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    # Global, monotonic: the read cursor (`?since_seq=`) a polling client resumes from.
    # Display order is `occurred_at`, not this — a backfilled row is old but new here.
    seq: Mapped[int] = mapped_column(BigInteger, Identity(always=False), nullable=False, unique=True)
    event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="CASCADE"), nullable=False
    )
    # SET NULL: an Einsatz that is purged must not take the record of what happened to it.
    incident_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True
    )
    kind: Mapped[Literal["manual", "status", "incident", "assignment", "message", "field", "reko", "alarm"]] = (
        mapped_column(String(20), nullable=False)
    )
    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    data: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # When it HAPPENED (the transition's timestamp, the release time …). `created_at` is
    # when the row was written; they differ for the backfill and for a dictated line.
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    # Who — as a name at the time, like `incident_field_messages.author_name`: a crew
    # member has no login, and the name as it was is the honest record.
    author_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_by: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    corrects_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("journal_entries.id", ondelete="CASCADE"), nullable=True
    )
    # Manual rows: the client's id for the line, so a retried POST after a lost answer
    # does not write it twice. Derived rows: NULL.
    client_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # A Pendenz (sweep 04.12.2026, block 27): a manual line with a time by which somebody must
    # have done it. Only on the original line – a correction keeps the original's due time. It
    # is open until a row with ``resolves_id`` pointing here is written («Erledigt»); the bell
    # rings when it is due (`services/notification_service._sync_due_pendenzen`).
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The «Erledigt» row of a Pendenz: a new manual row – the log stays append-only – whose
    # text is the Pendenz's wording at the tick. Unique: a Pendenz is done once.
    resolves_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("journal_entries.id", ondelete="CASCADE"), nullable=True, unique=True
    )
    # Derived rows: where the fact came from (`status:<transition id>` …). The boot-time
    # backfill writes only keys the log does not hold yet. Deliberately NOT unique, so a
    # journal hiccup can never fail a board write.
    source_key: Mapped[str | None] = mapped_column(String(120), nullable=True)

    # Set by the flush hook so a row for an Einsatz created in the same flush is inserted
    # after it. No back-populates: nothing on Incident/Event should load the log.
    incident: Mapped[Optional["Incident"]] = relationship("Incident", foreign_keys=[incident_id])
    event: Mapped["Event"] = relationship("Event", foreign_keys=[event_id])

    __table_args__ = (
        CheckConstraint(
            "kind IN ('manual', 'status', 'incident', 'assignment', 'message', 'field', 'reko', 'alarm')",
            name="valid_journal_kind",
        ),
        CheckConstraint("kind = 'manual' OR corrects_id IS NULL", name="journal_only_manual_corrects"),
        # A due time and an «Erledigt» sit on an original manual line, never both on one row.
        CheckConstraint(
            "(due_at IS NULL AND resolves_id IS NULL)"
            " OR (kind = 'manual' AND corrects_id IS NULL AND (due_at IS NULL OR resolves_id IS NULL))",
            name="journal_pendenz_manual",
        ),
        UniqueConstraint("event_id", "client_id", name="uq_journal_event_client_id"),
        Index("idx_journal_event_occurred", "event_id", "occurred_at"),
        Index("idx_journal_incident", "incident_id"),
        # the boot-time backfill's «not yet in the log» test (services/journal_backfill.py)
        Index("idx_journal_source_key", "source_key"),
    )


# ============================================
# AUDIT LOGGING
# ============================================


class StatusTransition(Base):
    """Status transition tracking for incidents."""

    __tablename__ = "status_transitions"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    incident_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False
    )
    from_status: Mapped[str] = mapped_column(String(50), nullable=False)
    to_status: Mapped[str] = mapped_column(String(50), nullable=False)
    # Stamped by the app at the moment of the transition, not by Postgres. `now()` is the
    # TRANSACTION start, so two transitions written in one transaction (and every transition in
    # a test, which runs inside one rolled-back transaction) got the same instant, and the
    # history — ordered by this column — came back in whatever order the sort returned ties.
    # The server default stays for rows written outside the ORM (migrations, raw SQL).
    timestamp: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), server_default=func.now()
    )
    user_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # What THIS transition released, so leaving the status again can put it back.
    #
    # Only completion writes it: moving to `complete` auto-releases the whole crew
    # and every vehicle (`auto_release_incident_resources`), plus the Auftrag's
    # shared resources when this was the last stop. Reopening the incident used to
    # leave all of that released — the board came back with an empty card. Undoing
    # a release needs to know WHICH rows that particular completion closed, and
    # nothing else in the schema can answer it: `unassigned_at` is a timestamp
    # shared with every ordinary release, and by the time the incident reopens the
    # `is_leader` flag is gone from every row.
    #
    # Shape: [{"kind": "incident"|"group", "id": "<assignment uuid>",
    #          "was_leader": bool}, ...]. Cleared when consumed, so a second
    # reopen cannot replay a restore that already happened.
    released_assignments_json: Mapped[list[Any] | None] = mapped_column(JSONB, nullable=True)
    # The status the operator's board SHOWED when this move was sent, set only when it was not
    # the card's real status (`from_status`) – somebody else had moved the card in between, the
    # server refused with 409 «Status geändert», and the operator chose «Trotzdem …». The Verlauf
    # flags such a row («war schon abgeschlossen (vor 4 s)»). NULL = an ordinary move.
    seen_status: Mapped[str | None] = mapped_column(String(50), nullable=True)

    # Relationships
    incident: Mapped["Incident"] = relationship("Incident", back_populates="status_transitions")
    user: Mapped[Optional["User"]] = relationship("User", back_populates="status_transitions")

    __table_args__ = (
        Index("idx_transitions_incident", "incident_id"),
        Index("idx_transitions_timestamp", "timestamp"),
    )


class AuditLog(Base):
    """Comprehensive audit log for all actions."""

    __tablename__ = "audit_log"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    user_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    action_type: Mapped[str] = mapped_column(String(50), nullable=False)
    resource_type: Mapped[str] = mapped_column(String(50), nullable=False)
    resource_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    changes_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)
    ip_address: Mapped[str | None] = mapped_column(INET, nullable=True)
    user_agent: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Relationships
    user: Mapped[Optional["User"]] = relationship("User", back_populates="audit_logs")

    @property
    def user_name(self) -> str | None:
        """Who did it, in words. The query must load `user` (`joinedload`): no lazy load in async."""
        return (self.user.display_name or self.user.username) if self.user else None

    __table_args__ = (
        Index("idx_audit_user", "user_id"),
        Index("idx_audit_resource", "resource_type", "resource_id"),
        Index("idx_audit_timestamp", timestamp.desc()),
    )


# ============================================
# SETTINGS & CONFIGURATION
# ============================================


class EventLead(Base):
    """Which system leads an Ereignis a standby box has taken over (docs/STANDBY.md).

    No row: the hosted board leads, as for every Ereignis no box ever touched. The box writes
    `standby` when somebody takes the Ereignis offline there, the hosted board writes `hosted`
    when somebody takes it back («Hier übernehmen»). Both sides keep this row, and when they
    disagree after an outage the later `since` wins (app/standby_sync.py).
    """

    __tablename__ = "event_leads"

    event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="CASCADE"), primary_key=True
    )
    holder: Mapped[str] = mapped_column(String(16), nullable=False)
    since: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    taken_by: Mapped[str | None] = mapped_column(String(255), nullable=True)

    __table_args__ = (CheckConstraint("holder IN ('hosted', 'standby')", name="valid_event_lead_holder"),)


class EventConflict(Base):
    """Something both systems changed while they could not talk, and what was not kept.

    Written by the standby sync (app/standby_sync.py) when it merges an Ereignis: the leading
    system's version stands, the other one is kept here until somebody decides on the leading
    system – keep it, take the other one, or (for text) both together.

    - `field`: the same row, different values in `columns` ({column: {kept, lost}}).
    - `deleted`: one side deleted the row, the other changed it. `deleted_on` says which;
      `row` is the version that did not survive, for «Wiederherstellen».
    - `duplicate`: both created the same thing (e.g. one Schadenplatz-Rapport per Einsatz);
      `row` is the one that was not kept.
    `subject` carries the facts for the label (Einsatz number and address), so the list still
    reads when the row itself is gone.
    """

    __tablename__ = "event_conflicts"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="CASCADE"), nullable=False, index=True
    )
    table_name: Mapped[str] = mapped_column(String(64), nullable=False)
    row_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    kept_on: Mapped[str] = mapped_column(String(16), nullable=False)
    deleted_on: Mapped[str | None] = mapped_column(String(16), nullable=True)
    columns: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    row: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    subject: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    lost_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    resolution: Mapped[str | None] = mapped_column(String(16), nullable=True)

    __table_args__ = (
        CheckConstraint("kind IN ('field', 'deleted', 'duplicate')", name="valid_event_conflict_kind"),
        CheckConstraint(
            "resolution IS NULL OR resolution IN ('kept', 'other', 'both')", name="valid_conflict_resolution"
        ),
    )


class Setting(Base):
    """System settings and configuration."""

    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[str] = mapped_column(Text, nullable=False)
    # `clock_timestamp()`, not `now()`. `now()` is CURRENT_TIMESTAMP — the *transaction start*
    # time — so a row inserted and updated inside one transaction keeps an unchanged
    # `updated_at`, and "did this setting change?" cannot be answered. `clock_timestamp()`
    # reads the real clock at statement time and still comes from the DATABASE, which is the
    # point: `updated_at` used to be stamped from Python while the insert default came from
    # Postgres, so on a host whose clock trailed the database's, a settings change could land
    # *before* its own creation time.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.clock_timestamp()
    )
    updated_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)

    # Relationships
    updater: Mapped[Optional["User"]] = relationship("User", back_populates="setting_updates")


# ============================================
# NOTIFICATIONS
# ============================================


class Notification(Base):
    """Notification for time delays, resource constraints, and data quality issues."""

    __tablename__ = "notifications"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    type: Mapped[str] = mapped_column(String(50), nullable=False)
    severity: Mapped[str] = mapped_column(String(20), nullable=False)
    # The German sentence. Still written for every row: it is what an older client, the
    # audit trail and the dedup/auto-resolve matching read, and the only text a row from
    # before `params` has. The bell renders `type` + `params` in the operator's language
    # (frontend/lib/notification-format.ts) and falls back to this when `params` is NULL.
    message: Mapped[str] = mapped_column(Text, nullable=False)
    # The facts the sentence is made of (place, person, minutes, …), keyed per type —
    # the shapes are listed in `services/notification_params.py`. NULL on legacy rows.
    params: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    # Who a grouped notification is about, as stable keys — for `personnel_fatigue` one
    # «<personnel_id>@<checked_in_at>» per person named (one per shift: a re-check-in is a new
    # key). Dismissing the row acknowledges exactly these; anybody else past the threshold
    # raises a new one (`_sync_fatigue_notification`). NULL on every other type and on rows
    # from before the grouping.
    subject_keys: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)

    # Optional associations
    incident_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="CASCADE"), nullable=True
    )
    event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="CASCADE"), nullable=True
    )

    # Timestamps
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    dismissed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dismissed_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)

    @property
    def version(self) -> str:
        """What a dismissal acknowledges, as a short fingerprint: the people a grouped row names
        (``subject_keys``), else its text. The bell sends the one it showed with a dismiss
        (``notification_service.dismiss_notification``), so a row rewritten meanwhile is refused.
        Not the hours in a fatigue sentence: they tick every hour and change nobody's acknowledgement.
        """
        basis = sorted(self.subject_keys) if self.subject_keys is not None else self.message
        return hashlib.sha256(json.dumps(basis, ensure_ascii=False).encode()).hexdigest()[:16]

    __table_args__ = (
        CheckConstraint("severity IN ('critical', 'warning', 'info')", name="valid_notification_severity"),
        CheckConstraint(
            "type IN ("
            "'time_overdue', 'no_personnel', 'no_materials', 'personnel_fatigue', "
            "'missing_location', 'event_size_limit', 'reko_submitted', 'reko_arrived', "
            "'training_emergency', 'vehicle_arrived', "
            # Field reporting (/feld). 'field_pickup' is the only one that is
            # always a warning — a crew waiting to be collected is the field
            # event that is time-critical for the KP. 'field_report' (a new
            # Schadenplatz reported from the field) picks its severity per
            # Meldung: info while it sits in Eingegangen, warning when the crew
            # took it on and it skipped that column entirely.
            "'rapport_submitted', 'field_arrived', 'field_complete', 'field_message', "
            "'field_pickup', 'field_report', "
            # The door, event-level, no incident: it concerns the door, not a Schadenplatz.
            # 'feld_code_rotated' is legacy (the code no longer rotates itself);
            # 'feld_code_budget_spent' = the Ereignis-wide budget of wrong Feld-Codes is
            # spent and new phones are refused (crud/feld/access.py).
            "'feld_code_rotated', 'feld_code_budget_spent', "
            # 15' before a checked-in person's planned «geht um» (`planned_until`).
            "'personnel_leaving', "
            # «Zu erledigen» (24.11.2026): GPS questions as bell to-dos, not popups.
            "'gps_arrival', 'gps_release', "
            # A Pendenz in the Verlauf is due (`JournalEntry.due_at`) and nobody ticked it yet.
            "'journal_due'"
            ")",
            name="valid_notification_type",
        ),
        Index("idx_notifications_event", "event_id"),
        Index("idx_notifications_incident", "incident_id"),
        Index("idx_notifications_dismissed", "dismissed"),
        Index("idx_notifications_created_at", "created_at"),
    )


# ============================================
# TRAINING AUTOMATION
# ============================================


class EmergencyTemplate(Base):
    """Pre-defined emergency scenarios for training exercises."""

    __tablename__ = "emergency_templates"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)

    # Template metadata
    title_pattern: Mapped[str] = mapped_column(String(255), nullable=False)
    incident_type: Mapped[str] = mapped_column(String(50), nullable=False)
    category: Mapped[str] = mapped_column(String(20), nullable=False)

    # Scenario content
    message_pattern: Mapped[str] = mapped_column(Text, nullable=False)

    # Optional alternates: when populated, the auto-generator picks a random
    # entry (including title_pattern / message_pattern itself) so two spawns
    # of the same template don't read identically.
    title_variations: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)
    message_variations: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)

    # Metadata
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    __table_args__ = (
        CheckConstraint("category IN ('normal', 'critical')", name="valid_emergency_category"),
        Index("ix_emergency_templates_category", "category"),
        Index("ix_emergency_templates_is_active", "is_active"),
    )

    def __repr__(self) -> str:
        return f"<EmergencyTemplate {self.title_pattern} ({self.category})>"


class TrainingLocation(Base):
    """Pool of realistic addresses for training scenarios."""

    __tablename__ = "training_locations"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)

    # Address components
    street: Mapped[str] = mapped_column(String(255), nullable=False)
    house_number: Mapped[str] = mapped_column(String(20), nullable=False)
    # No default town: a row that silently lands in someone else's municipality
    # is worse than one the caller has to name. Every writer supplies both.
    postal_code: Mapped[str] = mapped_column(String(10), nullable=False)
    city: Mapped[str] = mapped_column(String(100), nullable=False)

    # Building type (optional, for realism)
    building_type: Mapped[str | None] = mapped_column(String(50), nullable=True)

    # Geocoding
    latitude: Mapped[float | None] = mapped_column(Numeric(10, 8), nullable=True)
    longitude: Mapped[float | None] = mapped_column(Numeric(11, 8), nullable=True)

    # Metadata
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    __table_args__ = (Index("ix_training_locations_is_active", "is_active"),)

    def get_full_address(self) -> str:
        return f"{self.street} {self.house_number}, {self.postal_code} {self.city}"

    def __repr__(self) -> str:
        return f"<TrainingLocation {self.get_full_address()}>"


# ============================================
# DIVERA INTEGRATION
# ============================================


# ============================================
# PRINT JOBS
# ============================================


class PrintJob(Base):
    """Print job queue for thermal printer integration."""

    __tablename__ = "print_jobs"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    # 'assignment', 'board', 'test', 'qr_code' or 'abholliste'
    job_type: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)

    # Optional link to incident (for assignment slips)
    # NOTE: indexed via the explicitly named idx_* entries in __table_args__
    # (matching the migration) — `index=True` would autogenerate ix_* names
    # and drift from the real schema.
    incident_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True
    )
    event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="SET NULL"), nullable=True
    )

    # Timestamps
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Error tracking
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    __table_args__ = (
        CheckConstraint(
            "job_type IN ('assignment', 'board', 'test', 'qr_code', 'abholliste')",
            name="valid_print_job_type",
        ),
        CheckConstraint(
            "status IN ('pending', 'printing', 'completed', 'failed', 'expired')",
            name="valid_print_job_status",
        ),
        Index("idx_print_jobs_status", "status"),
        Index("idx_print_jobs_created_at", "created_at"),
        Index("idx_print_jobs_incident_id", "incident_id"),
        Index("idx_print_jobs_event_id", "event_id"),
    )


class DiveraEmergency(Base):
    """Alarm in the intake pool, stored for selective attachment to Events.

    Alarms arrive from Divera 24/7 (webhook/poller) or from any other dispatch
    system via the generic webhook (POST /api/alarms). Provenance lives in
    `source` (slug) + `source_id` (opaque sender id, used for idempotent
    dedupe); `divera_id` only exists on Divera-delivered alarms.
    """

    __tablename__ = "divera_emergencies"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)

    # Divera identifiers for deduplication (NULL for generic-webhook alarms).
    # `unique=True, index=True` is ONE unique index, `ix_divera_emergencies_divera_id`. Keep the
    # name: standby_sync.SAME_THING reads it to tell the same alarm from a real clash.
    divera_id: Mapped[int | None] = mapped_column(Integer, nullable=True, unique=True, index=True)
    divera_number: Mapped[str | None] = mapped_column(String(50), nullable=True)  # e.g., "E-123"

    # Provider-neutral provenance: which system delivered the alarm ("divera",
    # "webhook", or a custom per-sender slug) and its id there. Matches the
    # 20-char budget of incidents.source so the slug can flow onto incidents.
    source: Mapped[str] = mapped_column(String(20), nullable=False, default="divera", server_default="divera")
    source_id: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Emergency details from Divera
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    address: Mapped[str | None] = mapped_column(Text, nullable=True)
    latitude: Mapped[float | None] = mapped_column(Numeric(10, 8), nullable=True)
    longitude: Mapped[float | None] = mapped_column(Numeric(11, 8), nullable=True)
    # Divera's time of the newest version seen: an older one that arrives late changes nothing
    # (services/new_address.py). NULL = no delivery carried one.
    ts_update: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # Note: priority is inferred from title/text when creating incidents, not stored

    # Store raw Divera payload for reference
    raw_payload_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)

    # The Rückmeldungen Divera reports on this alarm (who was alarmed, who read it, who
    # answered under which status), normalised by services/divera_responses.py from the
    # same `/alarms` answer the poller already fetches. Replaced whole on every change;
    # NULL = nothing seen yet. Never marks anybody present – that stays one explicit tap.
    responses_json: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    responses_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Timestamps
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    # Attachment tracking
    attached_to_event_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("events.id", ondelete="SET NULL"), nullable=True
    )
    attached_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_incident_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True
    )

    # Archival
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Simulated alarm injected by the Übungssteuerung: badge in the pool UI,
    # excluded from auto-attach, only attachable to training events.
    is_training: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    __table_args__ = (
        Index("idx_divera_emergencies_received_at", "received_at"),
        Index("idx_divera_emergencies_attached", "attached_to_event_id"),
        Index("idx_divera_emergencies_archived", "is_archived"),
        Index("idx_divera_emergencies_is_training", "is_training"),
        Index(
            "uq_divera_emergencies_source_source_id",
            "source",
            "source_id",
            unique=True,
            postgresql_where=sa_text("source_id IS NOT NULL"),
        ),
    )

    def __repr__(self) -> str:
        status = "attached" if self.attached_to_event_id else "unattached"
        return f"<DiveraEmergency {self.source}:{self.source_id} ({status})>"


# ============================================
# TELEMETRY (opt-in — see app/telemetry/)
# ============================================


class TelemetryOutbox(Base):
    """One already-sanitised payload waiting to go upstream.

    A queue rather than a direct POST, for three reasons that all come from where this app
    runs: the instance may be offline, the ingest may be down, and — the one that actually
    decides it — the operator has to be able to SEE what is queued before and after it goes.
    A fire-and-forget POST is unauditable by construction; a table is `SELECT`able by the
    deployer with psql, which is the strongest transparency claim available.

    ``payload_json`` is the finished event, post-scrub. Nothing is sanitised on the way OUT
    of this table, so what a deployer reads here is byte-for-byte what left the building.
    """

    __tablename__ = "telemetry_outbox"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    # 'error' (background, needs consent) | 'report' (manual, the send button is the consent)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    # NULL = still queued. Set once the ingest has 200'd; rows are swept after a few days.
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, server_default=sa_text("0"))
    # Why the last attempt failed, for the admin screen. Never the response body — an error
    # from someone else's server is not something we want to store verbatim.
    last_error: Mapped[str | None] = mapped_column(String(200), nullable=True)

    __table_args__ = (Index("ix_telemetry_outbox_pending", "sent_at", "created_at"),)


# The Einsatztagebuch's flush hook (services/journal.py) is part of the model layer: every
# session that writes these models must also write their journal rows, whichever entry point
# (API, scheduler, seed script, test) imported the models. Imported last — it needs the
# classes above.
from .services import journal as _journal  # noqa: E402,F401
