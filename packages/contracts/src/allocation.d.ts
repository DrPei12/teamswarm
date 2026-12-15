import type { Access, ExecutionConfig, WorkStatus } from "./runtime.js";
import type { CapabilityStatus, SenescenceSensitivity, WorkbenchWeightClass } from "./harness-catalog.js";

export type ConnectionProtocol = "responses" | "chat-completions" | "anthropic-messages";
export type MemberPermissionPreset = "read-only" | "workspace-write" | "manual" | "auto" | "full-access";

export type ProfileSource = "user" | "observed" | "seed_prior";
export type TaskShape =
  | "micro_inline"
  | "single_deep_serial"
  | "parallel_orthogonal"
  | "breadth_readonly"
  | "independent_review"
  | "integration";
export type InformationRegime =
  | "shared_info"
  | "partitioned_corpus"
  | "split_facts_or_capabilities";
export type AllocationBoundaryLevel = "blocked" | "requires_action" | "advised" | "open";

export interface ModelBehavioralTraits {
  strengths: string[];
  tendencies: string[];
  avoidWhen?: string[];
}

export interface ModelUserProfile {
  roleHint?: string;
  traits?: Partial<ModelBehavioralTraits>;
  disableSeedPrior?: boolean;
  updatedAt: string;
}

export interface ObservedTaskShapeRecord {
  samples: number;
  firstPassAccepted: number;
  rejected: number;
  medianTotalTokens: number | null;
}

export interface ObservedTrackRecord {
  sampleCount: number;
  acceptedFirstPassCount: number;
  rejectedCount: number;
  reworkTotal: number;
  medianElapsedMs: number | null;
  medianTotalTokens: number | null;
  rotationTriggeredCount: number;
  byTaskShape: Record<string, ObservedTaskShapeRecord>;
  coverage: "unobserved" | "sparse" | "usable";
}

export interface EffectiveModelProfile {
  modelKey: string;
  connectionId: string;
  connectionName: string;
  connectionKind: "subscription" | "api";
  provider: string | null;
  model: string;
  compatibleHarnesses: string[];
  contextWindowTokens: number | null;
  modalities: ("text" | "vision" | "audio" | "pdf")[];
  effort: {
    supported: string[];
    defaultEffort: string | null;
    enforcement: "gateway" | "native" | "provider_default_only" | "unknown";
  };
  userProfile: ModelUserProfile | null;
  observed: ObservedTrackRecord;
  seedPrior: (ModelBehavioralTraits & { family: string; editable: true; source: "seed_prior" }) | null;
  precedenceRule: "user > observed > seed_prior";
  effectiveSummary: {
    source: ProfileSource | "none";
    note: string;
    strengths: string[];
    tendencies: string[];
    avoidWhen?: string[];
  };
}

export interface ObservedCapabilityEntry {
  key: string;
  status: CapabilityStatus;
  declared: boolean;
  note?: string;
  requiresPermissionPreset?: ("manual" | "auto" | "full-access")[];
}

export interface EffectiveWorkbenchProfile {
  id: string;
  name: string;
  installed: boolean | "not_checked";
  weightClass: WorkbenchWeightClass;
  senescenceSensitivity: SenescenceSensitivity;
  osSandbox: CapabilityStatus;
  nativeChecks: boolean;
  resume: boolean;
  bestFor: string[];
  watchouts: string[];
  specialCapabilities: ObservedCapabilityEntry[];
  userNote: string | null;
  observed: ObservedTrackRecord;
  precedenceRule: "user > observed > manifest";
  ref: string;
  revision: string;
}

export interface AllocationDecisionRecord {
  schemaVersion: 1;
  policyVersion: string;
  taskShape: TaskShape;
  informationRegime: InformationRegime;
  partitionBasis?: string | null;
  continuityChoice: "reuse_resume" | "reuse_rotate" | "spawn_new" | "host_inline";
  workbenchId: string;
  modelKey: string;
  effort: string | null;
  priorityMode: "balanced" | "economy" | "quality";
  vitalityMode: "standard" | "high-efficiency";
  consideredCandidateCount: number;
  blockedSummary: { code: string; count: number }[];
  guardrailOverrides: { code: string; justification: string }[];
  selectionReason: string;
  decidedAt: string;
}

export interface ConnectionHealth {
  status: "healthy" | "auth_expired" | "rate_limited" | "degraded";
  reason: string;
  updatedAt: string;
  cooldownUntil: string | null;
}

export interface ModelAccess {
  id: string;
  name: string;
  kind: "subscription" | "api";
  enabled: boolean;
  subscriptionHarness: string | null;
  chatgptAccountId?: string | null;
  endpoints: Partial<Record<ConnectionProtocol, string>>;
  credentialEnv: string | null;
  models: string[];
}
export interface TeamCapabilities {
  version: number;
  globalVersion?: number;
  inheritsDefaults?: boolean;
  /** Team-projected IDs of connections disabled in the global catalog. */
  globallyDisabledConnectionIds?: string[];
  suppressedConnectionSources?: string[];
  connectionHealth?: Record<string, ConnectionHealth>;
  enabledHarnesses: string[];
  connections: ModelAccess[];
  /** Optional per-(connectionId::model) user employee profiles (global defaults or Team overrides). */
  modelProfiles?: Record<string, ModelUserProfile>;
  /** Optional per-Harness user notes (<= 300 chars each). */
  harnessUserNotes?: Record<string, string>;
  /** Global/Team toggle to disable all built-in seed priors. */
  disableSeedPriors?: boolean;
  preferences: {
    priority: "balanced" | "economy" | "quality";
    preferSubscription: boolean;
    instructions: string;
    workerPolicy?: "request" | "autonomous";
  };
}

/** One existing catalog resource is one model/Harness edge, not a scheduler. */
export interface ExecutionResource {
  id: string;
  teamId: string;
  version: number;
  name: string;
  description: string;
  config: ExecutionConfig;
}
export interface ResourceSelection {
  resourceId: string;
  resourceVersion: number;
  reason: string;
}
/** Persist together with Attempt creation; never resolve a newer resource on resume. */
export interface AttemptExecutionSnapshot {
  selection: ResourceSelection | null;
  config: ExecutionConfig;
  decision?: AllocationDecisionRecord;
}
export interface AllocationRequest {
  expectedRevision: number;
  selection: ResourceSelection | null;
}
export type CompatibilityIssue = "unknown_harness" | "incompatible_protocol" |
  "missing_configuration" | "unsupported_effort" | "unsupported_thinking_format" | "unsupported_output_budget" | "unsupported_context_window";
export interface ResourceAvailability {
  status: "not_checked" | "available" | "not_installed" | "missing_credentials" |
    "incompatible" | "unavailable" | "stale";
  checkedAt: string | null;
  /** available means observed execution access, not quota, quality or installation alone. */
  issues: CompatibilityIssue[];
}
/** Observed facts only, never assumptions: installed reports an actually seen
 * runtime, credentialPresent reports presence (not value) of the referenced env
 * variable. checkedAt null means nothing was observed. */
export interface ExecutionObservation {
  installed: boolean;
  credentialPresent: boolean;
  checkedAt: string | null;
  config: ExecutionConfig;
}
/** Member default seeds future Attempts; a task selection pins one Work. */
export type AllocationScope = "member-default" | "task";
export interface EffectiveSelection {
  scope: AllocationScope;
  selection: ResourceSelection | null;
}
export interface AllocationBoundary {
  /** Defaults affect future Attempts; task edits require a nonexecuting Work. */
  scope?: AllocationScope;
  status: WorkStatus;
  currentRevision: number;
  expectedRevision: number;
  access: Access;
  maximumAccess: Access;
}
export interface PortableAllocationPackage {
  format: "teamswarm-execution-resources";
  version: 1;
  resources: Omit<ExecutionResource, "teamId">[];
  /** Reusable labels only; never automatically bind foreign member or Work IDs. */
  selections: { key: string; resourceId: string; resourceVersion: number }[];
}
