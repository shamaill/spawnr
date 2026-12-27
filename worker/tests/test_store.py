"""The job rules of the spec, on a real PostgreSQL database."""

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from database import temporary_database

from spawnr_worker.runner import JOB_TYPES
from spawnr_worker.store import Job, Store

type Database = psycopg.Connection[Any]


@pytest.fixture(scope="module")
def database() -> Iterator[Database]:
    with temporary_database() as connection:
        yield connection


@pytest.fixture
def db(database: Database) -> Database:
    database.execute("TRUNCATE users CASCADE")
    database.execute(
        """
        WITH owner AS (INSERT INTO users (github_id, username) VALUES (1, 'student') RETURNING id)
        INSERT INTO projects (repo_full_name, installation_id, created_by)
        SELECT 'student/food', 7, id FROM owner
        """
    )
    return database


@pytest.fixture
def store(db: Database) -> Store:
    return Store(db)


def add_pull_request(db: Database, number: int = 1) -> int:
    row = db.execute(
        "INSERT INTO pull_requests (project_id, number, title, author, after_sha, status)"
        " SELECT id, %s, 'Title', 'student', %s, 'waiting' FROM projects RETURNING id",
        [number, "b" * 40],
    ).fetchone()
    assert row
    return int(row[0])


def add_job(db: Database, pull_request: int, job_type: str = "create") -> int:
    row = db.execute(
        "INSERT INTO jobs (pull_request_id, type) VALUES (%s, %s) RETURNING id",
        [pull_request, job_type],
    ).fetchone()
    assert row
    return int(row[0])


def take(store: Store) -> Job:
    job = store.take_job(JOB_TYPES)
    assert job
    return job


def job_state(db: Database, job: int) -> tuple[Any, ...]:
    row: tuple[Any, ...] | None = db.execute(
        "SELECT status, attempts FROM jobs WHERE id = %s", [job]
    ).fetchone()
    assert row
    return row


def skip_pause(db: Database) -> None:
    db.execute("UPDATE jobs SET finished_at = now() - interval '1 hour' WHERE status = 'queued'")


def test_takes_the_oldest_job_but_delete_jobs_first(db: Database, store: Store) -> None:
    first = add_job(db, add_pull_request(db, 1))
    second = add_job(db, add_pull_request(db, 2))
    delete = add_job(db, add_pull_request(db, 3), "delete")

    assert [take(store).id for _ in range(3)] == [delete, first, second]
    assert store.take_job(JOB_TYPES) is None


def test_the_job_knows_its_pull_request(db: Database, store: Store) -> None:
    add_job(db, add_pull_request(db, 4))
    row = take(store).row

    assert row.pull_request.namespace("after") == f"spawnr-{row.project_id}-pr-4-after"
    assert (row.repository, row.installation_id) == ("student/food", 7)


def test_only_one_job_runs_per_pull_request(db: Database, store: Store) -> None:
    pull_request = add_pull_request(db)
    add_job(db, pull_request)
    waiting = add_job(db, pull_request, "reset")
    running = take(store)

    assert store.take_job(JOB_TYPES) is None
    store.end_job(running, "succeeded")
    assert take(store).id == waiting


def test_a_job_that_another_worker_is_taking_is_skipped(db: Database, store: Store) -> None:
    first = add_job(db, add_pull_request(db, 1))
    second = add_job(db, add_pull_request(db, 2))
    with psycopg.connect(db.info.dsn, password=db.info.password) as other:
        other.execute("SELECT 1 FROM jobs WHERE id = %s FOR UPDATE", [first])
        assert take(store).id == second


def test_a_job_is_tried_again_after_a_pause(db: Database, store: Store) -> None:
    job_id = add_job(db, add_pull_request(db))
    store.end_job(take(store), "queued", "no internet")

    assert store.take_job(JOB_TYPES) is None
    skip_pause(db)
    assert take(store).attempts == 2
    assert job_state(db, job_id) == ("running", 2)


def test_a_job_of_a_crashed_worker_is_tried_again_and_fails_in_the_end(
    db: Database, store: Store
) -> None:
    pull_request = add_pull_request(db)
    job_id = add_job(db, pull_request)
    for attempt, expected in [(1, "queued"), (2, "queued"), (3, "failed")]:
        lost = take(store)
        store.fail_stuck_jobs()
        assert job_state(db, job_id) == ("running", attempt)
        db.execute("UPDATE jobs SET started_at = now() - interval '16 minutes'")
        store.fail_stuck_jobs()
        assert job_state(db, job_id) == (expected, attempt)
        # The first worker is still alive after all, but the job is no longer its own.
        assert not store.is_current(lost)
        assert store.end_job(lost, "succeeded") is False
        skip_pause(db)

    row = store.read_pull_request(pull_request)
    assert row.status == "failed"
    assert row.error == "The job took longer than 15 minutes."


def test_a_stopped_worker_gives_its_job_back_without_using_a_try(
    db: Database, store: Store
) -> None:
    job_id = add_job(db, add_pull_request(db))
    store.give_back(take(store))

    assert job_state(db, job_id) == ("queued", 0)
    assert take(store).id == job_id


@pytest.mark.parametrize("change", ["is_open = false", f"after_sha = '{'c' * 40}'"])
def test_a_changed_pull_request_makes_the_job_outdated(
    db: Database, store: Store, change: str
) -> None:
    pull_request = add_pull_request(db)
    add_job(db, pull_request)
    job = take(store)
    assert store.is_current(job)

    db.execute(f"UPDATE pull_requests SET {change}, status = 'building'".encode())

    assert not store.is_current(job)
    store.set_status(job, "ready")
    assert store.read_pull_request(pull_request).status == "building"


def test_a_comment_is_outdated_until_it_shows_the_newest_state(db: Database, store: Store) -> None:
    add_job(db, add_pull_request(db))
    [old] = store.outdated_comments()
    # The PR changes while the comment is being written.
    store.set_status(take(store), "starting")
    store.save_comment(old, 55)

    [new] = store.outdated_comments()
    assert (new.status, new.github_comment_id) == ("starting", 55)
    store.save_comment(new, 55)
    assert store.outdated_comments() == []


def test_new_logs_replace_the_old_ones(db: Database, store: Store) -> None:
    add_job(db, add_pull_request(db))
    job = take(store)
    store.replace_logs(job, "before", {"backend": "old"})
    store.replace_logs(job, "after", {"migrate-after": "zero \0 byte"})

    logs = db.execute("SELECT copy, service, text FROM logs").fetchall()
    assert logs == [("after", "migrate-after", "zero  byte")]


def test_a_crashed_job_does_not_hide_that_a_new_commit_is_building(
    db: Database, store: Store
) -> None:
    pull_request = add_pull_request(db)
    add_job(db, pull_request)
    take(store)
    db.execute("UPDATE jobs SET attempts = 3, started_at = now() - interval '16 minutes'")
    db.execute("UPDATE pull_requests SET status = 'building'")
    store.fail_stuck_jobs()

    assert store.read_pull_request(pull_request).status == "building"


def test_a_crashed_comparison_does_not_change_the_pull_request(db: Database, store: Store) -> None:
    pull_request = add_pull_request(db)
    db.execute("UPDATE pull_requests SET status = 'ready'")
    job = add_job(db, pull_request, "compare")
    take(store)
    db.execute("UPDATE jobs SET attempts = 3, started_at = now() - interval '16 minutes'")
    store.fail_stuck_jobs()

    assert job_state(db, job) == ("failed", 3)
    assert store.read_pull_request(pull_request).status == "ready"
