"""The `spawnr-worker` command.

`run` does the jobs of real pull requests. `create`, `reset` and `delete` manage
copies by hand, without GitHub and without Spawnr's database.
"""

import argparse
import os
import signal
import sys
import time
from collections.abc import Sequence
from pathlib import Path
from types import FrameType

from spawnr_worker.cluster import Cluster
from spawnr_worker.config import ClusterConfig, load_cluster_config, load_config, load_github_config
from spawnr_worker.copies import CopyError, CopyManager, read_app_source
from spawnr_worker.errors import SpawnrError
from spawnr_worker.github import GitHubApp
from spawnr_worker.models import SIDES, Commits, PullRequest
from spawnr_worker.runner import Runner, run_forever
from spawnr_worker.source import LocalClone
from spawnr_worker.store import Store

LOG_FOLDER = Path(".local/logs")


def main(arguments: Sequence[str] | None = None) -> int:
    options = _build_parser().parse_args(arguments)
    if options.command == "run":
        return _work()
    try:
        _run(options)
    except CopyError as error:
        folder = _save_logs(error)
        print(f"\nError: {error}\nThe logs are in {folder}", file=sys.stderr)
        return 1
    except SpawnrError as error:
        print(f"\nError: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nStopped. Run delete to remove what was already created.", file=sys.stderr)
        return 130
    return 0


def _work() -> int:
    # Python would end at once on SIGTERM, which "npm run dev" can send. The worker
    # must first give its job back.
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    try:
        settings = load_cluster_config(os.environ)
        database_url = load_config(os.environ).database_url
        github = GitHubApp(load_github_config(os.environ))
        cluster = _connect(settings)
        cluster.check_connection()
        run_forever(
            lambda: Store.connect(database_url),
            lambda store: Runner(
                store,
                github,
                lambda report: CopyManager(cluster, settings.base_url, report),
                _log,
            ),
            _log,
        )
    except SpawnrError as error:
        print(f"\nError: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        _log("Stopped")
        return 0


def _connect(settings: ClusterConfig) -> Cluster:
    return Cluster.connect_inside() if settings.is_inside else Cluster.connect(settings.kubeconfig)


def _stop(_signal: int, _frame: FrameType | None) -> None:
    # npm and uv pass the signal on too, so it can arrive several times. A second
    # one must not interrupt the clean-up.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    raise KeyboardInterrupt


def _log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


def _build_parser() -> argparse.ArgumentParser:
    pull_request = argparse.ArgumentParser(add_help=False)
    pull_request.add_argument("--repo", required=True, help="GitHub repository, as owner/name")
    pull_request.add_argument("--pr", required=True, type=int, help="PR number")

    versions = argparse.ArgumentParser(add_help=False)
    versions.add_argument("--before", required=True, help="full commit ID of the Before version")
    versions.add_argument("--after", required=True, help="full commit ID of the After version")
    versions.add_argument(
        "--clone", required=True, type=Path, help="local clone to read spawnr.yml and seed.sql from"
    )

    parser = argparse.ArgumentParser(prog="spawnr-worker", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run", help="do the jobs of real pull requests until stopped")
    commands.add_parser("create", parents=[pull_request, versions], help="start both copies")
    commands.add_parser("reset", parents=[pull_request, versions], help="restore the test data")
    commands.add_parser("delete", parents=[pull_request], help="delete both copies")
    return parser


def _run(options: argparse.Namespace) -> None:
    pull_request = PullRequest(options.repo, options.pr)
    settings = load_cluster_config(os.environ)
    started = time.monotonic()

    def report(message: str) -> None:
        print(f"[{time.monotonic() - started:4.0f} s] {message}", flush=True)

    if options.command == "delete":
        manager = CopyManager(_connect(settings), settings.base_url, report)
        report("Both copies are gone" if manager.delete(pull_request) else "Nothing to delete")
        return

    # Read the files first, so a mistake in them is found before anything starts.
    commits = Commits(options.before, options.after)
    source = read_app_source(LocalClone(options.clone), commits)
    manager = CopyManager(_connect(settings), settings.base_url, report)
    if options.command == "reset":
        manager.reset(pull_request, commits, source)
        report("Both copies have fresh data")
        return
    addresses = manager.create(pull_request, commits, source)
    report("Both copies are ready")
    for side in SIDES:
        print(f"{side.capitalize():6}  {addresses[side]}")


def _save_logs(error: CopyError) -> Path:
    folder = LOG_FOLDER / error.namespace
    folder.mkdir(parents=True, exist_ok=True)
    for old_log in folder.glob("*.log"):
        old_log.unlink()
    for service, text in error.logs.items():
        (folder / f"{service}.log").write_text(text, encoding="utf-8")
    return folder
