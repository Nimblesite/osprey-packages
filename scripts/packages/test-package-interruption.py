"""Pin manifest integrity when an Add process is interrupted during relock."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import subprocess
import tempfile
from threading import Event, Thread
import unittest

from client_fixture import assert_no_local_overlay, client, write_main

MANIFEST = '[project]\nname="interruption-proof"\nsource_roots=["src"]\nentry="src/main.osp"\n'
LISTING = json.dumps({"packages": [{"key": "@demo/one", "releases": [
    {"epoch": 1, "ordinal": 1, "digest": "sha256:" + "a" * 64}]}]}).encode()


def handler_for(relocking, release, listing):
    class Handler(BaseHTTPRequestHandler):
        requests_seen = 0

        def do_GET(self):
            Handler.requests_seen += 1
            if Handler.requests_seen == 2:
                relocking.set()
                release.wait(20)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(listing)))
            self.end_headers()
            self.wfile.write(listing)

        def log_message(self, *_args):
            pass
    return Handler


@contextmanager
def registry(listing=LISTING):
    relocking, release = Event(), Event()
    server = HTTPServer(("127.0.0.1", 0), handler_for(relocking, release, listing))
    worker = Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield server.server_port, relocking
    finally:
        release.set()
        server.shutdown()
        server.server_close()
        worker.join()


def prepare(directory, content=MANIFEST):
    write_main(directory)
    manifest = directory / "osprey.toml"
    manifest.write_bytes(content.encode())
    return manifest


def assert_manifest_kept(test, directory, content, message):
    """The interrupted Add left the manifest's exact bytes and wrote no lock."""
    test.assertEqual((directory / "osprey.toml").read_bytes(), content.encode(), message)
    test.assertFalse((directory / "osprey.lock").exists())


def interrupt_add(directory, port, relocking, dependency="@demo/one"):
    with subprocess.Popen([client()], cwd=directory, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as child:
        try:
            child.stdin.write(f"--json add {dependency} --registry http://127.0.0.1:{port} --project .\n")
            child.stdin.flush()
            if not relocking.wait(15):
                raise AssertionError("Add did not reach its relock request")
        finally:
            child.kill()
            child.communicate()


class PackageInterruptionTests(unittest.TestCase):
    def test_interruption_during_relock_preserves_manifest(self):
        for content in [MANIFEST, "# Existing project — keep exact bytes\r\n" + MANIFEST.replace("\n", "\r\n")]:
            with self.subTest(manifest=content), tempfile.TemporaryDirectory(prefix="osprey-interruption-") as path:
                directory = Path(path)
                prepare(directory, content)
                with registry() as (port, relocking):
                    interrupt_add(directory, port, relocking)
                assert_manifest_kept(self, directory, content, "Interrupted Add must not leave a dependency without a lock")

    def test_interrupted_unpublished_local_add_preserves_manifest(self):
        with tempfile.TemporaryDirectory(prefix="osprey-local-interruption-") as path:
            directory = Path(path)
            prepare(directory)
            local = directory / "local"
            local.mkdir()
            prepare(local, MANIFEST + '[package]\nname="@demo/one"\nlicense="MIT"\nsummary="local"\nkeywords=["local"]\n')
            with registry(b'{"packages":[]}') as (port, relocking):
                interrupt_add(directory, port, relocking, "./local")
            assert_manifest_kept(self, directory, MANIFEST, "Interrupted unpublished local Add must preserve the manifest")
            assert_no_local_overlay(self, directory)


if __name__ == "__main__":
    unittest.main()
