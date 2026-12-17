"""SQLite access for the index, always from a plain drive path.

S0 pitfall (DECISIONS 2026-12-17): the worker's runtime path has the ``\\\\?\\`` long-path prefix. A SQLite URI built
from it is read as a network path, and inside the no-network sandbox the open stalls for about 20 s. Every index path
goes through ``plain_path`` before it reaches SQLite.
"""

import sqlite3
from urllib.request import pathname2url

from .jobdir import plain_path


def readonly_uri(path):
    """The read-only, immutable SQLite URI of a staged index file."""
    plain = plain_path(path)
    return "file:" + pathname2url(str(plain)) + "?mode=ro&immutable=1"


def connect_readonly(path):
    connection = sqlite3.connect(readonly_uri(path), uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def connect_new(path):
    """A new database file for writing (the path must not exist)."""
    plain = plain_path(path)
    plain.parent.mkdir(parents=True, exist_ok=True)
    if plain.exists():
        plain.unlink()
    return sqlite3.connect(str(plain))
