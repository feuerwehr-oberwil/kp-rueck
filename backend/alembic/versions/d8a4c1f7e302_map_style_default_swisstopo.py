"""map_style default swisstopo

Settings are create-if-missing, so the new default in the settings registry does not reach an
installed station on its own. Only a row nobody saved (`updated_by` is null) moves: a style
somebody picked in Einstellungen stays.

Revision ID: d8a4c1f7e302
Revises: c6f2a9d4e7b1
Create Date: 2027-01-01 00:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d8a4c1f7e302"
down_revision: str | Sequence[str] | None = "c6f2a9d4e7b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE settings SET value = 'swisstopo' WHERE key = 'map_style' AND value = 'osm' AND updated_by IS NULL"
    )


def downgrade() -> None:
    op.execute("UPDATE settings SET value = 'osm' WHERE key = 'map_style' AND value = 'swisstopo'")
