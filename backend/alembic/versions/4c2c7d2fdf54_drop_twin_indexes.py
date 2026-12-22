"""Drop ten indexes that had an exact twin (sweep 04.12.2026)

Nine columns carried `index=True` and a named single-column Index as well, so each had two
identical btree indexes and every write kept both up to date. The `ix_*` twin goes, the named
`idx_*` one stays (models: `index=True` removed on those columns).

divera_emergencies.divera_id is the other way round. Its `ix_*` index is the UNIQUE one
(e0f2105b967e): it keeps one alarm from being stored twice, and app/standby_sync.py names it in
`SAME_THING`. It stays under its name; the plain `idx_divera_emergencies_divera_id` beside it
(fccf2c43febf) goes.

audit_log."timestamp" keeps both of its indexes: one ascending, one descending – not the same
definition, so not this revision's business.

Nothing in the code names a dropped index. `IF EXISTS`, so a database that lost one by hand
still upgrades.

Revision ID: 4c2c7d2fdf54
Revises: b8e4f2a6c1d9
Create Date: 2026-12-04 00:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "4c2c7d2fdf54"
down_revision: str | Sequence[str] | None = "b8e4f2a6c1d9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: (the index that goes, its table, its column) – the comment names the twin that stays.
TWINS = (
    ("ix_event_attendance_event_id", "event_attendance", "event_id"),  # idx_event_attendance_event
    ("ix_event_attendance_personnel_id", "event_attendance", "personnel_id"),  # idx_event_attendance_personnel
    ("ix_event_special_functions_event_id", "event_special_functions", "event_id"),  # idx_event_special_functions_event
    ("ix_event_special_functions_personnel_id", "event_special_functions", "personnel_id"),  # …_personnel
    ("ix_notifications_event_id", "notifications", "event_id"),  # idx_notifications_event
    ("ix_notifications_incident_id", "notifications", "incident_id"),  # idx_notifications_incident
    ("ix_divera_emergencies_received_at", "divera_emergencies", "received_at"),  # idx_divera_emergencies_received_at
    ("ix_divera_emergencies_attached_to_event_id", "divera_emergencies", "attached_to_event_id"),  # …_attached
    ("ix_divera_emergencies_is_archived", "divera_emergencies", "is_archived"),  # idx_divera_emergencies_archived
    ("idx_divera_emergencies_divera_id", "divera_emergencies", "divera_id"),  # ix_divera_emergencies_divera_id (unique)
)


def upgrade() -> None:
    for name, table, _column in TWINS:
        op.drop_index(name, table_name=table, if_exists=True)


def downgrade() -> None:
    for name, table, column in TWINS:
        op.create_index(name, table, [column], unique=False, if_not_exists=True)
