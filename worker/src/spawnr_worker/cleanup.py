"""The clean-up check. It finds copies that nobody needs any more.

The events from GitHub normally delete the copies of a closed PR. This check is for
everything they miss: lost events, copies that nobody uses, and leftovers.
"""

from collections import defaultdict
from collections.abc import Callable

from spawnr_worker.copies import CopyManager
from spawnr_worker.errors import SpawnrError
from spawnr_worker.github import GitHubApp
from spawnr_worker.models import SIDES
from spawnr_worker.store import UNUSED_HOURS, PullRequestRow, Store

Log = Callable[[str], None]


def clean_up(store: Store, github: GitHubApp, manager: CopyManager, log: Log) -> None:
    # The namespaces are read first. A PR that is saved after that cannot be mistaken
    # for a missing one.
    namespaces = set(manager.list_namespaces())
    _close_missed(store, github, log)
    rows = store.all_pull_requests()
    unused = store.unused_pull_requests()
    for row in rows:
        own = namespaces_of(row) & namespaces
        namespaces -= own
        if not own:
            continue
        reason = None
        if not row.is_open:
            reason = "the PR is closed"
        elif row.id in unused:
            reason = f"nobody used them for {UNUSED_HOURS} hours"
        if reason and store.add_delete_job(row.id):
            log(f"Clean-up: the copies of PR {row.number} will be deleted, because {reason}")
    for name in sorted(namespaces):
        log(f"Clean-up: deleting {name}, because it belongs to no PR")
        manager.delete_namespace(name)


def namespaces_of(row: PullRequestRow) -> set[str]:
    return {row.pull_request.namespace(side) for side in SIDES}


def _close_missed(store: Store, github: GitHubApp, log: Log) -> None:
    """Asks GitHub which PRs are still open. One question for each repository."""
    projects: defaultdict[tuple[int, str], list[PullRequestRow]] = defaultdict(list)
    for row in store.all_pull_requests():
        if row.is_open:
            projects[(row.installation_id, row.repository)].append(row)
    for (installation_id, name), rows in projects.items():
        try:
            repository = github.repository(installation_id, name)
            open_numbers = repository.open_numbers()
            for row in rows:
                # A new PR can be missing in GitHub's list for a moment, so ask again.
                if row.number in open_numbers or not repository.is_closed(row.number):
                    continue
                if store.mark_closed(row):
                    log(f"Clean-up: PR {row.number} was closed, but the event never arrived")
        except SpawnrError as error:
            # The other repositories and the other checks do not depend on this answer.
            log(f"Clean-up: could not ask which PRs of {name} are open. {error}")
