import { createHash } from "node:crypto";
import {
  harnessManifest,
  type CapabilityStatus,
  type DeclaredCapability,
  type HarnessManifest,
} from "@team/contracts/harness-catalog";
import type { ObservedCapabilityEntry } from "@team/contracts/allocation";
import type { Harness } from "../core/types.js";

const VALID_CAPABILITY_STATUSES = new Set<CapabilityStatus>([
  "available",
  "requires_approval",
  "unavailable_on_os",
  "unverified",
]);

function readObservedCapabilityMap(
  observation: Record<string, unknown> | null,
): Record<string, CapabilityStatus> {
  const out: Record<string, CapabilityStatus> = Object.create(null);
  if (!observation || typeof observation !== "object") return out;
  for (const field of ["verifiedCapabilities", "capabilities"]) {
    const raw = observation[field];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === "string" && VALID_CAPABILITY_STATUSES.has(value as CapabilityStatus)) {
        out[key] = value as CapabilityStatus;
      } else if (value === true && !["computer_use", "browser_use", "os_sandbox"].includes(key)) {
        out[key] = "available";
      }
    }
  }
  return out;
}

/** Resolve truthful per-capability status: never map manifest declared=true blindly to available. */
export function resolveDistinctiveCapabilities(
  harness: Pick<Harness, "id" | "capabilities">,
  manifest: HarnessManifest | undefined,
  observation: Record<string, unknown> | null = null,
  platform: NodeJS.Platform = process.platform,
  workerPolicy: "request" | "autonomous" = "request",
): ObservedCapabilityEntry[] {
  const declaredList: DeclaredCapability[] = manifest?.workbenchProfile?.distinctiveCapabilities ?? [];
  const observedMap = readObservedCapabilityMap(observation);
  const available = observation?.available === true;
  const resolved: ObservedCapabilityEntry[] = [];
  const seen = new Set<string>();

  for (const cap of declaredList) {
    seen.add(cap.key);
    let status: CapabilityStatus = "unverified";
    if (cap.platforms && !cap.platforms.includes(platform as "win32" | "darwin" | "linux")) {
      status = "unavailable_on_os";
    } else if (!cap.declared) {
      status = observedMap[cap.key] === "unavailable_on_os" ? "unavailable_on_os" : "unverified";
    } else if (observedMap[cap.key]) {
      status = observedMap[cap.key];
    } else if (
      cap.key === "computer_use" ||
      cap.key === "browser_use" ||
      cap.key === "vision_multimodal" ||
      cap.key === "native_web_search"
    ) {
      status = "unverified";
    } else if (cap.key === "os_sandbox") {
      if (harness.id === "claude-code" && platform === "win32") {
        status = "unavailable_on_os";
      } else if (harness.id === "deepseek-harness" && platform === "win32") {
        status = "unverified";
      } else if (
        available &&
        (observation?.sandboxVerified === true ||
          observation?.sandbox === "verified" ||
          (harness.id === "codex" &&
            typeof observation?.isolation === "string" &&
            !/unavail|fail|none|disabled/i.test(observation.isolation)))
      ) {
        status = "available";
      } else {
        status = "unverified";
      }
    } else if (cap.key === "native_check_receipts") {
      status = available && harness.capabilities.nativeChecks === true ? "available" : "unverified";
    } else if (cap.key === "session_resume") {
      status =
        available && harness.capabilities.resume === true && manifest?.session.resume === true
          ? "available"
          : "unverified";
    } else if (cap.key === "fast_startup") {
      status = available && manifest?.driver === "sdk" ? "available" : "unverified";
    } else if (cap.key === "native_mcp") {
      status = available && harness.capabilities.dynamicTools === true ? "available" : "unverified";
    } else if (cap.key === "native_subagents") {
      status = available && observation?.nativeSubagents === true ? "available" : "unverified";
    } else {
      status = "unverified";
    }

    if (status === "available" && cap.requiresPermissionPreset?.length && workerPolicy === "request") {
      status = "requires_approval";
    }

    resolved.push({
      key: cap.key,
      status,
      declared: cap.declared,
      ...(cap.note ? { note: cap.note } : {}),
      ...(cap.requiresPermissionPreset?.length
        ? { requiresPermissionPreset: [...cap.requiresPermissionPreset] }
        : {}),
    });
  }

  for (const [key, status] of Object.entries(observedMap)) {
    if (seen.has(key)) continue;
    resolved.push({ key, status, declared: false });
  }

  return resolved;
}

export function resolveOsSandboxStatus(
  capabilities: ObservedCapabilityEntry[],
): CapabilityStatus {
  const entry = capabilities.find((item) => item.key === "os_sandbox");
  return entry ? entry.status : "unavailable_on_os";
}

/** Planning material only: adapters retain their own execution strategies. */
export function harnessDescription(harness: Harness, observation: Record<string, unknown> | null = null) {
  const id = harness.id;
  const platform = process.platform;
  const manifest = harnessManifest(id);
  const distinctiveCapabilities = resolveDistinctiveCapabilities(harness, manifest, observation, platform);
  const detail = manifest?.description ?? {
    execution: { runtime: "Installed extension", capabilities: harness.capabilities },
    permissions: { behavior: "Read the extension's observed capabilities before selecting a policy." },
    results: { source: "Extension events" },
    isolation: { default: harness.capabilities.isolation ?? "Not reported" },
  };
  const isolation = detail.isolation as Record<string, string>;
  const sections: Record<string, unknown> = {
    execution: {
      ...(detail.execution as object),
      ...(manifest?.workbenchProfile ? { workbenchProfile: manifest.workbenchProfile } : {}),
      distinctiveCapabilities,
      workspacePreparation: "Each member owns a directory created with its identity. New production and review work receives a private copy; continuations retain their own candidate. Copies use project snapshots (2,000 files, 8 MiB per file, 64 MiB total), exclude .git, dependencies, build outputs and secrets, and overlay the selected immutable inputs. Install task dependencies inside that copy when required.",
    },
    permissions: { network: id === "codex" ? undefined : "TeamSwarm adds no network firewall to this native runtime. Native tool permission rules and the operating system determine available network access.", directories: "The assigned cwd is a member-owned copy. writePaths controls accepted publication; OS file access depends on the selected native sandbox/tool policy. Shared integration remains an explicit assignment.", ...(detail.permissions as object), schema: manifest?.permissions.schema ?? null },
    results: { ...(detail.results as object), receipt: "TeamSwarm correlates by member, work, attempt and native call ID. Exit codes remain null when absent. Native success/error/cancellation is retained; full received output and the native result are spooled separately from bounded event previews." },
    isolation: { platform, boundary: isolation[platform] ?? isolation.default, osSandboxStatus: resolveOsSandboxStatus(distinctiveCapabilities), workingDirectory: "A member-owned working directory. Project publication is checked separately from native execution." },
    models: { relationship: "Harness, model connection, model and effort are independent selections. Read the model/resource directory for configured connections and observed effort choices.", compatibility: manifest?.models ?? null, driver: manifest?.driver ?? null, packageVersion: manifest?.packageVersion ?? null, testedVersions: manifest?.runtime?.testedVersions ?? [], resume: manifest?.session.resume ?? harness.capabilities.resume, nativeCapabilities: harness.capabilities, nativeCapabilitiesScope: "Native Harness connections only. A TeamSwarm model gateway can apply model effort independently. Read execution.currentExecution or team_state self.currentExecution and its modelRequest; do not infer the active effort from these flags.", configuredVersion: manifest?.runtime?.version ?? null, observation },
  };
  const revision = createHash("sha256").update(JSON.stringify(sections)).digest("hex");
  return {
    id, name: manifest?.name ?? id, revision,
    summary: `${manifest?.name ?? id}: ${(detail.execution as any).runtime}. Native execution and permission details are available by section.`,
    ref: `harness:${id}`,
    sections,
  };
}
