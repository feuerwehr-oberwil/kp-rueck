"""incidents.kp_front_handoff_at – «An KP Front übergeben» (sweep 04.12.2026, block 33)

When KP Front confirmed it has the Einsatz. NULL = never handed over. Additive and nullable:
no backfill, and the downgrade only forgets the marks (the Verlauf lines stay).

Revision ID: a3f7c1e9b2d4
Revises: e2b7c4d9a1f6
Create Date: 2026-12-05 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a3f7c1e9b2d4"
down_revision: str | Sequence[str] | None = "e2b7c4d9a1f6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("kp_front_handoff_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "kp_front_handoff_at")
