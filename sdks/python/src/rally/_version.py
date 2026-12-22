from importlib.metadata import PackageNotFoundError, version

try:
    __version__ = version("rallywithai")
except PackageNotFoundError:
    # A bundled or vendored copy may not carry the package's metadata.
    __version__ = "unknown"
