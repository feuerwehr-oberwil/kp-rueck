"""Hand-over: «per Funk abgeglichen» (owner pick 6A, 23.12.2026)

`incidents.kp_front_radio_at` keeps when the KP aligned the card with KP Front by radio, and
`incidents.kp_front_radio_fingerprint` which version of the card it read out: a later change of the
card makes the chip amber again. Both nullable: no card is aligned until somebody says so.

Revision ID: e1a6c3f8b5d2
Revises: d7e2b5c9a1f4
Create Date: 2026-12-23 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e1a6c3f8b5d2"
down_revision: str | Sequence[str] | None = "d7e2b5c9a1f4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("kp_front_radio_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("incidents", sa.Column("kp_front_radio_fingerprint", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "kp_front_radio_fingerprint")
    op.drop_column("incidents", "kp_front_radio_at")
