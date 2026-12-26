"""Reads files of an exact commit from a local clone.

`git show` reads from Git's own storage, so the branch and the files that are
checked out in the clone are neither used nor changed. This is only for copies
made by hand. For real PRs, the same files come from GitHub (see github.py).
"""

import subprocess
from pathlib import Path

from spawnr_worker.errors import SpawnrError
from spawnr_worker.models import check_commit


class SourceError(SpawnrError):
    """A commit or a file could not be read from the clone."""


class LocalClone:
    def __init__(self, path: Path) -> None:
        self._path = path.expanduser()
        if not self._path.is_dir():
            raise SourceError(f"There is no folder at {self._path}.")

    def require_commit(self, commit: str) -> None:
        result = self._git("cat-file", "-e", f"{check_commit(commit)}^{{commit}}")
        if result.returncode != 0:
            raise SourceError(f"Commit {commit} is not in the clone at {self._path}.")

    def read_file(self, commit: str, path: str) -> str:
        self.require_commit(commit)
        result = self._git("show", f"{commit}:{path}")
        if result.returncode != 0:
            raise SourceError(f"Commit {commit} has no file {path}.")
        try:
            return result.stdout.decode("utf-8")
        except UnicodeDecodeError as error:
            raise SourceError(f"The file {path} in commit {commit} is not UTF-8 text.") from error

    def _git(self, *arguments: str) -> subprocess.CompletedProcess[bytes]:
        try:
            return subprocess.run(
                ["git", "-C", str(self._path), *arguments],
                capture_output=True,
                timeout=30,
                check=False,
            )
        except FileNotFoundError as error:
            raise SourceError("Git is not installed.") from error
        except subprocess.TimeoutExpired as error:
            raise SourceError(f"Git did not answer in time for {self._path}.") from error
