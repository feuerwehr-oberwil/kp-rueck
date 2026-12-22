"""events.demo_session: the public demo's visitor that owns a Demo-Lage (02.12.2026)

Every demo visitor logs in as the same demo-editor or demo-viewer account, so the Ereignis
menu listed every other visitor's Demo-Lage (backlog 27.11.2026). The column holds the login
session that created the Ereignis (app/demo_scope.py). It stays NULL outside the demo.

Revision ID: a3d9e6c1f7b2
Revises: e5c2a8f1d3b7
Create Date: 2026-12-02 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a3d9e6c1f7b2"
down_revision: str | Sequence[str] | None = "e5c2a8f1d3b7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("events", sa.Column("demo_session", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("events", "demo_session")
