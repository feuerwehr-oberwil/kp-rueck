"""«Notizen» become entries: the free text of an Einsatz moves into the Verlauf

A Notiz is a manual line of the Verlauf that is linked to its Einsatz
(`app/services/incident_notes.py`). The text that stands in `incidents.internal_notes` becomes
ONE such line per Einsatz – its text as it stands, at the time the Einsatz was made, without an
author, marked `data.origin = 'taken_over'` – and the column goes. A text of blanks only is no
Notiz.

The table is locked first: a backend of the version before may still write the column, and a
text it commits between the copy and the drop would go with the column. With the lock, that
write either is in the copy or fails on the column that is gone.

The line's id is derived from the Einsatz's id, and a line that is there already is left alone.
That is for a standby box (docs/STANDBY.md): the hosted board's new lines reach it through the
mirror, and the box runs this migration itself afterwards. While it mirrors, the box writes only
the lines of the Ereignisse it leads – the mirror drops what the hosted board sends for those –
so a line never arrives a second time with an id the box has given out already (that would stop
the mirror).

The way back puts each text into the column again, in its newest wording if somebody corrected
it, and removes those lines. Notizen written since stay what they are: lines of the Verlauf that
are linked to their Einsatz.

Revision ID: d3a7c5e9b1f4
Revises: c6f2a9d4e7b1

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d3a7c5e9b1f4"
down_revision: str | Sequence[str] | None = "c6f2a9d4e7b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# `app.standby.SUBSCRIPTION`: this database mirrors a hosted board.
_IS_MIRROR = "EXISTS (SELECT 1 FROM pg_subscription WHERE subname = 'kp_standby')"
_BLANK = r" E' \n\r\t'"


def upgrade() -> None:
    """One line per Einsatz with a text, then drop the column."""
    # A boot that cannot get the table gives up and says so; it does not queue every write behind it.
    op.execute("SET LOCAL lock_timeout = '30s'")
    op.execute("LOCK TABLE incidents IN ACCESS EXCLUSIVE MODE")
    op.execute(
        f"""
        INSERT INTO journal_entries
            (id, event_id, incident_id, kind, text, data, occurred_at, created_at, source_key)
        SELECT md5('kp-note-taken-over:' || i.id::text)::uuid,
               i.event_id,
               i.id,
               'manual',
               i.internal_notes,
               '{{"origin": "taken_over"}}'::jsonb,
               i.created_at,
               now(),
               'note-taken-over:' || i.id::text
        FROM incidents i
        WHERE btrim(coalesce(i.internal_notes, ''),{_BLANK}) <> ''
          AND (
              NOT {_IS_MIRROR}
              OR i.event_id IN (SELECT event_id FROM event_leads WHERE holder = 'standby')
          )
        ON CONFLICT (id) DO NOTHING
        """
    )
    op.drop_column("incidents", "internal_notes")


def downgrade() -> None:
    """The column again, filled from the lines the upgrade wrote; those lines go."""
    op.add_column("incidents", sa.Column("internal_notes", sa.Text(), nullable=True))
    op.execute(
        """
        UPDATE incidents i
        SET internal_notes = coalesce(
            (SELECT c.text FROM journal_entries c WHERE c.corrects_id = j.id ORDER BY c.seq DESC LIMIT 1),
            j.text
        )
        FROM journal_entries j
        WHERE j.source_key = 'note-taken-over:' || i.id::text
        """
    )
    # Their corrections go with them (`corrects_id` ON DELETE CASCADE).
    op.execute("DELETE FROM journal_entries WHERE source_key LIKE 'note-taken-over:%'")
