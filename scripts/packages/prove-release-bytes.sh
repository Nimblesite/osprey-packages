#!/usr/bin/env bash
# [PACKAGE-HOSTED-PUBLISH-FLOW] Check the ARC hosted API's emitted IR with Osprey's IR-to-Lean translator.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
compiler="$root/target/osprey/osprey"
commit=$("$root/scripts/osprey-toolchain.sh" --source-commit)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
source_repo=${OSPREY_PROOF_REPO:-}
if [[ -z $source_repo ]]; then
  source_repo="$out/upstream.git"
  git init -q --bare "$source_repo"
  git -C "$source_repo" remote add origin https://github.com/Nimblesite/osprey.git
  git -C "$source_repo" fetch -q --depth=1 --filter=blob:none origin "$commit"
fi
translator=src/osprey/examples/proof/ir_lean
model=src/toolchain/benchmarks/proof/tools
git -C "$source_repo" archive "$commit" "$translator" "$model/LlvmSubset" "$model/LlvmSubset.lean" \
  "$model/OwnershipLedger.lean" "$model/lean-toolchain" | tar -x -C "$out"
mkdir -p "$out/src/osprey/packages"
ln -s "$root/target/osprey/packages/xdsl" "$out/src/osprey/packages/xdsl"
"$compiler" "$out/$translator" --compile --quiet --warnings-as-errors -o "$out/ir_lean"
"$compiler" "$root/src/manager/api/hosted" --llvm --memory=arc > "$out/api.ll"
llvm_bin=${LLVM_BIN:-$(dirname "$(command -v mlir-translate)")}
base=__osp_8x7265676973747279_5x4279746573
ownership=__osp_12x72656769737472795f617069_15x486f737465644f776e657273686970
"$llvm_bin/llvm-extract" --recursive --func="${base}_7x69734469676974" --func="${base}_13x6c6f7765724865784469676974" \
  --func="${base}_7x6973416c6e756d" --func="${base}_12x69734c6f7765724469676974" \
  --func="${ownership}_10x6272616e636842797465" --func="${ownership}_13x6469726563746f727942797465" \
  --func="__osp_12x72656769737472795f617069_13x486f7374656448656164657273_9x737061636542797465" \
  --func="__osp_12x72656769737472795f617069_13x486f7374656448656164657273_7x76697369626c65" \
  --func="__osp_12x72656769737472795f617069_13x486f7374656452657175657374_7x75726942797465" \
  --func="__osp_12x72656769737472795f617069_13x486f73746564436f6f6b696573_7x76697369626c65" \
  --func="__osp_12x72656769737472795f617069_8x4c6f67696e4b6d73_7x67726170686963" \
  --func="__osp_8x7265676973747279_4x4a736f6e_14x6578706f6e656e744d61726b6572" \
  --func="__osp_8x7265676973747279_9x43616e6f6e6963616c_11x6c69746572616c42797465" \
  --func="__osp_8x7265676973747279_8x4a736f6e5363616e_9x706c61696e42797465" \
  --func="__osp_8x7265676973747279_5x4e616d6573_6x627974654f6b" \
  -S "$out/api.ll" -o "$out/release.ll"
cd "$out/$model"
export LEAN_PATH="$PWD"
for unit in OwnershipLedger LlvmSubset/{Syntax,Memory,Force,Exec,Ledger,Tactic} LlvmSubset; do
  lean -DwarningAsError=true -o "$unit.olean" "$unit.lean"
done
# One Lean file per theorem: the kernel checks one theorem on one core, so each gets its own process.
proofs="$root/scripts/packages/proofs/ReleaseBytes.lean"
mkdir "$out/parts"
awk -v parts="$out/parts" '
  /^theorem / { name = $2; held = 1 }
  held { body[name] = body[name] $0 "\n"; if ($0 == "") held = 0; next }
  $0 != "end ReleaseBytes" { shared = shared $0 "\n" }
  END { for (name in body) printf "%s%send ReleaseBytes\n", shared, body[name] > (parts "/" name ".lean") }
' "$proofs"
theorems=$(sed -n 's/^theorem \([A-Za-z]*\) .*/\1/p' "$proofs")
for theorem in $theorems commitHex uriByte; do [[ -s $out/parts/$theorem.lean ]] || { echo "Lost theorem $theorem" >&2; exit 1; }; done
# Translate an IR file in its own copy of the model.
translate() {
  cp -R "$out/$model" "$out/$1" && cd "$out/$1" && export LEAN_PATH="$PWD"
  "$llvm_bin/mlir-translate" --import-llvm "$out/$1.ll" | "$llvm_bin/mlir-opt" --mlir-print-op-generic > "$1.mlir"
  "$out/ir_lean" "$1.mlir" ReleaseIR > ReleaseIR.lean
  if grep -Eq 'REFUSED|IR-LEAN-FAILED' ReleaseIR.lean; then cat ReleaseIR.lean >&2; return 2; fi
  lean -DwarningAsError=true -o ReleaseIR.olean ReleaseIR.lean
}
# Widen hexadecimal to include 'g' and allow a backslash in the request target.
sed -e 's/i64 102)/i64 103)/g' -e '/icmp ne i64/s/, 92$/, 0/' "$out/release.ll" > "$out/mutant.ll"
if cmp -s "$out/release.ll" "$out/mutant.ll"; then echo "Missing hex bound for mutation" >&2; exit 1; fi
(translate release) & accepted=$!
(translate mutant) & changed=$!
wait "$accepted" && wait "$changed"
# Every theorem against the release, and against the mutant the two theorems its changes falsify.
# A check that Lean refuses leaves `<ir>.<theorem>.refused` beside its output.
export out
{ for theorem in $theorems; do echo "release $theorem"; done; echo "mutant commitHex"; echo "mutant uriByte"; } |
  xargs -P "$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)" -n 2 sh -c '
    cd "$out/$0" && LEAN_PATH="$PWD" lean -DwarningAsError=true "$out/parts/$1.lean" > "$out/$0.$1.out" 2>&1 ||
      : > "$out/$0.$1.refused"'
for theorem in $theorems; do
  [[ -e $out/release.$theorem.out ]] || { echo "Lean never checked $theorem" >&2; exit 1; }
  if [[ -e $out/release.$theorem.refused ]]; then cat "$out/release.$theorem.out" >&2; exit 1; fi
done
for theorem in commitHex uriByte; do
  if [[ ! -e $out/mutant.$theorem.refused ]]; then echo "Lean accepted the changed release or URI policy: $theorem" >&2; exit 1; fi
  grep -Fq "$theorem.lean" "$out/mutant.$theorem.out" || { echo "Mutant failed before Lean checked $theorem" >&2; exit 1; }
done
echo 'Lean verified eighteen release, authentication and JSON byte predicates over all 256 bytes and rejected both the hex and URI mutations.'
