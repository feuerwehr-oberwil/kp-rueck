"""the live link to KP Front

One row per Einsatz of KP Front that knows this board (app/services/kp_front_link.py). Written only
while KP_FRONT_LINK is set.

Revision ID: d8b3f6a1c9e2
Revises: c6f2a9d4e7b1

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d8b3f6a1c9e2"
down_revision: str | Sequence[str] | None = "c6f2a9d4e7b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the table."""
    op.create_table(
        "kp_front_links",
        sa.Column("front_id", UUID(as_uuid=True), nullable=False),
        sa.Column("incident_id", UUID(as_uuid=True), nullable=True),
        sa.Column("candidate_id", UUID(as_uuid=True), nullable=True),
        sa.Column("chosen_card", UUID(as_uuid=True), nullable=True),
        sa.Column("released", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("turn", sa.Integer(), server_default="0", nullable=False),
        sa.Column("place", JSONB(), nullable=True),
        sa.Column("answers", JSONB(), server_default="{}", nullable=False),
        sa.Column("in_state", JSONB(), nullable=True),
        sa.Column("in_version", sa.Integer(), server_default="0", nullable=False),
        sa.Column("in_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("told_silent", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("out_version", sa.Integer(), server_default="0", nullable=False),
        sa.Column("sent_digest", sa.String(length=64), nullable=True),
        sa.Column("sent_turn", sa.Integer(), server_default="0", nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["incident_id"], ["incidents.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["candidate_id"], ["incidents.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("front_id"),
    )
    op.create_index("ix_kp_front_links_incident_id", "kp_front_links", ["incident_id"])
    op.create_index("ix_kp_front_links_candidate_id", "kp_front_links", ["candidate_id"])


def downgrade() -> None:
    """Drop it."""
    op.drop_table("kp_front_links")
