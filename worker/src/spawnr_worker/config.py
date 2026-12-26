"""Settings that the worker reads from environment variables."""

from collections.abc import Mapping
from dataclasses import dataclass, field


class ConfigError(Exception):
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
