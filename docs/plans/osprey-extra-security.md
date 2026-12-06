# Osprey extra security flag

Parent: [Package Registry and Manager](package-manager.md). Spec: `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`.

## Flag `[PLAN-OSPREY-EXTRA-SECURITY]`

Owner order 2026-12-06: first-party `@osprey` packages release through GitHub Actions without a human signing each version. You sign once, with your passkey, when you grant a new package's workflow. The two-person rule stays in the code behind one flag, `osprey-extra-security`, and is meant to come back.

- [ ] Add the flag as `registry.osprey_extra_security()` in `schema.yaml`, returning `false`. It is the only switch; a reviewed change to that function turns both rules back on.
- [ ] Flag off, cosignature: `publication_job` sends `cosignRequired` false and stops requiring a cosignature for `@osprey` workflow intents. It still requires the grant to be signed by a seated `@osprey` roster member. `cosign_eligible` answers false, so the console offers no cosign step. `CollectJob` is unchanged.
- [ ] Flag off, reviewer approval: after recording an accepted scan, the scan worker calls `approve_workflow_release(job)`. For an `@osprey` workflow intent with a current source authority, that call records the approval with the workflow principal as approver. Forced RLS (`scanner_approves_workflow_release`) admits that insert only while the flag is off. The next `publish()` cycle publishes the release.
- [ ] Live PostgreSQL tests cover both states. With the flag on, the existing cosign tests stay as written: the intent is held until cosigned and the approval waits for a reviewer. With the flag off, a granted workflow release goes through collect, scan, auto-approve and publish with no human step. A workflow intent whose grant no roster member signed is still refused.
- [ ] Deploy through GitHub Actions from `main`. Release `@osprey/signal-flow` e1.r6 from osprey-native's `registry-release` workflow with no cosign or approval click.
- [ ] Reinstate the flag (set it to `true`) once the `@osprey` publication roster has at least two active members. Tracked by the critical security issue filed with this change.
