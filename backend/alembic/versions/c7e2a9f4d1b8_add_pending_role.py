"""add pending role

role='pending' on users: an account from a first Microsoft sign-in, without any right until an
administrator gives it one. Existing accounts keep their role.

Revision ID: c7e2a9f4d1b8
Revises: f3b8d1a6c9e4
Create Date: 2026-12-29 20:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c7e2a9f4d1b8"
down_revision: str | Sequence[str] | None = "f3b8d1a6c9e4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Allow 'pending' in the user role check constraint."""
    op.drop_constraint("valid_user_role", "users", type_="check")
    op.create_check_constraint("valid_user_role", "users", "role IN ('admin', 'editor', 'viewer', 'pending')")


def downgrade() -> None:
    """Drop 'pending'. The accounts nobody allowed are deactivated, so they gain no right."""
    op.execute(
        "UPDATE users SET role = 'viewer', is_active = false, session_version = session_version + 1 "
        "WHERE role = 'pending'"
    )
    op.drop_constraint("valid_user_role", "users", type_="check")
    op.create_check_constraint("valid_user_role", "users", "role IN ('admin', 'editor', 'viewer')")
