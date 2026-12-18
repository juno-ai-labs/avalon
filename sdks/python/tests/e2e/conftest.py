"""Starts the Rally SDK test server once per test run and hands its address to every end-to-end test.

The server is the real Rally server on Node over a fresh Postgres database,
with a scripted model (packages/server/scripts/sdk-test-server.ts). It exits
when its stdin closes, which happens when this process ends even if the
fixture's teardown never runs.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest

from rally import AsyncRally, Rally

REPOSITORY = Path(__file__).resolve().parents[4]


@dataclass(frozen=True)
class RallyServer:
    url: str
    api_key: str
    mcp_url: str


@pytest.fixture(scope="session")
def server() -> Iterator[RallyServer]:
    with tempfile.TemporaryFile() as log:
        process = subprocess.Popen(
            ["pnpm", "--silent", "--filter", "@rally/server", "sdk-test-server"],
            cwd=REPOSITORY,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=log,
            text=True,
        )
        assert process.stdout is not None
        assert process.stdin is not None
        line = process.stdout.readline()
        if not line:
            process.wait()
            log.seek(0)
            raise RuntimeError(f"The SDK test server exited before it started:\n{log.read().decode()}")
        started = json.loads(line)
        try:
            yield RallyServer(url=started["url"], api_key=started["apiKey"], mcp_url=started["mcpUrl"])
        finally:
            process.stdin.close()
            process.wait()


@pytest.fixture
def client(server: RallyServer) -> Iterator[Rally]:
    with Rally(api_key=server.api_key, base_url=server.url) as rally:
        yield rally


@pytest.fixture
async def async_client(server: RallyServer) -> AsyncIterator[AsyncRally]:
    async with AsyncRally(api_key=server.api_key, base_url=server.url) as rally:
        yield rally
