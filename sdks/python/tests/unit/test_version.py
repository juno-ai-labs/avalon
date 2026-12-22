import importlib
import sys
from collections.abc import Iterator

import pytest

from rally import _version


@pytest.fixture
def no_metadata(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    with monkeypatch.context() as patch:
        # Python finds a package's metadata through these finders.
        patch.setattr("sys.meta_path", [f for f in sys.meta_path if not hasattr(f, "find_distributions")])
        yield
    importlib.reload(_version)


def test_imports_without_package_metadata(no_metadata: None) -> None:
    spec = _version.__spec__
    assert spec is not None
    assert spec.loader is not None
    spec.loader.exec_module(_version)
    assert _version.__version__ == "unknown"
