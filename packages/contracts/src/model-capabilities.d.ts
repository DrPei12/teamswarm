import type { ConnectionProtocol } from "./allocation.js";

export type ThinkingDialect =
  | "openai-responses"
  | "anthropic-messages"
  | "gemini-thinking"
  | "deepseek-chat"
  | "qwen-chat"
  | "kimi-chat"
  | "none";

export type ModelCapabilitySource =
  | "user_override"
  | "catalog_metadata"
  | "provider_contract"
  | "family_default";

export interface ModelCapabilityProfile {
  readonly family: string;
  readonly dialect: ThinkingDialect;
  readonly supportedEfforts: readonly string[];
  readonly defaultEffort: string | null;
  readonly supportsDisableThinking: boolean;
  readonly effortClampMap: Readonly<Record<string, string>>;
  readonly supportsZstdRequest: boolean;
  readonly supportsPromptCacheKey: boolean;
  readonly supportsAnthropicCacheControl: boolean;
  readonly supportsStopSequences: boolean;
  readonly preserveReasoningContentInToolLoop: boolean;
  readonly forcedTemperature: number | null;
  readonly maxOutputTokens: number | null;
  readonly safeContextCeilingTokens: number | null;
  readonly safeAutoCompactRatio: number;
  readonly source: ModelCapabilitySource;
}

export interface ModelCapabilityConfigInput {
  model?: string | null;
  baseUrl?: string | null;
  protocol?: ConnectionProtocol | null;
  chatgptAccountId?: string | null;
  thinkingFormat?: string | null;
  effort?: string | null;
  maxOutputTokens?: number | null;
  contextWindowTokens?: number | null;
}

export interface ModelCapabilityOverrides {
  supportedEfforts?: readonly string[];
  defaultEffort?: string | null;
  supportsDisableThinking?: boolean;
  effortClampMap?: Record<string, string>;
  supportsZstdRequest?: boolean;
  safeContextCeilingTokens?: number | null;
  safeAutoCompactRatio?: number;
  maxOutputTokens?: number | null;
  forcedTemperature?: number | null;
  source?: ModelCapabilitySource;
}

export function resolveModelCapabilityProfile(
  config?: ModelCapabilityConfigInput | null,
  overrides?: ModelCapabilityOverrides | null,
): ModelCapabilityProfile;

export function clampModelEffort(
  profile: ModelCapabilityProfile,
  requestedEffort?: string | null,
  opts?: { thinkingDisabled?: boolean },
): string | null;

export function applyCapabilityProfilePayload(
  payload: Record<string, any>,
  profile: ModelCapabilityProfile,
  config: ModelCapabilityConfigInput,
  protocol: ConnectionProtocol,
  inboundBody?: Record<string, any> | null,
): {
  effectiveEffort: string | null;
  effortParameter: string | null;
  effortParameterValue: string | null;
  effortSource: "explicit" | "provider_default";
};

export function isOfficialDeepSeekEndpoint(baseUrl?: string | null): boolean;
export function isOfficialOpenAIEndpoint(baseUrl?: string | null): boolean;
