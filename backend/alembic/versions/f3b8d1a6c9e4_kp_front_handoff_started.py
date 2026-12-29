"""Hand-over: a send to KP Front whose answer has not come

`incidents.kp_front_handoff_started` keeps the payload of a send from before the POST until KP Front
answered it: a merge of the card then finds the Einsatz KP Front may have opened. Nullable, and
read by no older version of the app.

Revision ID: f3b8d1a6c9e4
Revises: e1a6c3f8b5d2
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "f3b8d1a6c9e4"
down_revision: str | Sequence[str] | None = "e1a6c3f8b5d2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("kp_front_handoff_started", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "kp_front_handoff_started")
