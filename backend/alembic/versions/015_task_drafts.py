"""task drafts

Revision ID: 015_task_drafts
Revises: 014_people_approval_tree
Create Date: 2026-12-06
"""

from alembic import op
import sqlalchemy as sa

revision = "015_task_drafts"
down_revision = "014_people_approval_tree"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "tasks",
        sa.Column("is_draft", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.create_index("ix_tasks_is_draft", "tasks", ["is_draft"])


def downgrade() -> None:
    op.drop_index("ix_tasks_is_draft", table_name="tasks")
    op.drop_column("tasks", "is_draft")
