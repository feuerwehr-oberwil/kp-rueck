"""notifications: feld_code_budget_spent – the Ereignis-wide budget of wrong Feld-Codes (03.12.2026)

Wrong Feld-Codes counted only per phone and per address, so fresh addresses bought fresh tries.
They now also add up per Ereignis (crud/feld/access.py, in feld_code_attempts – no new table);
when the budget is spent the bell tells the KP. Widening the CHECK accepts every old row.

Revision ID: b8e4f2a6c1d9
Revises: a3d9e6c1f7b2
Create Date: 2026-12-03 00:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b8e4f2a6c1d9"
down_revision: str | Sequence[str] | None = "a3d9e6c1f7b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_NOTIFICATION_TYPES = (
    "'time_overdue', 'no_personnel', 'no_materials', 'personnel_fatigue', "
    "'missing_location', 'event_size_limit', 'reko_submitted', 'reko_arrived', "
    "'training_emergency', 'vehicle_arrived', "
    "'rapport_submitted', 'field_arrived', 'field_complete', 'field_message', "
    "'field_pickup', 'field_report', 'feld_code_rotated', 'personnel_leaving', "
    "'gps_arrival', 'gps_release'"
)
NEW_NOTIFICATION_TYPES = OLD_NOTIFICATION_TYPES + ", 'feld_code_budget_spent'"


def upgrade() -> None:
    op.drop_constraint("valid_notification_type", "notifications", type_="check")
    op.create_check_constraint("valid_notification_type", "notifications", f"type IN ({NEW_NOTIFICATION_TYPES})")


def downgrade() -> None:
    # Rows carrying the new type have to go first, or the narrower constraint cannot be applied.
    op.execute("DELETE FROM notifications WHERE type = 'feld_code_budget_spent'")
    # The budget rows themselves (subject 'event:<code>') are harmless to an older backend, which
    # never reads that subject – but they are this revision's, so they go too.
    op.execute("DELETE FROM feld_code_attempts WHERE subject LIKE 'event:%'")
    op.drop_constraint("valid_notification_type", "notifications", type_="check")
    op.create_check_constraint("valid_notification_type", "notifications", f"type IN ({OLD_NOTIFICATION_TYPES})")
