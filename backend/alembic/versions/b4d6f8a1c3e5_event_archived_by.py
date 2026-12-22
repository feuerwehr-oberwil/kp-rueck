"""Ereignis: who archived it (astra mock pick 14, 13.12.2026)

Another desk still on an archived Ereignis shows a strip «Ereignis archiviert · Stand 04:12 –
Meier Hans hat archiviert». The name is kept as text at the moment of the archive. Nullable, no
default – an Ereignis archived before says no name.

Revision ID: b4d6f8a1c3e5
Revises: c4f1a8e2d6b9
Create Date: 2026-12-13 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b4d6f8a1c3e5"
down_revision: str | Sequence[str] | None = "c4f1a8e2d6b9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("events", sa.Column("archived_by", sa.String(length=100), nullable=True))


def downgrade() -> None:
    op.drop_column("events", "archived_by")
