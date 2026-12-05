# Operational launch

Parent: [Package Registry and Manager](package-manager.md). Contracts and owners are listed there.

## Operational launch `[PLAN-LAUNCH]`

### Hardening and general availability `[PLAN-LAUNCH-HARDENING]`

- [ ] Verify `[PACKAGE-IMPLEMENTATION-LANGUAGE]` across the delivered source and build graph: every package-system executable, test, adapter and operational tool is Osprey, with no package-specific Rust, C, JavaScript or Python component or launcher [PACKAGE-CONFORMANCE].
- [ ] Operate independent CAS replicas, log monitors, four external witnesses with 3-of-4 quorum, cross-logging, 3-of-5 offline root custody, 2-of-3 release-role HSMs, documented ceremonies and compromise runbooks; complete SLSA Build L3 for all packages and Source L4 for privileged packages, publishing evidence only after independent verification [PACKAGE-TRUST].
- [ ] Run disaster recovery without Supabase, the mirror/CDN, either build platform, one witness and each online signing role in turn; fuzz every parser and protocol boundary and pass the conformance suites of the package specs on Linux, macOS and Windows [PACKAGE-REGISTRY-CONFORMANCE] [PACKAGE-CONFORMANCE].
- [ ] Commission an independent security, cryptography, privacy and fairness audit, close every critical/high finding and publish the report and remediations; launch with scoped source packages only, adding no binary publication, lifecycle hooks, SemVer selectors, direct database clients or pay-to-rank as post-audit shortcuts [PACKAGE-REGISTRY-CONFORMANCE] [PACKAGE-DECISIONS].
- [ ] Run `make ci` and the registry deployment rehearsal from an empty account to published package, fresh-client add, offline rebuild, update, yank, revoke, restore and appeal [PACKAGE-HOSTED-CONFORMANCE].
