"""the corrected address of an alarm, offered on its card

`incidents.address_offer`: what the sender's repeat named, with its place, its version and the
answer. `divera_emergencies.ts_update`: Divera's time of the newest version the pool has seen.
Existing rows stay NULL (nothing offered, version unknown).

Revision ID: b5e1f8a3c6d2
Revises: a9d4c7e1b3f6

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b5e1f8a3c6d2"
down_revision: str | Sequence[str] | None = "a9d4c7e1b3f6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two nullable columns."""
    op.add_column("incidents", sa.Column("address_offer", postgresql.JSONB(), nullable=True))
    op.add_column("divera_emergencies", sa.Column("ts_update", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    """Drop them."""
    op.drop_column("divera_emergencies", "ts_update")
    op.drop_column("incidents", "address_offer")
