"""Reads and checks `spawnr.yml`, the file that tells Spawnr how to run an app."""

from pathlib import PurePosixPath
from typing import Annotated, Literal

import yaml
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError

from spawnr_worker.errors import SpawnrError


class AppConfigError(SpawnrError):
    """`spawnr.yml` is wrong. The message names the field."""


def _check_path_in_repository(value: str) -> str:
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or not path.parts:
        raise ValueError("must be a path inside the repository, such as ./db/seed.sql")
    return str(path)


Port = Annotated[int, Field(ge=1, le=65535)]
Text = Annotated[str, Field(min_length=1)]
RepositoryPath = Annotated[str, AfterValidator(_check_path_in_repository)]
FolderPath = Annotated[str, Field(min_length=1)]
UrlPath = Annotated[str, Field(pattern=r"^/[A-Za-z0-9/_.-]*$")]


class _Section(BaseModel):
    # "forbid" catches spelling mistakes, and "strict" stops "5000" passing as 5000.
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class Frontend(_Section):
    build: FolderPath
    port: Port


class Backend(_Section):
    build: FolderPath
    port: Port
    health: UrlPath


class Services(_Section):
    frontend: Frontend
    backend: Backend


class Database(_Section):
    type: Literal["postgres"]
    migrate: Annotated[list[Text], Field(min_length=1)]
    test_data: RepositoryPath
    ignore_columns: list[Text] = []


class AppConfig(_Section):
    version: Literal[1]
    name: Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]*$", max_length=63)]
    services: Services
    database: Database


def parse_app_config(text: str) -> AppConfig:
    try:
        content = yaml.safe_load(text)
    except yaml.YAMLError as error:
        raise AppConfigError(f"spawnr.yml is not valid YAML: {error}") from error
    if not isinstance(content, dict):
        raise AppConfigError("spawnr.yml is wrong: it must contain fields such as version and name")
    try:
        return AppConfig.model_validate(content)
    except ValidationError as error:
        raise AppConfigError(f"spawnr.yml is wrong: {_describe(error)}") from error


def _describe(error: ValidationError) -> str:
    return "; ".join(
        f"{'.'.join(str(part) for part in problem['loc'])}: {problem['msg']}"
        for problem in error.errors()
    )
