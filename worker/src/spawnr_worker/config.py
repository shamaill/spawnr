"""Settings that the worker reads from environment variables."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from spawnr_worker.errors import SpawnrError

DEFAULT_KUBECONFIG = ".local/kubeconfig.yaml"
DEFAULT_BASE_URL = "http://localhost:8090"


class ConfigError(SpawnrError):
    """A setting is missing or wrong."""


@dataclass(frozen=True)
class Config:
    # repr=False keeps the password out of logs if the settings are printed.
    database_url: str = field(repr=False)


def load_config(env: Mapping[str, str]) -> Config:
    database_url = env.get("DATABASE_URL", "")
    if not database_url:
        raise ConfigError("DATABASE_URL is missing. Set it in the .env file.")
    return Config(database_url=database_url)


@dataclass(frozen=True)
class BaseUrl:
    """The address that all copies share. Each copy adds its own name in front."""

    scheme: str
    host: str
    port: int | None

    def host_for(self, name: str) -> str:
        return f"{name}.{self.host}"

    def url_for(self, name: str) -> str:
        port = f":{self.port}" if self.port else ""
        return f"{self.scheme}://{self.host_for(name)}{port}"


@dataclass(frozen=True)
class ClusterConfig:
    kubeconfig: Path
    base_url: BaseUrl


def load_cluster_config(env: Mapping[str, str]) -> ClusterConfig:
    return ClusterConfig(
        kubeconfig=Path(env.get("SPAWNR_KUBECONFIG") or DEFAULT_KUBECONFIG).expanduser(),
        base_url=_read_base_url(env.get("SPAWNR_BASE_URL") or DEFAULT_BASE_URL),
    )


def _read_base_url(value: str) -> BaseUrl:
    problem = ConfigError(
        f'SPAWNR_BASE_URL must look like {DEFAULT_BASE_URL}, without a path, but it is "{value}".'
    )
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError as error:
        raise problem from error
    has_extra_parts = parts.path not in ("", "/") or parts.query or parts.fragment or parts.username
    if parts.scheme not in ("http", "https") or not parts.hostname or has_extra_parts:
        raise problem
    return BaseUrl(scheme=parts.scheme, host=parts.hostname, port=port)
