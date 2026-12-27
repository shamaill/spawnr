"""Describes every Kubernetes object of one copy.

These functions only build data and never talk to the cluster. The objects have
the same form as in the Kubernetes documentation, so they are easy to compare.
"""

from typing import Any

from spawnr_worker.app_config import AppConfig
from spawnr_worker.models import Copy, Side

type Manifest = dict[str, Any]

MANAGED_BY_LABEL = "app.kubernetes.io/managed-by"
MANAGED_BY = "spawnr"
COMMIT_LABEL = "spawnr/commit"
# Copies made with the command belong to no saved PR. The clean-up check leaves them
# alone, because only the person who made them knows whether they are still needed.
BY_HAND_LABEL = "spawnr/made-by-hand"
# Must be the name in deploy/kubernetes/traefik.yaml.
CERTIFICATE_RESOLVER = "letsencrypt"
SERVICE_LABEL = "app"

MEMORY_LIMIT = "256Mi"
POSTGRES_IMAGE = "postgres:17-alpine"
DATABASE_USER = "app"
DATABASE_NAME = "app"
DATABASE_SECRET = "database"
SEED_CONFIG_MAP = "seed"
SEED_FILE = "/spawnr/seed.sql"

# The "postgres" user in the Alpine image.
_POSTGRES_USER_ID = 70
# Traefik gets the certificate itself and keeps it after the copy is deleted. A copy
# that is created again gets the same address, so it needs no new certificate.
_HTTPS_ONLY = {
    "traefik.ingress.kubernetes.io/router.entrypoints": "websecure",
    "traefik.ingress.kubernetes.io/router.tls": "true",
    "traefik.ingress.kubernetes.io/router.tls.certresolver": CERTIFICATE_RESOLVER,
}
_CONTAINER_SECURITY = {
    "allowPrivilegeEscalation": False,
    "capabilities": {"drop": ["ALL"]},
}


def namespace(copy: Copy) -> Manifest:
    return {
        "apiVersion": "v1",
        "kind": "Namespace",
        "metadata": {
            "name": copy.namespace,
            "labels": {
                MANAGED_BY_LABEL: MANAGED_BY,
                COMMIT_LABEL: copy.commit,
                BY_HAND_LABEL: str(copy.pull_request.is_made_by_hand).lower(),
                # Kubernetes itself then refuses any pod that breaks the safety
                # rules, for example one that runs as root.
                "pod-security.kubernetes.io/enforce": "restricted",
            },
        },
    }


def limits_and_policies() -> list[Manifest]:
    return [
        _memory_limits(),
        _block_all_traffic(),
        _allow_same_namespace(),
        _allow_ingress_controller(),
        _allow_dns(),
    ]


def _memory_limits() -> Manifest:
    # Every container gets this limit automatically, so none can be forgotten.
    limit = {
        "type": "Container",
        "default": {"memory": MEMORY_LIMIT},
        "defaultRequest": {"memory": "64Mi"},
        "max": {"memory": MEMORY_LIMIT},
    }
    return {
        "apiVersion": "v1",
        "kind": "LimitRange",
        "metadata": {"name": "memory"},
        "spec": {"limits": [limit]},
    }


def _network_policy(name: str, spec: Manifest) -> Manifest:
    # An empty podSelector means: every pod in this namespace.
    return {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "NetworkPolicy",
        "metadata": {"name": name},
        "spec": {"podSelector": {}, **spec},
    }


def _block_all_traffic() -> Manifest:
    return _network_policy("block-all", {"policyTypes": ["Ingress", "Egress"]})


def _allow_same_namespace() -> Manifest:
    same_namespace: Manifest = {"podSelector": {}}
    return _network_policy(
        "allow-same-namespace",
        {
            "policyTypes": ["Ingress", "Egress"],
            "ingress": [{"from": [same_namespace]}],
            "egress": [{"to": [same_namespace]}],
        },
    )


def _allow_ingress_controller() -> Manifest:
    return _network_policy(
        "allow-ingress-controller",
        {
            "policyTypes": ["Ingress"],
            "ingress": [{"from": [_system_pods({"app.kubernetes.io/name": "traefik"})]}],
        },
    )


def _allow_dns() -> Manifest:
    ports = [{"protocol": protocol, "port": 53} for protocol in ("UDP", "TCP")]
    return _network_policy(
        "allow-dns",
        {
            "policyTypes": ["Egress"],
            "egress": [{"to": [_system_pods({"k8s-app": "kube-dns"})], "ports": ports}],
        },
    )


def _system_pods(labels: dict[str, str]) -> Manifest:
    return {
        "namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "kube-system"}},
        "podSelector": {"matchLabels": labels},
    }


def database(password: str, seed: str) -> list[Manifest]:
    url = f"postgres://{DATABASE_USER}:{password}@database:5432/{DATABASE_NAME}"
    data_folder = "/var/lib/postgresql/data"
    container = {
        "name": "database",
        "image": POSTGRES_IMAGE,
        "securityContext": _CONTAINER_SECURITY,
        "ports": [{"containerPort": 5432}],
        "env": [
            {"name": "POSTGRES_USER", "value": DATABASE_USER},
            {"name": "POSTGRES_DB", "value": DATABASE_NAME},
            {"name": "PGDATA", "value": f"{data_folder}/pgdata"},
            _from_database_secret("POSTGRES_PASSWORD", "password"),
        ],
        # -h makes the check use the network. Without it, the check can pass
        # during the short first start, before the real server is ready.
        "readinessProbe": {
            "exec": {"command": ["pg_isready", "-h", "127.0.0.1", "-U", DATABASE_USER]},
            "periodSeconds": 2,
            "timeoutSeconds": 3,
        },
        "volumeMounts": [
            {"name": "data", "mountPath": data_folder},
            {"name": "seed", "mountPath": "/spawnr", "readOnly": True},
        ],
    }
    pod = {
        "securityContext": {
            "runAsUser": _POSTGRES_USER_ID,
            "runAsGroup": _POSTGRES_USER_ID,
            "fsGroup": _POSTGRES_USER_ID,
        },
        "containers": [container],
        "volumes": [
            # Temporary storage: it is deleted together with the pod.
            {"name": "data", "emptyDir": {"sizeLimit": "1Gi"}},
            {"name": "seed", "configMap": {"name": SEED_CONFIG_MAP}},
        ],
    }
    return [
        {
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": {"name": DATABASE_SECRET},
            "stringData": {"password": password, "url": url},
        },
        {
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "metadata": {"name": SEED_CONFIG_MAP},
            "data": {"seed.sql": seed},
        },
        _deployment("database", pod),
        _service("database", 5432),
    ]


def migration_job(app: AppConfig, version: Side, image: str) -> Manifest:
    """Runs the migrations of one version. The After copy needs both versions, so
    the version does not follow from the copy."""
    name = migration_job_name(version)
    container = {
        "name": "migrate",
        "image": image,
        "securityContext": _CONTAINER_SECURITY,
        "command": app.database.migrate,
        "env": _backend_environment(app),
    }
    pod = {
        "restartPolicy": "Never",
        "initContainers": [_wait_for_database()],
        "containers": [container],
    }
    return {
        "apiVersion": "batch/v1",
        "kind": "Job",
        "metadata": {"name": name},
        "spec": {
            # A failed migration must be shown, not repeated.
            "backoffLimit": 0,
            "template": _pod_template(name, pod),
        },
    }


def _wait_for_database() -> Manifest:
    # The cluster needs a moment to add a new pod to the network policies, and it
    # refuses the pod's traffic until then. Waiting here, instead of repeating the
    # migration, means that a migration that really fails is still shown at once.
    return {
        "name": "wait-for-database",
        "image": POSTGRES_IMAGE,
        "securityContext": {**_CONTAINER_SECURITY, "runAsUser": _POSTGRES_USER_ID},
        "command": ["sh", "-c", "until pg_isready -h database -t 2; do sleep 1; done"],
    }


def migration_job_name(version: Side) -> str:
    return f"migrate-{version}"


def backend(copy: Copy, app: AppConfig) -> list[Manifest]:
    settings = app.services.backend
    container = {
        "name": "backend",
        "image": copy.image("backend"),
        "securityContext": _CONTAINER_SECURITY,
        "ports": [{"containerPort": settings.port}],
        "env": _backend_environment(app),
        "readinessProbe": _http_check(settings.health, settings.port),
    }
    return [_deployment("backend", {"containers": [container]}), _service("backend", settings.port)]


def frontend(copy: Copy, app: AppConfig) -> list[Manifest]:
    port = app.services.frontend.port
    container = {
        "name": "frontend",
        "image": copy.image("frontend"),
        "securityContext": _CONTAINER_SECURITY,
        "ports": [{"containerPort": port}],
        "readinessProbe": _http_check("/", port),
    }
    return [_deployment("frontend", {"containers": [container]}), _service("frontend", port)]


def public_address(host: str, app: AppConfig, https: bool) -> Manifest:
    def route(path: str, service: str, port: int) -> Manifest:
        backend = {"service": {"name": service, "port": {"number": port}}}
        return {"path": path, "pathType": "Prefix", "backend": backend}

    paths = [
        route("/api", "backend", app.services.backend.port),
        route("/", "frontend", app.services.frontend.port),
    ]
    return {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "Ingress",
        "metadata": {"name": "public", "annotations": _HTTPS_ONLY if https else {}},
        "spec": {
            "ingressClassName": "traefik",
            "rules": [{"host": host, "http": {"paths": paths}}],
        },
    }


def _backend_environment(app: AppConfig) -> list[Manifest]:
    return [
        _from_database_secret("DATABASE_URL", "url"),
        {"name": "PORT", "value": str(app.services.backend.port)},
    ]


def _from_database_secret(name: str, key: str) -> Manifest:
    return {"name": name, "valueFrom": {"secretKeyRef": {"name": DATABASE_SECRET, "key": key}}}


def _http_check(path: str, port: int) -> Manifest:
    return {"httpGet": {"path": path, "port": port}, "periodSeconds": 2, "timeoutSeconds": 3}


def _deployment(name: str, pod: Manifest) -> Manifest:
    return {
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {"name": name},
        "spec": {
            "replicas": 1,
            # The default starts the new pod before it stops the old one, which
            # needs twice the memory.
            "strategy": {"type": "Recreate"},
            "selector": {"matchLabels": {SERVICE_LABEL: name}},
            "template": _pod_template(name, pod),
        },
    }


def _pod_template(name: str, pod: Manifest) -> Manifest:
    security = {
        "runAsNonRoot": True,
        "seccompProfile": {"type": "RuntimeDefault"},
        **pod.get("securityContext", {}),
    }
    return {
        "metadata": {"labels": {SERVICE_LABEL: name}},
        "spec": {
            **pod,
            "securityContext": security,
            "automountServiceAccountToken": False,
            # Kubernetes would otherwise add variables such as BACKEND_PORT, which
            # could be mistaken for the app's own settings.
            "enableServiceLinks": False,
            "terminationGracePeriodSeconds": 10,
        },
    }


def _service(name: str, port: int) -> Manifest:
    return {
        "apiVersion": "v1",
        "kind": "Service",
        "metadata": {"name": name},
        "spec": {"selector": {SERVICE_LABEL: name}, "ports": [{"port": port}]},
    }
