"""The text of Spawnr's comment on a pull request.

It says what is running and where. It never says whether the code is right.
"""

import re

from spawnr_worker.store import MAX_RUNNING, PullRequestRow

_MAX_ERROR = 1500


def render_comment(row: PullRequestRow) -> str:
    return "\n\n".join(["### Spawnr", *_describe(row)])


def _describe(row: PullRequestRow) -> list[str]:
    after = f"`{row.after_sha[:7]}`"
    match row.status:
        case "building":
            # GitHub sends no event when it does not start the build, so Spawnr cannot
            # notice this itself.
            return [
                f"Building the images of {after}.",
                "If this does not change for a long time, check whether the PR has merge "
                "conflicts. GitHub does not start the build until they are resolved.",
            ]
        case "waiting":
            return [
                f"The images of {after} are built. The copies start soon.",
                f"At most {MAX_RUNNING} PRs run at the same time. If all places are taken, this "
                "PR starts when one becomes free.",
            ]
        case "starting":
            return [f"Starting the Before and After copies for {after}."]
        case "ready":
            return _describe_ready(row)
        case "failed":
            return _describe_failure(row)
        case "deleted":
            parts = ["Both copies are deleted."]
            if row.is_open:
                parts.append("You can start them again on the page of this PR in Spawnr.")
            return parts
    raise ValueError(f"Unknown status: {row.status}")


def _describe_ready(row: PullRequestRow) -> list[str]:
    before = f"`{(row.before_sha or '')[:7]}`"
    parts = [
        "Both copies are ready. They start with the same test data.",
        "| Copy | Commit | Address |\n"
        "| --- | --- | --- |\n"
        f"| Before | {before} | {row.before_url} |\n"
        f"| After | `{row.after_sha[:7]}` | {row.after_url} |",
    ]
    if row.before_note:
        parts.append(f"Note: {row.before_note}")
    if re.search(r"\.localhost(:\d+)?$", row.after_url or ""):
        parts.append("These addresses only work on the computer that runs Spawnr.")
    return parts


def _describe_failure(row: PullRequestRow) -> list[str]:
    error = row.error or "Unknown error"
    if len(error) > _MAX_ERROR:
        error = f"{error[:_MAX_ERROR]}..."
    # The text can come from the PR, for example from a wrong spawnr.yml. In a code
    # block it cannot mention people or add links. The fence must be longer than
    # any fence inside the text.
    longest = max((len(ticks) for ticks in re.findall(r"`+", error)), default=0)
    fence = "`" * max(3, longest + 1)
    parts = [
        f"The copies for `{row.after_sha[:7]}` could not be started.",
        f"{fence}text\n{error}\n{fence}",
    ]
    link = re.search(
        rf"https://github\.com/{re.escape(row.repository)}/actions/runs/\d+", error, re.IGNORECASE
    )
    if link:
        parts.append(f"[Open the build]({link.group()})")
    return parts
