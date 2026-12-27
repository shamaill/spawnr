"""Finds the differences between the databases of the two copies.

It only lists differences and never says which side is right. The rules and the
form of the result are in section 9 of the spec.
"""

from collections.abc import Collection, Iterator
from decimal import Decimal, InvalidOperation
from itertools import islice
from typing import Any

from spawnr_worker.snapshot import Row, Table

MAX_DIFFERENCES = 500

type Snapshot = dict[str, Table]
type Result = dict[str, list[dict[str, Any]]]

_NUMBER_TYPES = ("smallint", "integer", "bigint", "numeric")


def compare(before: Snapshot, after: Snapshot, ignored: Collection[str]) -> Result:
    result: Result = {"structure": [], "tables": [], "skipped": []}
    for name in sorted(before.keys() | after.keys()):
        old, new = before.get(name), after.get(name)
        if old is None or new is None:
            change = "added" if old is None else "removed"
            result["structure"].append({"table": name, "column": None, "change": change})
            continue
        result["structure"] += _compare_columns(name, old, new)
        if reason := _reason_to_skip(old, new):
            result["skipped"].append({"table": name, "reason": reason})
            continue
        rows = _compare_rows(old, new, ignored)
        if found := list(islice(rows, MAX_DIFFERENCES)):
            # One more row shows that the list is not complete.
            is_truncated = next(rows, None) is not None
            result["tables"].append({"name": name, "truncated": is_truncated, "rows": found})
    return result


def _compare_columns(name: str, old: Table, new: Table) -> Iterator[dict[str, Any]]:
    # A dict and not a set, because it keeps the order of the columns.
    for column in old.columns | new.columns:
        before, after = old.columns.get(column), new.columns.get(column)
        if before is None or after is None:
            change = "added" if before is None else "removed"
            yield {"table": name, "column": column, "change": change}
        elif before != after:
            yield {
                "table": name,
                "column": column,
                "change": "changed",
                "before": before,
                "after": after,
            }


def _reason_to_skip(old: Table, new: Table) -> str | None:
    if not old.key or not new.key:
        return "no primary key"
    if old.key != new.key:
        return "the primary key is not the same in both copies"
    return None


def _compare_rows(old: Table, new: Table, ignored: Collection[str]) -> Iterator[dict[str, Any]]:
    before = {_key(row, old): row for row in old.rows}
    after = {_key(row, new): row for row in new.rows}
    # First the rows of Before in their order, then those that only After has.
    for key in before | after:
        change = _compare_row(before.get(key), after.get(key), old, new, ignored)
        if change:
            yield {"key": dict(zip(old.key, key, strict=True)), **change}


def _key(row: Row, table: Table) -> tuple[str | None, ...]:
    return tuple(row[column] for column in table.key)


def _compare_row(
    before: Row | None, after: Row | None, old: Table, new: Table, ignored: Collection[str]
) -> dict[str, Any] | None:
    if before is None or after is None:
        side, row = ("after", after) if before is None else ("before", before)
        values = {name: {side: value} for name, value in (row or {}).items() if name not in ignored}
        return {"change": f"only_{side}", "columns": values}
    columns = {
        name: {"before": before[name], "after": after[name]}
        for name in old.columns
        if name in new.columns
        and name not in ignored
        and not _is_same(before[name], after[name], old.columns[name], new.columns[name])
    }
    return {"change": "changed", "columns": columns} if columns else None


def _is_same(before: str | None, after: str | None, old_type: str, new_type: str) -> bool:
    if before == after:
        return True
    if before is None or after is None:
        return False
    # 1000 and 1000.00 are the same number, for example after a PR changed the type.
    # Decimal is exact, unlike a normal floating point number.
    if old_type.startswith(_NUMBER_TYPES) and new_type.startswith(_NUMBER_TYPES):
        try:
            return Decimal(before) == Decimal(after)
        except InvalidOperation:
            return False
    return False
