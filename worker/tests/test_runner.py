"""What the worker does with each job, with a real database but no cluster or GitHub."""

from collections.abc import Callable, Iterator
from typing import Any

import pytest
from database import temporary_database
from test_inputs import VALID_YAML
from test_store import Database, add_job, add_pull_request, db, skip_pause

from spawnr_worker.cluster import ClusterError
from spawnr_worker.copies import AppSource, CopyError, Report
from spawnr_worker.github import BeforeVersion, GitHubError
from spawnr_worker.models import Commits, PullRequest, Side
from spawnr_worker.runner import Runner
from spawnr_worker.snapshot import Table
from spawnr_worker.store import PullRequestRow, Store

__all__ = ["db"]

BASE = "a" * 40
ADDRESSES: dict[Side, str] = {"before": "http://b.localhost:8090", "after": "http://a.localhost"}


@pytest.fixture(scope="module")
def database() -> Iterator[Database]:
    with temporary_database() as connection:
        yield connection


class FakeGitHub:
    def __init__(self) -> None:
        self.before = BeforeVersion(BASE, None)
        self.config = VALID_YAML
        self.comments: list[tuple[int | None, str]] = []
        self.comment_error: GitHubError | None = None
        self.closed: set[int] = set()
        self.missing_in_list: set[int] = set()
        self.list_error: GitHubError | None = None

    def open_numbers(self) -> set[int]:
        if self.list_error:
            raise self.list_error
        return set(range(1, 100)) - self.closed - self.missing_in_list

    def is_closed(self, number: int) -> bool:
        return number in self.closed

    def repository(self, installation_id: int, name: str) -> "FakeGitHub":
        assert (installation_id, name) == (7, "student/food")
        return self

    def find_before(self, number: int, after: str) -> BeforeVersion:
        return self.before

    def require_commit(self, commit: str) -> None:
        pass

    def read_file(self, commit: str, path: str) -> str:
        return self.config if path == "spawnr.yml" else "SELECT 1;"

    def save_comment(self, number: int, comment_id: int | None, text: str) -> int:
        if self.comment_error:
            raise self.comment_error
        self.comments.append((comment_id, text))
        return 55


class FakeManager:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.running: str | None = None
        self.error: Exception | None = None
        self.namespaces: list[str] = []
        self.deleted: list[str] = []
        self.during_step: Callable[[], Any] = lambda: None
        self.report: Report = lambda _: None

    def _step(self, name: str) -> dict[Side, str]:
        self.calls.append(name)
        self.during_step()
        self.report(name)
        if self.error:
            raise self.error
        return ADDRESSES

    def create(self, pr: PullRequest, commits: Commits, source: AppSource) -> dict[Side, str]:
        self.running = commits.before
        return self._step("create")

    def replace_after(self, pr: PullRequest, commits: Commits, source: AppSource) -> Any:
        return self._step("replace_after")

    def reset(self, pr: PullRequest, commits: Commits, source: AppSource) -> None:
        self._step("reset")

    def read_databases(self, pr: PullRequest) -> dict[Side, dict[str, Table]]:
        self._step("read_databases")
        columns = {"id": "integer NOT NULL", "total": "integer", "created_at": "text"}

        def orders(total: str, time: str) -> dict[str, Table]:
            rows: list[dict[str, str | None]] = [{"id": "1", "total": total, "created_at": time}]
            return {"orders": Table("public", "orders", columns, ("id",), rows)}

        return {"before": orders("1000", "10:00"), "after": orders("900", "10:01")}

    def delete(self, pr: PullRequest) -> bool:
        self._step("delete")
        return True

    def list_namespaces(self) -> list[str]:
        return self.namespaces

    def delete_namespace(self, name: str) -> None:
        self.deleted.append(name)
        self.namespaces.remove(name)

    def is_running(self, pr: PullRequest, side: Side, commit: str) -> bool:
        return self.running == commit


class World:
    def __init__(self, database: Database) -> None:
        self.db = database
        self.github = FakeGitHub()
        self.manager = FakeManager()
        self.pull_request = add_pull_request(database)
        self.store = Store(database)
        self.runner = Runner(
            self.store,
            self.github,  # type: ignore[arg-type]
            self._create_manager,  # type: ignore[arg-type]
            lambda _: None,
        )

    def _create_manager(self, report: Report) -> FakeManager:
        self.manager.report = report
        return self.manager

    def run(self, job_type: str) -> PullRequestRow:
        add_job(self.db, self.pull_request, job_type)
        assert self.runner.run_once()
        return self.row()

    def row(self) -> PullRequestRow:
        return self.store.read_pull_request(self.pull_request)

    def last_job(self) -> tuple[Any, ...]:
        row: tuple[Any, ...] | None = self.db.execute(
            "SELECT status, attempts, error FROM jobs ORDER BY id DESC LIMIT 1"
        ).fetchone()
        assert row
        return row

    def change(self, assignment: str) -> None:
        self.db.execute(f"UPDATE pull_requests SET {assignment}, updated_at = now()".encode())


@pytest.fixture
def world(db: Database) -> World:
    return World(db)


def test_create_ends_with_ready_addresses_and_one_comment(world: World) -> None:
    row = world.run("create")

    assert (row.status, row.before_sha) == ("ready", BASE)
    assert (row.before_url, row.after_url) == (ADDRESSES["before"], ADDRESSES["after"])
    assert world.last_job() == ("succeeded", 1, None)
    # The first comment is new. All later ones edit it.
    assert [comment_id for comment_id, _ in world.github.comments] == [None, 55, 55]
    assert ADDRESSES["after"] in world.github.comments[-1][1]


def test_a_new_commit_replaces_only_after(world: World) -> None:
    world.run("create")
    row = world.run("update_after")

    assert world.manager.calls == ["create", "replace_after"]
    assert row.status == "ready"


def test_a_moved_merge_base_replaces_both_copies(world: World) -> None:
    world.run("create")
    world.github.before = BeforeVersion("d" * 40, None)

    assert world.run("update_after").before_sha == "d" * 40
    assert world.manager.calls == ["create", "create"]


def test_a_failed_update_is_repeated_with_both_copies(world: World) -> None:
    world.run("create")
    world.manager.error = CopyError("The before copy failed", "name", "before", {})
    world.run("update_after")
    world.manager.error = None
    skip_pause(world.db)
    world.runner.run_once()

    assert world.manager.calls == ["create", "replace_after", "create"]
    assert world.row().status == "ready"


def test_delete_removes_the_addresses(world: World) -> None:
    world.run("create")
    world.change("is_open = false")
    row = world.run("delete")

    assert (row.status, row.before_url, row.after_url) == ("deleted", None, None)
    assert world.github.comments[-1][1].endswith("Both copies are deleted.")


def test_the_comment_says_how_to_start_unused_copies_again(world: World) -> None:
    world.run("create")
    world.run("delete")

    assert "start them again" in world.github.comments[-1][1]


def test_a_failure_is_shown_after_the_third_try_with_logs(world: World) -> None:
    world.manager.error = CopyError("migrate-after failed", "name", "after", {"backend": "log"})
    assert world.run("create").status == "starting"
    for _ in range(2):
        skip_pause(world.db)
        world.runner.run_once()

    assert world.last_job() == ("failed", 3, "migrate-after failed")
    assert world.row().status == "failed"
    assert "migrate-after failed" in world.github.comments[-1][1]
    logs = world.db.execute("SELECT copy, service, text FROM logs").fetchall()
    assert logs == [("after", "backend", "log")]


def test_a_wrong_spawnr_file_names_the_field(world: World) -> None:
    world.github.config = VALID_YAML.replace("port: 5000", "port: x")
    world.run("create")

    assert "services.backend.port" in world.last_job()[2]
    assert world.manager.calls == []


def test_a_failure_with_a_newer_before_asks_to_update_the_branch(world: World) -> None:
    world.github.before = BeforeVersion(BASE, "Before shows another commit.")
    world.manager.error = CopyError("migrate-after failed", "name", "after", {})
    world.run("create")

    assert "merge the target branch into the PR branch" in world.last_job()[2]


@pytest.mark.parametrize("change", ["is_open = false", f"after_sha = '{'c' * 40}'"])
def test_a_job_stops_when_the_pull_request_changes(world: World, change: str) -> None:
    world.manager.during_step = lambda: world.change(f"{change}, status = 'building'")
    row = world.run("create")

    assert world.last_job()[0] == "cancelled"
    assert (row.status, row.after_url) == ("building", None)


def test_a_comment_that_fails_does_not_stop_the_job(world: World) -> None:
    world.github.comment_error = GitHubError("GitHub answered 502")
    assert world.run("create").status == "ready"


def test_a_mistake_in_the_worker_counts_as_a_failed_try(
    world: World, capsys: pytest.CaptureFixture[str]
) -> None:
    world.manager.error = ZeroDivisionError()
    world.run("create")

    assert world.last_job()[0] == "queued"
    assert "ZeroDivisionError" in capsys.readouterr().err


def test_a_stopped_worker_gives_the_job_back(world: World) -> None:
    def stop() -> None:
        raise KeyboardInterrupt

    world.manager.during_step = stop
    with pytest.raises(KeyboardInterrupt):
        world.run("create")
    assert world.last_job()[:2] == ("queued", 0)


@pytest.mark.parametrize("change", ["is_open = false", "status = 'building'"])
def test_an_old_job_does_not_start_for_a_closed_or_unbuilt_pull_request(
    world: World, change: str
) -> None:
    world.change(change)
    world.run("create")

    assert world.last_job()[0] == "cancelled"
    assert world.manager.calls == []


def _comparisons(world: World) -> list[Any]:
    return [row[0] for row in world.db.execute("SELECT result FROM comparisons").fetchall()]


def test_compare_saves_the_result_without_the_ignored_columns(world: World) -> None:
    world.run("create")
    row = world.run("compare")

    total = {"total": {"before": "1000", "after": "900"}}
    assert _comparisons(world) == [
        {
            "structure": [],
            "tables": [
                {
                    "name": "orders",
                    "truncated": False,
                    "rows": [{"key": {"id": "1"}, "change": "changed", "columns": total}],
                }
            ],
            "skipped": [],
        }
    ]
    assert row.status == "ready"
    # The copies did not change, so the comment on GitHub stays as it is.
    assert len(world.github.comments) == 3


def test_a_failed_comparison_keeps_the_copies_ready(world: World) -> None:
    world.run("create")
    world.manager.error = ClusterError("psql in database failed")
    world.run("compare")
    for _ in range(2):
        skip_pause(world.db)
        world.runner.run_once()

    assert world.last_job() == ("failed", 3, "psql in database failed")
    assert world.row().status == "ready"


@pytest.mark.parametrize("job", ["reset", "update_after", "create"])
def test_new_data_removes_the_old_comparison(world: World, job: str) -> None:
    world.run("create")
    world.run("compare")
    world.run(job)
    assert _comparisons(world) == []


def test_nothing_is_compared_while_the_copies_are_not_ready(world: World) -> None:
    world.run("create")
    world.change("status = 'failed'")
    world.run("compare")
    assert world.last_job()[0] == "cancelled"
