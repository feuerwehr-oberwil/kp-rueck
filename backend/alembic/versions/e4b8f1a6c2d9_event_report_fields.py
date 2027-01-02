"""Five typed values on an Ereignis, for its Einsatztagebuch

Einsatzleiter, Rückmeldung ELZ, Partnerorganisationen, the Kurzbericht of the whole Ereignis
and the Einsatzende. The Einsatztagebuch prints a typed value; where there is none it prints
a line for the pen (the Einsatzende: the time the Ereignis was archived, if it was). New
columns without a default: every Ereignis that exists keeps them empty.

Revision ID: e4b8f1a6c2d9
Revises: d3a7c5e9b1f4

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e4b8f1a6c2d9"
down_revision: str | Sequence[str] | None = "d3a7c5e9b1f4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("events", sa.Column("einsatzleiter", sa.String(length=100), nullable=True))
    op.add_column("events", sa.Column("rueckmeldung_elz", sa.String(length=255), nullable=True))
    op.add_column("events", sa.Column("partner", sa.String(length=255), nullable=True))
    op.add_column("events", sa.Column("kurzbericht", sa.Text(), nullable=True))
    op.add_column("events", sa.Column("einsatzende", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("events", "einsatzende")
    op.drop_column("events", "kurzbericht")
    op.drop_column("events", "partner")
    op.drop_column("events", "rueckmeldung_elz")
    op.drop_column("events", "einsatzleiter")
