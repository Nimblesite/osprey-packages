#!/usr/bin/env bash
# [PROOF-GUARD] hollow-assertions.sh fires: plants one hollow assertion at a time in a small repository, and checks that real
# assertions, explained ones and an empty repository pass.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
repo=$work/repo
mkdir -p "$repo/guard"
git -C "$repo" init -q
cases=0
failed=0
run() { PROOF_GUARD_ROOT=$repo PROOF_GUARD_CONFIG=$repo/guard bash "$here/hollow-assertions.sh" > "$work/out" 2>&1; }
bad() { failed=$((failed + 1)); echo "FAIL: $1"; sed 's/^/    /' "$work/out"; }
# plant FILE LINE [ALLOW]: the only source file in the repository, and the only line of the list.
plant() { git -C "$repo" clean -qfdx; mkdir -p "$repo/guard"; printf '%b\n' "$2" > "$repo/$1"; printf '%s\n' "${3:-}" > "$repo/guard/hollow-allow.txt"; }
passes() { cases=$((cases + 1)); run || bad "$1: refused"; }
fails() { cases=$((cases + 1)); if run; then bad "$1: passed"; elif ! grep -qF -- "$2" "$work/out"; then bad "$1: failed without saying '$2'"; fi; }
hollow() { plant "$2" "$3"; fails "$1" "$2:1:"; }

hollow "Rust, asserts true" lib_test.rs '    assert!(true);'
hollow "Rust, a literal against itself" lib_test.rs '    assert_eq!(1, 1);'
hollow "Node, asserts true" ui.test.ts '  assert.ok(true, "it did not crash");'
hollow "Jest, expects true to be true" ui.test.ts '  expect(true).toBe(true);'
hollow "Osprey, expects true to be true" app_test.ospml '    _ => expect (true, true)'
hollow "Dart, expects true to be true" app_test.dart '  expect(true, isTrue);'
hollow "C#, asserts true" AppTests.cs '        Assert.True(true);'
hollow "Python, asserts True" test_app.py '    assert True'
hollow "Swift, asserts true" AppTests.swift '        XCTAssertTrue(true)'
hollow "a file git calls binary" nul_test.ospml '\0000 expect (true, true)'

plant lib_test.rs '    assert!(double(2) == 4); assert_eq!(1, count); assert.ok(trueCount(rows));'
passes "assertions about real values"
plant app_test.ospml '        Error _ => expect (true, true)' 'app_test.ospml | Error _ => expect (true, true) | the refusal is expected; the other arm fails'
passes "an explained assertion"
plant app_test.ospml '    _ => expect (true, true)' '* | * | anything'
fails "a line that explains everything" "a pattern would explain lines nobody has read"
grep -qF 'app_test.ospml:1:' "$work/out" || bad "a line that explains everything still hid the assertion"
plant app_test.ospml '    expect (total, 3)' 'app_test.ospml | Error _ => expect (true, true) | long gone'
fails "a line that explains nothing" "this line matches nothing, remove it"

echo "hollow-assertions.test: $cases cases, $failed failed"
[ "$failed" -eq 0 ]
