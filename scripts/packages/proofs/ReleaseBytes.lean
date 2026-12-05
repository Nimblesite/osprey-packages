import ReleaseIR

/- [PACKAGE-HOSTED-PUBLISH-FLOW] Run the hosted API's compiled predicates on
   every possible byte. A fault, timeout, or wrong result falsifies the theorem. -/
namespace ReleaseBytes
open LlvmSubset

def result (symbol : Nat) (byte : Fin 256) : Option Val :=
  ((runFn ReleaseIR.module 16 symbol [.int byte.val] St.empty).toOption).map Prod.fst

def bit (p : Bool) : Option Val := some (.int (if p then 1 else 0))

set_option maxRecDepth 8192
set_option maxHeartbeats 4000000

theorem repositoryDigit : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x4279746573_7x69734469676974(i64)» b =
      bit (48 ≤ b.val && b.val ≤ 57) := by decide +kernel

def commitHexPolicy (b : Fin 256) : Bool := (48 ≤ b.val && b.val ≤ 57) || (97 ≤ b.val && b.val ≤ 102)

theorem commitHex : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x4279746573_13x6c6f7765724865784469676974(i64)» b =
      bit (commitHexPolicy b) := by decide +kernel

def lower (b : Fin 256) := 97 ≤ b.val && b.val ≤ 122
def upper (b : Fin 256) := 65 ≤ b.val && b.val ≤ 90
def decimal (b : Fin 256) := 48 ≤ b.val && b.val ≤ 57

theorem lowercase : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x4279746573_7x69734c6f776572(i64)» b =
      bit (lower b) := by decide +kernel

theorem letter : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x4279746573_8x69734c6574746572(i64)» b =
      bit (lower b || upper b) := by decide +kernel

theorem subdirectoryAlphanumeric : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x4279746573_12x69734c6f7765724469676974(i64)» b =
      bit (lower b || decimal b) := by decide +kernel

theorem branchAlphanumeric : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x4279746573_7x6973416c6e756d(i64)» b =
      bit (lower b || upper b || decimal b) := by decide +kernel

def punctuation (b : Fin 256) : Bool := [45, 46, 47, 95].contains b.val

theorem pathPunctuation : ∀ b : Fin 256,
    result ReleaseIR.«__osp_12x72656769737472795f617069_15x486f737465644f776e657273686970_15x7061746850756e6374756174696f6e(i64)» b =
      bit (punctuation b) := by decide +kernel

theorem refByte : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x5061746873_7x72656642797465(i64)» b =
      bit (lower b || upper b || decimal b || punctuation b) := by decide +kernel

theorem directoryByte : ∀ b : Fin 256,
    result ReleaseIR.«__osp_12x72656769737472795f617069_15x486f737465644f776e657273686970_13x6469726563746f727942797465(i64)» b =
      bit (lower b || decimal b || punctuation b) := by decide +kernel

/- [PACKAGE-HOSTED-EDGE] [PACKAGE-HOSTED-AUTH] Character policies at the hosted trust boundary. -/

theorem headerWhitespace : ∀ b : Fin 256,
    result ReleaseIR.«__osp_12x72656769737472795f617069_13x486f7374656448656164657273_9x737061636542797465(i64)» b =
      bit (b.val == 9 || b.val == 32) := by decide +kernel

theorem headerValue : ∀ b : Fin 256,
    result ReleaseIR.«__osp_12x72656769737472795f617069_13x486f7374656448656164657273_7x76697369626c65(i64)» b =
      bit (32 ≤ b.val && b.val ≤ 126) := by decide +kernel

def uriBytePolicy (b : Fin 256) : Bool := 33 ≤ b.val && b.val ≤ 126 && b.val != 92

theorem uriByte : ∀ b : Fin 256,
    result ReleaseIR.«__osp_12x72656769737472795f617069_13x486f7374656452657175657374_7x75726942797465(i64)» b =
      bit (uriBytePolicy b) := by decide +kernel

/- One graphic-byte policy: cookie values, sealed KMS tokens and the edge secret. -/
theorem graphicByte : ∀ b : Fin 256,
    result ReleaseIR.«__osp_12x72656769737472795f617069_8x4175746854657874_7x67726170686963(i64)» b =
      bit (33 ≤ b.val && b.val ≤ 126) := by decide +kernel

/- [PACKAGE-SECURITY-SCAN-VERDICT] A provider exponent starts with ASCII E or e. -/
theorem providerExponentMarker : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_4x4a736f6e_14x6578706f6e656e744d61726b6572(i64)» b =
      bit (b.val == 69 || b.val == 101) := by decide +kernel

theorem canonicalLiteral : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_9x43616e6f6e6963616c_11x6c69746572616c42797465(i64)» b =
      bit (32 ≤ b.val && b.val != 34 && b.val != 92) := by decide +kernel

theorem plainJsonAscii : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_8x4a736f6e5363616e_9x706c61696e42797465(i64)» b =
      bit (32 ≤ b.val && b.val < 128 && b.val != 34 && b.val != 92) := by decide +kernel

theorem packageNameByte : ∀ b : Fin 256,
    result ReleaseIR.«__osp_8x7265676973747279_5x4e616d6573_6x627974654f6b(i64)» b =
      bit (lower b || decimal b || b.val == 45) := by decide +kernel

/- Checked against the mutated IR. The kernel must demonstrate the wrong result on a concrete byte. -/

theorem commitHexMutation :
    result ReleaseIR.«__osp_8x7265676973747279_5x4279746573_13x6c6f7765724865784469676974(i64)» 103 = bit true ∧
      commitHexPolicy 103 = false := by decide +kernel

theorem uriByteMutation :
    result ReleaseIR.«__osp_12x72656769737472795f617069_13x486f7374656452657175657374_7x75726942797465(i64)» 92 = bit true ∧
      uriBytePolicy 92 = false := by decide +kernel

end ReleaseBytes
