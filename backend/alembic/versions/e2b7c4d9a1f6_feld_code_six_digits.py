"""events.feld_code: room for six digits (04.12.2026)

New Feld-Codes have six digits (`models.FELD_CODE_DIGITS`). The codes already there keep their
four: a running Ereignis has them on posters and slips, so they stay valid until the KP makes a
new code. Phones already in hold their own token and never see the code again either way.

Downgrade: a six-digit code keeps its first four digits. A crew typing the six from the poster
into the older four-box door sends exactly those four, so the posters keep working.

Revision ID: e2b7c4d9a1f6
Revises: 4c2c7d2fdf54
Create Date: 2026-12-04 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e2b7c4d9a1f6"
down_revision: str | Sequence[str] | None = "4c2c7d2fdf54"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column("events", "feld_code", type_=sa.String(length=6), existing_nullable=False)


def downgrade() -> None:
    op.execute("UPDATE events SET feld_code = LEFT(feld_code, 4) WHERE length(feld_code) > 4")
    # The Ereignis-wide budgets of the six-digit codes ('event:<code>') belong to codes gone now.
    op.execute("DELETE FROM feld_code_attempts WHERE subject ~ '^event:[0-9]{5,}$'")
    op.alter_column("events", "feld_code", type_=sa.String(length=4), existing_nullable=False)
