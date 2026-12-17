from __future__ import annotations

import re

import httpx
import pytest

from rally import AsyncRally, Rally, RallyError

from .conftest import Recorder, json_answer


def test_a_client_without_a_base_url_names_both_ways_to_set_it() -> None:
    with pytest.raises(RallyError) as raised:
        Rally(api_key="rk_unit")

    assert str(raised.value) == (
        "No Rally base URL: pass base_url to the client or set the RALLY_BASE_URL environment variable."
    )
    assert raised.value.status is None


def test_a_client_without_an_api_key_names_both_ways_to_set_it() -> None:
    with pytest.raises(RallyError) as raised:
        AsyncRally(base_url="https://rally.test")

    assert (
        str(raised.value)
        == "No Rally API key: pass api_key to the client or set the RALLY_API_KEY environment variable."
    )


def test_options_fall_back_to_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RALLY_API_KEY", "rk_from_env")
    monkeypatch.setenv("RALLY_BASE_URL", "https://env.rally.test/")
    recorder = Recorder(json_answer({"id": "sess_1", "object": "session"}))

    client = Rally(http_client=httpx.Client(transport=httpx.MockTransport(recorder)))
    client.sessions.retrieve("sess_1")

    sent = recorder.requests[0]
    assert str(sent.url) == "https://env.rally.test/v1/sessions/sess_1"
    assert sent.headers["authorization"] == "Bearer rk_from_env"


def test_options_win_over_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RALLY_API_KEY", "rk_from_env")
    monkeypatch.setenv("RALLY_BASE_URL", "https://env.rally.test")

    client = Rally(api_key="rk_option", base_url="https://option.rally.test")

    assert (client.api_key, client.base_url) == ("rk_option", "https://option.rally.test")
    client.close()


def test_the_api_key_stays_out_of_the_client_repr_and_its_attributes() -> None:
    client = Rally(api_key="rk_secret_value", base_url="https://rally.test")

    assert repr(client) == "Rally(base_url='https://rally.test')"
    assert "rk_secret_value" not in repr(vars(client))
    assert client.api_key == "rk_secret_value"
    client.close()


def test_negative_retries_are_refused() -> None:
    with pytest.raises(ValueError, match="max_retries must be zero or more"):
        Rally(api_key="rk_unit", base_url="https://rally.test", max_retries=-1)


def test_an_own_client_has_no_timeout_unless_one_is_set() -> None:
    client = Rally(api_key="rk_unit", base_url="https://rally.test")

    assert client._http.timeout == httpx.Timeout(None)
    client.close()


@pytest.mark.parametrize(
    ("options", "message"),
    [
        ({"timeout": 0}, "timeout must be a positive number of seconds, or None"),
        ({"timeout": httpx.Timeout(5.0)}, "timeout must be a positive number of seconds, or None"),
        ({"retry_delay": (-1.0, 2.0)}, "retry_delay must be two numbers of seconds, zero or more"),
    ],
)
def test_an_option_out_of_range_is_refused(options: dict[str, object], message: str) -> None:
    with pytest.raises(ValueError, match=f"^{re.escape(message)}$"):
        Rally(api_key="rk_unit", base_url="https://rally.test", **options)  # type: ignore[arg-type]


def test_a_retry_delay_maximum_below_its_initial_delay_is_raised_to_it() -> None:
    client = Rally(api_key="rk_unit", base_url="https://rally.test", retry_delay=(2.0, 0.5))

    assert client.retry_delay == (2.0, 2.0)
    client.close()


@pytest.mark.parametrize(
    "key",
    ["rk_live_SECRET\n", "rk_live_SECRET\r\n", "rk_live\x00SECRET", "rk_live_SECRÉT", " rk_live_SECRET", "rk live"],
)
def test_a_key_that_cannot_go_in_a_header_is_refused_without_echoing_it(key: str) -> None:
    with pytest.raises(RallyError) as raised:
        Rally(api_key=key, base_url="https://rally.test")

    assert raised.value.message == (
        "api_key contains characters not allowed in an HTTP header (whitespace, control or non-ASCII)."
    )
    assert "SECRET" not in repr(raised.value)


def test_a_key_from_the_environment_with_a_trailing_newline_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RALLY_API_KEY", "rk_from_env\n")

    with pytest.raises(RallyError, match=r"^api_key contains characters not allowed in an HTTP header"):
        AsyncRally(base_url="https://rally.test")
