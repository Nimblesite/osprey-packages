#!/usr/bin/env bash
# [PACKAGE-HOSTED-PUBLISH-FLOW] Check the ARC hosted API's emitted IR with Osprey's IR-to-Lean translator.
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
ownership=__osp_12x72656769737472795f617069_15x486f737465644f776e657273686970
"$llvm_bin/llvm-extract" --recursive --func="${base}_7x69734469676974" --func="${base}_13x6c6f7765724865784469676974" \
  --func="${base}_7x6973416c6e756d" --func="${base}_12x69734c6f7765724469676974" \
  --func="__osp_8x7265676973747279_5x5061746873_7x72656642797465" --func="${ownership}_13x6469726563746f727942797465" \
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
toolchain_sha=$(shasum -a 256 "$root/scripts/osprey-toolchain.sh" | awk '{print $1}')
olean_cache=${RELEASE_PROOFS_OLEAN_CACHE:-}
if [[ -n "$olean_cache" && -f "$olean_cache/toolchain.sha256" && -f "$olean_cache/LlvmSubset.olean" ]] &&
   [[ "$(cat "$olean_cache/toolchain.sha256")" == "$toolchain_sha" ]]; then
  cp "$olean_cache"/*.olean .
  cp "$olean_cache"/LlvmSubset/*.olean LlvmSubset/
else
  for unit in OwnershipLedger LlvmSubset/{Syntax,Memory,Force,Arithmetic,Float64,Runtime,StringRuntime,Exec,Ledger,Soundness,Tactic} LlvmSubset; do
    lean -DwarningAsError=true -o "$unit.olean" "$unit.lean"
  done
  if [[ -n "$olean_cache" ]]; then
    mkdir -p "$olean_cache/LlvmSubset"
    cp ./*.olean "$olean_cache/"
    cp LlvmSubset/*.olean "$olean_cache/LlvmSubset/"
    printf '%s\n' "$toolchain_sha" > "$olean_cache/toolchain.sha256"
  fi
fi
# One Lean file per theorem: the kernel checks one theorem on one core, so each gets its own process.
proofs="$root/scripts/packages/proofs/ReleaseBytes.lean"
mkdir "$out/parts"
awk -v parts="$out/parts" '
  /^theorem / { name = $2; held = 1 }
  held { body[name] = body[name] $0 "\n"; if ($0 == "") held = 0; next }
  $0 != "end ReleaseBytes" { shared = shared $0 "\n" }
  END { for (name in body) printf "%s%send ReleaseBytes\n", shared, body[name] > (parts "/" name ".lean") }
' "$proofs"
theorems=$(sed -n 's/^theorem \([A-Za-z]*\) .*/\1/p' "$proofs" | grep -v 'Mutation$')
mutations=(commitHexMutation uriByteMutation)
for theorem in $theorems "${mutations[@]}"; do [[ -s $out/parts/$theorem.lean ]] || { echo "Lost theorem $theorem" >&2; exit 1; }; done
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
{ for theorem in $theorems; do echo "release $theorem"; done; for theorem in "${mutations[@]}"; do echo "mutant $theorem"; done; } |
  xargs -P "$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)" -n 2 sh -c '
    cd "$out/$0" && LEAN_PATH="$PWD" lean -DwarningAsError=true "$out/parts/$1.lean" > "$out/$0.$1.out" 2>&1 ||
      : > "$out/$0.$1.refused"'
checkProof() {
  [[ -e $out/$1.$2.out ]] || { echo "Lean never checked $2 against $1" >&2; exit 1; }
  if [[ -e $out/$1.$2.refused ]]; then cat "$out/$1.$2.out" >&2; exit 1; fi
}
for theorem in $theorems; do checkProof release "$theorem"; done
for theorem in "${mutations[@]}"; do
  checkProof mutant "$theorem"
done
echo 'Lean verified seventeen release, authentication and JSON byte predicates over all 256 bytes and proved both mutation counterexamples.'
