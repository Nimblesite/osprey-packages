#!/usr/bin/env bash
# [PACKAGE-HOSTED-PUBLISH-FLOW] Check the ARC hosted API's emitted IR with Osprey's IR-to-Lean translator.
# Usage: prove-release-bytes.sh [AUDITOR…]   Each theorem's compiled module is on LEAN_PATH when AUDITOR runs ([PROOF-GUARD]).
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
toolchain="$root/target/osprey"
compiler="$toolchain/osprey"
kit="$toolchain/proof-tools"
if [[ ! -x "$kit/ir_lean" || ! -f "$kit/lean-model/lean-toolchain" ||
      ! -f "$kit/lean-model/LlvmSubset.lean" || ! -f "$kit/lean-model/OwnershipLedger.lean" ]]; then
  echo 'The pinned Osprey release is missing its IR-to-Lean proof kit (Nimblesite/osprey#481).' >&2
  exit 1
fi
"$root/scripts/osprey-toolchain.sh" --verify-only "$toolchain"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
model=lean-model
cp -R "$kit/$model" "$out/$model"
"$compiler" "$root/src/manager/api/hosted" --llvm --memory=arc > "$out/api.ll"
llvm_bin=${LLVM_BIN:-$(dirname "$(command -v mlir-translate)")}
base=__osp_8x7265676973747279_5x4279746573
paths=__osp_8x7265676973747279_5x5061746873
"$llvm_bin/llvm-extract" --recursive --func="${base}_7x69734469676974" --func="${base}_13x6c6f7765724865784469676974" \
  --func="${base}_7x6973416c6e756d" --func="${base}_12x69734c6f7765724469676974" \
  --func="${paths}_7x72656642797465" --func="${paths}_16x7375626469726563746f727942797465" \
  --func="__osp_12x72656769737472795f617069_13x486f7374656448656164657273_9x737061636542797465" \
  --func="__osp_12x72656769737472795f617069_13x486f7374656448656164657273_7x76697369626c65" \
  --func="__osp_12x72656769737472795f617069_13x486f7374656452657175657374_7x75726942797465" \
  --func="__osp_12x72656769737472795f617069_8x4175746854657874_7x67726170686963" \
  --func="__osp_8x7265676973747279_4x4a736f6e_14x6578706f6e656e744d61726b6572" \
  --func="__osp_8x7265676973747279_9x43616e6f6e6963616c_11x6c69746572616c42797465" \
  --func="__osp_8x7265676973747279_8x4a736f6e5363616e_9x706c61696e42797465" \
  --func="__osp_8x7265676973747279_5x4e616d6573_6x627974654f6b" \
  -S "$out/api.ll" -o "$out/release.ll"
cd "$out/$model"
export LEAN_PATH="$PWD"
# Build order comes from the model's own imports, so modules a newer Osprey release adds are never missed.
units=$(find . -name '*.lean' | sed 's|^\./||; s|\.lean$||' | while read -r unit; do
  echo "$unit $unit"
  sed -n 's/^import //p' "$unit.lean" | tr . / | while read -r dep; do
    if [[ -f $dep.lean ]]; then echo "$dep $unit"; fi
  done
done | tsort)
for unit in $units; do
  lean -DwarningAsError=true -o "$unit.olean" "$unit.lean"
done
# One Lean file per theorem: the kernel checks one theorem on one core, so each gets its own process.
proofs="$root/scripts/packages/proofs/ReleaseBytes.lean"
theorems=$(sed -n 's/^theorem \([A-Za-z]*\) .*/\1/p' "$proofs" | grep -v 'Mutation$')
required=17
[[ $(wc -w <<< "$theorems") -eq $required ]] || { echo "Expected $required release theorems, found $(wc -w <<< "$theorems")" >&2; exit 1; }
mutations=(commitHexMutation uriByteMutation)
for theorem in $theorems "${mutations[@]}"; do mkdir -p "$out/parts/$theorem"; done
awk -v parts="$out/parts" '
  /^theorem / { name = $2; held = 1 }
  held { body[name] = body[name] $0 "\n"; if ($0 == "") held = 0; next }
  $0 != "end ReleaseBytes" { shared = shared $0 "\n" }
  END { for (name in body) printf "%s%send ReleaseBytes\n", shared, body[name] > (parts "/" name "/ReleaseBytes.lean") }
' "$proofs"
for theorem in $theorems "${mutations[@]}"; do [[ -s $out/parts/$theorem/ReleaseBytes.lean ]] || { echo "Lost theorem $theorem" >&2; exit 1; }; done
# Translate an IR file in its own copy of the model.
translate() {
  cp -R "$out/$model" "$out/$1" && cd "$out/$1" && export LEAN_PATH="$PWD"
  "$llvm_bin/mlir-translate" --import-llvm "$out/$1.ll" | "$llvm_bin/mlir-opt" --mlir-print-op-generic > "$1.mlir"
  "$kit/ir_lean" "$1.mlir" ReleaseIR > ReleaseIR.lean
  if grep -Eq 'REFUSED|IR-LEAN-FAILED' ReleaseIR.lean; then cat ReleaseIR.lean >&2; return 2; fi
  lean -DwarningAsError=true -o ReleaseIR.olean ReleaseIR.lean
}
# Widen hexadecimal to include 'g' and allow a backslash in the request target.
sed -e 's/i64 102)/i64 103)/g' -e '/icmp ne i64/s/, 92$/, 0/' "$out/release.ll" > "$out/mutant.ll"
if cmp -s "$out/release.ll" "$out/mutant.ll"; then echo "Missing release predicates for mutation" >&2; exit 1; fi
(translate release) & accepted=$!
(translate mutant) & changed=$!
wait "$accepted" && wait "$changed"
# Both the release theorems and the counterexamples against the mutant must pass the kernel.
export out
everyTheorem() { for theorem in $theorems; do echo "release $theorem"; done; for theorem in "${mutations[@]}"; do echo "mutant $theorem"; done; }
everyTheorem | xargs -P "$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)" -n 2 sh -c '
    cd "$out/parts/$1" && cp "$out/$0/lean-toolchain" . && LEAN_PATH="$out/$0" lean -DwarningAsError=true -o ReleaseBytes.olean ReleaseBytes.lean > "$out/$0.$1.out" 2>&1 ||
      : > "$out/$0.$1.refused"'
checkProof() {
  [[ -e $out/$1.$2.out ]] || { echo "Lean never checked $2 against $1" >&2; exit 1; }
  if [[ -e $out/$1.$2.refused ]]; then cat "$out/$1.$2.out" >&2; exit 1; fi
}
for theorem in $theorems; do checkProof release "$theorem"; done
for theorem in "${mutations[@]}"; do
  checkProof mutant "$theorem"
done
echo "Lean verified $required release, authentication and JSON byte predicates over all 256 bytes and proved both mutation counterexamples."
[[ $# -gt 0 ]] || exit 0
# Two at a time: checking one theorem again from nothing holds up to 7 GB.
everyTheorem | nice xargs -P 2 -n 2 bash -c '
    ir=${*: -2:1} theorem=${*: -1}
    cd "$out/parts/$theorem" && LEAN_PATH="$PWD:$out/$ir" "${@:1:$#-2}" || { echo "The audit refuses $theorem" >&2; exit 1; }' audit "$@"
