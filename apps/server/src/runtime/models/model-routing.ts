import { apiEffortPolicy, canonicalApiEffort } from "@team/contracts/model-effort";
import {
  clampModelEffort,
  resolveModelCapabilityProfile,
} from "@team/contracts/model-capabilities";
import type {
  ExecutionConfig,
  HarnessNativeMode,
  ModelRole,
  ModelRoleTarget,
} from "@team/contracts/runtime";
import { harnessManifest, type HarnessManifest } from "@team/contracts/harness-catalog";
import type {
  ConnectionProtocol,
  CompatibilityIssue,
} from "@team/contracts/allocation";
import type { HarnessRequest } from "../core/types.js";

const VALID_EFFORTS = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);

export function harnessProtocol(
  harness: string,
  source?: ConnectionProtocol | null,
  connection: "api" | "chatgpt" = "api",
): ConnectionProtocol {
  const models = harnessManifest(harness)?.models;
  if (!models) return source ?? "chat-completions";
  if (connection === "chatgpt" && models.chatgptProtocol) return models.chatgptProtocol;
  return source && models.protocols.includes(source) ? source : models.preferredProtocol ?? "chat-completions";
}
export const TEAM_HOST_EXECUTOR = "teamswarm-host" as const;

/** Only official TeamSwarm model authorization or a user-configured provider key enters the Host runtime. */
export function supportsTeamHost(config: ExecutionConfig): boolean {
  if (!config.model) return false;
  if (config.chatgptAccountId) return config.protocol === "responses" && !config.baseUrl && !config.credentialEnv;
  if (!config.baseUrl || !config.credentialEnv || harnessManifest(config.harness)?.models.nativeOnly ||
      config.protocol && !["responses", "chat-completions", "anthropic-messages"].includes(config.protocol)) return false;
  try {
    const url = new URL(config.baseUrl);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

export function teamHostModelConfig(config: ExecutionConfig): ExecutionConfig {
  return { ...config, protocol: config.chatgptAccountId ? "responses" : config.protocol ?? harnessProtocol(config.harness),
    access: "read-only", permissions: undefined, nativeReadProbes: undefined };
}

/**
 * Isolated Pi subspaces work across ALL valid shared model connections
 * (Chat Completions, Responses, Anthropic Messages, and ChatGPT OAuth) —
 * no longer bound exclusively to DeepSeek (ADR-005 Redline #5).
 */
export function supportsPiSubspaces(c: ExecutionConfig): boolean {
  if (c.harness !== "pi" || c.access !== "workspace-write" || c.nativeReadProbes) {
    return false;
  }
  if (!c.model) return false;
  if (c.chatgptAccountId) return c.protocol === "responses" && !c.baseUrl && !c.credentialEnv;
  return Boolean(c.baseUrl && c.credentialEnv);
}

/**
 * Single authoritative decision function for Harness native capability mode (ADR-005 §3.5.2 & Redline #7).
 * Returns "full" ONLY when ALL 5 isolation and write-safety preconditions hold; otherwise strictly "standard".
 */
export function effectiveNativeMode(
  request: Pick<
    HarnessRequest,
    "config" | "isolatedWorkspace" | "workspaceBoundary" | "verificationDirectory" | "signedRootReview"
  >,
  manifest?: HarnessManifest | null,
): HarnessNativeMode {
  const resolved = manifest ?? harnessManifest(request.config.harness);
  if (resolved?.nativeCapabilities?.supportsFullMode !== true) return "standard";
  if (request.config.nativeMode === "standard") return "standard";
  if (request.isolatedWorkspace !== true) return "standard";
  if (request.config.access !== "workspace-write" || request.workspaceBoundary) return "standard";
  if (request.verificationDirectory || request.signedRootReview || request.config.nativeReadProbes) {
    return "standard";
  }
  return "full";
}

/** Match an inbound model string against declarative alias patterns (exact or trailing '*' prefix). */
export function matchRoleAlias(model: string, patterns?: readonly string[] | null): boolean {
  if (!patterns?.length || !model) return false;
  const candidate = model.trim();
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (pattern.endsWith("*")) {
      if (candidate.startsWith(pattern.slice(0, -1))) return true;
    } else if (candidate === pattern) {
      return true;
    }
  }
  return false;
}

export function hasRoleModels(c: ExecutionConfig): boolean {
  return Boolean(c.roleModels?.subagent?.model || c.roleModels?.utility?.model);
}

export function needsModelRoute(c: ExecutionConfig): boolean {
  const profile = c.model ? resolveModelCapabilityProfile(c) : null;
  const anthropicRoutedEffort =
    c.protocol === "anthropic-messages" &&
    !!c.baseUrl &&
    !!c.effort &&
    profile?.family !== "generic";
  const knownDialectEffort =
    !!c.baseUrl &&
    !!c.effort &&
    !!profile &&
    ["openai-gpt-6.2-sol", "openai-reasoning", "openai-light-reasoning", "anthropic-claude", "google-gemini", "deepseek", "qwen", "kimi"].includes(
      profile.family,
    );
  return (
    !!c.chatgptAccountId ||
    hasRoleModels(c) ||
    (c.harness === "antigravity" && !!c.baseUrl) ||
    (c.harness === "deepseek-harness" && c.nativeReadProbes === true) ||
    (!!c.baseUrl && !!harnessManifest(c.harness)?.integration) ||
    !!apiEffortPolicy(c) ||
    anthropicRoutedEffort ||
    knownDialectEffort ||
    (!!c.baseUrl &&
      !!c.protocol &&
      harnessProtocol(c.harness, c.protocol) !== c.protocol)
  );
}

function validateRoleTarget(
  target: ModelRoleTarget,
  primary: ExecutionConfig,
  issues: CompatibilityIssue[],
) {
  if (!target.model) {
    issues.push("missing_configuration");
    return;
  }
  const explicitApi = target.baseUrl !== undefined || target.credentialEnv !== undefined;
  const effectiveChatgpt = target.chatgptAccountId
    ? target.chatgptAccountId
    : explicitApi
      ? null
      : (primary.chatgptAccountId ?? null);
  const effectiveBaseUrl = target.chatgptAccountId
    ? null
    : target.baseUrl !== undefined
      ? target.baseUrl
      : primary.baseUrl;
  const effectiveCredentialEnv = target.chatgptAccountId
    ? null
    : target.credentialEnv !== undefined
      ? target.credentialEnv
      : primary.credentialEnv;
  if (target.chatgptAccountId) {
    if (target.protocol && target.protocol !== "responses") issues.push("missing_configuration");
    if (target.baseUrl || target.credentialEnv) issues.push("missing_configuration");
  } else if (effectiveChatgpt) {
    if (target.protocol && target.protocol !== "responses") issues.push("missing_configuration");
  } else if (!effectiveBaseUrl || !effectiveCredentialEnv) {
    issues.push("missing_configuration");
  }
  if (target.effort && !VALID_EFFORTS.has(target.effort)) {
    issues.push("unsupported_effort");
  }
}

/** Shared by selection, runtime validation and UI. null retains native connection rules. */
export function modelRouteIssues(
  c: ExecutionConfig,
): CompatibilityIssue[] | null {
  if (!needsModelRoute(c)) return null;
  const manifest = harnessManifest(c.harness);
  if (!manifest) return ["unknown_harness"];
  if (manifest.models.nativeOnly) return ["incompatible_protocol"];
  const issues: CompatibilityIssue[] = [];
  if (
    !c.model ||
    (c.chatgptAccountId
      ? c.protocol !== "responses" || !!c.baseUrl || !!c.credentialEnv
      : !c.baseUrl || !c.credentialEnv)
  )
    issues.push("missing_configuration");

  const providerPolicy = apiEffortPolicy(c);
  const profile = resolveModelCapabilityProfile(c);
  if (c.effort) {
    if (providerPolicy) {
      if (!canonicalApiEffort(providerPolicy, c.effort)) issues.push("unsupported_effort");
    } else if (!VALID_EFFORTS.has(c.effort)) {
      issues.push("unsupported_effort");
    } else if (!clampModelEffort(profile, c.effort)) {
      issues.push("unsupported_effort");
    }
  }
  // Legacy thinkingFormat: "qwen" is smoothly mapped by ModelCapabilityProfile on chat-completions.
  if (c.thinkingFormat && (c.thinkingFormat !== "qwen" || (c.protocol && c.protocol !== "chat-completions"))) {
    issues.push("unsupported_thinking_format");
  }
  if (c.chatgptAccountId && c.maxOutputTokens != null)
    issues.push("unsupported_output_budget");
  if (c.contextWindowTokens != null && !manifest.models.contextWindow)
    issues.push("unsupported_context_window");

  if (c.roleModels) {
    for (const slot of ["subagent", "utility"] as const) {
      const target = c.roleModels[slot];
      if (target) validateRoleTarget(target, c, issues);
    }
  }
  return [...new Set(issues)];
}

/** Shared by Host allocation, API validation and the settings UI. */
export function executionCompatibility(c: ExecutionConfig): CompatibilityIssue[] {
  const manifest = harnessManifest(c.harness);
  if (!manifest) return ["unknown_harness"];
  const routed = modelRouteIssues(c);
  if (routed) return routed;
  const m = manifest.models, protocol = c.protocol ?? m.preferredProtocol;
  const issues: CompatibilityIssue[] = [];
  if (m.nativeOnly ? !!(c.baseUrl || c.credentialEnv || c.chatgptAccountId || c.protocol) : !protocol || !m.protocols.includes(protocol)) issues.push("incompatible_protocol");
  const login = m.nativeLogin && !c.baseUrl && !c.credentialEnv;
  if (!login && (!c.model || !c.baseUrl || !c.credentialEnv)) issues.push("missing_configuration");
  const effort = m.nativeEffort;
  if (c.effort != null && (!effort || effort.nativeLoginOnly && !login || effort.protocols && (!protocol || !effort.protocols.includes(protocol)) || effort.values !== "any" && !effort.values.includes(c.effort))) issues.push("unsupported_effort");
  if (c.thinkingFormat && (!protocol || !m.thinkingFormats[c.thinkingFormat]?.includes(protocol))) issues.push("unsupported_thinking_format");
  if (c.maxOutputTokens != null && !m.outputBudget) issues.push("unsupported_output_budget");
  if (c.contextWindowTokens != null && !m.contextWindow) issues.push("unsupported_context_window");
  return issues;
}

export type { ModelRole };
