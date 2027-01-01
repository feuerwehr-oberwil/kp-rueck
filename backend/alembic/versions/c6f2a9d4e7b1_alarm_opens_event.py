"""an alarm opens its Ereignis, and the start panel's «Später»

`events.opened_by_alarm` and `events.start_panel_closed`. The Ereignisse that exist are past their
start, so their panel is closed.

Revision ID: c6f2a9d4e7b1
Revises: c4d8e2f6a1b7

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c6f2a9d4e7b1"
down_revision: str | Sequence[str] | None = "c4d8e2f6a1b7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two flags."""
    op.add_column("events", sa.Column("opened_by_alarm", sa.Boolean(), server_default="false", nullable=False))
    op.add_column("events", sa.Column("start_panel_closed", sa.Boolean(), server_default="false", nullable=False))
    op.execute("UPDATE events SET start_panel_closed = true")


def downgrade() -> None:
    """Drop them."""
    op.drop_column("events", "start_panel_closed")
    op.drop_column("events", "opened_by_alarm")
