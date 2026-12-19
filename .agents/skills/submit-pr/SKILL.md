---
name: submit-pr
description: Takes the push captaincy, pushes the branch, opens or updates its PR, then races the PR's CI with the same checks run locally and fixes every red at its root, until the PR is green. Use when the user asks to submit, create or open a PR, and from /release.
disable-model-invocation: true
---
# Submit PR 🚀

🔄 **[TMC-SYNC](../../../AGENTS.md):** read TMC every 5 minutes; joining mid-way → read the captain's plan, claim an `open:` job, start now; report each step to the captain, move only on its `GO`.

1. 🔒 `lock query captain:osprey-packages`. **Held** → send the holder "ACK <name>: <uncommitted files or none>", take only its assignments, ❌ push. **Free** → acquire it, renew it every 5 minutes (also while watching CI) and broadcast "PR[<branch>] captain <name>. FREEZE. Only I push. Commit locally, send SHAs."
2. 📝 **Docs first:** run `/update-docs` on the branch's diff and commit its fixes before every push. A behaviour change without its doc is not ready.
3. 🚀 Captain: never from `main`; `git push`; `gh pr create` (or `gh pr edit`) with a body sourced only from `git diff origin/main...HEAD`: what, why, named tests and what each asserts, spec IDs. ❌ closing keywords: issues close only after a verified release
4. 🏁 **Race it:** run `/ci-prep` locally WHILE CI runs, split across agents. ❌ holding a push for it
5. 🔴 **Every red, not the first:** `gh run view <id> --log-failed` for every failed job plus every local red; one agent per failure, root-cause fixes in parallel. The captain pushes the moment every known red is fixed. A remote red local missed → teach `/ci-prep` to catch it
6. 🎲 Flake → remove the nondeterminism. ❌ reruns, skips, weakened tests or gates, raised timeouts, `continue-on-error`
7. 🟢 Every check green → done. ❌ merge here: the user's call, or `/release`'s. Outside a release, release the lock and broadcast "PR[<branch>] green. Pushes open."
