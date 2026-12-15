import { z } from "zod";
import { apiEffortPolicy } from "@team/contracts/model-effort";
import type { Harness } from "../core/types.js";
import type { ExecutionConfig, BuiltinNativePermissions } from "@team/contracts/runtime";
import { harnessManifest, supportsNativeReadProbes } from "@team/contracts/harness-catalog";
import { validatePolicy } from "./manifest.js";

export const nativePermissions = z.object({ harness: z.string().min(1).max(64) }).catchall(z.unknown()).superRefine((policy, ctx) => {
  const error = validatePolicy(policy);
  if (error) ctx.addIssue({ code: "custom", message: error });
});
/** Typed native adapters retain their own option vocabulary. */
export function policyFor<T extends BuiltinNativePermissions["harness"]>(config: ExecutionConfig, id: T): Extract<BuiltinNativePermissions, { harness: T }> | undefined {
  return config.permissions?.harness === id ? config.permissions as Extract<BuiltinNativePermissions, { harness: T }> : undefined;
}

/** Static policy exclusions for the member's own command lane. An independent
 * review may instead have a detached, read-only command runner. */
export function nativeCommandRestriction(config: ExecutionConfig): string | undefined {
  const pi = policyFor(config, "pi");
  if (pi && !pi.tools.some(tool => tool === "bash" || tool === "powershell"))
    return "The selected Pi tool registry has no shell tool.";
  const policy = config.permissions;
  if ((policy?.harness === "claude-code" || policy?.harness === "grok") && policy.mode === "plan")
    return "The selected native plan mode does not permit execution.";
  if (policyFor(config, "opencode")?.permission.bash === "deny")
    return "The selected OpenCode policy denies Bash.";
}

/** The review runner is separate from a producer's shell. Use the same
 * eligibility test for the Host roster, selection and actual dispatch. */
export function supportsScopedReview(harness: Harness | undefined, config: ExecutionConfig) {
  if (process.platform !== "win32" || !harness || harness.capabilities.reviewCommands !== true ||
      harness.id !== config.harness || config.access !== "read-only") return false;
  return harness.id === "pi" || (harness.id === "claude-code" || harness.id === "opencode" && process.arch === "x64") &&
    config.protocol === "chat-completions" && Boolean(apiEffortPolicy(config));
}

export function validateNativePermissions(config: ExecutionConfig) {
  if (!config.permissions) return;
  nativePermissions.parse(config.permissions);
  if (config.permissions.harness !== config.harness) throw new Error("Permission policy belongs to a different Harness. Select that Harness's native policy.");
  if (config.access === "read-only") {
    const rules = harnessManifest(config.harness)?.permissions.readOnly;
    for (const [key, value] of Object.entries(rules?.set ?? {})) {
      if (config.permissions[key] !== undefined && config.permissions[key] !== value) throw new Error("The native sandbox exceeds read-only access.");
    }
    for (const [key, excluded] of Object.entries(rules?.exclude ?? {})) {
      const values = config.permissions[key];
      if (Array.isArray(values) && values.some(v => excluded.includes(v))) throw new Error("Read-only members cannot enable native edit tools.");
    }
  }
}

export function scopeNativeReadProbes(config: ExecutionConfig): ExecutionConfig {
  if (!config.nativeReadProbes || supportsNativeReadProbes(config)) return config;
  const { nativeReadProbes: _probe, ...scoped } = config;
  return scoped;
}

/** Temporary dialogue/review roles narrow the chosen native policy, never the saved member policy. */
export function readOnlyPermissions(config: ExecutionConfig): ExecutionConfig {
  const manifest = harnessManifest(config.harness);
  const preset = manifest?.integration?.presets["read-only"];
  if (preset) return { ...config, access: "read-only", permissions: { ...preset, harness: config.harness } };
  if (!config.permissions) return { ...config, access: "read-only" };
  const rules = manifest?.permissions.readOnly;
  const permissions = { ...config.permissions, ...rules?.set };
  for (const [key, excluded] of Object.entries(rules?.exclude ?? {})) {
    const values = permissions[key];
    if (Array.isArray(values)) permissions[key] = values.filter(v => !excluded.includes(v));
  }
  return { ...config, access: "read-only", permissions };
}

export const readOnlyExecution = readOnlyPermissions;
