"""Creates, resets and deletes the Before and After copies of a pull request.

The order follows section 5 of the spec. Both databases start with the Before
structure and the Before test data. Only then does the After copy get the PR's
own migrations, so both start with the same rows.
"""

import secrets
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Protocol

from spawnr_worker import manifests
from spawnr_worker.address import wait_for_address
from spawnr_worker.app_config import AppConfig, parse_app_config
from spawnr_worker.cluster import Cluster
from spawnr_worker.config import BaseUrl
from spawnr_worker.errors import SpawnrError
from spawnr_worker.models import SIDES, Commits, Copy, PullRequest, Side
from spawnr_worker.snapshot import Table, read_snapshot

APP_CONFIG_FILE = "spawnr.yml"
# Kubernetes refuses a ConfigMap above 1 MiB. The rest is room for its own fields.
MAX_SEED_BYTES = 1_000_000

Report = Callable[[str], None]


class CopyError(SpawnrError):
    """A copy could not be created or reset. Holds the logs that explain why."""

    def __init__(self, message: str, namespace: str, side: Side, logs: dict[str, str]) -> None:
        super().__init__(message)
        self.namespace = namespace
        self.side = side
        self.logs = logs


class CodeReader(Protocol):
    """Reads files of an exact commit, from GitHub or from a local clone."""

    def require_commit(self, commit: str) -> None: ...

    def read_file(self, commit: str, path: str) -> str: ...


@dataclass(frozen=True)
class AppSource:
    """What the Before commit says about how to run the app."""

    config: AppConfig
    seed: str


def read_app_source(code: CodeReader, commits: Commits) -> AppSource:
    code.require_commit(commits.after)
    config = parse_app_config(code.read_file(commits.before, APP_CONFIG_FILE))
    seed = code.read_file(commits.before, config.database.test_data)
    if len(seed.encode()) > MAX_SEED_BYTES:
        raise SpawnrError(f"The test data file is larger than {MAX_SEED_BYTES:,} bytes.")
    return AppSource(config, seed)


class CopyManager:
    def __init__(self, cluster: Cluster, base_url: BaseUrl, report: Report) -> None:
        self._cluster = cluster
        self._base_url = base_url
        self._report = report

    def create(
        self, pull_request: PullRequest, commits: Commits, source: AppSource
    ) -> dict[Side, str]:
        """Starts both copies and returns their addresses. Replaces old copies of
        the same PR, so it can simply be run again after a failure."""
        self.delete(pull_request)
        copies = _copies(pull_request, commits)
        for copy in copies:
            with self._keep_logs(copy):
                self._create_copy(copy, commits, source)
        return self._addresses(copies)

    def replace_after(
        self, pull_request: PullRequest, commits: Commits, source: AppSource
    ) -> dict[Side, str]:
        """Starts a new After copy and gives the Before copy fresh data, so both start
        with the same rows again. The Before copy must already run."""
        before, after = copies = _copies(pull_request, commits)
        self._require_running_copy(before)
        self._delete_copy(pull_request, "after")
        with self._keep_logs(after):
            self._create_copy(after, commits, source)
        with self._keep_logs(before):
            self._reset_copy(before, commits, source)
        return self._addresses(copies)

    def is_running(self, pull_request: PullRequest, side: Side, commit: str) -> bool:
        labels = self._cluster.namespace_labels(pull_request.namespace(side))
        return labels is not None and labels.get(manifests.COMMIT_LABEL) == commit

    def reset(self, pull_request: PullRequest, commits: Commits, source: AppSource) -> None:
        """Gives both copies the same fresh data again."""
        copies = _copies(pull_request, commits)
        for copy in copies:
            self._require_running_copy(copy)
        for copy in copies:
            with self._keep_logs(copy):
                self._reset_copy(copy, commits, source)

    def read_databases(self, pull_request: PullRequest) -> dict[Side, dict[str, Table]]:
        """The structure and all rows of both copies. Changes nothing."""
        snapshots = {}
        for side in SIDES:
            self._report(f"{side}: reading the database")
            snapshots[side] = read_snapshot(self._sql_runner(pull_request.namespace(side)))
        return snapshots

    def _sql_runner(self, namespace: str) -> Callable[[Sequence[str]], str]:
        def run(commands: Sequence[str]) -> str:
            return self._cluster.run_in_pod(namespace, "database", read_command(commands))

        return run

    def delete(self, pull_request: PullRequest) -> bool:
        """Deletes both copies. Returns False when there was nothing to delete."""
        # A list, not a generator: any() would stop after the first deleted copy.
        return any([self._delete_copy(pull_request, side) for side in SIDES])

    def list_namespaces(self) -> list[str]:
        """The namespaces of all copies, except those that were made by hand."""
        # "!=" also finds copies from before milestone 6, which do not have this label.
        return self._cluster.list_namespaces(
            f"{manifests.MANAGED_BY_LABEL}={manifests.MANAGED_BY},{manifests.BY_HAND_LABEL}!=true"
        )

    def delete_namespace(self, name: str) -> None:
        """For a namespace whose PR is not in the database any more."""
        self._cluster.delete_namespace(name)

    def _delete_copy(self, pull_request: PullRequest, side: Side) -> bool:
        namespace = pull_request.namespace(side)
        deleted = self._cluster.delete_namespace(namespace)
        if deleted:
            self._report(f"{side}: deleted {namespace}")
        return deleted

    def _addresses(self, copies: list[Copy]) -> dict[Side, str]:
        return {copy.side: self._base_url.url_for(copy.namespace) for copy in copies}

    def _create_copy(self, copy: Copy, commits: Commits, source: AppSource) -> None:
        name = copy.namespace
        self._report(f"{copy.side}: creating {name}")
        self._cluster.create_namespace(manifests.namespace(copy))
        # The policies come before the first pod, so no pod ever runs without them.
        self._cluster.create(name, manifests.limits_and_policies())

        self._report(f"{copy.side}: starting PostgreSQL")
        password = secrets.token_hex(16)
        self._cluster.create(name, manifests.database(password, source.seed))
        self._cluster.wait_for_deployment(name, "database")
        self._fill_database(copy, commits, source)

        self._report(f"{copy.side}: starting the backend")
        self._cluster.create(name, manifests.backend(copy, source.config))
        self._cluster.wait_for_deployment(name, "backend")

        self._report(f"{copy.side}: starting the frontend")
        self._cluster.create(name, manifests.frontend(copy, source.config))
        self._cluster.wait_for_deployment(name, "frontend")

        self._report(f"{copy.side}: opening the public address")
        host = self._base_url.host_for(name)
        https = self._base_url.scheme == "https"
        self._cluster.create(name, [manifests.public_address(host, source.config, https)])
        self._check_address(copy, source)

    def _reset_copy(self, copy: Copy, commits: Commits, source: AppSource) -> None:
        # The backend is stopped first, so nobody can save an order while the
        # database is only half filled.
        self._report(f"{copy.side}: stopping the backend")
        self._cluster.stop_deployment(copy.namespace, "backend")
        self._report(f"{copy.side}: emptying the database")
        self._empty_database(copy)
        self._fill_database(copy, commits, source)
        self._report(f"{copy.side}: starting the backend")
        self._cluster.start_deployment(copy.namespace, "backend")
        self._check_address(copy, source)

    def _fill_database(self, copy: Copy, commits: Commits, source: AppSource) -> None:
        self._migrate(copy, "before", commits, source)
        self._report(f"{copy.side}: loading the test data")
        # One transaction, so a mistake in the file leaves no half-loaded data.
        self._psql(copy, manifests.DATABASE_NAME, "--single-transaction", "-f", manifests.SEED_FILE)
        if copy.side == "after":
            self._migrate(copy, "after", commits, source)

    def _migrate(self, copy: Copy, version: Side, commits: Commits, source: AppSource) -> None:
        self._report(f"{copy.side}: running the {version} migrations")
        image = copy.pull_request.image("backend", commits.for_side(version))
        job = manifests.migration_job_name(version)
        self._cluster.delete_job(copy.namespace, job)
        self._cluster.create(
            copy.namespace, [manifests.migration_job(source.config, version, image)]
        )
        self._cluster.wait_for_job(copy.namespace, job)

    def _empty_database(self, copy: Copy) -> None:
        # Fixed names only, so no outside input becomes part of the SQL.
        name = manifests.DATABASE_NAME
        self._psql(
            copy,
            "postgres",
            "-c",
            f"DROP DATABASE IF EXISTS {name} WITH (FORCE)",
            "-c",
            f"CREATE DATABASE {name}",
        )

    def _psql(self, copy: Copy, database: str, *arguments: str) -> None:
        command = ["psql", "-U", manifests.DATABASE_USER, "-d", database]
        # Without ON_ERROR_STOP, psql continues after an error and reports success.
        command += ["--quiet", "-v", "ON_ERROR_STOP=1", *arguments]
        self._cluster.run_in_pod(copy.namespace, "database", command)

    def _check_address(self, copy: Copy, source: AppSource) -> None:
        for path in ("/", source.config.services.backend.health):
            wait_for_address(self._base_url, copy.namespace, path)

    def _require_running_copy(self, copy: Copy) -> None:
        labels = self._cluster.namespace_labels(copy.namespace)
        if labels is None:
            raise SpawnrError(f"There is no {copy.side} copy to reset. Create the copies first.")
        running_commit = labels.get(manifests.COMMIT_LABEL)
        if running_commit != copy.commit:
            raise SpawnrError(
                f"The {copy.side} copy runs commit {running_commit}, not {copy.commit}. "
                "Create the copies again to use other commits."
            )

    @contextmanager
    def _keep_logs(self, copy: Copy) -> Iterator[None]:
        """Adds the logs to an error. The copy itself stays, so it can be examined."""
        try:
            yield
        except SpawnrError as error:
            try:
                logs = self._cluster.read_logs(copy.namespace)
            except SpawnrError as log_error:
                # The first error matters more than the missing logs.
                logs = {"worker": f"The logs could not be read: {log_error}"}
            message = f"The {copy.side} copy failed: {error}"
            raise CopyError(message, copy.namespace, copy.side, logs) from error


def read_command(commands: Sequence[str]) -> list[str]:
    """psql prints only the values: no headers (-t), no table lines (-A) and no
    messages such as BEGIN (-q). -X ignores personal settings."""
    command = ["psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]
    command += ["-U", manifests.DATABASE_USER, "-d", manifests.DATABASE_NAME]
    return command + [part for text in commands for part in ("-c", text)]


def _copies(pull_request: PullRequest, commits: Commits) -> list[Copy]:
    return [Copy(pull_request, side, commits.for_side(side)) for side in SIDES]
