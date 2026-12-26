"""Checks a copy through its public address, the same way a browser reaches it."""

import http.client
import time

from spawnr_worker.config import BaseUrl
from spawnr_worker.errors import SpawnrError

ADDRESS_TIMEOUT = 90
_REQUEST_TIMEOUT = 10
_POLL_SECONDS = 1.0


class AddressError(SpawnrError):
    """A copy runs, but its public address does not work."""


def wait_for_address(base_url: BaseUrl, name: str, path: str) -> None:
    """Waits for a 200 answer. A new address needs a moment to become active."""
    deadline = time.monotonic() + ADDRESS_TIMEOUT
    while (answer := _request(base_url, name, path)) != "200":
        if time.monotonic() > deadline:
            raise AddressError(f"{base_url.url_for(name)}{path} does not work: {answer}.")
        time.sleep(_POLL_SECONDS)


def _request(base_url: BaseUrl, name: str, path: str) -> str:
    # Connects to the base address and sends the copy's name as the Host header.
    # Browsers find names such as "x.localhost" themselves, but Python on macOS
    # cannot look them up.
    connect = (
        http.client.HTTPSConnection if base_url.scheme == "https" else http.client.HTTPConnection
    )
    connection = connect(base_url.host, base_url.port, timeout=_REQUEST_TIMEOUT)
    try:
        connection.request("GET", path, headers={"Host": base_url.host_for(name)})
        return str(connection.getresponse().status)
    except (OSError, http.client.HTTPException) as error:
        return f"no answer ({error})"
    finally:
        connection.close()
