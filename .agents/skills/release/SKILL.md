---
name: release
description: Drives the current branch to a live osprey-packages release — one captain, PR, local CI racing remote CI, root-cause fixes, squash merge, adversarial release review — looping until the review finds no regressions, then tags and verifies the published release. Use when the user says "release", "ship a release", "get a release live", or "cut a release".
---

# Release

```
/submit-pr (captain, FREEZE, push, PR, race CI to green) → squash merge
   → release-review → regressions? → fix → back to /submit-pr
                    → clean?      → tag → verify-release
```

🛑 **Don't stop until the release is live and verified.** Red CI, a failed review or a broken publish is the next fix.

🛑 **ILLEGAL release:** one shipping a known regression, or whose `/release-review` against the previous tag was skipped, partial, or run on any commit but the one tagged.

🛑 **NO RELEASE WITHOUT OFFICIAL SIGN-OFFS ([RELEASE-SIGN-OFF]).** No merge and no tag until **every agent currently working on this repository on TMC** has officially signed off. **Always at least 2 sign-offs:** with fewer than 2 agents, at least one pi (`zai/glm-5.4`) must review and sign off as well.
- A sign-off is `SIGN-OFF release <name> PASS @ <SHA>` on TMC, after that agent's own review of the diff, including any UI it changes. The captain relays a pi's verdict word for word.
- **All agents are the gate.** Whoever signs off is officially RESPONSIBLE, together with the author and the captain, for every regression and every weakened verification in that SHA: deleted, skipped or loosened tests, dropped assertions, lowered thresholds, lost proofs. So check for both before signing; the sign-off says you did.
- One that gets out: every signer helps find it, pin it with a test and fix it before any other work, and the release report names who signed.
- It counts only for that SHA: a new commit needs every sign-off again. `FAIL`, silence, an ACK or green CI is not a sign-off.
- Every review finding ends in a fix SHA or a stated reason, never ignored. The captain lists the sign-offs in the release report.
- A silent agent is pinged after 15 minutes; after 15 more it is marked `absent` and a pi reviews and signs off in its place.

## 🛑 Hard rules (broken → fix it at once, keep going, list it in the report)

1. **ONE captain:** whoever holds the TMC lock `captain:osprey-packages` (`/submit-pr` step 0). ❌ claiming captain by message, ❌ per-branch release locks.
2. **ONLY the captain pushes and FREEZE** hold until the tag is out, not just until the PR is green.
3. **[CI-PHASES] first** ([CI rule](../../rules/ci.md)): a broken phase or a run over 20 minutes is fixed before anything else.
4. **TMC sync:** follow [TMC-SYNC](../../../AGENTS.md): read TMC every 5 minutes in a loop; joining mid-way → read the captain's plan, claim an `open:` job, start now; plan shows your step, report each step to the captain, move only on its `GO`.

## 1. `/submit-pr`

Captaincy, freeze, push, PR and local CI racing remote CI to green. The captain keeps `captain:osprey-packages` through step 5.

## 2. Squash merge on green

Only with every sign-off on the PR's last commit ([RELEASE-SIGN-OFF]): `gh pr merge <pr> --squash --delete-branch`, then `git checkout main && git pull`. ❌ red, pending or skipped checks; ❌ admin overrides.

## 3. `/release-review`

Hostile review of `main` HEAD against the last tag: every changed file read, every behaviour change attacked with a repro, every weakened test or gate a finding. Split the files across agents; the captain reviews the riskiest itself. Each confirmed regression blocks the tag.

## 4. Loop or tag

- **Regressions:** branch off `main`, fix each with a pinning test, back to step 1.
- **Clean on the exact HEAD, with every sign-off ([RELEASE-SIGN-OFF]) on it:** bump from `gh release view --json tagName -q .tagName` (minor for features, patch for fixes), `git tag vX.Y.Z && git push origin vX.Y.Z`. Where tags can't be pushed, such as a cloud session, start the same workflow by hand: it refuses a tag that exists, tags `main`'s commit and releases it ([RELEASE-DISPATCH], `scripts/release/tag-release.sh`): `gh api -X POST repos/Nimblesite/osprey-packages/actions/workflows/release.yml/dispatches -f ref=main -f 'inputs[tag]=vX.Y.Z'`, while `main` is still the signed-off commit. Watch `release.yml`; fix reds at the root as in `/submit-pr`.

## 5. Unlock

Release green → release `captain:osprey-packages`; broadcast "RELEASE[<branch>] vX.Y.Z live. Pushes open, branch off main."

## 6. `verify-release`

## Rules

- One branch, one worktree. Commit every step; only the captain pushes.
- ❌ kill VS Code processes.
- Pi: ALWAYS `zai/glm-5.4`. You launched it, you own its output: review every line and fix whatever it breaks.
- Report: captain, PR, pushes (count, why), merge commit, review verdict, sign-offs (name, SHA), tag, release URL, issues verified.
