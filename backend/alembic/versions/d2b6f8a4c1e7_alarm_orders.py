"""the reference of an alarm by hand at KP Alarm, the same for every device

Revision ID: d2b6f8a4c1e7
Revises: c7e2a9f4d1b8

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "d2b6f8a4c1e7"
down_revision: str | Sequence[str] | None = "c7e2a9f4d1b8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "alarm_orders",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "incident_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("incidents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("open_tries", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("rang_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_alarm_orders_incident_id", "alarm_orders", ["incident_id"])


def downgrade() -> None:
    op.drop_index("ix_alarm_orders_incident_id", table_name="alarm_orders")
    op.drop_table("alarm_orders")
