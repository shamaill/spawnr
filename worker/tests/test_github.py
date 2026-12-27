"""The requests to GitHub, answered by a small local server."""

import base64
import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from spawnr_worker.config import ConfigError, GitHubConfig, load_github_config
from spawnr_worker.github import COMMENT_MARKER, GitHubApp, GitHubError, Repository

BASE, NEWEST, HEAD = "a" * 40, "d" * 40, "b" * 40
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(
    serialization.Encoding.PEM,
    serialization.PrivateFormat.TraditionalOpenSSL,
    serialization.NoEncryption(),
).decode()
BUILDS = "/repos/student/food/actions/workflows/spawnr-build.yml/runs?status=success&per_page=1"
PULL = {"base": {"ref": "release/1", "repo": {"default_branch": "main"}}}


class FakeServer(ThreadingHTTPServer):
    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), Handler)
        self.answers: dict[str, tuple[int, Any]] = {
            "POST /app/installations/7/access_tokens": (201, {"token": "short-lived"})
        }
        self.requests: list[tuple[str, str, Any]] = []

    def paths(self) -> list[str]:
        return [name for name, _, _ in self.requests]


class Handler(BaseHTTPRequestHandler):
    server: FakeServer

    def _answer(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        name = f"{self.command} {self.path}"
        token = self.headers["Authorization"].removeprefix("Bearer ")
        self.server.requests.append((name, token, json.loads(body) if body else None))
        status, answer = self.server.answers.get(name, (404, {"message": "Not Found"}))
        content = answer.encode() if isinstance(answer, str) else json.dumps(answer).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    do_GET = do_POST = do_PATCH = _answer

    def log_message(self, format: str, *args: Any) -> None:
        pass


@pytest.fixture
def server() -> Iterator[FakeServer]:
    with FakeServer() as server:
        thread = threading.Thread(target=server.serve_forever, args=(0.01,))
        thread.start()
        yield server
        server.shutdown()
        thread.join()


@pytest.fixture
def repository(server: FakeServer) -> Repository:
    app = GitHubApp(GitHubConfig(12, PEM), f"http://127.0.0.1:{server.server_port}")
    return app.repository(7, "student/food")


def test_signs_in_as_the_app_and_uses_one_token(server: FakeServer, repository: Repository) -> None:
    for file, text in {"spawnr.yml": "version: 1", "seed.sql": "SELECT 1"}.items():
        server.answers[f"GET /repos/student/food/contents/{file}?ref={BASE}"] = (200, text)

    assert repository.read_file(BASE, "spawnr.yml") == "version: 1"
    assert repository.read_file(BASE, "seed.sql") == "SELECT 1"

    (_, proof, body), first, second = server.requests
    assert jwt.decode(proof, KEY.public_key(), algorithms=["RS256"])["iss"] == "12"
    assert body == {"repositories": ["food"]}
    assert first[1] == second[1] == "short-lived"


def test_known_files_and_commits_need_no_connection(server: FakeServer) -> None:
    app = GitHubApp(GitHubConfig(12, PEM), f"http://127.0.0.1:{server.server_port}")
    server.answers[f"GET /repos/student/food/contents/spawnr.yml?ref={BASE}"] = (200, "version: 1")
    server.answers[f"GET /repos/student/food/git/commits/{HEAD}"] = (200, {})
    app.repository(7, "student/food").read_file(BASE, "spawnr.yml")
    app.repository(7, "student/food").require_commit(HEAD)

    app._api = "http://127.0.0.1:1"  # Nothing answers here.
    assert app.repository(7, "student/food").read_file(BASE, "spawnr.yml") == "version: 1"
    app.repository(7, "student/food").require_commit(HEAD)
    # Another repository or commit never gets the remembered file.
    for name, commit in (("student/other", BASE), ("student/food", HEAD)):
        with pytest.raises(GitHubError, match="could not be reached"):
            app.repository(7, name).read_file(commit, "spawnr.yml")


def test_explains_a_missing_file(repository: Repository) -> None:
    with pytest.raises(GitHubError, match=f"Commit {BASE} has no file spawnr.yml"):
        repository.read_file(BASE, "spawnr.yml")


def _answer_with_builds(server: FakeServer, builds: dict[str, list[str]]) -> None:
    server.answers["GET /repos/student/food/pulls/3"] = (200, PULL)
    server.answers[f"GET /repos/student/food/compare/release%2F1...{HEAD}"] = (
        200,
        {"merge_base_commit": {"sha": BASE}},
    )
    for search, commits in builds.items():
        runs = {"workflow_runs": [{"head_sha": commit} for commit in commits]}
        server.answers[f"GET {BUILDS}&{search}"] = (200, runs)


def test_before_is_the_merge_base(server: FakeServer, repository: Repository) -> None:
    _answer_with_builds(server, {f"head_sha={BASE}": [BASE]})
    before = repository.find_before(3, HEAD)
    assert (before.commit, before.note) == (BASE, None)


def test_before_falls_back_to_the_newest_build_with_a_note(
    server: FakeServer, repository: Repository
) -> None:
    _answer_with_builds(server, {f"head_sha={BASE}": [], "event=push&branch=main": [NEWEST]})
    before = repository.find_before(3, HEAD)
    assert before.commit == NEWEST
    assert before.note and "aaaaaaa, which has no images" in before.note


def test_explains_that_nothing_is_built(server: FakeServer, repository: Repository) -> None:
    _answer_with_builds(server, {f"head_sha={BASE}": [], "event=push&branch=main": []})
    with pytest.raises(GitHubError, match="Add the build workflow to main"):
        repository.find_before(3, HEAD)


COMMENTS = "/repos/student/food/issues/3/comments"


def test_edits_the_known_comment(server: FakeServer, repository: Repository) -> None:
    server.answers["PATCH /repos/student/food/issues/comments/9"] = (200, {})
    assert repository.save_comment(3, 9, "text") == 9
    assert server.requests[-1][2] == {"body": f"{COMMENT_MARKER}\ntext"}


def test_finds_its_own_comment_and_ignores_a_copied_marker(
    server: FakeServer, repository: Repository
) -> None:
    stranger = {"id": 1, "body": COMMENT_MARKER, "performed_via_github_app": None}
    own = {"id": 2, "body": f"{COMMENT_MARKER}\nold", "performed_via_github_app": {"id": 12}}
    server.answers[f"GET {COMMENTS}?per_page=100"] = (200, [stranger, own])
    server.answers["PATCH /repos/student/food/issues/comments/2"] = (200, {})
    assert repository.save_comment(3, None, "text") == 2


def test_writes_a_new_comment_when_the_old_one_was_deleted(
    server: FakeServer, repository: Repository
) -> None:
    server.answers[f"POST {COMMENTS}"] = (201, {"id": 10})
    assert repository.save_comment(3, 9, "text") == 10


def test_explains_that_github_is_not_reachable() -> None:
    # Port 9 is reserved and closed.
    app = GitHubApp(GitHubConfig(12, PEM), "http://127.0.0.1:9")
    with pytest.raises(GitHubError, match="could not be reached"):
        app.repository(7, "student/food").require_commit(BASE)


def test_reads_the_app_settings_and_hides_the_key() -> None:
    encoded = base64.b64encode(PEM.encode()).decode()
    config = load_github_config({"GITHUB_APP_ID": "12", "GITHUB_APP_PRIVATE_KEY_BASE64": encoded})
    assert config.private_key == PEM
    assert "PRIVATE KEY" not in repr(config)


@pytest.mark.parametrize(
    ("app_id", "key", "problem"),
    [("", "", "github:setup"), ("abc", "aGk=", "GITHUB_APP_ID"), ("12", "hidden!", "KEY_BASE64")],
)
def test_refuses_wrong_app_settings_without_showing_the_key(
    app_id: str, key: str, problem: str
) -> None:
    with pytest.raises(ConfigError, match=problem) as caught:
        load_github_config({"GITHUB_APP_ID": app_id, "GITHUB_APP_PRIVATE_KEY_BASE64": key})
    assert "hidden" not in str(caught.value)


def test_reads_every_page_of_open_pull_requests(server: FakeServer, repository: Repository) -> None:
    path = "GET /repos/student/food/pulls?state=open&per_page=100&page="
    server.answers[f"{path}1"] = (200, [{"number": number} for number in range(1, 101)])
    server.answers[f"{path}2"] = (200, [{"number": 101}])

    assert repository.open_numbers() == set(range(1, 102))


def test_asks_whether_one_pull_request_is_closed(
    server: FakeServer, repository: Repository
) -> None:
    server.answers["GET /repos/student/food/pulls/1"] = (200, {"state": "closed"})
    server.answers["GET /repos/student/food/pulls/2"] = (200, {"state": "open"})

    assert repository.is_closed(1)
    assert not repository.is_closed(2)
