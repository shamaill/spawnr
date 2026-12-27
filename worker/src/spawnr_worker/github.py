"""Everything the worker asks GitHub, as the GitHub App.

The App signs a short proof with its private key and gets a token in return. The
token works for one hour and, here, only for one repository.
"""

import json
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import jwt
import urllib3
from urllib3.exceptions import HTTPError

from spawnr_worker.config import GitHubConfig
from spawnr_worker.errors import SpawnrError
from spawnr_worker.models import check_commit

GITHUB_API = "https://api.github.com"
BUILD_WORKFLOW = "spawnr-build.yml"
# Hidden in the comment, so the worker can find its own comment again.
COMMENT_MARKER = "<!-- spawnr -->"

_TIMEOUT = urllib3.Timeout(connect=10, read=30)
# A token is replaced this many seconds before it stops working.
_TOKEN_MARGIN = 300
_TOKEN_LIFETIME = 3600
# Two files for each PR. The limit only keeps the memory small.
_MAX_FILES = 100


class GitHubError(SpawnrError):
    """GitHub refused a request or could not be reached."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class BeforeVersion:
    commit: str
    note: str | None


class GitHubApp:
    """Signs in as the App and hands out access to single repositories."""

    def __init__(self, config: GitHubConfig, api: str = GITHUB_API) -> None:
        self._config = config
        self._api = api
        self._http = urllib3.PoolManager(timeout=_TIMEOUT, retries=False)
        self._tokens: dict[tuple[int, str], tuple[str, float]] = {}
        # A commit never changes, so its files are read only once. A comparison and a
        # reset then also work while GitHub cannot be reached.
        self._files: dict[tuple[str, str, str], str] = {}
        self._commits: set[tuple[str, str]] = set()

    def repository(self, installation_id: int, name: str) -> "Repository":
        return Repository(self, installation_id, name)

    @property
    def app_id(self) -> int:
        return self._config.app_id

    def request(
        self,
        method: str,
        path: str,
        token: str,
        body: dict[str, Any] | None = None,
        accept: str = "application/vnd.github+json",
    ) -> bytes:
        headers = {
            "Accept": accept,
            "Authorization": f"Bearer {token}",
            "User-Agent": "spawnr-worker",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        content = None if body is None else json.dumps(body)
        try:
            response = self._http.request(method, self._api + path, body=content, headers=headers)
        except HTTPError as error:
            raise GitHubError(f"GitHub could not be reached ({type(error).__name__}).") from error
        if response.status >= 300:
            raise GitHubError(
                f"GitHub answered {response.status} to {method} {path}: {_message(response.data)}",
                response.status,
            )
        return response.data

    def known_file(self, repository: str, commit: str, path: str) -> str | None:
        return self._files.get((repository, commit, path))

    def remember_file(self, repository: str, commit: str, path: str, text: str) -> None:
        if len(self._files) >= _MAX_FILES:
            self._files.pop(next(iter(self._files)))
        self._files[(repository, commit, path)] = text

    def knows_commit(self, repository: str, commit: str) -> bool:
        return (repository, commit) in self._commits

    def remember_commit(self, repository: str, commit: str) -> None:
        self._commits.add((repository, commit))

    def token_for(self, installation_id: int, repository: str) -> str:
        key = (installation_id, repository)
        token, expires = self._tokens.get(key, ("", 0.0))
        if time.time() > expires - _TOKEN_MARGIN:
            answer = self.request(
                "POST",
                f"/app/installations/{installation_id}/access_tokens",
                self._sign_in(),
                {"repositories": [repository.split("/")[1]]},
            )
            token, expires = json.loads(answer)["token"], time.time() + _TOKEN_LIFETIME
            self._tokens[key] = (token, expires)
        return token

    def _sign_in(self) -> str:
        now = int(time.time())
        # One minute earlier, because the clocks of two computers are never equal.
        claims = {"iat": now - 60, "exp": now + 540, "iss": str(self._config.app_id)}
        return jwt.encode(claims, self._config.private_key, algorithm="RS256")


class Repository:
    """One repository on GitHub. Reads files in the same way as a local clone."""

    def __init__(self, app: GitHubApp, installation_id: int, name: str) -> None:
        self._app = app
        self._installation_id = installation_id
        self._name = name

    # Files

    def require_commit(self, commit: str) -> None:
        if not self._app.knows_commit(self._name, commit):
            self._get(f"/git/commits/{check_commit(commit)}")
            self._app.remember_commit(self._name, commit)

    def read_file(self, commit: str, path: str) -> str:
        text = self._app.known_file(self._name, commit, path)
        if text is None:
            text = self._download_file(commit, path)
            self._app.remember_file(self._name, commit, path, text)
        return text

    def _download_file(self, commit: str, path: str) -> str:
        try:
            content = self._request(
                "GET",
                f"/contents/{quote(path)}?ref={check_commit(commit)}",
                accept="application/vnd.github.raw+json",
            )
        except GitHubError as error:
            if error.status == 404:
                raise GitHubError(f"Commit {commit} has no file {path}.", 404) from error
            raise
        try:
            return content.decode("utf-8")
        except UnicodeDecodeError as error:
            raise GitHubError(f"The file {path} in commit {commit} is not UTF-8 text.") from error

    # The Before version

    def find_before(self, number: int, after: str) -> BeforeVersion:
        """The merge base: the commit where the PR branch left its target branch.
        If it has no images, the newest commit of main that has some."""
        base = self._get(f"/pulls/{number}")["base"]
        comparison = self._get(f"/compare/{quote(base['ref'], safe='')}...{check_commit(after)}")
        merge_base = check_commit(comparison["merge_base_commit"]["sha"])
        if self._find_build(f"head_sha={merge_base}"):
            return BeforeVersion(merge_base, None)

        main = base["repo"]["default_branch"]
        newest = self._find_build(f"event=push&branch={quote(main, safe='')}")
        if newest is None:
            raise GitHubError(
                f"Neither the commit this PR started from nor any commit on {main} has images. "
                f"Add the build workflow to {main} and wait until it has finished."
            )
        note = (
            f"This PR started from {merge_base[:7]}, which has no images. "
            f"Before shows {newest[:7]} instead, the newest built commit on {main}."
        )
        return BeforeVersion(newest, note)

    def _find_build(self, search: str) -> str | None:
        """The commit of the newest successful build. Its images have the same tag."""
        runs = self._get(
            f"/actions/workflows/{BUILD_WORKFLOW}/runs?status=success&per_page=1&{search}"
        )["workflow_runs"]
        return check_commit(runs[0]["head_sha"]) if runs else None

    # Open or closed

    def open_numbers(self) -> set[int]:
        """The numbers of all open PRs."""
        numbers: set[int] = set()
        page = 1
        while True:
            found = self._get(f"/pulls?state=open&per_page=100&page={page}")
            numbers.update(int(pull_request["number"]) for pull_request in found)
            if len(found) < 100:
                return numbers
            page += 1

    def is_closed(self, number: int) -> bool:
        return bool(self._get(f"/pulls/{number}")["state"] == "closed")

    # The comment

    def save_comment(self, number: int, comment_id: int | None, text: str) -> int:
        """Edits Spawnr's comment on a PR, or writes it if there is none yet."""
        body = {"body": f"{COMMENT_MARKER}\n{text}"}
        # Also look on GitHub: the worker can stop after it wrote the comment, but
        # before it saved the ID.
        existing = comment_id or self._find_comment(number)
        if existing is not None:
            try:
                self._request("PATCH", f"/issues/comments/{existing}", body)
                return existing
            except GitHubError as error:
                # Somebody deleted the comment, so write a new one.
                if error.status != 404:
                    raise
        answer = json.loads(self._request("POST", f"/issues/{number}/comments", body))
        return int(answer["id"])

    def _find_comment(self, number: int) -> int | None:
        for comment in self._get(f"/issues/{number}/comments?per_page=100"):
            # Anybody can copy the marker, so check who wrote the comment too.
            author = comment.get("performed_via_github_app") or {}
            if author.get("id") == self._app.app_id and COMMENT_MARKER in (comment["body"] or ""):
                return int(comment["id"])
        return None

    def _get(self, path: str) -> Any:
        return json.loads(self._request("GET", path))

    def _request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        accept: str = "application/vnd.github+json",
    ) -> bytes:
        token = self._app.token_for(self._installation_id, self._name)
        return self._app.request(method, f"/repos/{self._name}{path}", token, body, accept)


def _message(answer: bytes) -> str:
    try:
        return str(json.loads(answer)["message"])
    except (ValueError, KeyError, TypeError):
        return "no explanation"
