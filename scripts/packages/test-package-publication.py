"""Real-client publication and installed-source integrity regressions."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import resource
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.request import urlopen

from client_fixture import ROOT, assert_no_local_overlay, assert_refused, client, write_main

MANIFEST = ('[project]\nname="publication-proof"\nsource_roots=["src"]\n'
            '[package]\nname="@demo/proof"\nlicense="MIT"\nsummary="proof"\nkeywords=["proof"]\n')
CACHES = ["src/.deslop/cache/fingerprint.bin", "src/.osprey/cache/entry.bin",
          "src/__pycache__/module.pyc", "src/nested/.git/index"]


def prepare(project, package="@demo/proof"):
    project.mkdir()
    (project / "osprey.toml").write_text(MANIFEST.replace("@demo/proof", package))
    write_main(project)
    for name in CACHES:
        path = project / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"\x80binary-cache")


@contextmanager
def read_only(path, permissions=0o444):
    mode = path.stat().st_mode
    path.chmod(permissions)
    try:
        yield
    finally:
        path.chmod(mode)


def run(*words, directory=None, env=None):
    return subprocess.run([client(), *map(str, words)], cwd=directory, text=True, capture_output=True, timeout=30,
                          env=None if env is None else {**os.environ, **env})


def command(*words, directory=None, env=None):
    """Run with --json; the process exit status is always the report's status (#85)."""
    result = run("--json", *words, directory=directory, env=env)
    report = json.loads(result.stdout.splitlines()[0])
    if result.returncode != report["status"]:
        raise AssertionError(f"exit {result.returncode} != status {report['status']}: {result.stdout}")
    return report


# Wall-clock budget: refused connections return at once, so an attempt count
# would give a loaded host only a few seconds to start the server.
READY_SECONDS = 15
# CPU time, not wall-clock time, so a loaded host changes nothing.
CPU_SECONDS = 10


def wait_ready(child, origin):
    deadline = time.monotonic() + READY_SECONDS
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise AssertionError("Registry exited before readiness")
        try:
            with urlopen(origin + "/v1/health", timeout=.2) as response:
                if response.status == 200:
                    return
        except OSError:
            time.sleep(.05)
    raise AssertionError("Registry did not become ready")


def stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


@contextmanager
def native_registry(work, registry):
    server = work / "http"
    server.mkdir()
    shutil.copy2(os.environ.get("OSPREY_REGISTRY_SERVER", ROOT / ".osprey/e2e/registry-server"), server / "server")
    with socket.socket() as available:
        available.bind(("127.0.0.1", 0))
        port = available.getsockname()[1]
    (server / "registry-server.json").write_text(json.dumps({"address": "127.0.0.1", "port": port, "root": str(registry)}))
    with (server / "server.log").open("wb") as log:
        child = subprocess.Popen([str(server / "server")], cwd=server, stdout=log, stderr=log)
        try:
            origin = f"http://127.0.0.1:{port}"
            wait_ready(child, origin)
            yield origin, child
        finally:
            stop(child)


@contextmanager
def staged(prefix):
    """A prepared project and an empty folder registry beside it."""
    with tempfile.TemporaryDirectory(prefix=prefix) as path:
        project, registry = Path(path) / "project", Path(path) / "registry"
        prepare(project)
        registry.mkdir()
        yield project, registry


@contextmanager
def installed_package():
    with staged("osprey fetch integrity ") as (project, registry):
        work, consumer = project.parent, project.parent / "consumer"
        assert command("publish", "--folder", registry, "--project", project)["status"] == 0
        consumer.mkdir()
        (consumer / "src").mkdir()
        (consumer / "osprey.toml").write_text('[project]\nname="consumer"\nsource_roots=["src"]\n[dependencies]\n"@demo/proof"={epoch=1,min_release=1}\n')
        with native_registry(work, registry) as (origin, child):
            assert command("lock", "--registry", origin, "--project", consumer)["status"] == 0
            assert command("verify", "--offline", "--project", consumer)["status"] == 0
            tree = next((consumer / ".osprey/packages/@demo/proof").iterdir())
            yield consumer, tree, origin, child


class PackagePublicationTests(unittest.TestCase):
    def test_generated_caches_are_excluded_before_reading(self):
        with staged("osprey publish proof ") as (project, registry):
            report = command("publish", "--folder", registry, "--project", project)
            self.assertEqual(report["status"], 0, report)
            release = registry / "@demo/proof/1.1"
            self.assertEqual((release / "src/main.osp").read_text(), 'fn main() = print("ok")\n')
            for name in CACHES:
                self.assertFalse((release / name).exists(), f"Generated cache published: {name}")

    def test_checking_a_large_source_costs_seconds_not_minutes(self):
        """A 700 KB source took over 30 s of CPU when every byte read measured the whole file (#227)."""
        with staged("osprey large source ") as (project, registry):
            (project / "src/large.osp").write_text("".join(f"/// Entry {n}.\nexport fn entry{n}(input_{n}) = input_{n} + {n}\n" for n in range(11000)))
            result = subprocess.run([client(), "--json", "publish", "--folder", str(registry), "--project", str(project)], text=True,
                                    capture_output=True, preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS)))
            self.assertEqual(result.returncode, 0, f"exit {result.returncode}: {result.stdout}{result.stderr}")
            self.assertTrue((registry / "@demo/proof/1.1/src/large.osp").exists())

    def test_add_remove_round_trip_keeps_offline_verification(self):
        with installed_package() as (consumer, _tree, origin, _child):
            for action in ["remove", "add"]:
                report = command(action, "@demo/proof", "--registry", origin, "--project", consumer)
                self.assertEqual(report["status"], 0, report)
                self.assertEqual('"@demo/proof"' in (consumer / "osprey.toml").read_text(), action == "add")
                verified = command("verify", "--offline", "--project", consumer)
                self.assertEqual(verified["status"], 0, verified)

    def test_failed_first_published_local_add_preserves_absent_files(self):
        with installed_package() as (consumer, _tree, origin, _child):
            manifest, release_lock = consumer / "osprey.toml", consumer / "osprey.lock"
            manifest.write_text(manifest.read_text().split("[dependencies]")[0])
            original = manifest.read_bytes()
            release_lock.unlink()
            prepare(consumer / "local")
            (consumer / "osprey.local.lock").mkdir()
            refused = command("add", "./local", "--registry", origin, "--project", consumer)
            self.assertNotEqual(refused["status"], 0, refused)
            self.assertEqual(manifest.read_bytes(), original)
            self.assertEqual([path.name for path in [release_lock, consumer / "osprey.local.toml"] if path.exists()], [],
                             "Rollback must restore absence, not leave a stale lock or empty overlay")

    def test_local_add_preserves_empty_or_unreadable_overlay(self):
        for unreadable in [False, True]:
            with self.subTest(unreadable=unreadable), installed_package() as (consumer, _tree, origin, _child):
                prepare(consumer / "local", "@demo/local")
                manifest = consumer / "osprey.toml"
                original = manifest.read_bytes()
                overlay = consumer / "osprey.local.toml"
                overlay.write_bytes(b"")
                (consumer / "osprey.local.lock").mkdir()
                with read_only(overlay, 0 if unreadable else 0o644):
                    assert_refused(self, command("add", "./local", "--registry", origin, "--project", consumer))
                self.assertEqual(manifest.read_bytes(), original)
                self.assertTrue(overlay.is_file(), "Rollback must retain an existing empty overlay")
                self.assertEqual(overlay.read_bytes(), b"")
                self.assertTrue((consumer / "osprey.local.lock").is_dir())

    def test_local_add_rejects_invalid_epochs_without_mutation(self):
        for epoch in ["garbage", "0", "-1"]:
            with self.subTest(epoch=epoch), installed_package() as (consumer, _tree, origin, _child):
                prepare(consumer / "local", "@demo/local")
                original = (consumer / "osprey.toml").read_bytes()
                report = command("add", "./local", "--epoch", epoch, "--registry", origin, "--project", consumer)
                self.assertEqual(report["status"], 2, report)
                self.assertIn("add.usage", report["lines"])
                self.assertEqual((consumer / "osprey.toml").read_bytes(), original)
                assert_no_local_overlay(self, consumer)

    def test_local_add_commits_and_rolls_back_failed_development_lock_write(self):
        with installed_package() as (consumer, _tree, origin, _child):
            prepare(consumer / "local", "@demo/local")
            added = command("add", "./local", "--registry", origin, "--project", consumer)
            self.assertEqual(added["status"], 0, added)
            manifest, overlay, lock = [consumer / name for name in
                                       ["osprey.toml", "osprey.local.toml", "osprey.local.lock"]]
            self.assertIn(b'"@demo/local"', manifest.read_bytes())
            self.assertIn(b'"@demo/local"', overlay.read_bytes())
            originals = {path: path.read_bytes() for path in [manifest, overlay, lock]}
            prepare(consumer / "second", "@demo/second")
            with read_only(lock):
                assert_refused(self, command("add", "./second", "--registry", origin, "--project", consumer))
                for path, content in originals.items():
                    self.assertEqual(path.read_bytes(), content, str(path))

    def test_failed_lock_write_restores_manifest(self):
        with installed_package() as (consumer, _tree, origin, _child):
            manifest, lock = consumer / "osprey.toml", consumer / "osprey.lock"
            original_manifest, original_lock = manifest.read_bytes(), lock.read_bytes()
            with read_only(lock):
                assert_refused(self, command("remove", "@demo/proof", "--registry", origin, "--project", consumer))
                self.assertEqual(manifest.read_bytes(), original_manifest)
                self.assertEqual(lock.read_bytes(), original_lock)


class PackageFetchIntegrityTests(unittest.TestCase):
    def test_refetch_cannot_succeed_with_a_corrupt_tree(self):
        kinds = ("extra", "direct-extra", "modified", "symlink", "hardlink", "offline")

        def exercise(kind):
            with installed_package() as (project, tree, origin, child):
                corrupt(kind, project, tree, child)
                report = (command("fetch", "@demo/proof", "--registry", origin, directory=project)
                          if kind == "direct-extra" else command("fetch", "--registry", origin, "--project", project))
                verified = command("verify", "--offline", "--project", project)
                main_text = (tree / "src/main.osp").read_text() if (tree / "src/main.osp").exists() else None
                outside_text = (project / "outside.txt").read_text() if (project / "outside.txt").exists() else None
                return kind, report, verified, main_text, outside_text

        with ThreadPoolExecutor(max_workers=len(kinds)) as pool:
            outcomes = list(pool.map(exercise, kinds))
        for kind, report, verified, main_text, outside_text in outcomes:
            with self.subTest(kind=kind):
                self.assertTrue(report["status"] != 0 or verified["status"] == 0,
                                f"Successful fetch left a corrupt tree: {report}; {verified}")
                if kind == "modified":
                    self.assertEqual((report["status"], verified["status"]), (0, 0))
                    self.assertEqual(main_text, 'fn main() = print("ok")\n')
                if kind in ("symlink", "hardlink"):
                    self.assertEqual(outside_text, "preserve\n",
                                     "Fetch must never overwrite a file outside the package through a link")
                if kind in ("symlink", "hardlink", "offline"):
                    self.assertNotEqual(report["status"], 0, report)
                if kind == "offline":
                    self.assertNotEqual(verified["status"], 0, verified)


class ExitStatusTests(unittest.TestCase):
    """A refused command exits non-zero, in plain and --json mode, and the exit equals the reported status (#85)."""

    def test_executable_and_linked_sources_are_refused_whatever_the_environment(self):
        """A POSIX host keeps its executable-bit and link-count checks even when SYSTEMROOT says Windows."""
        environments = [{}, {"SYSTEMROOT": "C:\\Windows"}, {"SYSTEMROOT": "C:\\Windows", "OS": "Windows_NT"}]
        for kind in ("executable", "hardlink"):
            for env in environments:
                with self.subTest(kind=kind, env=env), staged("osprey publish kind ") as (project, registry):
                    extra = project / "src/extra.osp"
                    if kind == "executable":
                        extra.write_text("fn extra() = 1\n")
                        extra.chmod(0o755)
                    else:
                        os.link(project / "src/main.osp", extra)
                    report = command("publish", "--folder", registry, "--project", project, env=env)
                    assert_refused(self, report)
                    self.assertIn(f"source.kind.{'executable' if kind == 'executable' else 'special'}", json.dumps(report))
                    self.assertFalse((registry / "@demo/proof").exists(), report)

    def test_refusals_exit_non_zero(self):
        with tempfile.TemporaryDirectory() as work:
            project = Path(work) / "project"
            prepare(project)
            missing = project.parent / "missing"
            prepare(missing)
            (missing / "osprey.toml").write_text(MANIFEST + '[dependencies]\n"@demo/absent"={epoch=1,min_release=1}\n')
            cases = [(missing, ["lock", "--registry", "http://127.0.0.1:9"]), (project, ["fetch"]), (project, ["build"]),
                     (project, ["verify", "--offline"]), (project, ["no-such-command"])]
            invocations = [(directory, words, mode) for directory, words in cases for mode in ([], ["--json"])]
            with ThreadPoolExecutor(max_workers=len(invocations)) as pool:
                outcomes = list(pool.map(lambda item: (item[1], item[2], run(*item[2], *item[1], "--project", item[0])), invocations))
            for words, mode, result in outcomes:
                with self.subTest(words=words, mode=mode):
                    self.assertNotEqual(result.returncode, 0, result.stdout)
                    last = result.stdout.splitlines()[-1]
                    self.assertEqual(last, f"status: {result.returncode}", result.stdout)
                    if mode:
                        self.assertEqual(json.loads(result.stdout.splitlines()[0])["status"], result.returncode)

    def test_success_exits_zero(self):
        with installed_package() as (consumer, _tree, _origin, _child):
            for mode in ([], ["--json"]):
                with self.subTest(mode=mode):
                    result = run(*mode, "verify", "--offline", "--project", consumer)
                    self.assertEqual((result.returncode, result.stdout.splitlines()[-1]), (0, "status: 0"), result.stdout)


def corrupt(kind, project, tree, child):
    target = tree / ("src/unexpected.osp" if kind in ("extra", "direct-extra") else "src/main.osp")
    if kind in ("symlink", "hardlink"):
        outside = project / "outside.txt"
        outside.write_text("preserve\n")
        target.unlink()
        if kind == "hardlink":
            os.link(outside, target)
        else:
            target.symlink_to(outside)
    else:
        target.write_text("fn wrong() = 0\n")
    if kind == "offline":
        stop(child)


if __name__ == "__main__":
    unittest.main()
