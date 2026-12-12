"""Anwesenheit: earlier stints of a member who left and came back (Astra hunt 2026-12-12, kp-rueck-7)

One row per member and Ereignis, so a second check-in overwrote the first arrival and the hours
lost the first stint. `earlier_stints` keeps each finished [arrival, departure] pair (ISO strings,
oldest first) before the next one starts. Not null, default empty – every existing row had one
stint.

Revision ID: b7e2c4a9d1f3
Revises: a3d5e7f9b2c4
Create Date: 2026-12-12 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

# revision identifiers, used by Alembic.
revision: str = "b7e2c4a9d1f3"
down_revision: str | Sequence[str] | None = "a3d5e7f9b2c4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "event_attendance",
        sa.Column("earlier_stints", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
    )


def downgrade() -> None:
    op.drop_column("event_attendance", "earlier_stints")
