"""Fixtures shared by the osprey-pkg security suites (the test-package-*.py scripts)."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAIN = 'fn main() = print("ok")\n'


def client():
    """The osprey-pkg binary under test."""
    return str(Path(os.environ.get("OSPREY_PACKAGE_CLIENT", ROOT / "target/osprey-pkg")).resolve())


def write_main(directory):
    """Give `directory` a source root holding the one-line program every fixture project runs."""
    (directory / "src").mkdir()
    (directory / "src/main.osp").write_text(MAIN)


def assert_refused(test, report):
    """The client refused a command: a non-zero status, with its report as the failure message."""
    test.assertNotEqual(report["status"], 0, report)


def assert_no_local_overlay(test, directory):
    """A refused or interrupted Add leaves neither a development overlay nor an overlay lock behind."""
    for name in ("osprey.local.toml", "osprey.local.lock"):
        test.assertFalse((directory / name).exists())
