# Package Registry and Manager

> **ONE WAY TO RELEASE.** A package version reaches the public registry one way only: a publisher signs an intent for a commit in the package's bound GitHub repository, and the registry fetches, freezes, scans and publishes that commit itself ([`[PACKAGE-HOSTED-PUBLISH-FLOW]`](../specs/ecosystem/PackageRegistryDeploymentAndOwnership.md#releasing-from-a-github-repository-package-hosted-publish-flow)).

Goal: deliver the registry this plan's contracts fix: a local engine with canonical digests, locks and a complete resolver; a verifiable public registry with TUF trust, hosted ownership behind the same Osprey API, hermetic publication and fair discovery; and a hardened general-availability launch. The folder registry, verified fetch/install, deterministic resolver, locks, overlays and folder publish already run (`make _registry-test`, CI job `test`: client suites under GC, API and WASM suites under ARC).

Contract: [Package Management](../specs/ecosystem/PackageManagement.md), [Trust and Discovery](../specs/ecosystem/PackageRegistryTrustAndDiscovery.md), [Domain Model](../specs/ecosystem/PackageDomainModel.md), [Domain Invariants](../specs/ecosystem/PackageDomainInvariants.md), [Evidence and Fair Discovery](../specs/ecosystem/PackageEvidenceAndDiscovery.md), [Python-Flavor Ports](https://github.com/Nimblesite/osprey/blob/main/docs/specs/ecosystem/0043-PythonFlavorPorts.md), [Deployment and Ownership](../specs/ecosystem/PackageRegistryDeploymentAndOwnership.md), [Organization Governance](../specs/ecosystem/OrganizationPackageGovernance.md)

## Who finishes what `[PLAN-OWNERS]`

Every open item below has one owner. An owner ticks an item only with the passing suite or the live check that proves it, in the same commit.

| Sections | Owner |
| --- | --- |
| `[PLAN-STANDUP]`, `[PLAN-ENGINE]`, `[PLAN-REGISTRY-TRUST]`, `[PLAN-ROLLOUT-CONTRACTS]`, CI and the end-to-end chain test | OspreyPackagesDeploy2 |
| `[PLAN-CONSOLE]`, `[PLAN-REGISTRY-HOSTED]`, `[PLAN-REGISTRY-PUBLICATION]`, `[PLAN-DISCOVERY]`, `[PLAN-ROLLOUT-OWNERSHIP]`, `[PLAN-ROLLOUT-LOGIN]`, `[PLAN-ROLLOUT-PUBLICATION]`, website items of `[PLAN-ROLLOUT-EDGE]` | OspreyPackagesDeploy3 |
| `[PLAN-REGISTRY-SECURITY-SCAN]` and the per-version review boundary | registry-review |
| Deploy, edge and operations items of `[PLAN-ROLLOUT-EDGE]`, `[PLAN-ROLLOUT-REHEARSAL]`, `[PLAN-ROLLOUT-PRODUCTION]`, `[PLAN-LAUNCH]` | OspreyPackagesDeploy1 |

Items no agent can complete, because each needs a person or an outside party:

- The independent security, cryptography, privacy and fairness audit (`[PLAN-LAUNCH-HARDENING]`).
- Offline 3-of-5 root custody, 2-of-3 release-role HSMs and four external witnesses (`[PLAN-LAUNCH-HARDENING]`).
- Two separately administered SLSA Build L3 platforms (`[PLAN-REGISTRY-BUILD]`).
- The owner steps: the launch budget and the GitHub OAuth app ([ops README](../../src/manager/ops/README.md)), merging PR #1, and the core `@osprey` account ([DEPLOY.md](../DEPLOY.md)).

## Plan files `[PLAN-INDEX]`

- [Local package engine](engine.md)
- [Verifiable public registry](registry.md)
- [Quality, discovery and website](discovery.md)
- [Released Osprey only](released-osprey.md)
- [Publisher console](console.md)
- [GitHub Actions deployment](github-actions-deployment.md)
- [Osprey extra security flag](osprey-extra-security.md)
- [Operational launch](launch.md)
- [Hosted rollout: contracts, ownership and login](hosted-foundations.md)
- [Hosted rollout: publication and first-party packages](hosted-publication.md)
- [Hosted rollout: edge, rehearsal and production](hosted-edge-and-production.md)
