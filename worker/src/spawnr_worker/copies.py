"""Creates, resets and deletes the Before and After copies of a pull request.

The order follows section 5 of the spec. Both databases start with the Before
structure and the Before test data. Only then does the After copy get the PR's
own migrations, so both start with the same rows.
"""

import secrets
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from spawnr_worker import manifests
from spawnr_worker.address import wait_for_address
from spawnr_worker.app_config import AppConfig, parse_app_config
from spawnr_worker.cluster import Cluster
from spawnr_worker.config import BaseUrl
from spawnr_worker.errors import SpawnrError
from spawnr_worker.models import SIDES, Commits, Copy, PullRequest, Side
from spawnr_worker.source import LocalClone

APP_CONFIG_FILE = "spawnr.yml"
# Kubernetes refuses a ConfigMap above 1 MiB. The rest is room for its own fields.
MAX_SEED_BYTES = 1_000_000

Report = Callable[[str], None]


class CopyError(SpawnrError):
    """A copy could not be created or reset. Holds the logs that explain why."""

    def __init__(self, message: str, namespace: str, logs: dict[str, str]) -> None:
        super().__init__(message)
        self.namespace = namespace
        self.logs = logs


@dataclass(frozen=True)
class AppSource:
    """What the Before commit says about how to run the app."""

    config: AppConfig
    seed: str


def read_app_source(clone: LocalClone, commits: Commits) -> AppSource:
    clone.require_commit(commits.after)
    config = parse_app_config(clone.read_file(commits.before, APP_CONFIG_FILE))
    seed = clone.read_file(commits.before, config.database.test_data)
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
        return {copy.side: self._base_url.url_for(copy.namespace) for copy in copies}

    def reset(self, pull_request: PullRequest, commits: Commits, source: AppSource) -> None:
        """Gives both copies the same fresh data again."""
        copies = _copies(pull_request, commits)
        for copy in copies:
            self._require_running_copy(copy)
        for copy in copies:
            with self._keep_logs(copy):
                self._reset_copy(copy, commits, source)

    def delete(self, pull_request: PullRequest) -> bool:
        """Deletes both copies. Returns False when there was nothing to delete."""
        deleted = False
        for side in SIDES:
            namespace = pull_request.namespace(side)
            if self._cluster.delete_namespace(namespace):
                self._report(f"{side}: deleted {namespace}")
                deleted = True
        return deleted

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
        self._cluster.create(name, [manifests.public_address(host, source.config)])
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
            raise CopyError(message, copy.namespace, logs) from error


def _copies(pull_request: PullRequest, commits: Commits) -> list[Copy]:
    return [Copy(pull_request, side, commits.for_side(side)) for side in SIDES]
