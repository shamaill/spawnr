"""The rules that protect other clusters and namespaces. No cluster is needed."""

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import yaml

from spawnr_worker.cli import main
from spawnr_worker.cluster import Cluster, ClusterError, WrongClusterError
from spawnr_worker.manifests import MANAGED_BY_LABEL


def _kubeconfig(folder: Path, context: str, server: str = "https://127.0.0.1:6550") -> Path:
    content = {
        "apiVersion": "v1",
        "kind": "Config",
        "current-context": context,
        "clusters": [{"name": "c", "cluster": {"server": server}}],
        "users": [{"name": "u", "user": {}}],
        "contexts": [
            {"name": name, "context": {"cluster": "c", "user": "u"}}
            for name in ("k3d-spawnr", "minikube", "k3d-other")
        ],
    }
    path = folder / "kubeconfig.yaml"
    path.write_text(yaml.safe_dump(content))
    return path


@pytest.mark.parametrize("context", ["minikube", "k3d-other"])
def test_refuses_every_other_context(tmp_path: Path, context: str) -> None:
    with pytest.raises(WrongClusterError, match=f'Refused: the Kubernetes context is "{context}"'):
        Cluster.connect(_kubeconfig(tmp_path, context))


def test_refuses_the_right_name_on_another_computer(tmp_path: Path) -> None:
    kubeconfig = _kubeconfig(tmp_path, "k3d-spawnr", "https://cluster.example.com")
    with pytest.raises(WrongClusterError, match=r"points at cluster\.example\.com"):
        Cluster.connect(kubeconfig)


def test_refuses_to_run_inside_a_cluster_that_is_not_there(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("KUBERNETES_SERVICE_HOST", raising=False)
    with pytest.raises(WrongClusterError, match="does not run in a cluster"):
        Cluster.connect_inside()


def test_accepts_the_local_spawnr_cluster(tmp_path: Path) -> None:
    assert Cluster.connect(_kubeconfig(tmp_path, "k3d-spawnr"))


def test_explains_a_missing_or_broken_access_file(tmp_path: Path) -> None:
    with pytest.raises(WrongClusterError, match="cluster:create"):
        Cluster.connect(tmp_path / "missing.yaml")
    broken = tmp_path / "broken.yaml"
    broken.write_text("a: [")
    with pytest.raises(WrongClusterError, match="not a valid kubeconfig"):
        Cluster.connect(broken)


def test_the_command_refuses_another_context(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("SPAWNR_KUBECONFIG", str(_kubeconfig(tmp_path, "minikube")))

    assert main(["delete", "--repo", "student/food", "--pr", "1"]) == 1
    assert 'Refused: the Kubernetes context is "minikube"' in capsys.readouterr().err


@pytest.mark.parametrize("labels", [None, {}, {MANAGED_BY_LABEL: "Helm"}])
def test_never_deletes_a_namespace_without_the_label(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, labels: dict[str, str] | None
) -> None:
    cluster = Cluster.connect(_kubeconfig(tmp_path, "k3d-spawnr"))
    metadata = SimpleNamespace(labels=labels, uid="1", deletion_timestamp=None)
    deleted: list[Any] = []
    core = SimpleNamespace(
        read_namespace=lambda _: SimpleNamespace(metadata=metadata),
        delete_namespace=lambda *_, **__: deleted.append(1),
    )
    monkeypatch.setattr(cluster, "_core", core)

    with pytest.raises(ClusterError, match="Refused to delete"):
        cluster.delete_namespace("someone-elses")
    assert deleted == []
