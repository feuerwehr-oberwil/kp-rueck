"""Hand-over: the version KP Front got (Astra hunt 2026-12-12, kp-rueck-X4)

`incidents.kp_front_handoff_fingerprint` keeps the preview fingerprint of the alarm KP Front
opened, so the confirm can say «Seit Übergabe geändert» after the address moved. Nullable: a
card handed over before this has no stored version («unknown»), and so does one whose earlier
version KP Front kept.

Revision ID: c4f1a8e2d6b9
Revises: b7e2c4a9d1f3
Create Date: 2026-12-12 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c4f1a8e2d6b9"
down_revision: str | Sequence[str] | None = "b7e2c4a9d1f3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("kp_front_handoff_fingerprint", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "kp_front_handoff_fingerprint")
