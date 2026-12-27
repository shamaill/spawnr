"""Everything that comes from outside: settings, PR details, spawnr.yml and Git."""

import subprocess
from pathlib import Path

import pytest

from spawnr_worker.app_config import AppConfigError, parse_app_config
from spawnr_worker.config import ConfigError, load_cluster_config
from spawnr_worker.models import Commits, InputError, PullRequest
from spawnr_worker.source import LocalClone, SourceError

# The same content as spawnr.yml in the demo app and in the spec.
VALID_YAML = """
version: 1
name: food-delivery
services:
  frontend:
    build: ./frontend
    port: 3000
  backend:
    build: ./backend
    port: 5000
    health: /api/health
database:
  type: postgres
  migrate: ["npm", "run", "migrate"]
  test_data: ./db/seed.sql
  ignore_columns: [created_at, updated_at]
"""


def test_builds_the_address_of_a_copy() -> None:
    base_url = load_cluster_config({}).base_url

    assert base_url.url_for("copy") == "http://copy.spawnr.localhost:8090"
    assert base_url.host_for("copy") == "copy.spawnr.localhost"
    assert base_url.connect_host("copy") == "localhost"


def test_a_real_domain_is_reached_by_its_own_name() -> None:
    base_url = load_cluster_config({"SPAWNR_BASE_URL": "https://spawnr.example.com"}).base_url

    assert base_url.connect_host("copy") == "copy.spawnr.example.com"
    assert base_url.url_for("copy") == "https://copy.spawnr.example.com"


def test_the_worker_uses_its_own_cluster_only_when_told_so() -> None:
    assert load_cluster_config({}).is_inside is False
    assert load_cluster_config({"SPAWNR_INSIDE_CLUSTER": "true"}).is_inside is True
    with pytest.raises(ConfigError, match="SPAWNR_INSIDE_CLUSTER"):
        load_cluster_config({"SPAWNR_INSIDE_CLUSTER": "yes"})


@pytest.mark.parametrize(
    "value", ["localhost:8090", "ftp://localhost", "http://", "http://x/path", "http://x:port"]
)
def test_refuses_a_wrong_base_url(value: str) -> None:
    with pytest.raises(ConfigError, match="SPAWNR_BASE_URL"):
        load_cluster_config({"SPAWNR_BASE_URL": value})


def test_names_are_valid_and_separate_for_each_repository() -> None:
    first = PullRequest("Student/Food", 1)
    second = PullRequest("student/other", 1)

    assert first.namespace("before") == f"spawnr-{first.project_id}-pr-1-before"
    assert first.namespace("before") != second.namespace("before")
    assert first.project_id == PullRequest("student/food", 1).project_id
    assert first.image("backend", "a" * 40) == f"ghcr.io/student/food-backend:{'a' * 40}"


@pytest.mark.parametrize("repository", ["food", "a/b/c", "../x", "a/b;rm", "-a/b", "a/b\n"])
def test_refuses_a_wrong_repository(repository: str) -> None:
    with pytest.raises(InputError, match="owner/name"):
        PullRequest(repository, 1)


@pytest.mark.parametrize("number", [0, -1, 2**31])
def test_refuses_a_wrong_pr_number(number: int) -> None:
    with pytest.raises(InputError, match="PR number"):
        PullRequest("a/b", number)


@pytest.mark.parametrize("commit", ["main", "abc123", "A" * 40, "--help", "a" * 40 + "\n"])
def test_refuses_anything_but_a_full_commit(commit: str) -> None:
    with pytest.raises(InputError, match="40-character"):
        Commits("a" * 40, commit)


def test_reads_the_demo_file() -> None:
    config = parse_app_config(VALID_YAML)

    assert config.services.backend.port == 5000
    assert config.database.migrate == ["npm", "run", "migrate"]
    assert config.database.test_data == "db/seed.sql"


@pytest.mark.parametrize(
    ("old", "new", "field"),
    [
        ("version: 1", "version: 2", "version"),
        ("port: 5000", 'port: "5000"', "services.backend.port"),
        ("port: 3000", "port: 70000", "services.frontend.port"),
        ("health: /api/health", "helth: /api/health", "services.backend.health"),
        ("type: postgres", "type: mysql", "database.type"),
        ('["npm", "run", "migrate"]', "npm run migrate", "database.migrate"),
        ("./db/seed.sql", "../secret.sql", "database.test_data"),
        ("./db/seed.sql", "/etc/passwd", "database.test_data"),
    ],
)
def test_names_the_wrong_field(old: str, new: str, field: str) -> None:
    with pytest.raises(AppConfigError, match=field):
        parse_app_config(VALID_YAML.replace(old, new))


@pytest.mark.parametrize("text", ["", "- a", "a: [", "!!python/object:os.system {}"])
def test_refuses_a_file_that_is_not_a_yaml_mapping(text: str) -> None:
    with pytest.raises(AppConfigError, match=r"spawnr\.yml"):
        parse_app_config(text)


def _git(folder: Path, *arguments: str) -> str:
    identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"]
    command = ["git", "-C", str(folder), *identity, *arguments]
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()


def test_reads_an_exact_commit_without_changing_the_clone(tmp_path: Path) -> None:
    _git(tmp_path, "init", "--quiet")
    file = tmp_path / "seed.sql"
    file.write_text("old")
    _git(tmp_path, "add", ".")
    _git(tmp_path, "commit", "--quiet", "-m", "one")
    first = _git(tmp_path, "rev-parse", "HEAD")
    file.write_text("not committed")

    clone = LocalClone(tmp_path)

    assert clone.read_file(first, "seed.sql") == "old"
    assert file.read_text() == "not committed"
    with pytest.raises(SourceError, match="has no file"):
        clone.read_file(first, "missing.sql")
    with pytest.raises(SourceError, match="is not in the clone"):
        clone.require_commit("0" * 40)
