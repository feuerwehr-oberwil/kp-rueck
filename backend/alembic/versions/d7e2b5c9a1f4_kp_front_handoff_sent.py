"""Hand-over: what KP Front opened, and what it got without confirming it (13. and 22.12.2026)

`incidents.kp_front_handoff_sent` keeps the alarm payload KP Front opened its Einsatz from, so the
board can say «seither geändert». `incidents.kp_front_handoff_unconfirmed` keeps the last payload
KP Front answered without opening anything (`created: false`: a correction, or a hand-over of an
Einsatz it had already): «gesendet, nicht bestätigt». Both nullable: a card handed over before
this holds neither.

Revision ID: d7e2b5c9a1f4
Revises: b4d6f8a1c3e5
Create Date: 2026-12-13 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "d7e2b5c9a1f4"
down_revision: str | Sequence[str] | None = "b4d6f8a1c3e5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("kp_front_handoff_sent", postgresql.JSONB(), nullable=True))
    op.add_column("incidents", sa.Column("kp_front_handoff_unconfirmed", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "kp_front_handoff_unconfirmed")
    op.drop_column("incidents", "kp_front_handoff_sent")
