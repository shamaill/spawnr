"""The limit of 3 PRs and the clean-up check, with a real database."""

from collections.abc import Iterator

import pytest
from database import temporary_database
from test_runner import World
from test_store import Database, add_job, add_pull_request, db, job_state, store

from spawnr_worker.cleanup import namespaces_of
from spawnr_worker.github import GitHubError
from spawnr_worker.store import Store

__all__ = ["db", "store"]


@pytest.fixture(scope="module")
def database() -> Iterator[Database]:
    with temporary_database() as connection:
        yield connection


@pytest.fixture
def world(db: Database) -> World:
    return World(db)


def start_copies(world: World, pull_request: int, status: str = "ready") -> None:
    """Both copies exist in the cluster."""
    world.db.execute("UPDATE pull_requests SET status = %s WHERE id = %s", [status, pull_request])
    row = world.store.read_pull_request(pull_request)
    world.manager.namespaces += sorted(namespaces_of(row))


def delete_jobs(world: World) -> list[int]:
    rows = world.db.execute("SELECT pull_request_id FROM jobs WHERE type = 'delete'").fetchall()
    return [row[0] for row in rows]


def let_a_day_pass(world: World, column: str = "last_used_at") -> None:
    world.db.execute(f"UPDATE pull_requests SET {column} = now() - interval '25 hours'".encode())


def test_a_fourth_pull_request_waits_until_a_place_is_free(world: World) -> None:
    others = [add_pull_request(world.db, number) for number in (2, 3, 4)]
    for other in others:
        start_copies(world, other)
    job = add_job(world.db, world.pull_request)

    assert world.runner.run_once() is False
    assert job_state(world.db, job) == ("queued", 0)
    assert world.row().status == "waiting"

    world.manager.namespaces = world.manager.namespaces[2:]
    assert world.runner.run_once() is True
    assert world.row().status == "ready"


def test_the_oldest_waiting_pull_request_starts_first(db: Database, store: Store) -> None:
    first = add_job(db, add_pull_request(db, 5))
    add_job(db, add_pull_request(db, 2))

    assert store.take_job(["create"], running={101, 102, 103}) is None
    taken = store.take_job(["create"], running={101, 102})
    assert taken and taken.id == first


def test_a_failed_copy_still_takes_a_place(world: World) -> None:
    for number in (2, 3, 4):
        start_copies(world, add_pull_request(world.db, number), "failed")
    add_job(world.db, world.pull_request)

    assert world.runner.run_once() is False


@pytest.mark.parametrize("job_type", ["create", "update_after", "reset", "compare", "delete"])
def test_a_running_pull_request_keeps_its_place(world: World, job_type: str) -> None:
    start_copies(world, world.pull_request)
    world.db.execute("UPDATE pull_requests SET before_sha = %s", ["a" * 40])
    for number in (2, 3):
        start_copies(world, add_pull_request(world.db, number))
    add_job(world.db, world.pull_request, job_type)

    assert world.runner.run_once() is True


def test_deletes_copies_that_nobody_used_for_a_day(world: World) -> None:
    start_copies(world, world.pull_request)
    let_a_day_pass(world)
    # The PR itself changed a moment ago, so the day has not passed yet.
    world.runner.run_once()
    assert delete_jobs(world) == []

    let_a_day_pass(world, "updated_at")
    world.runner._clean_up_at = 0
    world.runner.run_once()
    assert delete_jobs(world) == [world.pull_request]
    row = world.row()
    assert (row.status, row.is_open) == ("deleted", True)


def test_keeps_copies_whose_page_was_open(world: World) -> None:
    start_copies(world, world.pull_request)
    let_a_day_pass(world, "updated_at")
    world.db.execute("UPDATE pull_requests SET last_used_at = now()")
    world.runner.run_once()

    assert delete_jobs(world) == []


def test_deletes_copies_when_the_event_of_the_closed_pr_was_lost(world: World) -> None:
    start_copies(world, world.pull_request)
    world.github.closed = {1}
    world.runner.run_once()

    row = world.row()
    assert (row.status, row.is_open) == ("deleted", False)


def test_a_pull_request_missing_in_the_list_is_not_treated_as_closed(world: World) -> None:
    start_copies(world, world.pull_request)
    world.github.missing_in_list = {1}
    world.runner.run_once()

    assert world.row().is_open
    assert delete_jobs(world) == []


def test_deletes_copies_without_a_pull_request_even_without_github(world: World) -> None:
    start_copies(world, world.pull_request)
    world.manager.namespaces.append("spawnr-999-pr-1-after")
    world.github.list_error = GitHubError("GitHub could not be reached")
    world.runner.run_once()

    assert world.manager.deleted == ["spawnr-999-pr-1-after"]
    assert len(world.manager.namespaces) == 2


def test_checks_only_every_two_minutes(world: World) -> None:
    world.runner.run_once()
    world.manager.namespaces.append("spawnr-999-pr-1-after")
    world.runner.run_once()
    assert world.manager.deleted == []


def test_does_not_add_a_second_delete_job(db: Database, store: Store) -> None:
    pull_request = add_pull_request(db)
    waiting = add_job(db, pull_request)

    assert store.add_delete_job(pull_request) is True
    assert store.add_delete_job(pull_request) is False
    assert job_state(db, waiting)[0] == "cancelled"
