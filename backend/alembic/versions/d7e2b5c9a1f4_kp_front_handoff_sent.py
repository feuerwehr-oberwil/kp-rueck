"""Hand-over: the alarm KP Front holds, in full (mock picks 18 and 23, 13.12.2026)

`incidents.kp_front_handoff_sent` keeps the alarm payload KP Front opened (or took as a
correction), so the board can say «seither geändert» on the card and the correction confirm can
show the old address next to the new one. Nullable, as the fingerprint: a card handed over
before this, or one whose earlier version KP Front kept, holds none.

Revision ID: d7e2b5c9a1f4
Revises: c4f1a8e2d6b9
Create Date: 2026-12-13 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "d7e2b5c9a1f4"
down_revision: str | Sequence[str] | None = "c4f1a8e2d6b9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("kp_front_handoff_sent", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "kp_front_handoff_sent")
