"""The worker's loop: takes jobs from the database and does them one by one."""

import time
import traceback
from collections.abc import Callable
from typing import NoReturn, Protocol

import psycopg

from spawnr_worker.app_config import parse_app_config
from spawnr_worker.cleanup import clean_up, namespaces_of
from spawnr_worker.comment import render_comment
from spawnr_worker.comparison import compare
from spawnr_worker.copies import (
    APP_CONFIG_FILE,
    CopyError,
    CopyManager,
    Report,
    read_app_source,
)
from spawnr_worker.errors import SpawnrError
from spawnr_worker.github import GitHubApp, Repository
from spawnr_worker.models import Commits
from spawnr_worker.store import JOB_TIMEOUT_MINUTES, MAX_ATTEMPTS, Job, PullRequestRow, Store

JOB_TYPES = ("create", "update_after", "reset", "compare", "delete")

_POLL_SECONDS = 2.0
_RECONNECT_SECONDS = 5.0
_COMMENT_RETRY_SECONDS = 60.0
_CLEAN_UP_SECONDS = 120.0


class JobOutdatedError(Exception):
    """The PR was closed or got a newer commit, so the job has no use any more.
    Not a SpawnrError, because nothing went wrong."""


class ManagerFactory(Protocol):
    def __call__(self, report: Report) -> CopyManager: ...


class Runner:
    def __init__(
        self,
        store: Store,
        github: GitHubApp,
        create_manager: ManagerFactory,
        log: Callable[[str], None],
    ) -> None:
        self._store = store
        self._github = github
        self._create_manager = create_manager
        self._log = log
        self._retry_comment_at: dict[int, float] = {}
        self._clean_up_at = 0.0

    def run_once(self) -> bool:
        """Does at most one job. Returns False when there was none."""
        self._store.fail_stuck_jobs()
        self._clean_up()
        self._update_comments()
        job = self._store.take_job(JOB_TYPES, self._running_pull_requests())
        if job is None:
            return False
        self._run_job(job)
        self._update_comments()
        return True

    def _clean_up(self) -> None:
        if time.monotonic() < self._clean_up_at:
            return
        self._clean_up_at = time.monotonic() + _CLEAN_UP_SECONDS
        try:
            clean_up(self._store, self._github, self._create_manager(self._log), self._log)
        except SpawnrError as error:
            self._log(f"The clean-up check failed and is repeated later. {error}")

    def _running_pull_requests(self) -> set[int]:
        """The PRs that have at least one copy, whatever their status is. A copy that
        failed still uses memory."""
        if not self._store.has_waiting_start():
            return set()
        try:
            namespaces = set(self._create_manager(self._log).list_namespaces())
        except SpawnrError as error:
            # Then the job itself fails too, with a message that the user can see.
            self._log(f"The running copies could not be counted. {error}")
            return set()
        return {
            row.id for row in self._store.all_pull_requests() if namespaces_of(row) & namespaces
        }

    def _run_job(self, job: Job) -> None:
        name = f"PR {job.row.number}, {job.type}"
        self._log(f"{name}: started, try {job.attempts} of {MAX_ATTEMPTS}")
        try:
            self._do(job, self._watch(job, name))
        except JobOutdatedError:
            self._store.end_job(job, "cancelled")
            self._log(f"{name}: stopped, because the PR has changed")
        except SpawnrError as error:
            if isinstance(error, CopyError):
                self._store.replace_logs(job, error.side, error.logs)
            self._fail(job, name, str(error))
        except psycopg.OperationalError:
            # Without the database, the result cannot be saved. The job counts as
            # stuck later and is tried again.
            raise
        except KeyboardInterrupt:
            self._store.give_back(job)
            raise
        except Exception:
            # A mistake in the worker itself. One PR must not stop all others.
            traceback.print_exc()
            self._fail(job, name, "The worker had an unexpected problem. See its log.")
        else:
            self._store.end_job(job, "succeeded")
            self._log(f"{name}: done")

    def _fail(self, job: Job, name: str, message: str) -> None:
        is_last_try = job.attempts >= MAX_ATTEMPTS
        # If the PR has changed, the event that changed it decides what comes next.
        is_current = self._store.is_current(job)
        if not is_current:
            self._store.end_job(job, "cancelled", message)
        elif self._store.end_job(job, "failed" if is_last_try else "queued", message):
            # A comparison changes nothing, so the copies can still be used after it failed.
            if is_last_try and job.type != "compare":
                self._store.set_status(job, "failed", message)
        self._log(f"{name}: failed. {message}")

    def _watch(self, job: Job, name: str) -> Report:
        """The manager reports each step before it starts. That is the moment to
        check whether the job still has a use."""
        deadline = time.monotonic() + JOB_TIMEOUT_MINUTES * 60

        def report(message: str) -> None:
            if not self._store.is_current(job):
                raise JobOutdatedError
            if time.monotonic() > deadline:
                raise SpawnrError(f"The job took longer than {JOB_TIMEOUT_MINUTES} minutes.")
            self._log(f"{name}: {message}")

        return report

    def _do(self, job: Job, report: Report) -> None:
        manager = self._create_manager(report)
        if job.type == "delete":
            self._delete(job, manager)
            return
        # "building" means that a newer commit has no images yet. A job from before
        # that commit can still be here if a worker crashed. The build adds a new one.
        if not job.row.is_open or job.row.status == "building":
            raise JobOutdatedError
        if job.type == "compare":
            self._compare(job, manager)
            return
        # The saved comparison shows data that is about to be deleted.
        self._store.delete_comparisons(job)
        self._store.set_status(job, "starting")
        self._update_comments(only=job.row.id)
        if job.type == "reset":
            self._reset(job, manager)
        else:
            self._start(job, manager, report)
        self._store.set_status(job, "ready")

    def _delete(self, job: Job, manager: CopyManager) -> None:
        self._store.set_addresses(job, None, None)
        manager.delete(job.row.pull_request)
        self._store.set_status(job, "deleted")

    def _reset(self, job: Job, manager: CopyManager) -> None:
        if job.row.before_sha is None:
            raise SpawnrError("There are no copies to reset. Create the copies first.")
        commits = Commits(job.row.before_sha, job.row.after_sha)
        source = read_app_source(self._repository(job.row), commits)
        manager.reset(job.row.pull_request, commits, source)

    def _compare(self, job: Job, manager: CopyManager) -> None:
        row = job.row
        if row.status != "ready" or row.before_sha is None:
            raise JobOutdatedError
        config = parse_app_config(self._repository(row).read_file(row.before_sha, APP_CONFIG_FILE))
        databases = manager.read_databases(row.pull_request)
        result = compare(databases["before"], databases["after"], config.database.ignore_columns)
        self._store.save_comparison(job, result)

    def _start(self, job: Job, manager: CopyManager, report: Report) -> None:
        row = job.row
        repository = self._repository(row)
        report("looking for the Before version")
        before = repository.find_before(row.number, row.after_sha)
        self._store.set_before(job, before.commit, before.note)
        commits = Commits(before.commit, row.after_sha)
        source = read_app_source(repository, commits)

        # The Before copy can only stay if it is complete and shows the right commit.
        # The commit changes when main is merged into the PR branch. After a failed
        # try, the Before copy itself may be the problem, so both are made again.
        can_update = (
            job.type == "update_after"
            and job.attempts == 1
            and row.before_url is not None
            and manager.is_running(row.pull_request, "before", before.commit)
        )
        self._store.delete_logs(job)
        self._store.set_addresses(job, row.before_url if can_update else None, None)
        try:
            start = manager.replace_after if can_update else manager.create
            addresses = start(row.pull_request, commits, source)
        except CopyError as error:
            if before.note is None:
                raise
            # Before is newer than the start of the PR, so its database can have
            # migrations that the PR does not know.
            raise CopyError(
                f"{error}\n{before.note} If this caused the problem, merge the target branch "
                "into the PR branch and push.",
                error.namespace,
                error.side,
                error.logs,
            ) from error
        self._store.set_addresses(job, addresses["before"], addresses["after"])

    def _repository(self, row: PullRequestRow) -> Repository:
        return self._github.repository(row.installation_id, row.repository)

    def _update_comments(self, only: int | None = None) -> None:
        """A comment that cannot be written never stops a job. It is tried again."""
        for row in self._store.outdated_comments():
            if only not in (None, row.id):
                continue
            if time.monotonic() < self._retry_comment_at.get(row.id, 0):
                continue
            try:
                comment_id = self._repository(row).save_comment(
                    row.number, row.github_comment_id, render_comment(row)
                )
            except SpawnrError as error:
                self._retry_comment_at[row.id] = time.monotonic() + _COMMENT_RETRY_SECONDS
                self._log(f"PR {row.number}: the comment could not be written. {error}")
            else:
                self._store.save_comment(row, comment_id)


def run_forever(
    connect: Callable[[], Store],
    create_runner: Callable[[Store], Runner],
    log: Callable[[str], None],
) -> NoReturn:
    """Works until the program is stopped. Connects again if the database is lost."""
    while True:
        try:
            store = connect()
            try:
                runner = create_runner(store)
                log("Waiting for jobs")
                while True:
                    if not runner.run_once():
                        time.sleep(_POLL_SECONDS)
            finally:
                store.close()
        except psycopg.OperationalError as error:
            log(f"The database is not reachable ({type(error).__name__}). Trying again.")
            time.sleep(_RECONNECT_SECONDS)
