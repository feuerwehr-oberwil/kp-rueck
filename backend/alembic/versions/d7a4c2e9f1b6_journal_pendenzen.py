"""journal_entries: Pendenzen – a due time and an «Erledigt» row (sweep 04.12.2026, block 27)

A manual Verlauf line may carry `due_at`; it stays open until a new manual row with
`resolves_id` pointing at it is written. Unique on `resolves_id`: a Pendenz is done once, also
when two boards tick it at the same moment. The bell's new type `journal_due` says a Pendenz
is due. Nullable columns and a wider CHECK: every old row stays valid.

Revision ID: d7a4c2e9f1b6
Revises: 4c2c7d2fdf54
Create Date: 2026-12-04 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "d7a4c2e9f1b6"
down_revision: str | Sequence[str] | None = "4c2c7d2fdf54"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_NOTIFICATION_TYPES = (
    "'time_overdue', 'no_personnel', 'no_materials', 'personnel_fatigue', "
    "'missing_location', 'event_size_limit', 'reko_submitted', 'reko_arrived', "
    "'training_emergency', 'vehicle_arrived', "
    "'rapport_submitted', 'field_arrived', 'field_complete', 'field_message', "
    "'field_pickup', 'field_report', 'feld_code_rotated', 'personnel_leaving', "
    "'gps_arrival', 'gps_release', 'feld_code_budget_spent'"
)
NEW_NOTIFICATION_TYPES = OLD_NOTIFICATION_TYPES + ", 'journal_due'"

PENDENZ_CHECK = (
    "(due_at IS NULL AND resolves_id IS NULL)"
    " OR (kind = 'manual' AND corrects_id IS NULL AND (due_at IS NULL OR resolves_id IS NULL))"
)


def upgrade() -> None:
    op.add_column("journal_entries", sa.Column("due_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("journal_entries", sa.Column("resolves_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.create_foreign_key(
        "journal_entries_resolves_id_fkey",
        "journal_entries",
        "journal_entries",
        ["resolves_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_unique_constraint("journal_entries_resolves_id_key", "journal_entries", ["resolves_id"])
    op.create_check_constraint("journal_pendenz_manual", "journal_entries", PENDENZ_CHECK)
    op.drop_constraint("valid_notification_type", "notifications", type_="check")
    op.create_check_constraint("valid_notification_type", "notifications", f"type IN ({NEW_NOTIFICATION_TYPES})")


def downgrade() -> None:
    # Rows carrying the new type have to go first, or the narrower constraint cannot be applied.
    op.execute("DELETE FROM notifications WHERE type = 'journal_due'")
    op.drop_constraint("valid_notification_type", "notifications", type_="check")
    op.create_check_constraint("valid_notification_type", "notifications", f"type IN ({OLD_NOTIFICATION_TYPES})")
    # The «Erledigt» rows stay as plain manual lines; the due times go with their column.
    op.drop_constraint("journal_pendenz_manual", "journal_entries", type_="check")
    op.drop_constraint("journal_entries_resolves_id_key", "journal_entries", type_="unique")
    op.drop_constraint("journal_entries_resolves_id_fkey", "journal_entries", type_="foreignkey")
    op.drop_column("journal_entries", "resolves_id")
    op.drop_column("journal_entries", "due_at")
