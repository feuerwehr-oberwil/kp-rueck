"""the corrected address of an alarm, offered on its card

`offered_address` / `offered_lat` / `offered_lng` on incidents: what the sender's repeat named and
nobody answered yet. Existing rows stay NULL (nothing offered).

Revision ID: b5e1f8a3c6d2
Revises: a9d4c7e1b3f6

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b5e1f8a3c6d2"
down_revision: str | Sequence[str] | None = "a9d4c7e1b3f6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the three nullable columns."""
    op.add_column("incidents", sa.Column("offered_address", sa.Text(), nullable=True))
    op.add_column("incidents", sa.Column("offered_lat", sa.Numeric(10, 8), nullable=True))
    op.add_column("incidents", sa.Column("offered_lng", sa.Numeric(11, 8), nullable=True))


def downgrade() -> None:
    """Drop them."""
    for column in ("offered_lng", "offered_lat", "offered_address"):
        op.drop_column("incidents", column)
