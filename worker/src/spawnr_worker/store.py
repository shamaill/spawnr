"""Everything the worker reads and writes in Spawnr's own database."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg
from psycopg.errors import UniqueViolation
from psycopg.rows import class_row
from psycopg.types.json import Jsonb

from spawnr_worker.models import PullRequest, Side

MAX_ATTEMPTS = 3
MAX_RUNNING = 3
UNUSED_HOURS = 24
JOB_TIMEOUT_MINUTES = 15
# The pause grows with every failed try, so a short problem, for example no
# internet, does not use up all tries within a few seconds.
RETRY_PAUSE_SECONDS = 15

_PULL_REQUEST = """
    SELECT p.id, p.project_id, r.repo_full_name AS repository, r.installation_id, p.number,
           p.before_sha, p.after_sha, p.status, p.is_open, p.error, p.before_note,
           p.before_url, p.after_url, p.github_comment_id, p.updated_at
    FROM pull_requests p JOIN projects r ON r.id = p.project_id
"""


@dataclass(frozen=True)
class PullRequestRow:
    id: int
    project_id: int
    repository: str
    installation_id: int
    number: int
    before_sha: str | None
    after_sha: str
    status: str
    is_open: bool
    error: str | None
    before_note: str | None
    before_url: str | None
    after_url: str | None
    github_comment_id: int | None
    updated_at: datetime

    @property
    def pull_request(self) -> PullRequest:
        return PullRequest(self.repository, self.number, str(self.project_id))


@dataclass(frozen=True)
class Job:
    id: int
    type: str
    attempts: int
    # The PR as it was when the job started.
    row: PullRequestRow


class Store:
    def __init__(self, connection: psycopg.Connection[Any]) -> None:
        self._db = connection

    @classmethod
    def connect(cls, database_url: str) -> "Store":
        # autocommit: a job takes minutes, and no transaction may stay open that long.
        return cls(psycopg.connect(database_url, autocommit=True, connect_timeout=5))

    def close(self) -> None:
        self._db.close()

    # Jobs

    def take_job(self, types: Sequence[str], running: Collection[int] = ()) -> Job | None:
        """Takes the oldest waiting job. Two workers never get the same one. `running`
        holds the IDs of the PRs that have copies. When all places are taken, the jobs
        that would start one more PR stay in the queue."""
        try:
            with self._db.transaction():
                return self._take_job(types, running)
        except UniqueViolation:
            # Another worker started a job of the same PR at the same moment.
            return None

    def has_waiting_start(self) -> bool:
        found = self._db.execute(
            "SELECT 1 FROM jobs WHERE status = 'queued' AND type IN ('create', 'update_after')"
        ).fetchone()
        return found is not None

    def _take_job(self, types: Sequence[str], running: Collection[int]) -> Job | None:
        # Delete jobs come first, because they are quick and free memory.
        found = self._db.execute(
            """
            SELECT j.id, j.type, j.attempts, j.pull_request_id FROM jobs j
            WHERE j.status = 'queued' AND j.type = ANY(%s)
              AND (j.finished_at IS NULL
                   OR j.finished_at < now() - j.attempts * make_interval(secs => %s))
              AND NOT EXISTS (SELECT 1 FROM jobs r
                              WHERE r.pull_request_id = j.pull_request_id
                                AND r.status = 'running')
              AND (j.type NOT IN ('create', 'update_after') OR %s
                   OR j.pull_request_id = ANY(%s))
            ORDER BY (j.type = 'delete') DESC, j.created_at, j.id
            LIMIT 1
            FOR UPDATE SKIP LOCKED
            """,
            [list(types), RETRY_PAUSE_SECONDS, len(running) < MAX_RUNNING, list(running)],
        ).fetchone()
        if found is None:
            return None
        job_id, job_type, attempts, pull_request_id = found
        self._db.execute(
            """
            UPDATE jobs SET status = 'running', attempts = attempts + 1, started_at = now(),
                            finished_at = NULL
            WHERE id = %s
            """,
            [job_id],
        )
        return Job(job_id, job_type, attempts + 1, self.read_pull_request(pull_request_id))

    def is_current(self, job: Job) -> bool:
        """False when the job was taken away, the PR was closed or reopened, or a
        newer commit arrived."""
        found = self._db.execute(
            """
            SELECT 1 FROM jobs j JOIN pull_requests p ON p.id = j.pull_request_id
            WHERE j.id = %s AND j.status = 'running' AND j.attempts = %s
              AND p.is_open = %s AND p.after_sha = %s
            """,
            [job.id, job.attempts, job.row.is_open, job.row.after_sha],
        ).fetchone()
        return found is not None

    def end_job(self, job: Job, status: str, error: str | None = None) -> bool:
        """Returns False when the job no longer belongs to this worker."""
        result = self._db.execute(
            """
            UPDATE jobs SET status = %s, error = %s, finished_at = now()
            WHERE id = %s AND status = 'running' AND attempts = %s
            """,
            [status, _clean(error), job.id, job.attempts],
        )
        return result.rowcount == 1

    def give_back(self, job: Job) -> None:
        """For a worker that is being stopped. The try does not count."""
        self._db.execute(
            """
            UPDATE jobs SET status = 'queued', attempts = attempts - 1, started_at = NULL
            WHERE id = %s AND status = 'running' AND attempts = %s
            """,
            [job.id, job.attempts],
        )

    def fail_stuck_jobs(self) -> None:
        """Ends jobs of a worker that crashed. This counts as a failed try."""
        message = f"The job took longer than {JOB_TIMEOUT_MINUTES} minutes."
        with self._db.transaction():
            self._db.execute(
                """
                WITH ended AS (
                    UPDATE jobs
                    SET status = CASE WHEN attempts >= %s THEN 'failed' ELSE 'queued' END,
                        error = %s, finished_at = now()
                    WHERE status = 'running' AND started_at < now() - make_interval(mins => %s)
                    RETURNING pull_request_id, status, type
                )
                UPDATE pull_requests SET status = 'failed', error = %s, updated_at = now()
                WHERE id IN (SELECT pull_request_id FROM ended
                             WHERE status = 'failed' AND type <> 'compare')
                  AND status <> 'building'
                """,
                [MAX_ATTEMPTS, message, JOB_TIMEOUT_MINUTES, message],
            )

    def add_delete_job(self, pull_request_id: int) -> bool:
        """Returns False when one already waits or runs."""
        with self._db.transaction():
            # The same lock as the buttons in the API, so both never add a job at once.
            self._db.execute(
                "SELECT 1 FROM pull_requests WHERE id = %s FOR UPDATE", [pull_request_id]
            )
            active = self._db.execute(
                """
                SELECT 1 FROM jobs WHERE pull_request_id = %s AND type = 'delete'
                                     AND status IN ('queued', 'running')
                """,
                [pull_request_id],
            ).fetchone()
            if active:
                return False
            self._db.execute(
                """
                UPDATE jobs SET status = 'cancelled', finished_at = now()
                WHERE pull_request_id = %s AND status = 'queued'
                """,
                [pull_request_id],
            )
            self._db.execute(
                "INSERT INTO jobs (pull_request_id, type) VALUES (%s, 'delete')", [pull_request_id]
            )
        return True

    # Pull requests

    def all_pull_requests(self) -> list[PullRequestRow]:
        with self._db.cursor(row_factory=class_row(PullRequestRow)) as cursor:
            return cursor.execute(_PULL_REQUEST + "ORDER BY p.id").fetchall()

    def unused_pull_requests(self) -> set[int]:
        """PRs that nobody opened for a day and that have no job. Until the page is
        opened for the first time, the day starts with the last change of the PR."""
        rows = self._db.execute(
            """
            SELECT p.id FROM pull_requests p
            WHERE GREATEST(p.last_used_at, p.updated_at) < now() - make_interval(hours => %s)
              AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.pull_request_id = p.id
                                AND j.status IN ('queued', 'running'))
            """,
            [UNUSED_HOURS],
        ).fetchall()
        return {row[0] for row in rows}

    def mark_closed(self, row: PullRequestRow) -> bool:
        """For a PR whose event never arrived. Returns False when it changed meanwhile."""
        result = self._db.execute(
            """
            UPDATE pull_requests SET is_open = false, updated_at = now()
            WHERE id = %s AND is_open AND updated_at = %s
            """,
            [row.id, row.updated_at],
        )
        return result.rowcount == 1

    def read_pull_request(self, pull_request_id: int) -> PullRequestRow:
        with self._db.cursor(row_factory=class_row(PullRequestRow)) as cursor:
            row = cursor.execute(_PULL_REQUEST + "WHERE p.id = %s", [pull_request_id]).fetchone()
        if row is None:
            raise LookupError(f"There is no pull request with the ID {pull_request_id}.")
        return row

    def set_status(self, job: Job, status: str, error: str | None = None) -> None:
        """Changes the status, unless an event from GitHub changed the PR meanwhile."""
        self._db.execute(
            """
            UPDATE pull_requests SET status = %s, error = %s, updated_at = now()
            WHERE id = %s AND is_open = %s AND after_sha = %s
            """,
            [status, _clean(error), job.row.id, job.row.is_open, job.row.after_sha],
        )

    def set_before(self, job: Job, commit: str, note: str | None) -> None:
        self._db.execute(
            "UPDATE pull_requests SET before_sha = %s, before_note = %s WHERE id = %s",
            [commit, note, job.row.id],
        )

    def set_addresses(self, job: Job, before: str | None, after: str | None) -> None:
        """An address is only saved while a complete copy runs there."""
        self._db.execute(
            "UPDATE pull_requests SET before_url = %s, after_url = %s WHERE id = %s",
            [before, after, job.row.id],
        )

    # Logs

    def replace_logs(self, job: Job, side: Side, logs: dict[str, str]) -> None:
        with self._db.transaction():
            self.delete_logs(job)
            for service, text in logs.items():
                self._db.execute(
                    "INSERT INTO logs (pull_request_id, copy, service, text)"
                    " VALUES (%s, %s, %s, %s)",
                    [job.row.id, side, service, _clean(text)],
                )

    def delete_logs(self, job: Job) -> None:
        self._db.execute("DELETE FROM logs WHERE pull_request_id = %s", [job.row.id])

    # Comparisons

    def save_comparison(self, job: Job, result: dict[str, Any]) -> None:
        self._db.execute(
            "INSERT INTO comparisons (pull_request_id, result) VALUES (%s, %s)",
            [job.row.id, Jsonb(result)],
        )

    def delete_comparisons(self, job: Job) -> None:
        self._db.execute("DELETE FROM comparisons WHERE pull_request_id = %s", [job.row.id])

    # Comments

    def outdated_comments(self) -> list[PullRequestRow]:
        """The PRs that changed since their comment on GitHub was written."""
        with self._db.cursor(row_factory=class_row(PullRequestRow)) as cursor:
            return cursor.execute(
                _PULL_REQUEST
                + "WHERE p.commented_at IS DISTINCT FROM p.updated_at ORDER BY p.updated_at"
            ).fetchall()

    def save_comment(self, row: PullRequestRow, comment_id: int) -> None:
        # The time of the row that the comment shows, not the current one. If the PR
        # changed meanwhile, the two differ and the comment is edited again.
        self._db.execute(
            "UPDATE pull_requests SET github_comment_id = %s, commented_at = %s WHERE id = %s",
            [comment_id, row.updated_at, row.id],
        )


def _clean(text: str | None) -> str | None:
    # PostgreSQL cannot store the NUL character in a text.
    return None if text is None else text.replace("\0", "")
