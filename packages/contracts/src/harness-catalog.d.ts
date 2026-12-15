import type { ConnectionProtocol } from './allocation.js';
import type { ExecutionConfig } from './runtime.js';

export type WorkbenchWeightClass = "lightweight-sdk" | "standard-cli" | "heavy-cli" | "visual-ide";
export type SenescenceSensitivity = "low" | "medium" | "high" | "unknown";

export type DistinctiveCapabilityKey =
  | "computer_use"
  | "browser_use"
  | "native_subagents"
  | "native_web_search"
  | "vision_multimodal"
  | "native_mcp"
  | "fast_startup"
  | "os_sandbox"
  | "native_check_receipts"
  | "session_resume";

export type CapabilityStatus =
  | "available"
  | "requires_approval"
  | "unavailable_on_os"
  | "unverified";

export interface DeclaredCapability {
  key: DistinctiveCapabilityKey | string;
  declared: boolean;
  platforms?: ("win32" | "darwin" | "linux")[];
  requiresPermissionPreset?: ("manual" | "auto" | "full-access")[];
  note?: string;
}

export interface WorkbenchSeedProfile {
  weightClass: WorkbenchWeightClass;
  senescenceSensitivity: SenescenceSensitivity;
  bestFor: string[];
  watchouts: string[];
  distinctiveCapabilities: DeclaredCapability[];
}

export interface HarnessRoleAliasMap {
  /** Inbound wire model names or trailing-wildcard prefixes (e.g. "claude-haiku-*") mapped to the 3 model roles. */
  primary?: string[];
  subagent?: string[];
  utility?: string[];
}

export type HarnessFullModeFeature =
  | "subagents"
  | "background_tasks"
  | "dynamic_workflows"
  | "custom_extensions"
  | "multi_model_roles";

export interface HarnessNativeCapabilitiesSpec {
  supportsFullMode: boolean;
  fullModeFeatures: HarnessFullModeFeature[];
  /** Declarative gateway-side tool batch interception policy (replaces hardcoded qwenAuto). */
  toolInterception?: "none" | "batch_review_on_done";
  roleAliases?: HarnessRoleAliasMap;
}

export interface HarnessManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  packageVersion: string;
  driver: string;
  runtime?: { package: string; version: string; entries: string[]; testedVersions: string[]; homepage?: string };
  models: {
    protocols: ConnectionProtocol[];
    preferredProtocol: ConnectionProtocol | null;
    nativeOnly?: boolean;
    chatgptProtocol?: ConnectionProtocol | null;
    nativeLogin: boolean;
    nativeEffort?: { values: 'any' | string[]; nativeLoginOnly?: boolean; protocols?: ConnectionProtocol[] } | null;
    thinkingFormats: Record<string, ConnectionProtocol[]>;
    outputBudget: boolean;
    contextWindow: boolean;
  };
  permissions: {
    schema: Record<string, unknown>;
    readOnly: { set?: Record<string, unknown>; exclude?: Record<string, string[]> };
  };
  session: { resume: boolean };
  /** Complete packages declare the platform boundary and each supported permission preset. */
  integration?: {
    platforms: string[];
    presets: Record<'read-only' | 'manual' | 'auto' | 'full-access', Record<string, unknown>>;
    automaticReviewer: 'native' | 'teamswarm';
  };
  workbenchProfile?: WorkbenchSeedProfile;
  nativeCapabilities?: HarnessNativeCapabilitiesSpec;
  description: Record<'execution' | 'permissions' | 'results' | 'isolation', Record<string, unknown>>;
}
export function harnessManifest(id: string): HarnessManifest | undefined;
export function harnessManifests(): HarnessManifest[];
export function supportsNativeReadProbes(config: ExecutionConfig): boolean;
/** Input is validated by the server package loader before registration. */
export function registerHarnessManifest(manifest: HarnessManifest): () => void;
/** Browser catalog snapshot from the authenticated service. */
export function replaceHarnessManifests(manifests: HarnessManifest[]): void;
