"""A temporary database with Spawnr's real tables. PostgreSQL must be running."""

import os
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import psycopg
from psycopg import sql

ROOT = Path(__file__).parents[2]


def _database_url() -> str:
    if url := os.environ.get("DATABASE_URL"):
        return url
    for line in (ROOT / ".env").read_text().splitlines():
        if line.startswith("DATABASE_URL="):
            return line.partition("=")[2]
    raise RuntimeError("DATABASE_URL is missing. Set it in the .env file.")


@contextmanager
def temporary_database() -> Iterator[psycopg.Connection[Any]]:
    with empty_database() as connection:
        for file in sorted((ROOT / "db/migrations").glob("*.sql")):
            up = file.read_text().partition("-- Down Migration")[0]
            connection.execute(up.encode())
        yield connection


@contextmanager
def empty_database() -> Iterator[psycopg.Connection[Any]]:
    url = _database_url()
    name = f"spawnr_test_{uuid.uuid4().hex}"
    with psycopg.connect(url, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        try:
            test_url = urlsplit(url)._replace(path=f"/{name}").geturl()
            with psycopg.connect(test_url, autocommit=True) as connection:
                yield connection
        finally:
            admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))
