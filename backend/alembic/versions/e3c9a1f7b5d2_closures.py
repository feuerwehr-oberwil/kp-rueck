"""closures: Sperrungen on the Lagekarte (sweep 04.12.2026, block 31 C)

Revision ID: e3c9a1f7b5d2
Revises: 4c2c7d2fdf54
Create Date: 2026-12-04 00:00:00.000000

One point with a short text per «Sperrung / Gefahr», per Ereignis. A new table only; nothing
existing changes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "e3c9a1f7b5d2"
down_revision: str | Sequence[str] | None = "4c2c7d2fdf54"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "closures",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "event_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("events.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
        sa.Column("text", sa.String(120), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column(
            "created_by", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True
        ),
        sa.CheckConstraint("latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180", name="closure_on_earth"),
    )
    op.create_index("idx_closures_event", "closures", ["event_id"])


def downgrade() -> None:
    op.drop_index("idx_closures_event", table_name="closures")
    op.drop_table("closures")
