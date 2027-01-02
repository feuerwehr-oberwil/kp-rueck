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
        sa.Column("withdrawn", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("turn", sa.Integer(), server_default="0", nullable=False),
        sa.Column("place", JSONB(), nullable=True),
        sa.Column("answers", JSONB(), server_default="{}", nullable=False),
        sa.Column("in_state", JSONB(), nullable=True),
        sa.Column("in_version", sa.Integer(), server_default="0", nullable=False),
        sa.Column("in_digest", sa.String(length=64), server_default="", nullable=False),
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
    """Drop it. First each card gets back the Einsatzleiter the link replaced, unless somebody picked
    another one since."""
    op.execute(
        """
        WITH link AS (
            SELECT (answers->>'on_card')::uuid AS card,
                   (answers->'leader'->>'personnel_id')::uuid AS named,
                   (answers->'leader'->>'before')::uuid AS before,
                   COALESCE((answers->'leader'->>'before_manual')::boolean, false) AS manual
            FROM kp_front_links
            WHERE answers->>'on_card' IS NOT NULL AND jsonb_typeof(answers->'leader') = 'object'
        ), back AS (
            UPDATE incidents
            SET leader_personnel_id = (SELECT id FROM personnel WHERE id = link.before), leader_manual = link.manual
            FROM link
            WHERE incidents.id = link.card AND incidents.leader_personnel_id = link.named
            RETURNING incidents.id AS card, incidents.leader_personnel_id AS leader
        )
        UPDATE incident_assignments AS crew
        SET is_leader = false
        FROM back
        WHERE crew.incident_id = back.card AND crew.is_leader
          AND crew.resource_type = 'personnel' AND crew.unassigned_at IS NULL
        """
    )
    op.execute(
        """
        UPDATE incident_assignments AS crew
        SET is_leader = true
        FROM incidents, kp_front_links
        WHERE incidents.id = (answers->>'on_card')::uuid AND jsonb_typeof(answers->'leader') = 'object'
          AND crew.incident_id = incidents.id AND crew.resource_id = incidents.leader_personnel_id
          AND crew.resource_type = 'personnel' AND crew.unassigned_at IS NULL
        """
    )
    op.drop_table("kp_front_links")
