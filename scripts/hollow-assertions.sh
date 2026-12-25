#!/usr/bin/env bash
# [PROOF-GUARD] Fails on an assertion that passes whatever the code does, such as `expect (true, true)` or `assert(true)`.
# hollow-allow.txt, beside the guard's other lists, explains the few that are right: the arm of a match whose other arm fails.
#
# Usage: hollow-assertions.sh    (PROOF_GUARD_ROOT and PROOF_GUARD_CONFIG override the repository and the lists)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
config=${PROOF_GUARD_CONFIG:-$here/proof-guard}
cd "${PROOF_GUARD_ROOT:-$(git -C "$here" rev-parse --show-toplevel)}"
[ -f "$config/hollow-allow.txt" ] || { echo "hollow-assertions: $config/hollow-allow.txt is missing"; exit 1; }
hollow='(assert(_true)?!?|assert\.(ok|isTrue|equal|strictEqual)|assertTrue|XCTAssert(True)?|Assert\.(True|IsTrue|That)|(debug_)?assert!|expectTrue)[[:space:]]*\([[:space:]]*(true|True|1 == 1)[[:space:]]*[,)]'
hollow="$hollow|(assert_eq!|assertEquals?|assert\.(equal|strictEqual|deepEqual)|Assert\.(AreEqual|Equal)|expectEqual|expect)[[:space:]]*\([[:space:]]*(true, *(true|isTrue)|false, *(false|isFalse)|1, *1)[[:space:]]*[,)]"
hollow="$hollow|expect\((true|1)\)\.(toBe|toEqual|toStrictEqual)\((true|1)\)|expect\(true\)\.toBeTruthy\(|^[[:space:]]*assert True([^A-Za-z0-9_]|\$)"
hits=$(git -c core.quotepath=off grep -anE --untracked -e "$hollow" -- '*.osp' '*.ospml' '*.py' '*.ts' '*.tsx' '*.js' '*.mjs' '*.rs' '*.cs' '*.fs' '*.swift' '*.kt' '*.java' '*.dart' '*.c' '*.cpp' | tr -d '\000' || [ $? -eq 1 ])
faults=$(printf '%s' "$hits" | awk -v allow="$config/hollow-allow.txt" -v fault='hollow assertion: it passes whatever the code does, so assert the real value' -f "$here/proof-guard/explain.awk")
if [ -n "$faults" ]; then
  echo "hollow-assertions: FAILED [PROOF-GUARD]"
  printf '%s\n' "$faults" | sed 's/^/  /'
  exit 1
fi
echo "hollow-assertions: $(printf '%s' "$hits" | grep -c . || true) explained, none hollow"
