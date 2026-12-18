---
name: release-review
description: Hostile review of this branch (or main HEAD) against the last release tag, hunting regressions, memory-safety holes, weakened tests and gates, and breaking each change by attack. Use for "release review", "adversarial review" or "regression review".
---
# Release Review 🕵️

🔄 **TMC sync:** follow [TMC-SYNC](../../../AGENTS.md): read TMC every 5 minutes in a loop; joining mid-way → read the captain's plan, claim an `open:` job, start now; plan shows your step, report each step to the captain, move only on its `GO`.

Assume the release is broken and prove where. A clean verdict needs evidence for every file, not an absence of findings.

1. 📊 `git diff <last tag>...HEAD --stat`. Read **every** changed file beside its old version. ❌ sampling, ❌ "large generated diff, skimmed": generated files are checked against their generator.
2. 🔒 Memory safety first: bounds, lifetimes, GC vs ARC, FFI, `unsafe` without `// SAFETY:`, untrusted input, integer overflow.
3. 🚨 Every removed guard, error path, default, `Result` or effect handler is guilty until proven safe. Osprey never panics.
4. 🧪 Weakened proof is a regression: deleted or skipped tests, dropped assertions or permutations, lowered thresholds, looser goldens or `--allow`, new `if:` skips, raised timeouts, lint `allow`s, gates moved out of CI.
5. ⚔️ **Attack every behaviour change:** write a failing test or repro (empty, huge, unicode, RTL, concurrent, malformed, the boundary off by one) and run it. Run the released previous binaries beside HEAD where behaviour should match.
6. ♿ Accessibility and docs: lost labels, roles or keyboard paths; specs, docs and code disagreeing.
7. ✅ Confirm each finding: input → wrong output, with the command. Unproven → keep attacking or drop it.
8. 📋 Report severity first, each with its repro, plus the full file list reviewed. Any confirmed regression = release blocked. ❌ run full CI.
9. 🤖 Pi: ALWAYS `zai/glm-5.4`. You launched it, you own its output: review every line and fix whatever it breaks
