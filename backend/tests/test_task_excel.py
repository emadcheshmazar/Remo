from datetime import date, datetime
from io import BytesIO

import pytest
from openpyxl import Workbook, load_workbook

from app.modules.tasks.excel import ExcelFormatError, build_template, parse_workbook

BASE = ["summary", "description", "assignee", "epic", "estimate", "due_date"]


def _xlsx(headers, rows) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_headers_aliases_and_case():
    headers = ["Task Summary", "DESCRIPTION", "Assignee", "Epic Link", "Estimate", "Due Date", "Task-Type"]
    data = _xlsx(headers, [["s", "d", "ali", "PROJ-1", "1h", "2026-12-20", "Urgent"]])
    rows = parse_workbook(data)
    assert len(rows) == 1
    assert rows[0].row == 2
    assert rows[0].task_type == "urgent"
    assert rows[0].summary == "s"
    assert rows[0].epic_key == "PROJ-1"


def test_values_parse():
    headers = BASE + ["priority"]
    data = _xlsx(
        headers,
        [
            ["رفع باگ ورود", "d", "ali, sara،reza", " proj-5 ", "2h 30m", datetime(2026, 12, 20), "High"],
            ["b", "d", "ali", "PROJ-1", "1d", "2026-12-20", "low"],
            ["c", "d", "ali", "PROJ-1", 90, "2026-12-20", None],
            ["d", "d", "ali", "PROJ-1", 90.0, "2026-12-20", None],
        ],
    )
    rows = parse_workbook(data)
    assert rows[0].summary == "رفع باگ ورود"
    assert rows[0].estimate_minutes == 150
    assert rows[0].due_date == date(2026, 12, 20)
    assert rows[0].epic_key == "PROJ-5"
    assert rows[0].assignees == ["ali", "sara", "reza"]
    assert rows[0].priority == "high"
    assert rows[1].estimate_minutes == 480
    assert rows[1].due_date == date(2026, 12, 20)
    assert rows[1].priority == "low"
    assert rows[2].estimate_minutes == 90
    assert rows[3].estimate_minutes == 90
    assert all(not r.problems for r in rows)


def test_bad_values_become_problems():
    headers = BASE + ["priority"]
    data = _xlsx(
        headers,
        [
            ["a", "d", "ali", "PROJ-1", "soon", "2026-12-20", None],
            ["b", "d", "ali", "abc", "1h", "2026-12-20", None],
            ["c", "d", "ali", "PROJ-1", "1h", "next week", None],
            ["d", "d", "ali", "PROJ-1", "1h", "2026-12-20", "urgentish"],
        ],
    )
    rows = parse_workbook(data)
    assert rows[0].estimate_minutes is None and "estimate" in rows[0].problems
    assert rows[1].epic_key is None and "epic" in rows[1].problems
    assert rows[2].due_date is None and "due_date" in rows[2].problems
    assert rows[3].priority is None and "priority" in rows[3].problems


def test_blank_rows_ignored():
    good = [["s", "d", "ali", "PROJ-1", "1h", "2026-12-20"]] * 2
    blanks = [[None] * 6, ["", "  ", None, "", "", ""], [None] * 6, [None] * 6, [None] * 6]
    assert len(parse_workbook(_xlsx(BASE, good + blanks))) == 2
    many = [["s", "d", "ali", "PROJ-1", "1h", "2026-12-20"]] * 500 + [[None] * 6] * 10
    assert len(parse_workbook(_xlsx(BASE, many))) == 500


def test_errors():
    headers = [h for h in BASE if h != "epic"]
    with pytest.raises(ExcelFormatError) as exc:
        parse_workbook(_xlsx(headers, [["s", "d", "ali", "1h", "2026-12-20"]]))
    assert "epic" in str(exc.value)
    with pytest.raises(ExcelFormatError):
        parse_workbook(b"a,b\n1,2")
    too_many = [["s", "d", "ali", "PROJ-1", "1h", "2026-12-20"]] * 501
    with pytest.raises(ExcelFormatError):
        parse_workbook(_xlsx(BASE, too_many))


def test_template_roundtrip():
    data = build_template()
    rows = parse_workbook(data)
    assert len(rows) == 1
    assert rows[0].problems == {}
    wb = load_workbook(BytesIO(data))
    assert wb.sheetnames == ["Tasks", "Guide"]


def test_noisy_estimates_rejected_and_valid_kept():
    cells = ["1.5h", "foo 2h bar", "3x2h", "1h 30m", "90"]
    data = _xlsx(BASE, [["s", "d", "ali", "PROJ-1", c, "2026-12-20"] for c in cells])
    rows = parse_workbook(data)
    for r in rows[:3]:
        assert r.estimate_minutes is None and "estimate" in r.problems
    assert rows[3].estimate_minutes == 90 and not rows[3].problems
    assert rows[4].estimate_minutes == 90 and not rows[4].problems


def test_estimate_helper_rejects_non_finite():
    from app.modules.tasks.excel import _estimate

    for bad in (float("inf"), float("-inf"), float("nan")):
        with pytest.raises(ValueError):
            _estimate(bad)
