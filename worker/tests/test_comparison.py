"""The comparison with known answers, on two real PostgreSQL databases.

The rows are read with the same psql command as in a copy. The first ten tests are
the ten cases that the spec asks for in milestone 5.
"""

import subprocess
from collections.abc import Callable, Iterator, Sequence
from typing import Any

import psycopg
import pytest
from database import ROOT, empty_database

from spawnr_worker.comparison import MAX_DIFFERENCES, Result, compare
from spawnr_worker.copies import read_command
from spawnr_worker.snapshot import read_snapshot

type Compare = Callable[[str, str], Result]

ORDERS = "CREATE TABLE orders (id integer PRIMARY KEY, total integer, note text);"
NOTHING: Result = {"structure": [], "tables": [], "skipped": []}
IGNORED = ["created_at", "updated_at"]


@pytest.fixture(scope="module")
def databases() -> Iterator[list[psycopg.Connection[Any]]]:
    with empty_database() as before, empty_database() as after:
        yield [before, after]


@pytest.fixture
def run(databases: list[psycopg.Connection[Any]]) -> Compare:
    """Fills both databases with SQL and compares them."""

    def compare_after(before_sql: str, after_sql: str) -> Result:
        for database, text in zip(databases, (before_sql, after_sql), strict=True):
            database.execute("DROP SCHEMA IF EXISTS public, shop CASCADE")
            database.execute("CREATE SCHEMA public")
            database.execute(text.encode())
        before, after = (read_snapshot(_psql(database)) for database in databases)
        return compare(before, after, IGNORED)

    return compare_after


def _psql(database: psycopg.Connection[Any]) -> Callable[[Sequence[str]], str]:
    def run_sql(commands: Sequence[str]) -> str:
        # The last -U and -d count, so these replace the names used inside a copy.
        target = ["-U", database.info.user, "-d", database.info.dbname]
        command = ["docker", "compose", "exec", "-T", "postgres", *read_command(commands), *target]
        result = subprocess.run(command, cwd=ROOT, check=True, capture_output=True)
        return result.stdout.decode()

    return run_sql


def _rows(result: Result, table: str = "orders") -> Any:
    assert [found["name"] for found in result["tables"]] == [table]
    return result["tables"][0]["rows"]


# The ten cases of the spec


def test_1_added_row(run: Compare) -> None:
    first, second = (
        "INSERT INTO orders VALUES (1, 5, 'a');",
        "INSERT INTO orders VALUES (2, 6, 'b')",
    )
    assert _rows(run(ORDERS + first, ORDERS + first + second)) == [
        {
            "key": {"id": "2"},
            "change": "only_after",
            "columns": {"id": {"after": "2"}, "total": {"after": "6"}, "note": {"after": "b"}},
        }
    ]


def test_2_removed_row(run: Compare) -> None:
    [row] = _rows(run(ORDERS + "INSERT INTO orders VALUES (1, 5, NULL)", ORDERS))
    assert (row["key"], row["change"]) == ({"id": "1"}, "only_before")
    assert row["columns"]["note"] == {"before": None}


def test_3_changed_value(run: Compare) -> None:
    row = "INSERT INTO orders VALUES (1, {}, 'same')"
    assert _rows(run(ORDERS + row.format(1000), ORDERS + row.format(900))) == [
        {
            "key": {"id": "1"},
            "change": "changed",
            "columns": {"total": {"before": "1000", "after": "900"}},
        }
    ]


def test_4_null_is_not_an_empty_text(run: Compare) -> None:
    result = run(
        ORDERS + "INSERT INTO orders VALUES (1, 5, NULL), (2, 5, ''), (3, 5, 'null')",
        ORDERS + "INSERT INTO orders VALUES (1, 5, ''), (2, 5, ''), (3, 5, NULL)",
    )
    assert [(row["key"]["id"], row["columns"]) for row in _rows(result)] == [
        ("1", {"note": {"before": None, "after": ""}}),
        ("3", {"note": {"before": "null", "after": None}}),
    ]


def test_5_ignored_column(run: Compare) -> None:
    table = "CREATE TABLE orders (id integer PRIMARY KEY, created_at timestamptz DEFAULT {});"
    insert = "INSERT INTO orders VALUES (1)"
    old, new = table.format("'2026-01-01'"), table.format("'2026-01-02'")
    assert run(old + insert, new + insert) == NOTHING


def test_6_added_column(run: Compare) -> None:
    row = "INSERT INTO orders VALUES (1, 5, 'a');"
    added = "ALTER TABLE orders ADD COLUMN coupon_id integer DEFAULT 1"
    assert run(ORDERS + row, ORDERS + row + added) == {
        **NOTHING,
        "structure": [{"table": "orders", "column": "coupon_id", "change": "added"}],
    }


def test_7_removed_column(run: Compare) -> None:
    row = "INSERT INTO orders VALUES (1, 5, 'a');"
    assert run(ORDERS + row, ORDERS + row + "ALTER TABLE orders DROP COLUMN note") == {
        **NOTHING,
        "structure": [{"table": "orders", "column": "note", "change": "removed"}],
    }


def test_8_table_without_a_primary_key(run: Compare) -> None:
    table = "CREATE TABLE events (text text);"
    assert run(table + "INSERT INTO events VALUES ('a')", table) == {
        **NOTHING,
        "skipped": [{"table": "events", "reason": "no primary key"}],
    }


def test_9_table_on_one_side_only(run: Compare) -> None:
    assert run(ORDERS, "CREATE TABLE reviews (id integer PRIMARY KEY)") == {
        **NOTHING,
        "structure": [
            {"table": "orders", "column": None, "change": "removed"},
            {"table": "reviews", "column": None, "change": "added"},
        ],
    }


def test_10_no_differences(run: Compare) -> None:
    text = ORDERS + "INSERT INTO orders VALUES (1, 5, 'a'), (2, NULL, '')"
    assert run(text, text) == NOTHING


# More cases that can go wrong


def test_numbers_are_exact_and_not_rounded(run: Compare) -> None:
    table = "CREATE TABLE prices (id integer PRIMARY KEY, price numeric);"
    # A normal floating point number cannot tell these two apart.
    result = run(
        table + "INSERT INTO prices VALUES (1, 12345678901234567890.1), (2, 5)",
        table + "INSERT INTO prices VALUES (1, 12345678901234567890.2), (2, 5.00)",
    )
    [row] = _rows(result, "prices")
    assert row["columns"]["price"] == {
        "before": "12345678901234567890.1",
        "after": "12345678901234567890.2",
    }


def test_a_changed_type_is_shown_but_the_same_number_is_not(run: Compare) -> None:
    row = "INSERT INTO orders VALUES (1, 1000, 'a');"
    changed = "ALTER TABLE orders ALTER COLUMN total TYPE numeric(10,2)"
    assert run(ORDERS + row, ORDERS + row + changed) == {
        **NOTHING,
        "structure": [
            {
                "table": "orders",
                "column": "total",
                "change": "changed",
                "before": "integer",
                "after": "numeric(10,2)",
            }
        ],
    }


def test_stops_at_the_limit_and_says_so(run: Compare) -> None:
    insert = "INSERT INTO orders SELECT n, {}, '' FROM generate_series(1, {}) n"

    def check(count: int) -> tuple[int, bool]:
        [table] = run(ORDERS + insert.format(1, count), ORDERS + insert.format(2, count))["tables"]
        return len(table["rows"]), table["truncated"]

    assert check(MAX_DIFFERENCES) == (MAX_DIFFERENCES, False)
    assert check(MAX_DIFFERENCES + 1) == (MAX_DIFFERENCES, True)


def test_a_key_of_two_columns_and_a_changed_key(run: Compare) -> None:
    table = "CREATE TABLE items (a integer, b text, n integer, PRIMARY KEY (b, a));"
    result = run(
        table + "INSERT INTO items VALUES (1, 'x', 1), (2, 'x', 1)",
        table + "INSERT INTO items VALUES (1, 'x', 1), (2, 'x', 9)",
    )
    assert [row["key"] for row in _rows(result, "items")] == [{"b": "x", "a": "2"}]

    other_key = "CREATE TABLE items (a integer PRIMARY KEY, b text NOT NULL, n integer)"
    [skipped] = run(table, other_key)["skipped"]
    assert skipped["reason"] == "the primary key is not the same in both copies"


def test_unusual_names_and_values_are_only_data(run: Compare) -> None:
    table = """
        CREATE SCHEMA shop;
        CREATE TABLE shop."Bad""; DROP TABLE orders; --" (
          "Id" integer PRIMARY KEY, ":x %s" text, "select" text[]);
        INSERT INTO shop."Bad""; DROP TABLE orders; --" VALUES
    """
    old, new = "a|b\nکراچی 🍔 \u2028 \\", "a|b\nکراچی 🍕 \u2028 \\"
    result = run(
        ORDERS + table + f"(1, '{old}', '{{a,b}}')",
        ORDERS + table + f"(1, '{new}', '{{a,b}}')",
    )
    [row] = _rows(result, 'shop.Bad"; DROP TABLE orders; --')
    assert row["columns"] == {":x %s": {"before": old, "after": new}}


def test_the_table_of_the_migration_tool_is_skipped(run: Compare) -> None:
    table = "CREATE TABLE pgmigrations (id integer PRIMARY KEY);"
    assert run(table, table + "INSERT INTO pgmigrations VALUES (1)") == NOTHING


def test_a_partitioned_table_is_compared_once(run: Compare) -> None:
    table = """
        CREATE TABLE logs (id integer PRIMARY KEY, text text) PARTITION BY RANGE (id);
        CREATE TABLE logs_1 PARTITION OF logs FOR VALUES FROM (1) TO (10);
    """
    result = run(table + "INSERT INTO logs VALUES (1, 'a')", table)
    assert len(_rows(result, "logs")) == 1
