"""The order of the steps, with a fake cluster that only writes down the calls."""

from collections.abc import Sequence
from typing import Any

import pytest
from test_inputs import VALID_YAML

from spawnr_worker import copies
from spawnr_worker.app_config import parse_app_config
from spawnr_worker.cluster import ClusterError
from spawnr_worker.config import load_cluster_config
from spawnr_worker.copies import AppSource, CopyError, CopyManager
from spawnr_worker.errors import SpawnrError
from spawnr_worker.manifests import BY_HAND_LABEL, COMMIT_LABEL, namespace, public_address
from spawnr_worker.models import Commits, Copy, PullRequest

PULL_REQUEST = PullRequest("student/food", 7)
COMMITS = Commits("a" * 40, "b" * 40)
SOURCE = AppSource(parse_app_config(VALID_YAML), "SELECT 1;")


class FakeCluster:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.namespaces: dict[str, dict[str, str]] = {}
        self.failing_job: str | None = None

    def _note(self, namespace: str, text: str) -> None:
        self.calls.append((namespace.rsplit("-", 1)[1], text))

    def namespace_labels(self, name: str) -> dict[str, str] | None:
        return self.namespaces.get(name)

    def create_namespace(self, manifest: dict[str, Any]) -> None:
        metadata = manifest["metadata"]
        self.namespaces[metadata["name"]] = metadata["labels"]
        self._note(metadata["name"], "namespace")

    def delete_namespace(self, name: str) -> bool:
        return self.namespaces.pop(name, None) is not None

    def create(self, namespace: str, manifests: Sequence[dict[str, Any]]) -> None:
        for manifest in manifests:
            text = f"{manifest['kind']} {manifest['metadata']['name']}"
            if manifest["kind"] == "Job":
                container = manifest["spec"]["template"]["spec"]["containers"][0]
                text += f" {container['image'][-1]}"
            self._note(namespace, text)

    def wait_for_deployment(self, namespace: str, name: str) -> None:
        self._note(namespace, f"wait {name}")

    def stop_deployment(self, namespace: str, name: str) -> None:
        self._note(namespace, f"stop {name}")

    def start_deployment(self, namespace: str, name: str) -> None:
        self._note(namespace, f"start {name}")

    def delete_job(self, namespace: str, name: str) -> None:
        pass

    def wait_for_job(self, namespace: str, name: str) -> None:
        if name == self.failing_job:
            raise ClusterError(f"{name} failed.")

    def run_in_pod(self, namespace: str, service: str, command: Sequence[str]) -> str:
        if "-t" in command:
            self._note(namespace, "read")
            return ""
        self._note(namespace, "seed" if "-f" in command else "empty database")
        return ""

    def read_logs(self, namespace: str) -> dict[str, str]:
        return {"migrate-after": "column does not exist"}


@pytest.fixture
def cluster() -> FakeCluster:
    return FakeCluster()


@pytest.fixture
def manager(cluster: FakeCluster, monkeypatch: pytest.MonkeyPatch) -> CopyManager:
    monkeypatch.setattr(copies, "wait_for_address", lambda *_: None)
    base_url = load_cluster_config({}).base_url
    return CopyManager(cluster, base_url, lambda _: None)  # type: ignore[arg-type]


def _steps(cluster: FakeCluster, side: str) -> list[str]:
    interesting = ("NetworkPolicy block-all", "Job", "seed", "empty", "stop", "start", "wait")
    return [text for s, text in cluster.calls if s == side and text.startswith(interesting)]


def test_create_follows_the_order_of_the_spec(manager: CopyManager, cluster: FakeCluster) -> None:
    addresses = manager.create(PULL_REQUEST, COMMITS, SOURCE)

    start = ["NetworkPolicy block-all", "wait database", "Job migrate-before a", "seed"]
    assert _steps(cluster, "before") == [*start, "wait backend", "wait frontend"]
    assert _steps(cluster, "after") == [
        *start,
        "Job migrate-after b",
        "wait backend",
        "wait frontend",
    ]
    assert addresses["after"] == f"http://{PULL_REQUEST.namespace('after')}.spawnr.localhost:8090"


def test_reset_fills_the_empty_database_while_the_backend_is_stopped(
    manager: CopyManager, cluster: FakeCluster
) -> None:
    manager.create(PULL_REQUEST, COMMITS, SOURCE)
    cluster.calls.clear()

    manager.reset(PULL_REQUEST, COMMITS, SOURCE)

    assert _steps(cluster, "after") == [
        "stop backend",
        "empty database",
        "Job migrate-before a",
        "seed",
        "Job migrate-after b",
        "start backend",
    ]


def test_reset_refuses_missing_copies_and_other_commits(
    manager: CopyManager, cluster: FakeCluster
) -> None:
    with pytest.raises(SpawnrError, match="Create the copies first"):
        manager.reset(PULL_REQUEST, COMMITS, SOURCE)

    manager.create(PULL_REQUEST, COMMITS, SOURCE)
    cluster.namespaces[PULL_REQUEST.namespace("after")][COMMIT_LABEL] = "c" * 40
    cluster.calls.clear()
    with pytest.raises(SpawnrError, match="runs commit c+"):
        manager.reset(PULL_REQUEST, COMMITS, SOURCE)
    assert cluster.calls == []


def test_a_failure_keeps_the_logs_and_can_be_repeated(
    manager: CopyManager, cluster: FakeCluster
) -> None:
    cluster.failing_job = "migrate-after"
    with pytest.raises(CopyError, match="The after copy failed: migrate-after failed") as caught:
        manager.create(PULL_REQUEST, COMMITS, SOURCE)
    assert caught.value.logs == {"migrate-after": "column does not exist"}

    cluster.failing_job = None
    manager.create(PULL_REQUEST, COMMITS, SOURCE)


def test_delete_can_run_twice(manager: CopyManager) -> None:
    manager.create(PULL_REQUEST, COMMITS, SOURCE)

    assert manager.delete(PULL_REQUEST) is True
    assert manager.delete(PULL_REQUEST) is False


def test_a_new_commit_replaces_after_and_resets_before(
    manager: CopyManager, cluster: FakeCluster
) -> None:
    manager.create(PULL_REQUEST, COMMITS, SOURCE)
    cluster.calls.clear()

    manager.replace_after(PULL_REQUEST, Commits("a" * 40, "c" * 40), SOURCE)

    assert manager.is_running(PULL_REQUEST, "after", "c" * 40)
    assert "Job migrate-after c" in _steps(cluster, "after")
    assert _steps(cluster, "before") == [
        "stop backend",
        "empty database",
        "Job migrate-before a",
        "seed",
        "start backend",
    ]


def test_after_is_not_replaced_without_a_matching_before(manager: CopyManager) -> None:
    with pytest.raises(SpawnrError, match="Create the copies first"):
        manager.replace_after(PULL_REQUEST, COMMITS, SOURCE)
    assert not manager.is_running(PULL_REQUEST, "before", COMMITS.before)


def test_reading_the_databases_changes_nothing(manager: CopyManager, cluster: FakeCluster) -> None:
    manager.create(PULL_REQUEST, COMMITS, SOURCE)
    cluster.calls.clear()

    assert manager.read_databases(PULL_REQUEST) == {"before": {}, "after": {}}
    assert cluster.calls == [("before", "read"), ("after", "read")]


@pytest.mark.parametrize("https", [True, False])
def test_only_https_addresses_ask_for_a_certificate(https: bool) -> None:
    address = public_address("copy.spawnr.example.com", SOURCE.config, https)
    annotations = address["metadata"]["annotations"]

    assert ("traefik.ingress.kubernetes.io/router.tls.certresolver" in annotations) is https


@pytest.mark.parametrize(("saved_id", "by_hand"), [("", "true"), ("3", "false")])
def test_marks_copies_that_were_made_by_hand(saved_id: str, by_hand: str) -> None:
    copy = Copy(PullRequest("student/food", 7, saved_id), "after", "b" * 40)

    assert namespace(copy)["metadata"]["labels"][BY_HAND_LABEL] == by_hand
