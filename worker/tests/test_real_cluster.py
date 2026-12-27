"""Proves milestone 2 on the real k3d cluster, with the demo app.

Run it with "npm run test:cluster". It needs the local cluster and the images of
both commits. It uses its own PR number and deletes its copies at the end. The
tests run from top to bottom and build on each other.
"""

import http.client
import json
import os
import subprocess
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from kubernetes import client

from spawnr_worker import cli
from spawnr_worker.cluster import Cluster, ClusterError
from spawnr_worker.comparison import compare
from spawnr_worker.config import load_cluster_config
from spawnr_worker.copies import CopyManager
from spawnr_worker.models import SIDES, PullRequest, Side

pytestmark = pytest.mark.cluster

ROOT = Path(__file__).parents[2]
CLONE = Path(os.environ.get("SPAWNR_TEST_CLONE", "~/Downloads/food-delivery-demo")).expanduser()
PULL_REQUEST = PullRequest("shamaill/food-delivery-demo", 9999)
PR_ARGUMENTS = ["--repo", PULL_REQUEST.repository, "--pr", str(PULL_REQUEST.number)]
FAMILY_BIRYANI = 1
MIB = 1024 * 1024

# Prints "open" or "closed" for one address. Runs with the Node.js of the demo app.
PROBE = """
const [host, port] = process.argv.slice(1);
const socket = require('net').connect({ host, port: Number(port), timeout: 4000 });
const end = (text) => { console.log(text); process.exit(0); };
socket.on('connect', () => end('open'));
socket.on('error', () => end('closed'));
socket.on('timeout', () => end('closed'));
"""


def _commit(branch: str) -> str:
    command = ["git", "-C", str(CLONE), "rev-parse", "--verify", f"{branch}^{{commit}}"]
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()


def _version_arguments() -> list[str]:
    before, after = _commit("main"), _commit("fix-coupon")
    return [*PR_ARGUMENTS, "--before", before, "--after", after, "--clone", str(CLONE)]


@pytest.fixture(scope="module")
def cluster() -> Cluster:
    return Cluster.connect(ROOT / ".local/kubeconfig.yaml")


@pytest.fixture(scope="module", autouse=True)
def copies(cluster: Cluster) -> Iterator[None]:
    with pytest.MonkeyPatch.context() as patch:
        patch.chdir(ROOT)
        patch.delenv("SPAWNR_KUBECONFIG", raising=False)
        patch.delenv("SPAWNR_BASE_URL", raising=False)
        try:
            assert cli.main(["create", *_version_arguments()]) == 0
            yield
        finally:
            cli.main(["delete", *PR_ARGUMENTS])


class Browser:
    """Uses one copy through its public address and keeps the cart cookie."""

    def __init__(self, side: Side) -> None:
        self._host = f"{PULL_REQUEST.namespace(side)}.spawnr.localhost"
        self._cookie = ""

    def send(self, method: str, path: str, body: object = None) -> tuple[int, str]:
        connection = http.client.HTTPConnection("localhost", 8090, timeout=20)
        headers = {"Host": self._host, "Cookie": self._cookie}
        if body is not None:
            headers["Content-Type"] = "application/json"
        connection.request(method, path, json.dumps(body) if body is not None else None, headers)
        response = connection.getresponse()
        text = response.read().decode()
        self._cookie = (response.getheader("Set-Cookie") or self._cookie).split(";")[0]
        connection.close()
        return response.status, text

    def order_with_coupon(self) -> None:
        assert self.send("PUT", f"/api/cart/items/{FAMILY_BIRYANI}", {"quantity": 1})[0] == 200
        assert self.send("POST", "/api/cart/coupon", {"code": "SAVE10"})[0] == 200
        assert self.send("POST", "/api/orders")[0] == 201


def _query(cluster: Cluster, side: Side, sql: str) -> str:
    command = ["psql", "-U", "app", "-d", "app", "-At", "-c", sql]
    return cluster.run_in_pod(PULL_REQUEST.namespace(side), "database", command).strip()


def _pods(cluster: Cluster, side: Side) -> dict[str, Any]:
    return {
        pod.metadata.labels["app"]: pod
        for pod in cluster._all_pods(PULL_REQUEST.namespace(side))
        if pod.status.phase == "Running"
    }


def test_both_addresses_work() -> None:
    for side in SIDES:
        browser = Browser(side)
        status, page = browser.send("GET", "/")
        assert status == 200 and "<html" in page
        status, restaurants = browser.send("GET", "/api/restaurants")
        assert status == 200 and len(json.loads(restaurants)) == 3


def test_the_two_versions_save_different_totals(cluster: Cluster) -> None:
    for side in SIDES:
        Browser(side).order_with_coupon()

    sql = "SELECT id, subtotal, discount, total FROM orders"
    assert _query(cluster, "before", sql) == "1|1000|0|1000"
    assert _query(cluster, "after", sql) == "1|1000|100|900"


def _compare(cluster: Cluster) -> dict[str, Any]:
    manager = CopyManager(cluster, load_cluster_config({}).base_url, lambda _: None)
    databases = manager.read_databases(PULL_REQUEST)
    return compare(databases["before"], databases["after"], ["created_at", "updated_at"])


def test_the_comparison_shows_exactly_the_coupon_difference(cluster: Cluster) -> None:
    columns = {
        "discount": {"before": "0", "after": "100"},
        "total": {"before": "1000", "after": "900"},
    }
    row = {"key": {"id": "1"}, "change": "changed", "columns": columns}
    assert _compare(cluster) == {
        "structure": [],
        "tables": [{"name": "orders", "truncated": False, "rows": [row]}],
        "skipped": [],
    }


def test_a_large_table_with_other_alphabets_arrives_undamaged(cluster: Cluster) -> None:
    for side in SIDES:
        _query(
            cluster,
            side,
            "CREATE TABLE large AS SELECT n AS id, repeat('کراچی🍔', 20) AS text"
            " FROM generate_series(1, 5000) n; ALTER TABLE large ADD PRIMARY KEY (id)",
        )
    _query(cluster, "after", "UPDATE large SET text = 'x' WHERE id = 4999")
    [large] = [table for table in _compare(cluster)["tables"] if table["name"] == "large"]
    assert [row["key"] for row in large["rows"]] == [{"id": "4999"}]
    assert large["rows"][0]["columns"]["text"]["before"] == "کراچی🍔" * 20
    for side in SIDES:
        _query(cluster, side, "DROP TABLE large")


@pytest.mark.parametrize(("source", "target"), [("before", "after"), ("after", "before")])
def test_a_copy_reaches_only_itself(cluster: Cluster, source: Side, target: Side) -> None:
    def probe(host: str, port: int) -> str:
        command = ["node", "-e", PROBE, host, str(port)]
        return cluster.run_in_pod(PULL_REQUEST.namespace(source), "backend", command).strip()

    # Without these two, "closed" below could just mean that the probe is broken.
    assert probe("database", 5432) == "open"
    assert probe("frontend", 3000) == "open"

    namespace = PULL_REQUEST.namespace(target)
    pods = _pods(cluster, target)
    node = pods["backend"].status.host_ip
    core = client.CoreV1Api(cluster._client)
    traefik: Any = core.read_namespaced_service("traefik", "kube-system")
    addresses = {
        "database name": (f"database.{namespace}.svc.cluster.local", 5432),
        "database pod": (pods["database"].status.pod_ip, 5432),
        "backend pod": (pods["backend"].status.pod_ip, 5000),
        "frontend pod": (pods["frontend"].status.pod_ip, 3000),
        "public address through the node": (node, 80),
        "public address through Traefik": (traefik.spec.cluster_ip, 80),
        "Kubernetes API": ("kubernetes.default.svc.cluster.local", 443),
        "Kubernetes API through the node": (node, 6443),
        "internet": ("1.1.1.1", 443),
    }
    results = {name: probe(*address) for name, address in addresses.items()}
    assert results == dict.fromkeys(addresses, "closed")


def test_containers_are_limited(cluster: Cluster) -> None:
    for side in SIDES:
        namespace = PULL_REQUEST.namespace(side)
        pods = _pods(cluster, side)
        assert set(pods) == {"database", "backend", "frontend"}
        for service, pod in pods.items():
            assert pod.spec.containers[0].resources.limits["memory"] == "256Mi"
            assert cluster.run_in_pod(namespace, service, ["id", "-u"]).strip() != "0"
            with pytest.raises(ClusterError):
                cluster.run_in_pod(namespace, service, ["ls", "/var/run/secrets/kubernetes.io"])


def test_reset_gives_both_copies_the_same_fresh_data(cluster: Cluster) -> None:
    old_backends = [_pods(cluster, side)["backend"].metadata.uid for side in SIDES]

    assert cli.main(["reset", *_version_arguments()]) == 0

    for side in SIDES:
        assert _query(cluster, side, "SELECT count(*) FROM orders") == "0"
        assert _query(cluster, side, "SELECT count(*) FROM menu_items") == "12"
        Browser(side).order_with_coupon()
        assert _query(cluster, side, "SELECT id FROM orders") == "1"
    new_backends = [_pods(cluster, side)["backend"].metadata.uid for side in SIDES]
    assert not set(old_backends) & set(new_backends)


def test_memory_stays_below_the_limit(cluster: Cluster) -> None:
    print("\nHighest memory use since the start, in MiB:")
    for side in SIDES:
        for service in ("database", "backend", "frontend"):
            command = ["cat", "/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/memory.current"]
            output = cluster.run_in_pod(PULL_REQUEST.namespace(side), service, command)
            peak, current = (int(value) / MIB for value in output.split())
            print(f"  {side:6} {service:8} highest {peak:5.0f}, now {current:5.0f}")
            assert peak < 256


def test_delete_leaves_nothing_and_can_run_twice(
    cluster: Cluster, capsys: pytest.CaptureFixture[str]
) -> None:
    core = client.CoreV1Api(cluster._client)
    neighbour = "not-spawnr-test"
    core.create_namespace(client.V1Namespace(metadata=client.V1ObjectMeta(name=neighbour)))
    try:
        assert cli.main(["delete", *PR_ARGUMENTS]) == 0
        assert cli.main(["delete", *PR_ARGUMENTS]) == 0
        assert "Nothing to delete" in capsys.readouterr().out

        with pytest.raises(ClusterError, match="Refused to delete"):
            cluster.delete_namespace(neighbour)
        assert cluster.namespace_labels(neighbour) is not None
    finally:
        core.delete_namespace(neighbour)

    names = {PULL_REQUEST.namespace(side) for side in SIDES}
    networking = client.NetworkingV1Api(cluster._client)
    leftovers: list[Any] = [
        *core.list_pod_for_all_namespaces().items,
        *core.list_service_for_all_namespaces().items,
        *core.list_secret_for_all_namespaces().items,
        *networking.list_ingress_for_all_namespaces().items,
    ]
    assert not [item for item in leftovers if item.metadata.namespace in names]
    assert all(cluster.namespace_labels(name) is None for name in names)
    assert core.list_persistent_volume().items == []
