"""task epic key and import marker

Revision ID: 016_task_epic_import
Revises: 015_task_drafts
Create Date: 2026-12-06
"""

from alembic import op
import sqlalchemy as sa

revision = "016_task_epic_import"
down_revision = "015_task_drafts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tasks", sa.Column("epic_key", sa.String(64), nullable=True))
    op.add_column("tasks", sa.Column("import_source", sa.String(16), nullable=True))
    op.add_column("jira_connections", sa.Column("epic_link_field_id", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("jira_connections", "epic_link_field_id")
    op.drop_column("tasks", "import_source")
    op.drop_column("tasks", "epic_key")
