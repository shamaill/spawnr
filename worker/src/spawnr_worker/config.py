"""Settings that the worker reads from environment variables."""

import base64
import binascii
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from spawnr_worker.errors import SpawnrError

DEFAULT_KUBECONFIG = ".local/kubeconfig.yaml"
# Not plain "localhost": browsers only send an app's cookies inside the dashboard
# when both share a parent name, here spawnr.localhost.
DEFAULT_BASE_URL = "http://spawnr.localhost:8090"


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
class GitHubConfig:
    app_id: int
    # repr=False keeps the key out of logs if the settings are printed.
    private_key: str = field(repr=False)


def load_github_config(env: Mapping[str, str]) -> GitHubConfig:
    app_id = env.get("GITHUB_APP_ID", "")
    encoded_key = env.get("GITHUB_APP_PRIVATE_KEY_BASE64", "")
    if not app_id or not encoded_key:
        raise ConfigError(
            "GITHUB_APP_ID or GITHUB_APP_PRIVATE_KEY_BASE64 is missing. "
            "Create the GitHub App: npm run github:setup"
        )
    if not (app_id.isascii() and app_id.isdigit()):
        raise ConfigError(f'GITHUB_APP_ID must be a whole number, but it is "{app_id}".')
    try:
        private_key = base64.b64decode(encoded_key, validate=True).decode("ascii")
    except (binascii.Error, UnicodeDecodeError):
        private_key = ""
    if "PRIVATE KEY" not in private_key:
        # "from None" and no value in the message, so the key is never shown.
        raise ConfigError(
            "GITHUB_APP_PRIVATE_KEY_BASE64 is not a base64-encoded private key."
        ) from None
    return GitHubConfig(int(app_id), private_key)


@dataclass(frozen=True)
class BaseUrl:
    """The address that all copies share. Each copy adds its own name in front."""

    scheme: str
    host: str
    port: int | None

    def connect_host(self, name: str) -> str:
        """Browsers find names such as "x.localhost" themselves, but Python on macOS
        cannot look them up."""
        return "localhost" if self.host.endswith(".localhost") else self.host_for(name)

    def host_for(self, name: str) -> str:
        return f"{name}.{self.host}"

    def url_for(self, name: str) -> str:
        port = f":{self.port}" if self.port else ""
        return f"{self.scheme}://{self.host_for(name)}{port}"


@dataclass(frozen=True)
class ClusterConfig:
    kubeconfig: Path
    base_url: BaseUrl
    # On AWS the worker runs inside the cluster that it manages.
    is_inside: bool = False


def load_cluster_config(env: Mapping[str, str]) -> ClusterConfig:
    return ClusterConfig(
        kubeconfig=Path(env.get("SPAWNR_KUBECONFIG") or DEFAULT_KUBECONFIG).expanduser(),
        base_url=_read_base_url(env.get("SPAWNR_BASE_URL") or DEFAULT_BASE_URL),
        is_inside=_read_is_inside(env.get("SPAWNR_INSIDE_CLUSTER", "")),
    )


def _read_is_inside(value: str) -> bool:
    if value not in ("", "true", "false"):
        raise ConfigError(f'SPAWNR_INSIDE_CLUSTER must be true or false, but it is "{value}".')
    return value == "true"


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
