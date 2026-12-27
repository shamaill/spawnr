"""The pull request and its two copies, with the names they get in the cluster."""

import hashlib
import re
from dataclasses import dataclass
from typing import Literal

from spawnr_worker.errors import SpawnrError

Side = Literal["before", "after"]
SIDES: tuple[Side, Side] = ("before", "after")

_REPOSITORY = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}")
_COMMIT = re.compile(r"[0-9a-f]{40}")
# The highest number that fits in the "number" column of Spawnr's database.
_MAX_NUMBER = 2_147_483_647


class InputError(SpawnrError):
    """A repository, PR number or commit has the wrong form."""


def check_commit(commit: str) -> str:
    """Only full commit IDs, because the images are tagged with them."""
    if not _COMMIT.fullmatch(commit):
        raise InputError(f'A commit must be a full 40-character commit ID, but it is "{commit}".')
    return commit


@dataclass(frozen=True)
class PullRequest:
    repository: str
    number: int
    # The ID from the projects table. It is empty for copies that are made by hand
    # with the command, because they belong to no project.
    saved_project_id: str = ""

    def __post_init__(self) -> None:
        if not _REPOSITORY.fullmatch(self.repository):
            raise InputError(f'A repository must look like owner/name, not "{self.repository}".')
        if not 1 <= self.number <= _MAX_NUMBER:
            raise InputError(f"A PR number must be 1 or higher, but it is {self.number}.")

    @property
    def is_made_by_hand(self) -> bool:
        return not self.saved_project_id

    @property
    def project_id(self) -> str:
        # Without a saved ID, a hash keeps two repositories with the same PR number
        # apart. It also keeps copies made by hand away from those of real PRs.
        return (
            self.saved_project_id
            or hashlib.sha256(self.repository.lower().encode()).hexdigest()[:8]
        )

    def namespace(self, side: Side) -> str:
        return f"spawnr-{self.project_id}-pr-{self.number}-{side}"

    def image(self, service: str, commit: str) -> str:
        # Image names must be lower case, but GitHub names can have capitals.
        return f"ghcr.io/{self.repository.lower()}-{service}:{commit}"


@dataclass(frozen=True)
class Commits:
    before: str
    after: str

    def __post_init__(self) -> None:
        check_commit(self.before)
        check_commit(self.after)

    def for_side(self, side: Side) -> str:
        return self.before if side == "before" else self.after


@dataclass(frozen=True)
class Copy:
    """One running version of the app."""

    pull_request: PullRequest
    side: Side
    commit: str

    @property
    def namespace(self) -> str:
        return self.pull_request.namespace(self.side)

    def image(self, service: str) -> str:
        return self.pull_request.image(service, self.commit)
