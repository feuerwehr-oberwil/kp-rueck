"""photos the live link read from KP Front

One row per photo (app/services/kp_front_link_fields.py). The file lies with the card's other photos.

Revision ID: e5a9c3d7b1f4
Revises: d8b3f6a1c9e2

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5a9c3d7b1f4"
down_revision: str | Sequence[str] | None = "d8b3f6a1c9e2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the table."""
    op.create_table(
        "kp_front_photos",
        sa.Column("photo_id", UUID(as_uuid=True), nullable=False),
        sa.Column("file_id", UUID(as_uuid=True), nullable=False),
        sa.Column("front_id", UUID(as_uuid=True), nullable=False),
        sa.Column("incident_id", UUID(as_uuid=True), nullable=False),
        sa.Column("taken_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["front_id"], ["kp_front_links.front_id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["incident_id"], ["incidents.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("photo_id"),
    )
    op.create_index("ix_kp_front_photos_front_id", "kp_front_photos", ["front_id"])


def downgrade() -> None:
    """Drop the table. The files stay."""
    op.drop_table("kp_front_photos")
