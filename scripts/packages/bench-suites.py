#!/usr/bin/env python3
"""Benchmark Osprey test suites: compile seconds, run seconds, peak RSS, and 10 slowest tests."""
import os
import platform
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OSPREY = Path(os.environ.get("OSPREY_COMPILER", ROOT / "target/osprey/osprey"))


def time_cmd():
    return ["/usr/bin/time", "-l"] if platform.system() == "Darwin" else ["/usr/bin/time", "-v"]


def parse_rss_mb(stderr_text):
    if platform.system() == "Darwin":
        m = re.search(r"^\s*(\d+)\s+maximum resident set size", stderr_text, re.M)
        return int(m.group(1)) / (1024 * 1024) if m else 0.0
    m = re.search(r"Maximum resident set size \(kbytes\):\s*(\d+)", stderr_text)
    return int(m.group(1)) / 1024.0 if m else 0.0


def run_timed(cmd, env=None):
    t0 = time.monotonic()
    proc = subprocess.Popen(
        ["nice", "-n", "19", *time_cmd(), *cmd],
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    tests = []
    last_t = t0
    assert proc.stdout is not None
    for line in proc.stdout:
        now = time.monotonic()
        stripped = line.strip()
        if stripped.startswith("ok ") or stripped.startswith("not ok "):
            tests.append((now - last_t, stripped))
            last_t = now
        elif stripped.startswith("# file:"):
            last_t = now
    _, err = proc.communicate()
    return proc.returncode, time.monotonic() - t0, parse_rss_mb(err), tests, err


def bench_suite(name, path, memory, extra_env=None):
    with tempfile.TemporaryDirectory(prefix=f"osprey-bench-{name}-") as tmp:
        out_bin = Path(tmp) / "suite"
        env = os.environ.copy()
        if extra_env:
            env.update(extra_env)
        c_rc, c_sec, c_rss, _, c_err = run_timed(
            [str(OSPREY), "build", str(ROOT / path), f"--memory={memory}", "--quiet", "-o", str(out_bin)],
            env=env,
        )
        if c_rc != 0:
            print(f"{name}: COMPILE FAILED rc={c_rc}\n{c_err}", flush=True)
            return c_rc
        r_rc, r_sec, r_rss, tests, _ = run_timed([str(out_bin)], env=env)
        print(f"=== {name} ({path}, {memory}) ===", flush=True)
        print(
            f"  compile: {c_sec:.2f}s (peak RSS {c_rss:.1f} MiB) | "
            f"run: {r_sec:.2f}s (peak RSS {r_rss:.1f} MiB) | "
            f"total: {c_sec + r_sec:.2f}s | rc={r_rc} | tests={len(tests)}",
            flush=True,
        )
        for dt, label in sorted(tests, reverse=True)[:10]:
            print(f"    {dt:6.2f}s  {label}", flush=True)
        return r_rc


def main():
    catalog = {
        "fixture-check": ("src/manager/core/fixture-check", "gc", None),
        "web": ("src/manager/web", "arc", None),
        "web-editor": ("src/manager/web/editor/tests", "arc", None),
        "cli-tests": ("src/manager/cli/tests", "gc", None),
        "core-tests": ("src/manager/core/tests", "gc", None),
        "api-tests": ("src/manager/api/tests", "arc", None),
        "cli-e2e": (
            "src/manager/cli/e2e",
            "gc",
            {"OSPREY_E2E_COMPILER": str(OSPREY), "OSPREY_E2E_MEMORY": "gc", "OSPREY_E2E_PORT": "24917"},
        ),
    }
    requested = sys.argv[1:] or ["all"]
    names = list(catalog.keys()) if requested == ["all"] else requested
    exit_code = 0
    for name in names:
        path, memory, extra_env = catalog[name]
        rc = bench_suite(name, path, memory, extra_env)
        if rc != 0:
            exit_code = rc
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
