"""Everything the worker does in Kubernetes. No other file talks to the cluster."""

import base64
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import yaml
from kubernetes import client, config
from kubernetes.client.exceptions import ApiException
from kubernetes.config.config_exception import ConfigException
from kubernetes.stream import stream
from kubernetes.utils import FailToCreateError, create_from_dict
from urllib3.exceptions import HTTPError

from spawnr_worker.errors import SpawnrError
from spawnr_worker.manifests import (
    DATABASE_SECRET,
    MANAGED_BY,
    MANAGED_BY_LABEL,
    MEMORY_LIMIT,
    SERVICE_LABEL,
    Manifest,
)

# Fixed in code on purpose. This computer also has clusters of other projects,
# so no setting can point the worker at one of them. On AWS the worker runs inside
# its cluster, and can then reach only that one.
ALLOWED_CONTEXT = "k3d-spawnr"
_LOCAL_HOSTS = ("127.0.0.1", "0.0.0.0", "localhost")

START_TIMEOUT = 240
JOB_TIMEOUT = 240
STOP_TIMEOUT = 120
DELETE_TIMEOUT = 240
COMMAND_TIMEOUT = 120
_POLL_SECONDS = 1.0
_LOG_LINES = 200

# Kubernetes keeps trying after these, but waiting longer does not help.
_FATAL_WAITING_REASONS = {
    "ErrImagePull",
    "ImagePullBackOff",
    "ErrImageNeverPull",
    "InvalidImageName",
    "CreateContainerConfigError",
    "CreateContainerError",
}
_MAX_RESTARTS = 2


class ClusterError(SpawnrError):
    """Something went wrong in Kubernetes."""


class WrongClusterError(ClusterError):
    """The settings point at a cluster that is not Spawnr's."""


def check_context(kubeconfig: Path) -> None:
    """Refuses every cluster except the local one that belongs to Spawnr."""
    if not kubeconfig.is_file():
        raise WrongClusterError(
            f"There is no cluster access file at {kubeconfig}. "
            "Create the local cluster with: npm run cluster:create"
        )
    try:
        contexts, active = config.list_kube_config_contexts(str(kubeconfig))
    except (ConfigException, yaml.YAMLError) as error:
        raise WrongClusterError(f"The file {kubeconfig} is not a valid kubeconfig.") from error
    name = active["name"] if active else "none"
    if name != ALLOWED_CONTEXT:
        raise WrongClusterError(
            f'Refused: the Kubernetes context is "{name}". '
            f'The worker only works with "{ALLOWED_CONTEXT}".'
        )


def _check_is_local(address: str) -> None:
    # The name of a context can be changed by hand, so check the address too.
    host = urlsplit(address).hostname
    if host not in _LOCAL_HOSTS:
        raise WrongClusterError(
            f'Refused: the context "{ALLOWED_CONTEXT}" points at {host}, not at this computer.'
        )


@contextmanager
def _explain(action: str) -> Iterator[None]:
    """Turns the errors of the Kubernetes client into one readable sentence."""
    try:
        yield
    except FailToCreateError as error:
        reasons = "; ".join(_reason(problem) for problem in error.api_exceptions)
        raise ClusterError(f"Kubernetes could not {action}: {reasons}") from error
    except ApiException as error:
        raise ClusterError(f"Kubernetes could not {action}: {_reason(error)}") from error
    except HTTPError as error:
        raise ClusterError(
            f"The cluster did not answer when the worker tried to {action}. "
            "On your own computer, check that Docker Desktop is open, then run: "
            "npm run cluster:create"
        ) from error


def _reason(error: ApiException) -> str:
    try:
        message = yaml.safe_load(error.body or "")["message"]
    except (yaml.YAMLError, KeyError, TypeError):
        # Not every error has the usual body. The status line is still useful.
        return f"{error.status} {error.reason}"
    return str(message)


class Cluster:
    def __init__(self, api_client: client.ApiClient) -> None:
        self._client = api_client
        self._core = client.CoreV1Api(api_client)
        self._apps = client.AppsV1Api(api_client)
        self._batch = client.BatchV1Api(api_client)

    @classmethod
    def connect(cls, kubeconfig: Path) -> "Cluster":
        check_context(kubeconfig)
        api_client = config.new_client_from_config(
            config_file=str(kubeconfig), context=ALLOWED_CONTEXT, persist_config=False
        )
        _check_is_local(api_client.configuration.host)
        return cls(api_client)

    @classmethod
    def connect_inside(cls) -> "Cluster":
        """Uses the access that Kubernetes gives to the worker's own pod."""
        settings = client.Configuration()
        try:
            config.load_incluster_config(client_configuration=settings)
        except ConfigException as error:
            raise WrongClusterError(
                "SPAWNR_INSIDE_CLUSTER is true, but the worker does not run in a cluster."
            ) from error
        return cls(client.ApiClient(settings))

    def check_connection(self) -> None:
        with _explain("read its version"):
            client.VersionApi(self._client).get_code()

    # Namespaces

    def namespace_labels(self, name: str) -> dict[str, str] | None:
        """The labels of a namespace, or None when it does not exist."""
        namespace = self._find_namespace(name)
        return None if namespace is None else (namespace.metadata.labels or {})

    def list_namespaces(self, label_selector: str) -> list[str]:
        with _explain("list the namespaces"):
            found: Any = self._core.list_namespace(label_selector=label_selector)
        return [namespace.metadata.name for namespace in found.items]

    def create_namespace(self, manifest: Manifest) -> None:
        with _explain(f"create the namespace {manifest['metadata']['name']}"):
            create_from_dict(self._client, manifest)

    def delete_namespace(self, name: str) -> bool:
        """Deletes a namespace and waits until it is gone. Returns False when it
        did not exist. Refuses a namespace that Spawnr did not create."""
        namespace = self._find_namespace(name)
        if namespace is None:
            return False
        if (namespace.metadata.labels or {}).get(MANAGED_BY_LABEL) != MANAGED_BY:
            raise ClusterError(
                f"Refused to delete the namespace {name}, because it does not have the label "
                f"{MANAGED_BY_LABEL}={MANAGED_BY}."
            )
        if namespace.metadata.deletion_timestamp is None:
            self._request_namespace_deletion(name, namespace.metadata.uid)
        self._wait_until(
            lambda: self._find_namespace(name) is None,
            DELETE_TIMEOUT,
            f"The namespace {name} was not deleted in time.",
        )
        return True

    def _request_namespace_deletion(self, name: str, uid: str) -> None:
        # With the ID, Kubernetes refuses if the namespace was replaced by another
        # one with the same name after its label was checked.
        options = client.V1DeleteOptions(preconditions=client.V1Preconditions(uid=uid))
        with _explain(f"delete the namespace {name}"):
            try:
                self._core.delete_namespace(name, body=options)
            except ApiException as error:
                if error.status != 404:
                    raise

    def _find_namespace(self, name: str) -> Any | None:
        with _explain(f"read the namespace {name}"):
            try:
                return self._core.read_namespace(name)
            except ApiException as error:
                if error.status == 404:
                    return None
                raise

    # Objects inside a namespace

    def create(self, namespace: str, manifests: Sequence[Manifest]) -> None:
        for manifest in manifests:
            with _explain(f"create the {manifest['kind']} {manifest['metadata']['name']}"):
                create_from_dict(self._client, manifest, namespace=namespace)

    def wait_for_deployment(self, namespace: str, name: str) -> None:
        self._wait_until(
            lambda: self._deployment_is_ready(namespace, name),
            START_TIMEOUT,
            f"{name} was not ready within {START_TIMEOUT} seconds.",
        )

    def _deployment_is_ready(self, namespace: str, name: str) -> bool:
        self._raise_if_pod_failed(namespace, name)
        with _explain(f"read the Deployment {name}"):
            deployment: Any = self._apps.read_namespaced_deployment(name, namespace)
        status = deployment.status
        return bool(
            (status.observed_generation or 0) >= deployment.metadata.generation
            and status.updated_replicas == deployment.spec.replicas
            and status.available_replicas == deployment.spec.replicas
        )

    def stop_deployment(self, namespace: str, name: str) -> None:
        self._scale(namespace, name, 0)
        self._wait_until(
            lambda: not self._pods(namespace, name),
            STOP_TIMEOUT,
            f"{name} did not stop within {STOP_TIMEOUT} seconds.",
        )

    def start_deployment(self, namespace: str, name: str) -> None:
        self._scale(namespace, name, 1)
        self.wait_for_deployment(namespace, name)

    def _scale(self, namespace: str, name: str, replicas: int) -> None:
        with _explain(f"start or stop {name}"):
            self._apps.patch_namespaced_deployment_scale(
                name, namespace, body={"spec": {"replicas": replicas}}
            )

    def wait_for_job(self, namespace: str, name: str) -> None:
        self._wait_until(
            lambda: self._job_is_done(namespace, name),
            JOB_TIMEOUT,
            f"{name} did not finish within {JOB_TIMEOUT} seconds.",
        )

    def _job_is_done(self, namespace: str, name: str) -> bool:
        with _explain(f"read the Job {name}"):
            job: Any = self._batch.read_namespaced_job(name, namespace)
        if job.status.succeeded:
            return True
        self._raise_if_pod_failed(namespace, name)
        if job.status.failed:
            raise ClusterError(f"{name} failed.")
        return False

    def delete_job(self, namespace: str, name: str) -> None:
        with _explain(f"delete the Job {name}"):
            try:
                self._batch.delete_namespaced_job(name, namespace, propagation_policy="Foreground")
            except ApiException as error:
                if error.status != 404:
                    raise
        self._wait_until(
            lambda: not self._job_exists(namespace, name),
            STOP_TIMEOUT,
            f"The old Job {name} was not deleted in time.",
        )

    def _job_exists(self, namespace: str, name: str) -> bool:
        with _explain(f"read the Job {name}"):
            try:
                self._batch.read_namespaced_job(name, namespace)
            except ApiException as error:
                if error.status == 404:
                    return False
                raise
        return True

    # Pods

    def run_in_pod(self, namespace: str, service: str, command: Sequence[str]) -> str:
        """Runs a command in a service's pod and returns what it printed. The
        command is a list, so no shell reads it."""
        pods = self._pods(namespace, service)
        if not pods:
            raise ClusterError(f"There is no running {service} in {namespace}.")
        with _explain(f"run {command[0]} in {service}"):
            session = stream(
                self._core.connect_get_namespaced_pod_exec,
                pods[0].metadata.name,
                namespace,
                command=list(command),
                stdin=False,
                stdout=True,
                stderr=True,
                tty=False,
                # Otherwise the client decodes every network packet on its own, which
                # damages a character that is split between two of them.
                binary=True,
                _preload_content=False,
            )
            session.run_forever(timeout=COMMAND_TIMEOUT)
            if session.is_open():
                session.close()
                raise ClusterError(f"{command[0]} in {service} took too long.")
        output, errors = session.read_stdout(), session.read_stderr()
        if session.returncode != 0:
            message = errors.decode(errors="replace").strip()
            raise ClusterError(f"{command[0]} in {service} failed: {message}")
        return bytes(output).decode(errors="replace")

    def read_logs(self, namespace: str) -> dict[str, str]:
        """The last lines of every service, without the database password."""
        password = self._database_password(namespace)
        logs = {}
        for pod in self._all_pods(namespace):
            text = self._read_pod_log(namespace, pod.metadata.name)
            if password:
                text = text.replace(password, "***")
            logs[pod.metadata.labels[SERVICE_LABEL]] = text
        return logs

    def _read_pod_log(self, namespace: str, pod: str) -> str:
        try:
            return str(
                self._core.read_namespaced_pod_log(pod, namespace, tail_lines=_LOG_LINES) or ""
            )
        except ApiException as error:
            # A container that never started has no log. Kubernetes says why.
            return f"No log: {_reason(error)}"

    def _database_password(self, namespace: str) -> str | None:
        with _explain("read the database password"):
            try:
                secret: Any = self._core.read_namespaced_secret(DATABASE_SECRET, namespace)
            except ApiException as error:
                if error.status == 404:
                    return None
                raise
        return base64.b64decode(secret.data["password"]).decode()

    def _all_pods(self, namespace: str) -> list[Any]:
        with _explain("list the pods"):
            return list(self._core.list_namespaced_pod(namespace).items)

    def _pods(self, namespace: str, service: str) -> list[Any]:
        return [
            pod
            for pod in self._all_pods(namespace)
            if (pod.metadata.labels or {}).get(SERVICE_LABEL) == service
        ]

    def _raise_if_pod_failed(self, namespace: str, service: str) -> None:
        for pod in self._pods(namespace, service):
            status = pod.status
            containers = [
                *(status.init_container_statuses or []),
                *(status.container_statuses or []),
            ]
            for container in containers:
                problem = _container_problem(container)
                if problem:
                    raise ClusterError(f"{service} could not run: {problem}")

    def _wait_until(self, is_done: Callable[[], bool], timeout: int, message: str) -> None:
        deadline = time.monotonic() + timeout
        while not is_done():
            if time.monotonic() > deadline:
                raise ClusterError(message)
            time.sleep(_POLL_SECONDS)


def _container_problem(container: Any) -> str | None:
    """Says why a container cannot run, or None when it is fine or still starting."""
    waiting = container.state.waiting
    if waiting and waiting.reason in _FATAL_WAITING_REASONS:
        return f"{waiting.reason}: {waiting.message}"
    last_state = container.last_state.terminated if container.last_state else None
    ended = container.state.terminated or last_state
    if ended and ended.reason == "OOMKilled":
        return f"it needed more than its memory limit of {MEMORY_LIMIT}."
    if (container.restart_count or 0) > _MAX_RESTARTS:
        return "it stops again and again. See its log."
    return None
