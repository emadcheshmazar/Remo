"""Pure .xlsx parsing / template building for task import (no DB, no FastAPI)."""

import math
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from io import BytesIO
from typing import Any

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font

from app.modules.jira.mapper import PRIORITY_TO_JIRA, jira_estimate_to_minutes, jira_priority_to_remo
from app.modules.tasks.schema import normalize_epic_key

REQUIRED = ("summary", "description", "assignee", "epic", "estimate", "due_date")
OPTIONAL = ("priority", "type", "labels", "parent", "repo", "reproduction_steps")

_ALIASES = {
    "summary": ("summary", "tasksummary", "title"),
    "description": ("description",),
    "assignee": ("assignee",),
    "epic": ("epic", "epickey", "epiclink"),
    "estimate": ("estimate",),
    "due_date": ("duedate", "due"),
    "priority": ("priority",),
    "type": ("type", "tasktype"),
    "labels": ("labels",),
    "parent": ("parent", "parentkey"),
    "repo": ("repo", "reponame"),
    "reproduction_steps": ("reproductionsteps", "repro"),
}
_HEADER_LOOKUP = {alias: canon for canon, aliases in _ALIASES.items() for alias in aliases}

_TASK_TYPES = ("sprint", "urgent")
_SPLIT_RE = re.compile(r"[,،]")
_NUMBER_RE = re.compile(r"\d+(\.\d+)?")
_ESTIMATE_TEXT_RE = re.compile(r"(\s*\d+\s*[wdhm])+\s*", re.IGNORECASE)


class ExcelFormatError(ValueError):
    """Message is user-facing."""


@dataclass
class ParsedRow:
    row: int
    summary: str | None = None
    description: str | None = None
    assignees: list[str] = field(default_factory=list)
    epic_key: str | None = None
    estimate_minutes: int | None = None
    due_date: date | None = None
    priority: str | None = None
    task_type: str | None = None
    labels: list[str] = field(default_factory=list)
    parent_key: str | None = None
    repo_name: str | None = None
    reproduction_steps: str | None = None
    problems: dict[str, str] = field(default_factory=dict)


def _header_key(value: Any) -> str:
    return re.sub(r"[\s_\-]", "", str(value).lower())


def _text(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).strip()
    return text or None


def _split(value: Any) -> list[str]:
    text = _text(value)
    if not text:
        return []
    return [p.strip() for p in _SPLIT_RE.split(text) if p.strip()]


def _estimate(value: Any) -> int | None:
    if isinstance(value, bool):
        raise ValueError
    if isinstance(value, (int, float)):
        if not math.isfinite(value):
            raise ValueError
        minutes = int(round(value))
    else:
        text = _text(value) or ""
        if _NUMBER_RE.fullmatch(text):
            minutes = int(round(float(text)))
        else:
            if not _ESTIMATE_TEXT_RE.fullmatch(text):
                raise ValueError
            minutes = jira_estimate_to_minutes(text)
            if minutes is None:
                raise ValueError
    if minutes <= 0:
        raise ValueError
    return minutes


def _due(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat((_text(value) or "").strip())


def _parse_row(rownum: int, cells: dict[str, Any]) -> ParsedRow:
    row = ParsedRow(row=rownum)
    row.summary = _text(cells.get("summary"))
    row.description = _text(cells.get("description"))
    row.assignees = _split(cells.get("assignee"))
    row.labels = _split(cells.get("labels"))
    row.parent_key = _text(cells.get("parent"))
    row.repo_name = _text(cells.get("repo"))
    row.reproduction_steps = _text(cells.get("reproduction_steps"))

    epic_raw = _text(cells.get("epic"))
    if epic_raw:
        try:
            row.epic_key = normalize_epic_key(epic_raw)
        except ValueError:
            row.problems["epic"] = f"Invalid epic key: {epic_raw}"

    if _text(cells.get("estimate")):
        try:
            row.estimate_minutes = _estimate(cells.get("estimate"))
        except ValueError:
            row.problems["estimate"] = f"Invalid estimate: {_text(cells.get('estimate'))}"

    if _text(cells.get("due_date")):
        try:
            row.due_date = _due(cells.get("due_date"))
        except ValueError:
            row.problems["due_date"] = f"Invalid due date: {_text(cells.get('due_date'))}"

    prio_raw = _text(cells.get("priority"))
    if prio_raw:
        if prio_raw.lower() in PRIORITY_TO_JIRA:
            row.priority = jira_priority_to_remo(prio_raw)
        else:
            row.problems["priority"] = f"Invalid priority: {prio_raw}"

    type_raw = _text(cells.get("type"))
    if type_raw:
        if type_raw.lower() in _TASK_TYPES:
            row.task_type = type_raw.lower()
        else:
            row.problems["type"] = f"Invalid type: {type_raw}"
    return row


def parse_workbook(data: bytes, max_rows: int = 500) -> list[ParsedRow]:
    try:
        wb = load_workbook(BytesIO(data), read_only=True, data_only=True)
        ws = wb.worksheets[0]
        raw_rows = [tuple(r) for r in ws.iter_rows(values_only=True)]
        wb.close()
    except Exception as exc:  # openpyxl / zipfile raise a variety of errors
        raise ExcelFormatError("The file is not a readable .xlsx workbook") from exc
    if not raw_rows:
        raise ExcelFormatError("The sheet is empty")

    columns: dict[int, str] = {}
    for idx, header in enumerate(raw_rows[0]):
        if header is None:
            continue
        canon = _HEADER_LOOKUP.get(_header_key(header))
        if canon and canon not in columns.values():
            columns[idx] = canon
    missing = [c for c in REQUIRED if c not in columns.values()]
    if missing:
        raise ExcelFormatError("Missing required columns: " + ", ".join(missing))

    parsed: list[ParsedRow] = []
    for rownum, values in enumerate(raw_rows[1:], start=2):
        cells = {canon: values[idx] if idx < len(values) else None for idx, canon in columns.items()}
        if all(_text(v) is None for v in cells.values()):
            continue
        if len(parsed) >= max_rows:
            raise ExcelFormatError(f"Too many rows (maximum {max_rows})")
        parsed.append(_parse_row(rownum, cells))
    return parsed


def build_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Tasks"
    headers = list(REQUIRED + OPTIONAL)
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    ws.append(
        [
            "Fix login bug",
            "Describe the task",
            "username",
            "PROJ-1",
            "2h 30m",
            date(2026, 12, 31),
            "medium",
            "sprint",
            "",
            "",
            "",
            "",
        ]
    )
    for i, name in enumerate(headers, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = max(16, len(name) + 4)

    guide = wb.create_sheet("Guide")
    guide.append(["Column", "Required", "Allowed values / format"])
    for cell in guide[1]:
        cell.font = Font(bold=True)
    notes = {
        "summary": "Task title (max 255 characters). Rows without a summary are skipped.",
        "description": "Free text.",
        "assignee": "Username, Jira username or full name; several separated by comma.",
        "epic": "Jira epic key, e.g. PROJ-1.",
        "estimate": "2h 30m, 1d (8h), 90m, or a number of minutes.",
        "due_date": "Excel date or YYYY-MM-DD.",
        "priority": "highest, high, medium, low, lowest (default medium).",
        "type": "sprint or urgent (default sprint).",
        "labels": "Existing label titles, comma separated.",
        "parent": "Key of an existing published task, e.g. REMO-12.",
        "repo": "Repository name.",
        "reproduction_steps": "Free text.",
    }
    for name in headers:
        guide.append([name, "yes" if name in REQUIRED else "no", notes[name]])
    guide.column_dimensions["A"].width = 22
    guide.column_dimensions["C"].width = 70

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
