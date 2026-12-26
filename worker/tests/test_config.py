import pytest

from spawnr_worker.config import ConfigError, load_config

DATABASE_URL = "postgres://user@localhost:5434/example"


def test_reads_database_url() -> None:
    config = load_config({"DATABASE_URL": DATABASE_URL})

    assert config.database_url == DATABASE_URL


@pytest.mark.parametrize("env", [{}, {"DATABASE_URL": ""}])
def test_refuses_missing_database_url(env: dict[str, str]) -> None:
    with pytest.raises(ConfigError, match="DATABASE_URL is missing"):
        load_config(env)


def test_does_not_print_database_url() -> None:
    config = load_config({"DATABASE_URL": DATABASE_URL})

    assert DATABASE_URL not in repr(config)
