"""Einsatzabschnitt: an optional short label per Einsatz (sweep 04.12.2026, block 34)

The Einsatzleiter splits a large Ereignis into areas («Nord», «Dorf»); the board shows the label
on the card and filters by it. Free text, no list of its own: the Abschnitte of an Ereignis are
the labels its Einsätze carry. Nullable, no default – every existing Einsatz has none.

Revision ID: a3d5e7f9b2c4
Revises: 4c2c7d2fdf54
Create Date: 2026-12-04 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a3d5e7f9b2c4"
down_revision: str | Sequence[str] | None = "4c2c7d2fdf54"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("abschnitt", sa.String(length=40), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "abschnitt")
