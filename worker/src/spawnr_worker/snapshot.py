"""Reads the structure and all rows of one copy's database with psql.

Every value is read as text, exactly as PostgreSQL shows it. This way no number
is rounded, and NULL stays different from an empty text.
"""

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from psycopg import sql

# The tables in which common migration tools remember what they already did.
MIGRATION_TABLES = frozenset(
    {
        "pgmigrations",
        "schema_migrations",
        "_prisma_migrations",
        "knex_migrations",
        "knex_migrations_lock",
        "SequelizeMeta",
        "typeorm_migrations",
        "__drizzle_migrations",
        "alembic_version",
        "django_migrations",
        "flyway_schema_history",
    }
)

# Runs SQL commands in one psql call and returns what psql printed.
RunSql = Callable[[Sequence[str]], str]

# relkind r and p: normal and partitioned tables. A partition itself is skipped,
# because its rows already appear in the partitioned table.
_READ_STRUCTURE = """
SELECT json_build_object(
  'schema', n.nspname,
  'name', c.relname,
  'columns', (
    SELECT coalesce(json_object_agg(
      a.attname,
      format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
      ORDER BY a.attnum), '{}')
    FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
  'key', (
    SELECT coalesce(json_agg(a.attname ORDER BY array_position(i.indkey::int2[], a.attnum)), '[]')
    FROM pg_index i JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = c.oid AND i.indisprimary))
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
ORDER BY n.nspname, c.relname
"""

type Row = dict[str, str | None]


@dataclass(frozen=True)
class Table:
    schema: str
    table: str
    # The type of every column, for example "integer NOT NULL".
    columns: dict[str, str]
    # The names of the primary key's columns. Empty when there is no primary key.
    key: tuple[str, ...]
    rows: list[Row] = field(default_factory=list)

    @property
    def name(self) -> str:
        return self.table if self.schema == "public" else f"{self.schema}.{self.table}"


def read_snapshot(run_sql: RunSql) -> dict[str, Table]:
    """All tables by name, except the migration tool's own one."""
    tables = [
        Table(found["schema"], found["name"], found["columns"], tuple(found["key"]))
        for found in map(json.loads, _lines(run_sql([_READ_STRUCTURE])))
        if found["name"] not in MIGRATION_TABLES
    ]
    _read_rows(run_sql, [table for table in tables if table.key])
    return {table.name: table for table in tables}


def _read_rows(run_sql: RunSql, tables: Sequence[Table]) -> None:
    if not tables:
        return
    # One transaction, so all tables show the same moment, and nothing can be changed.
    queries = [_select_rows(index, table) for index, table in enumerate(tables)]
    output = run_sql(
        ["BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", *queries, "COMMIT"]
    )
    for line in _lines(output):
        index, _, values = line.partition("|")
        table = tables[int(index)]
        table.rows.append(dict(zip(table.columns, json.loads(values), strict=True)))


def _lines(output: str) -> list[str]:
    # splitlines() would also split at rare characters inside the data. JSON writes a
    # real line break as \\n, so every line here is one complete answer.
    return [line for line in output.split("\n") if line]


def _select_rows(index: int, table: Table) -> str:
    """Every line of the answer is "<number of the table>|<JSON list of the values>".

    The names come from the PR's own migrations, so they are outside input. psycopg
    quotes them as identifiers. An array has no limit of 100 values, unlike a function.
    """
    values = sql.SQL(", ").join(
        sql.SQL("{}::text").format(sql.Identifier(column)) for column in table.columns
    )
    order = sql.SQL(", ").join(map(sql.Identifier, table.key))
    return (
        sql.SQL("SELECT {index}, to_json(ARRAY[{values}]) FROM {table} ORDER BY {order}")
        .format(
            index=sql.Literal(index),
            values=values,
            table=sql.Identifier(table.schema, table.table),
            order=order,
        )
        .as_string()
    )
