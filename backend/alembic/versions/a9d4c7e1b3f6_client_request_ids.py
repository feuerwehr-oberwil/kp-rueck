"""client request ids

`client_request_id` on incidents and incident_field_messages: a repeat after a lost answer finds
the row of the first try. Existing rows and clients without ids stay NULL.

Revision ID: a9d4c7e1b3f6
Revises: c7e2a9f4d1b8

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a9d4c7e1b3f6"
down_revision: str | Sequence[str] | None = "c7e2a9f4d1b8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ("incidents", "incident_field_messages")


def upgrade() -> None:
    """Add the nullable, unique column to both tables."""
    for table in TABLES:
        op.add_column(table, sa.Column("client_request_id", postgresql.UUID(as_uuid=True), nullable=True))
        op.create_unique_constraint(f"{table}_client_request_id_key", table, ["client_request_id"])


def downgrade() -> None:
    """Drop it from both."""
    for table in TABLES:
        op.drop_constraint(f"{table}_client_request_id_key", table, type_="unique")
        op.drop_column(table, "client_request_id")
