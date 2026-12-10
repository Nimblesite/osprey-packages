typeDiagram

# Package names and identity
alias ScopeName = String
alias PackageName = String
alias Digest = String
alias RelativePath = String
alias CompatibilityEpoch = Int
alias ReleaseOrdinal = Int
alias PrincipalId = String
alias AuthorityEpoch = Int
type PackageKey { scope: ScopeName name: PackageName }
type ReleaseId { package: PackageKey epoch: CompatibilityEpoch ordinal: ReleaseOrdinal digest: Digest }

# Ownership, hosted auth and review
union PrincipalKind { Human {} Workflow {} }
union HumanPrincipalKind { Human {} }
union PrincipalState { Active {} Suspended {} }
union OrganizationState { Active {} Frozen {} Tombstoned {} }
union OrganizationRole { Custodian {} Member {} }
union AccessState { Active {} Revoked {} }
union ActiveMembershipState { Active {} }
union RegistryPackageState { Draft {} Active {} WriteFrozen {} Deprecated {} Tombstoned {} }
union PackagePermission { PublishRelease {} YankRelease {} EditMetadata {} ManageMaintenance {} ManageSecurity {} }
union InvitationState { Pending {} Accepted {} Revoked {} Expired {} }
type RegistryPrincipal { id: PrincipalId kind: PrincipalKind state: PrincipalState credentialEpoch: AuthorityEpoch createdAt: DateTime }
type RegistryAuthBinding { id: Uuid principalId: PrincipalId issuer: String provider: String providerSubject: String authSubject: Uuid state: AccessState verifiedAt: DateTime }
type BrowserSession { id: Uuid cookieDigest: Digest bindingId: Uuid principalId: PrincipalId credentialEpoch: AuthorityEpoch tokenEnvelope: Option<String> startedAt: DateTime lastUsedAt: DateTime revokedAt: Option<DateTime> refreshId: Option<Uuid> refreshStartedAt: Option<DateTime> }
type HostedOAuthConfig { supabaseOrigin: String callback: String websiteOrigin: String publishableKey: String }
type HostedLoginSettings { oauth: HostedOAuthConfig key: String sessionKey: String }
type HostedLoginRedirect { location: String cookie: String }
type EdgeSecretOverlap { secret: String expiresAtUnixSeconds: Int }
type Organization { id: Uuid handle: ScopeName displayName: String state: OrganizationState governanceEpoch: AuthorityEpoch createdAt: DateTime }
type OrganizationMembership { id: Uuid organizationId: Uuid principalId: PrincipalId role: OrganizationRole principalKind: PrincipalKind state: AccessState authorityEpoch: AuthorityEpoch acceptedAt: DateTime }
type RegistryPackage { id: Uuid organizationId: Uuid name: PackageName adminMembershipId: Uuid adminMembershipState: ActiveMembershipState adminPrincipalKind: HumanPrincipalKind authorityEpoch: AuthorityEpoch state: RegistryPackageState createdAt: DateTime }
type PackagePermissionGrant { id: Uuid organizationId: Uuid packageId: Uuid membershipId: Uuid permission: PackagePermission state: AccessState grantedByMembershipId: Uuid authorityEpoch: AuthorityEpoch membershipAuthorityEpoch: AuthorityEpoch grantedAt: DateTime expiresAt: Option<DateTime> }
type OrganizationInvitation { id: Uuid organizationId: Uuid targetPrincipalId: PrincipalId issuerMembershipId: Uuid role: OrganizationRole tokenDigest: Digest state: InvitationState expectedGovernanceEpoch: AuthorityEpoch createdAt: DateTime expiresAt: DateTime }
# [PACKAGE-SECURITY-SCAN-APPROVAL] Organization-private review progress for one frozen version.
type PublicationReceipt { submissionId: Uuid packageId: Uuid digest: Digest epoch: CompatibilityEpoch ordinal: ReleaseOrdinal status: String canApprove: Bool messages: List<String> }
type PublicationSourceAuthority { intentId: Uuid ownerId: Int installationId: Int checkId: Option<Uuid> checkStartedAt: Option<DateTime> verifiedAt: Option<DateTime> }

# Public catalog
type PublicCatalogNotice { path: RelativePath text: String }
union ReleaseDocsState { Generated {} Failed {} }
type PublicCatalogDocs { state: ReleaseDocsState reason: String }
type PublicCatalogRelease { epoch: CompatibilityEpoch ordinal: ReleaseOrdinal digest: Digest publisherId: String publisherName: String licenseExpression: String notices: List<PublicCatalogNotice> docs: Option<PublicCatalogDocs> }
type PublicCatalogEntry { key: String keywords: List<String> releases: List<PublicCatalogRelease> summary: String warnings: List<String> }
type PublicCatalogPage { packages: List<PublicCatalogEntry> }

# Package manifests and declared dependencies
type DependencyRequirement { package: PackageKey epoch: CompatibilityEpoch minimumOrdinal: ReleaseOrdinal }
type DependencyGrant { package: PackageKey capabilities: List<String> }
type SystemRequirement { capability: String minimumRevision: Int }
union PackageAssetKind { Utf8Text {} Json {} Ndjson {} Svg {} Css {} Vtt {} Png {} Jpeg {} Woff2 {} Ttf {} Mp4 {} }
union PackageAssetRole { Documentation { kind: PackageAssetKind } RuntimeData { kind: PackageAssetKind requiredCapability: String } }
type PackageAsset { path: RelativePath byteLength: Int digest: Digest role: PackageAssetRole }
union DependencyEdge { Runtime { requirement: DependencyRequirement } Build { requirement: DependencyRequirement } Test { requirement: DependencyRequirement } }
type PackageDiscoveryMetadata { summary: String keywords: List<String> }
union SourceFlavor { Default {} Ml {} }
# hostRoots: folders whose Osprey sources ship and are capability-scanned but are compiled only by the consuming app (a native host entry).
type PublishedPackageMetadata { package: PackageKey licenseExpression: String discovery: PackageDiscoveryMetadata hostRoots: Option<List<RelativePath>> }
type PackageManifest {
  projectName: String
  sourceRoots: List<RelativePath>
  defaultNamespace: Option<String>
  entry: Option<RelativePath>
  flavor: Option<SourceFlavor>
  allowWildcardImports: Bool
  publication: Option<PublishedPackageMetadata>
  testRoots: List<RelativePath>
  pythonSources: List<RelativePath>
  typescriptSources: Option<List<RelativePath>>
  dartSources: Option<List<RelativePath>>
  dependencies: List<DependencyEdge>
  grants: List<DependencyGrant>
  systemRequirements: List<SystemRequirement>
  assets: List<PackageAsset>
}

# Release status, TUF role state and build plans
union ActivationState { Eligible {} Yanked {} Revoked {} }
type ReleaseStatus { release: ReleaseId sequence: Int state: ActivationState effectiveAt: DateTime reasonDigest: Option<Digest> previousStatus: Option<Digest> roleMetadataVersion: Int }
type TufRoleState { role: String version: Int expiresAt: DateTime metadataDigest: Digest }
union DependencySelectionRef { Release { selectionDigest: Digest } Development { developmentLockDigest: Digest } }
type BuildPlan {
  format: Int
  package: Option<PackageKey>
  sourceDigest: Digest
  manifestDigest: Digest
  resolutionContextDigest: Digest
  dependencySelection: DependencySelectionRef
  moduleGraphDigest: Digest
  compilerInvocationDigest: Digest
  testPlanDigest: Digest
  outputLayoutDigest: Digest
  inferredCapabilities: List<String>
}
type ReleaseIdentityEnvelope { package: PackageKey epoch: CompatibilityEpoch sourceDigest: Digest manifestDigest: Digest buildPlanDigest: Digest }
