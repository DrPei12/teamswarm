import { harnessManifest } from "@team/contracts/harness-catalog";
import { isDeepStrictEqual } from "node:util";
import { supportsTeamHost } from "../models/model-routing.js";
import { readOnlyExecution, scopeNativeReadProbes } from "../harness/permissions.js";
import type { ExecutionConfig, Harness, Member, NativePermissions, PermissionOptions } from "../core/types.js";

export const codexPermissionOptions: PermissionOptions = {
  defaultId: "manual",
  options: [
    { id: "manual", label: "Request approval", permissions: { harness: "codex", approvalPolicy: "untrusted" } },
    { id: "auto", label: "Automatic review", permissions: { harness: "codex", approvalPolicy: "on-request", approvalsReviewer: "auto_review" } },
    { id: "full-access", label: "Full access", requiresWrite: true, permissions: { harness: "codex", approvalPolicy: "never", sandbox: "danger-full-access" } },
  ],
};
export const claudePermissionOptions: PermissionOptions = {
  defaultId: "manual",
  options: [
    { id: "manual", label: "Request approval", permissions: { harness: "claude-code", mode: "default" } },
    { id: "auto", label: "Automatic review", permissions: { harness: "claude-code", mode: "auto" } },
    { id: "full-access", label: "Full access", requiresWrite: true, permissions: { harness: "claude-code", mode: "bypassPermissions" } },
  ],
};

export const openCodePermissionOptions: PermissionOptions = {
  defaultId: "manual",
  options: [
    { id: "manual", label: "Request approval", permissions: { harness: "opencode", permission: {
      "*": "ask", read: "allow", glob: "allow", grep: "allow", list: "allow",
    } } },
    { id: "auto", label: "Automatic review", permissions: { harness: "opencode", permission: {
      "*": "allow", doom_loop: "ask", external_directory: "ask",
      read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" },
    } } },
    { id: "full-access", label: "Full access", requiresWrite: true,
      permissions: { harness: "opencode", permission: { "*": "allow" } } },
  ],
};

export const deepseekPermissionOptions: PermissionOptions = {
  defaultId: "", options: [{ id: "full-access", label: "Full access", requiresWrite: true,
    permissions: { harness: "deepseek-harness", sandbox: "danger-full-access", approval: "never" } }],
};
export const grokPermissionOptions: PermissionOptions = {
  defaultId: "", options: [{ id: "full-access", label: "Full access", requiresWrite: true,
    permissions: { harness: "grok", mode: "bypassPermissions" } }],
};
export const piPermissionOptions: PermissionOptions = {
  defaultId: "", options: [{ id: "full-access", label: "Full access", requiresWrite: true,
    permissions: { harness: "pi", tools: ["read", "grep", "find", "ls", "write", "edit", process.platform === "win32" ? "powershell" : "bash"] } }],
};

/** Native device authority is separate from Team's project publication access. */
export function nativeAccess(config: ExecutionConfig): "read-only" | "workspace-write" | "full-access" {
  if (config.access === "read-only") return "read-only";
  const p = config.permissions;
  if (!p || p.harness !== config.harness) return "workspace-write";
  if (p.harness === "codex" && p.sandbox === "read-only") return "read-only";
  const declared = harnessManifest(config.harness)?.integration?.presets["full-access"];
  if (declared && isDeepStrictEqual(p, declared)) return "full-access";
  if ((p.harness === "codex" || p.harness === "deepseek-harness") && p.sandbox === "danger-full-access") return "full-access";
  if ((p.harness === "claude-code" || p.harness === "grok" || p.harness === "antigravity") && p.mode === "bypassPermissions") return "full-access";
  if (p.harness === "opencode") { const rules = p.permission as Record<string,unknown>;
    if (rules?.["*"] === "allow" && Object.values(rules).every(value => value === "allow")) return "full-access";
  }
  const tools = p.tools;
  if (p.harness === "pi" && Array.isArray(tools) && ["write","edit"].every(t => tools.includes(t)) && ["bash","powershell"].some(t => tools.includes(t))) return "full-access";
  return "workspace-write";
}

export function openCodePermissions(config: ExecutionConfig, nativeCommands: boolean, fullMode = false) {
  const choice = config.permissions?.harness === "opencode" ? config.permissions.permission : undefined;
  const allowTask = fullMode && config.access === "workspace-write";
  return {
    ...(choice as Record<string, unknown> ?? openCodePermissionOptions.options[0].permissions.permission as Record<string, unknown>),
    ...(config.access === "read-only" ? { edit: "deny" } : {}),
    ...(!nativeCommands ? { bash: "deny" } : {}),
    task: allowTask ? "allow" : "deny", "teamswarm_*": "allow", external_directory: nativeAccess(config) === "full-access" ? "allow" : "deny",
  };
}

export function withDefaultPermissions(config: ExecutionConfig): ExecutionConfig {
  if (config.permissions) return config;
  const catalog = config.harness === "codex" ? codexPermissionOptions
    : config.harness === "claude-code" ? claudePermissionOptions
    : config.harness === "opencode" ? openCodePermissionOptions : undefined;
  const choice = catalog?.options.find(option => option.id === catalog.defaultId);
  return choice ? { ...config, permissions: { ...choice.permissions } } : config;
}

/** Only the installed adapter advertises controls that its execution path implements. */
export function permissionCatalog(harnesses: Map<string, Harness>): Record<string, PermissionOptions> {
  return Object.fromEntries([...harnesses].map(([id, harness]) => [id,
    harness.permissionOptions?.() ?? { defaultId: "", options: [] },
  ]));
}

export function memberPermissions(config: ExecutionConfig, member: Member): ExecutionConfig {
  const p = member.permissionOverride;
  if (p?.harness === config.harness) return { ...config, permissions: p };
  if (member.config.harness === config.harness && member.config.permissions)
    return { ...config, permissions: member.config.permissions };
  if (member.kind === "member") {
    const { permissions: _resourcePolicy, ...model } = config;
    return model;
  }
  return config;
}

export function mergePermissionChoice(config: ExecutionConfig, permissions: NativePermissions): ExecutionConfig {
  // Preserve native allow/deny rules when changing only a mode.
  const previous = config.permissions;
  const merged = previous?.harness === "claude-code" && permissions.harness === "claude-code"
    ? { ...previous, ...permissions } : permissions;
  return scopeNativeReadProbes({ ...config, permissions: merged });
}

export function hasSharedModel(config: Pick<ExecutionConfig, "baseUrl" | "chatgptAccountId">): boolean {
  return !!(config.baseUrl || config.chatgptAccountId);
}

/** An explicit Host permission choice belongs to its conversation branch. */
export function approvalPresetAvailable(harness: string | undefined, preset: string): boolean {
  return preset !== "auto" || harness !== "opencode";
}

/** A direct Host's manual permission applies to approved Team operations.
 * Never store a full-device native permission just to enable those controls. */
export function directHostApproval(config:ExecutionConfig):ExecutionConfig | undefined {
  if(!supportsTeamHost(config))return;
  const {permissions:_old,...model}=config;
  return {...readOnlyExecution(model),access:"workspace-write"};
}

export function hostPermissions(config: ExecutionConfig, member: Member, branchId: string, harnesses: Map<string,Harness>): ExecutionConfig {
  const preset=member.hostSelections?.[branchId]?.permissionPreset;
  if(preset === "read-only") { const {permissions:_old,...model}=config; return readOnlyExecution(model); }
  if (preset) {
    const approval=preset==="manual"?directHostApproval(config):undefined;
    if(approval)return approval;
    if (config.harness === "antigravity" && preset === "auto" && !hasSharedModel(config))
      return { ...config, access: "workspace-write", permissions: { harness: "antigravity", mode: "default" } };
    const policy=harnesses.get(config.harness)?.permissionOptions?.().options.find(o=>o.id === preset);
    if (!policy || !approvalPresetAvailable(config.harness, preset)) return readOnlyExecution(config);
    return mergePermissionChoice({ ...config, access: "workspace-write" }, policy.permissions);
  }
  const current=memberPermissions(config,member);
  return member.config.access === "read-only" ? readOnlyExecution(current) : current;
}
