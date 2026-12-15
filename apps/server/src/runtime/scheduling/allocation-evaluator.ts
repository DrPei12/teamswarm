import path from "node:path";
import type {
  AllocationBoundaryLevel,
  AllocationDecisionRecord,
  EffectiveModelProfile,
  EffectiveWorkbenchProfile,
  InformationRegime,
  ObservedTrackRecord,
  TaskShape,
} from "@team/contracts/allocation";
import { badRequest, conflict } from "../../api/errors.js";
import { ALLOCATION_POLICY_VERSION, executionObservation } from "./resource-planning.js";
import { SessionVitality, type VitalityMode } from "../context/session-vitality.js";
import { activeStates, overlaps, type RuntimeStore } from "../core/store.js";
import type { TeamCatalog } from "./catalog.js";
import type { ProjectHistory } from "../history/project-history.js";
import type { RuntimeResources } from "./resources.js";
import { WorkspaceAccess } from "../workspace/workspace-access.js";
import { nativeAccess } from "../permissions/permission-options.js";
import { nativeCommandRestriction } from "../harness/permissions.js";
import type { Attempt, Member, Run, Work } from "../core/types.js";

export interface InlineStreakStatus {
  consecutiveTurns: number;
  distinctFiles: string[];
  sharedDirectory: string | null;
  escalateAdvised: boolean;
  reason?: string;
}

export interface MemberVitalityView {
  status: "healthy" | "aging" | "rotate_recommended" | "unobserved";
  compactions: number;
  occupancyRatio: number | null;
}

export interface AllocationEvaluatorDeps {
  store: RuntimeStore;
  history: ProjectHistory;
  catalog: TeamCatalog;
  vitality?: SessionVitality;
  deviceResources?: () => ReturnType<RuntimeResources["summary"]> | null;
  inlineStreak?: (teamId: string, branchId: string) => InlineStreakStatus | null;
}

export interface AllocationCandidatesInput {
  taskShape: TaskShape;
  informationRegime?: InformationRegime;
  requiredCapabilities?: string[];
  writePaths?: string[];
  readPartitions?: string[];
  needsWrite?: boolean;
  needsNativeCommands?: boolean;
  targetMemberIds?: string[];
  reviewOfWorkId?: string;
  plannedWorkerCount?: number;
  contextRefs?: string[];
  limit?: number;
}

export interface ActionablePrerequisite {
  action: "request_user_approval" | "run_preflight" | "freeze_contract_or_serialize";
  target: string;
  reason: string;
  capability?: string;
}

export interface AllocationAdvisory {
  code:
    | "aging_member_reuse"
    | "serial_task_multi_worker"
    | "redundant_shared_info_swarm"
    | "high_device_pressure"
    | "inline_escalation_advised"
    | "provider_cooldown";
  message: string;
  target?: string;
  requiresJustificationToOverride: true;
}

export interface BlockedCandidate {
  target: string;
  kind: "member" | "workbench" | "employee" | "pair" | "write_scope";
  code:
    | "not_installed"
    | "missing_credentials"
    | "auth_expired"
    | "incompatible_protocol"
    | "write_path_overlap"
    | "producer_cannot_self_review"
    | "access_escalation"
    | "unsupported_on_os"
    | "capability_disabled";
  reason: string;
}

export interface AllocationCandidateView {
  kind: "reuse_resume" | "reuse_rotate" | "spawn_new" | "host_inline";
  boundaryStatus: Exclude<AllocationBoundaryLevel, "blocked">;
  memberId?: string;
  memberName?: string;
  vitality?: MemberVitalityView;
  contextCurrent?: boolean;
  workbenchId: string;
  modelKey: string;
  connectionId?: string;
  connectionKind?: "subscription" | "api";
  model: string | null;
  resourceId?: string;
  resourceVersion?: number;
  effort: EffectiveModelProfile["effort"];
  observed: ObservedTrackRecord;
  effectiveProfile: { source: string; note: string };
  recentObservation?: ReturnType<typeof executionObservation> | null;
  prerequisites: ActionablePrerequisite[];
  advisoryCodes: AllocationAdvisory["code"][];
}

export interface AllocationDecisionInput {
  taskShape?: TaskShape;
  informationRegime?: InformationRegime;
  partitionBasis?: string | null;
  continuityChoice?: AllocationDecisionRecord["continuityChoice"];
  guardrailOverrides?: { code: string; justification: string }[];
}

export function memberVitalitySummary(
  vitality: SessionVitality | undefined,
  member: Member,
  works: Work[],
  attempts: Attempt[],
  mode: VitalityMode,
): MemberVitalityView {
  const workIds = new Set(works.filter((w) => w.memberId === member.id).map((w) => w.id));
  const latest = attempts
    .filter((a) => workIds.has(a.workId) && a.sessionId)
    .at(-1);
  if (!latest || !vitality) {
    return { status: "unobserved", compactions: 0, occupancyRatio: null };
  }
  const health = vitality.inspect(latest);
  const rotate = vitality.assess(latest, mode);
  const window = latest.contextWindow?.usableTokens ?? null;
  const input = health.usage.inputTokens;
  const occupancyRatio =
    window && input !== null ? Math.round((input / window) * 1000) / 1000 : health.baseOccupancy !== null ? Math.round(health.baseOccupancy * 1000) / 1000 : null;
  if (rotate) {
    return {
      status: "rotate_recommended",
      compactions: health.compactionCount,
      occupancyRatio,
    };
  }
  const efficient = mode === "high-efficiency";
  const isAging =
    health.compactionCount >= (efficient ? 4 : 8) ||
    (occupancyRatio !== null && occupancyRatio >= (efficient ? 0.65 : 0.78)) ||
    health.consecutiveHighTurns >= 2;
  if (input === null && health.compactionCount === 0) {
    return { status: "unobserved", compactions: 0, occupancyRatio: null };
  }
  return {
    status: isAging ? "aging" : "healthy",
    compactions: health.compactionCount,
    occupancyRatio,
  };
}

export function recentMemberScope(works: Work[], memberId: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const own = works
    .filter((w) => w.memberId === memberId && !w.interaction && w.kind !== "collaboration")
    .slice(-6)
    .reverse();
  for (const w of own) {
    for (const raw of [...(w.writePaths ?? []), ...(w.readPartitions ?? [])]) {
      const normalized = raw.replaceAll("\\", "/").replace(/\/+$/, "");
      const prefix = normalized.includes("/")
        ? normalized.split("/").slice(0, 2).join("/")
        : normalized;
      if (prefix && !seen.has(prefix)) {
        seen.add(prefix);
        paths.push(prefix);
        if (paths.length >= 3) return paths;
      }
    }
  }
  return paths;
}

export function arePartitionsDisjoint(partitions?: string[]): boolean {
  if (!partitions || partitions.length < 2) return false;
  const cleaned = partitions
    .map((p) => p.trim().replaceAll("\\", "/").replace(/^\.\//, ""))
    .filter(Boolean);
  if (cleaned.length < 2) return false;
  for (let i = 0; i < cleaned.length; i++) {
    for (let j = i + 1; j < cleaned.length; j++) {
      if (WorkspaceAccess.overlaps(cleaned[i], cleaned[j])) return false;
    }
  }
  return true;
}

export function findOverlappingActiveWrites(
  store: RuntimeStore,
  workspaceRoot: string,
  writePaths: string[],
  excludeWorkId?: string,
): { workId: string; path: string }[] {
  if (!writePaths.length) return [];
  const normalizedRequested = writePaths.map((p) =>
    path.resolve(workspaceRoot, p).replaceAll("\\", "/") + (p.endsWith("/") ? "/" : ""),
  );
  const busy = store.workQuery(undefined, {
    statuses: ["queued", "running", "waiting", "stopping", "recovery_required", "accepted", "self_checked"],
  });
  const conflicts: { workId: string; path: string }[] = [];
  for (const w of busy) {
    if (w.id === excludeWorkId || w.interaction || w.kind === "collaboration" || w.reviewOf) continue;
    if (["accepted", "self_checked"].includes(w.status) && !["pending", "recovery_required"].includes(w.publication?.state ?? "")) continue;
    const run = store.get<Run>("runs", w.teamId, w.runId);
    const targetRoot = w.sourceWorkspace ?? (w.workspaceMode === "isolated" ? run.settings.workspace : store.workspace(w));
    if (!overlaps(workspaceRoot, targetRoot)) continue;
    const scope = w.publication?.plan?.files.map((f) => f.path) ?? w.writePaths;
    if (!scope?.length) continue;
    for (const file of scope) {
      const abs = path.resolve(targetRoot, file).replaceAll("\\", "/") + (file.endsWith("/") ? "/" : "");
      if (normalizedRequested.some((req) => WorkspaceAccess.overlaps(req, abs))) {
        conflicts.push({ workId: w.id, path: file });
        break;
      }
    }
  }
  return conflicts;
}

function inferInformationRegime(
  taskShape: TaskShape,
  readPartitions?: string[],
  requiredCapabilities?: string[],
): InformationRegime {
  if (taskShape === "breadth_readonly" && arePartitionsDisjoint(readPartitions)) {
    return "partitioned_corpus";
  }
  if (
    taskShape === "independent_review" ||
    requiredCapabilities?.some((c) => ["browser_use", "computer_use", "vision_multimodal"].includes(c))
  ) {
    return "split_facts_or_capabilities";
  }
  return "shared_info";
}

function resolveEmployeeModelKey(
  employees: EffectiveModelProfile[],
  harness: string,
  model: string | null,
  provider: string | null,
  chatgptAccountId?: string | null,
): string {
  const matched = employees.find(
    (e) =>
      e.model === (model ?? "default") &&
      e.compatibleHarnesses.includes(harness) &&
      (!chatgptAccountId || e.provider === "ChatGPT") &&
      (!provider || e.provider === provider || e.connectionName === provider),
  );
  return matched?.modelKey ?? `${provider ?? harness}::${model ?? "default"}`;
}

export function evaluateAllocationCandidates(
  deps: AllocationEvaluatorDeps,
  teamId: string,
  branchId: string,
  run: Run,
  input: AllocationCandidatesInput,
) {
  const state = deps.catalog.capabilities.read(teamId);
  const settings = deps.store.settings(teamId) ?? run.settings;
  const vitalityMode: VitalityMode = settings.sessionLongevityMode ?? "standard";
  const priorityMode = state.preferences.priority;
  const workerPolicy = state.preferences.workerPolicy ?? "request";
  const scope = deps.catalog.scoped(teamId, branchId);
  const allAttempts = deps.store.list<Attempt>("attempts", teamId);
  const project = deps.history.context(teamId, branchId);
  const workbenches = deps.catalog.effectiveWorkbenches(teamId);
  const workbenchById = new Map<string, EffectiveWorkbenchProfile>(workbenches.map((w) => [w.id, w]));
  const employees = deps.catalog.effectiveEmployees(teamId);
  const resources = deps.catalog.resources(teamId).filter((r) => deps.catalog.capabilities.allowed(teamId, r.config));
  const device = deps.deviceResources?.() ?? null;
  const devicePressure = device?.deviceProfile?.pressure === true;
  const streak = deps.inlineStreak?.(teamId, branchId) ?? null;

  const requiredCaps = [...new Set([
    ...(input.requiredCapabilities ?? []),
    ...(input.needsNativeCommands ? ["native_check_receipts"] : []),
  ])];
  const needsWrite = input.needsWrite ?? ["parallel_orthogonal", "integration", "single_deep_serial"].includes(input.taskShape);
  const informationRegime =
    input.informationRegime ??
    inferInformationRegime(input.taskShape, input.readPartitions, requiredCaps);

  const blocked: BlockedCandidate[] = [];
  const actionablePrerequisites: ActionablePrerequisite[] = [];
  const advisories: AllocationAdvisory[] = [];
  const candidates: AllocationCandidateView[] = [];
  const addPrereq = (item: ActionablePrerequisite) => {
    if (!actionablePrerequisites.some((p) => p.action === item.action && p.target === item.target && p.capability === item.capability)) {
      actionablePrerequisites.push(item);
    }
  };
  const addAdvisory = (item: AllocationAdvisory) => {
    if (!advisories.some((a) => a.code === item.code && a.target === item.target)) {
      advisories.push(item);
    }
  };

  // Review context
  let reviewTarget: Work | undefined;
  let reviewContext: {
    workId: string;
    producerMemberId: string;
    producerWorkbenchId: string | null;
    producerModel: string | null;
    producerEffort: string | null;
  } | null = null;
  if (input.reviewOfWorkId) {
    reviewTarget = deps.store.get<Work>("works", teamId, input.reviewOfWorkId);
    const prodAttempt = reviewTarget.attemptId
      ? allAttempts.find((a) => a.id === reviewTarget!.attemptId)
      : allAttempts.filter((a) => a.workId === reviewTarget!.id).at(-1);
    const prodMember = scope.members.find((m) => m.id === reviewTarget!.memberId);
    reviewContext = {
      workId: reviewTarget.id,
      producerMemberId: reviewTarget.memberId,
      producerWorkbenchId: prodAttempt?.config.harness ?? prodMember?.config.harness ?? null,
      producerModel: prodAttempt?.config.model ?? prodMember?.config.model ?? null,
      producerEffort: prodAttempt?.config.effort ?? prodMember?.config.effort ?? null,
    };
  }

  // Level 1: Write path overlap check against active/queued works
  const writeOverlaps =
    needsWrite && input.writePaths?.length
      ? findOverlappingActiveWrites(deps.store, settings.workspace, input.writePaths)
      : [];
  for (const overlap of writeOverlaps) {
    blocked.push({
      target: overlap.path,
      kind: "write_scope",
      code: "write_path_overlap",
      reason: `Path '${overlap.path}' overlaps active or pending work ${overlap.workId}.`,
    });
  }

  // Sibling non-review works in current Run
  const runSiblings = scope.works.filter(
    (w) =>
      w.runId === run.id &&
      !w.reviewOf &&
      !w.interaction &&
      w.kind !== "collaboration" &&
      scope.members.find((m) => m.id === w.memberId)?.kind !== "host" &&
      !["superseded", "failed", "interrupted"].includes(w.status),
  );

  // Level 2: parallel_orthogonal without explicit writePaths or frozen contract when siblings exist
  const needsContractFreeze =
    input.taskShape === "parallel_orthogonal" &&
    needsWrite &&
    (!input.writePaths?.length ||
      (runSiblings.length > 0 &&
        !(input.contextRefs?.some((ref) => ref.startsWith("document:"))) &&
        project.documents.filter((d) => d.kind === "design" || d.key.startsWith("contracts/")).length === 0));
  if (needsContractFreeze) {
    addPrereq({
      action: "freeze_contract_or_serialize",
      target: "parallel_orthogonal",
      reason: !input.writePaths?.length
        ? "Declare exact non-overlapping writePaths before parallel write delegation, or serialize with dependsOn."
        : "Freeze shared interface contract as a project definition (and cite in contextRefs) before concurrent writes, or serialize with dependsOn.",
    });
  }

  // Level 3: redundant_shared_info_swarm (ONLY Level 3 advised, NEVER Level 1 hard block!)
  const plannedCount = input.plannedWorkerCount ?? (runSiblings.length + 1);
  const disjointReads = arePartitionsDisjoint(input.readPartitions);
  const hasOrthogonalWrites =
    Boolean(input.writePaths?.length) &&
    writeOverlaps.length === 0 &&
    input.taskShape === "parallel_orthogonal";
  if (
    informationRegime === "shared_info" &&
    plannedCount >= 2 &&
    input.taskShape !== "independent_review" &&
    input.taskShape !== "integration" &&
    !hasOrthogonalWrites &&
    !disjointReads
  ) {
    addAdvisory({
      code: "redundant_shared_info_swarm",
      message:
        "Multiple homogeneous Workers over shared_info without orthogonal writePaths, disjoint readPartitions, or complementary workbench capabilities typically degrade equal-budget accuracy. Consolidate to one matched Worker or provide explicit justification to override.",
      requiresJustificationToOverride: true,
    });
  }

  // Level 3: serial_task_multi_worker
  if (input.taskShape === "single_deep_serial" && plannedCount >= 2) {
    addAdvisory({
      code: "serial_task_multi_worker",
      message:
        "Tightly coupled sequential work degrades when split across concurrent writers. Prefer a single focused Worker unless justified.",
      requiresJustificationToOverride: true,
    });
  }

  // Level 3: inline_escalation_advised
  if (input.taskShape === "micro_inline" && streak?.escalateAdvised) {
    addAdvisory({
      code: "inline_escalation_advised",
      message:
        streak.reason ??
        `Consecutive inline edits reached ${streak.consecutiveTurns} turns across ${streak.distinctFiles.length} file(s); escalate to a lightweight Worker or justify continuing inline.`,
      requiresJustificationToOverride: true,
    });
  }

  // Tier 0 host_inline candidate when taskShape === "micro_inline"
  if (input.taskShape === "micro_inline") {
    const inlineAdvisories: AllocationAdvisory["code"][] = streak?.escalateAdvised
      ? ["inline_escalation_advised"]
      : [];
    const host = scope.members.find(member => member.kind === "host");
    const hostConfig = host ? deps.catalog.memberExecution(teamId, branchId, host).config : settings.config;
    const health = deps.catalog.configHealth(hostConfig);
    if (health?.cooldownUntil && Date.parse(health.cooldownUntil) > Date.now()) inlineAdvisories.push("provider_cooldown");
    if (health?.status === "auth_expired") {
      blocked.push({ target: host?.id ?? "host", kind: "member", code: "auth_expired", reason: health.reason });
    } else if (writeOverlaps.length === 0) {
      candidates.push({
        kind: "host_inline",
        boundaryStatus: inlineAdvisories.length ? "advised" : "open",
        workbenchId: hostConfig.harness,
        modelKey: resolveEmployeeModelKey(
          employees,
          hostConfig.harness,
          hostConfig.model,
          hostConfig.provider,
          hostConfig.chatgptAccountId,
        ),
        model: hostConfig.model,
        effort: { supported: [], defaultEffort: hostConfig.effort, enforcement: "unknown" },
        observed: deps.catalog.observedTrackRecord(teamId, { harness: hostConfig.harness }),
        effectiveProfile: { source: "none", note: "Host atomic inline fast-path (<= 2 files, <= 12 KB)." },
        prerequisites: [],
        advisoryCodes: inlineAdvisories,
      });
    }
  }

  // Check workbench-level Level 1 / Level 2 gates
  const evaluateWorkbench = (wb: EffectiveWorkbenchProfile) => {
    const wbBlocked: BlockedCandidate[] = [];
    const wbPrereqs: ActionablePrerequisite[] = [];
    const wbAdvisories: AllocationAdvisory["code"][] = [];

    if (wb.installed === false) {
      wbBlocked.push({
        target: wb.id,
        kind: "workbench",
        code: "not_installed",
        reason: `Workbench '${wb.name}' was observed as not installed on this machine.`,
      });
    }
    for (const capKey of requiredCaps) {
      const cap = wb.specialCapabilities.find((c) => c.key === capKey);
      if (cap?.status === "unavailable_on_os" || (capKey === "os_sandbox" && wb.osSandbox === "unavailable_on_os")) {
        wbBlocked.push({
          target: wb.id,
          kind: "workbench",
          code: "unsupported_on_os",
          reason: `Capability '${capKey}' is unavailable on ${process.platform} for ${wb.name}.`,
        });
      } else if (!cap || cap.status === "unverified") {
        wbPrereqs.push({
          action: "run_preflight",
          target: wb.id,
          capability: capKey,
          reason: `Capability '${capKey}' on ${wb.name} is currently unverified; run a lightweight capability preflight before delegating.`,
        });
      } else if (cap.status === "requires_approval") {
        wbPrereqs.push({
          action: "request_user_approval",
          target: wb.id,
          capability: capKey,
          reason: `Capability '${capKey}' on ${wb.name} requires explicit user permission approval.`,
        });
      }
    }
    if (devicePressure && (wb.weightClass === "heavy-cli" || wb.weightClass === "visual-ide")) {
      wbAdvisories.push("high_device_pressure");
      addAdvisory({
        code: "high_device_pressure",
        target: wb.id,
        message: `Device resource pressure is high; spawning heavy workbench '${wb.name}' may cause contention.`,
        requiresJustificationToOverride: true,
      });
    }
    return { wbBlocked, wbPrereqs, wbAdvisories };
  };

  // 1) Evaluate existing branch members (reuse_resume / reuse_rotate)
  const targetMemberSet = input.targetMemberIds?.length ? new Set(input.targetMemberIds) : null;
  const existingMembers = scope.members
    .filter((m) => m.kind !== "host")
    .filter((m) => !targetMemberSet || targetMemberSet.has(m.id));

  for (const m of existingMembers) {
    if (reviewTarget && m.id === reviewTarget.memberId) {
      blocked.push({
        target: m.id,
        kind: "member",
        code: "producer_cannot_self_review",
        reason: `Member '${m.name}' produced work ${reviewTarget.id} and cannot independently review its own submission.`,
      });
      continue;
    }
    const exec = deps.catalog.memberExecution(teamId, branchId, m);
    if (!input.reviewOfWorkId && requiredCaps.includes("native_check_receipts")) {
      const restriction = nativeCommandRestriction(exec.config);
      if (restriction) {
        blocked.push({ target: m.id, kind: "member", code: "capability_disabled", reason: restriction });
        continue;
      }
    }
    const sourceHealth = deps.catalog.configHealth(exec.config);
    if (sourceHealth?.status === "auth_expired") {
      blocked.push({ target: m.id, kind: "member", code: "auth_expired", reason: sourceHealth.reason });
      continue;
    }
    const wb = workbenchById.get(exec.harness);
    if (!wb) {
      blocked.push({
        target: m.id,
        kind: "member",
        code: "capability_disabled",
        reason: `Member '${m.name}' uses disabled Harness '${exec.harness}'.`,
      });
      continue;
    }
    if (exec.config.credentialEnv && !process.env[exec.config.credentialEnv]) {
      blocked.push({
        target: m.id,
        kind: "member",
        code: "missing_credentials",
        reason: `Credential environment variable '${exec.config.credentialEnv}' is not present for member '${m.name}'.`,
      });
      continue;
    }
    const { wbBlocked, wbPrereqs, wbAdvisories } = evaluateWorkbench(wb);
    if (wbBlocked.length) {
      blocked.push(...wbBlocked.map((b) => ({ ...b, target: `${m.id}:${b.target}`, kind: "member" as const })));
      continue;
    }
    const memberPrereqs = [...wbPrereqs];
    const memberAdvisories = [...wbAdvisories];
    if (sourceHealth?.cooldownUntil && Date.parse(sourceHealth.cooldownUntil) > Date.now()) memberAdvisories.push("provider_cooldown");
    if (needsWrite && !input.reviewOfWorkId && m.config.access === "read-only") {
      if (workerPolicy === "request") {
        memberPrereqs.push({
          action: "request_user_approval",
          target: m.id,
          reason: `Member '${m.name}' is currently read-only; request user approval via team_set_member_permissions before write delegation.`,
        });
      } else {
        blocked.push({
          target: m.id,
          kind: "member",
          code: "access_escalation",
          reason: `Member '${m.name}' has read-only access; raise member permissions explicitly before delegating writes.`,
        });
        continue;
      }
    }
    if (needsContractFreeze) {
      memberPrereqs.push({
        action: "freeze_contract_or_serialize",
        target: m.id,
        reason: "Freeze shared interface contract or serialize concurrent writes before delegating.",
      });
    }

    const memberWorks = scope.works.filter((w) => w.memberId === m.id);
    const memberAttempts = allAttempts.filter((a) => memberWorks.some((w) => w.id === a.workId));
    const latestAttempt = memberAttempts.at(-1);
    const vitalityView = memberVitalitySummary(deps.vitality, m, scope.works, allAttempts, vitalityMode);
    const contextCurrent = latestAttempt
      ? (latestAttempt.acknowledgedContextVersion ?? latestAttempt.contextVersion) === project.contextVersion
      : false;
    const modelKey = resolveEmployeeModelKey(
      employees,
      exec.harness,
      exec.model,
      exec.config.provider,
      exec.config.chatgptAccountId,
    );
    const emp = employees.find((e) => e.modelKey === modelKey);

    for (const p of memberPrereqs) addPrereq(p);
    if (advisories.some((a) => a.code === "redundant_shared_info_swarm")) memberAdvisories.push("redundant_shared_info_swarm");
    if (advisories.some((a) => a.code === "serial_task_multi_worker")) memberAdvisories.push("serial_task_multi_worker");

    if (vitalityView.status === "rotate_recommended" || vitalityView.status === "aging") {
      addAdvisory({
        code: "aging_member_reuse",
        target: m.id,
        message: `Member '${m.name}' session vitality is '${vitalityView.status}' (${vitalityView.compactions} compactions); prefer in-place session rotation over direct resume.`,
        requiresJustificationToOverride: true,
      });
      // Offer both reuse_rotate (clean) and reuse_resume (advised)
      candidates.push({
        kind: "reuse_rotate",
        boundaryStatus: memberPrereqs.length ? "requires_action" : memberAdvisories.length ? "advised" : "open",
        memberId: m.id,
        memberName: m.name,
        vitality: vitalityView,
        contextCurrent,
        workbenchId: exec.harness,
        modelKey,
        connectionId: emp?.connectionId,
        connectionKind: emp?.connectionKind,
        model: exec.model,
        effort: emp?.effort ?? { supported: [], defaultEffort: exec.effort, enforcement: "unknown" },
        observed: emp?.observed ?? deps.catalog.observedTrackRecord(teamId, { harness: exec.harness, model: exec.model ?? undefined }),
        effectiveProfile: emp ? { source: emp.effectiveSummary.source, note: emp.effectiveSummary.note } : { source: "none", note: m.responsibility.slice(0, 120) },
        recentObservation: latestAttempt ? executionObservation(latestAttempt) : null,
        prerequisites: memberPrereqs,
        advisoryCodes: [...new Set(memberAdvisories)],
      });
      memberAdvisories.push("aging_member_reuse");
    }

    candidates.push({
      kind: "reuse_resume",
      boundaryStatus: memberPrereqs.length ? "requires_action" : memberAdvisories.length ? "advised" : "open",
      memberId: m.id,
      memberName: m.name,
      vitality: vitalityView,
      contextCurrent,
      workbenchId: exec.harness,
      modelKey,
      connectionId: emp?.connectionId,
      connectionKind: emp?.connectionKind,
      model: exec.model,
      effort: emp?.effort ?? { supported: [], defaultEffort: exec.effort, enforcement: "unknown" },
      observed: emp?.observed ?? deps.catalog.observedTrackRecord(teamId, { harness: exec.harness, model: exec.model ?? undefined }),
      effectiveProfile: emp ? { source: emp.effectiveSummary.source, note: emp.effectiveSummary.note } : { source: "none", note: m.responsibility.slice(0, 120) },
      recentObservation: latestAttempt ? executionObservation(latestAttempt) : null,
      prerequisites: memberPrereqs,
      advisoryCodes: [...new Set(memberAdvisories)],
    });
  }

  // 2) Evaluate spawn_new workbench × employee pairs
  for (const wb of workbenches) {
    const { wbBlocked, wbPrereqs, wbAdvisories } = evaluateWorkbench(wb);
    if (wbBlocked.length) {
      blocked.push(...wbBlocked);
      continue;
    }
    for (const emp of employees) {
      if (!emp.compatibleHarnesses.includes(wb.id)) {
        continue;
      }
      const conn = state.connections.find((c) => c.id === emp.connectionId);
      const matchedResource = resources.find(({ config }) => {
        if (config.harness !== wb.id || (config.model ?? "default") !== emp.model) return false;
        if (!conn) return true;
        if (conn.chatgptAccountId) return config.chatgptAccountId === conn.chatgptAccountId;
        if (config.chatgptAccountId) return false;
        if (conn.kind === "subscription") return !config.baseUrl && config.harness === conn.subscriptionHarness;
        return !!config.baseUrl && config.credentialEnv === conn.credentialEnv &&
          (config.protocol ? conn.endpoints[config.protocol] === config.baseUrl : Object.values(conn.endpoints).includes(config.baseUrl));
      });
      const health = matchedResource ? deps.catalog.configHealth(matchedResource.config) : conn && deps.catalog.providerHealth(conn);
      if (health?.status === "auth_expired") {
        blocked.push({ target: `${wb.id}×${emp.modelKey}`, kind: "employee", code: "auth_expired", reason: health.reason });
        continue;
      }
      if (conn?.kind === "api" && conn.credentialEnv && !process.env[conn.credentialEnv]) {
        blocked.push({
          target: `${wb.id}×${emp.modelKey}`,
          kind: "employee",
          code: "missing_credentials",
          reason: `Credential environment variable '${conn.credentialEnv}' for connection '${conn.name}' is missing.`,
        });
        continue;
      }
      if (writeOverlaps.length && needsWrite) {
        continue;
      }
      const pairPrereqs = [...wbPrereqs];
      const pairAdvisories = [...wbAdvisories];
      if (health?.cooldownUntil && Date.parse(health.cooldownUntil) > Date.now()) pairAdvisories.push("provider_cooldown");
      if (needsWrite && !input.reviewOfWorkId && workerPolicy === "request") {
        pairPrereqs.push({
          action: "request_user_approval",
          target: `${wb.id}×${emp.model}`,
          reason: "Team workerPolicy is 'request'; spawning a writable worker requires user approval or explicit current authorizationQuote.",
        });
      }
      if (needsContractFreeze) {
        pairPrereqs.push({
          action: "freeze_contract_or_serialize",
          target: `${wb.id}×${emp.model}`,
          reason: "Freeze shared interface contract or serialize concurrent writes before delegating.",
        });
      }
      for (const p of pairPrereqs) addPrereq(p);
      if (advisories.some((a) => a.code === "redundant_shared_info_swarm")) pairAdvisories.push("redundant_shared_info_swarm");
      if (advisories.some((a) => a.code === "serial_task_multi_worker")) pairAdvisories.push("serial_task_multi_worker");

      candidates.push({
        kind: "spawn_new",
        boundaryStatus: pairPrereqs.length ? "requires_action" : pairAdvisories.length ? "advised" : "open",
        workbenchId: wb.id,
        modelKey: emp.modelKey,
        connectionId: emp.connectionId,
        connectionKind: emp.connectionKind,
        model: emp.model,
        resourceId: matchedResource?.id,
        resourceVersion: matchedResource?.version,
        effort: emp.effort,
        observed: emp.observed,
        effectiveProfile: { source: emp.effectiveSummary.source, note: emp.effectiveSummary.note },
        prerequisites: pairPrereqs,
        advisoryCodes: [...new Set(pairAdvisories)],
      });
    }
  }

  // Sort candidates deterministically: open before advised before requires_action, reuse before spawn_new
  const boundaryRank: Record<AllocationCandidateView["boundaryStatus"], number> = {
    open: 0,
    advised: 1,
    requires_action: 2,
  };
  const kindRank: Record<AllocationCandidateView["kind"], number> = {
    host_inline: 0,
    reuse_resume: 1,
    reuse_rotate: 2,
    spawn_new: 3,
  };
  candidates.sort(
    (a, b) =>
      Number(a.advisoryCodes.includes("provider_cooldown")) - Number(b.advisoryCodes.includes("provider_cooldown")) ||
      boundaryRank[a.boundaryStatus] - boundaryRank[b.boundaryStatus] ||
      kindRank[a.kind] - kindRank[b.kind] ||
      a.workbenchId.localeCompare(b.workbenchId) ||
      a.modelKey.localeCompare(b.modelKey),
  );

  const limit = Math.min(30, Math.max(1, input.limit ?? 12));
  return {
    policyVersion: ALLOCATION_POLICY_VERSION,
    taskShape: input.taskShape,
    informationRegime,
    priorityMode,
    vitalityMode,
    workerPolicy,
    devicePressure,
    ...(reviewContext ? { reviewContext } : {}),
    candidates: candidates.slice(0, limit),
    totalCandidates: candidates.length,
    blocked,
    actionablePrerequisites,
    advisories,
  };
}

export function validateGuardrailOverrides(
  overrides: { code: string; justification: string }[] | undefined,
  activeGuardrailCodes: string[],
  strictEnforcement: boolean,
): { code: string; justification: string }[] {
  const normalized: { code: string; justification: string }[] = [];
  for (const item of overrides ?? []) {
    const code = item.code?.trim();
    const justification = item.justification?.trim() ?? "";
    if (!code || !justification) {
      throw badRequest(
        "guardrail_justification_required",
        `Guardrail override '${code || "unknown"}' requires a non-empty justification.`,
      );
    }
    normalized.push({ code, justification });
  }
  if (strictEnforcement) {
    for (const requiredCode of activeGuardrailCodes) {
      const provided = normalized.find((item) => item.code === requiredCode);
      if (!provided || !provided.justification.trim()) {
        throw conflict(
          "guardrail_justification_required",
          `Overriding engineering guardrail '${requiredCode}' requires a non-empty justification in allocationDecision.guardrailOverrides.`,
        );
      }
    }
  }
  return normalized;
}

export function buildAllocationDecisionRecord(params: {
  deps: AllocationEvaluatorDeps;
  teamId: string;
  branchId: string;
  run: Run;
  workbenchId: string;
  model: string | null;
  provider: string | null;
  chatgptAccountId?: string | null;
  effort: string | null;
  defaultTaskShape: TaskShape;
  defaultContinuity: AllocationDecisionRecord["continuityChoice"];
  selectionReason: string;
  input?: AllocationDecisionInput;
  writePaths?: string[];
  readPartitions?: string[];
  recipientMember?: Member;
  isReview?: boolean;
  isIntegration?: boolean;
}): AllocationDecisionRecord {
  const { deps, teamId, branchId, run, input } = params;
  const state = deps.catalog.capabilities.read(teamId);
  const settings = deps.store.settings(teamId) ?? run.settings;
  const vitalityMode: VitalityMode = settings.sessionLongevityMode ?? "standard";
  const priorityMode = state.preferences.priority;
  const employees = deps.catalog.effectiveEmployees(teamId);
  const modelKey = resolveEmployeeModelKey(
    employees,
    params.workbenchId,
    params.model,
    params.provider,
    params.chatgptAccountId,
  );
  const taskShape = input?.taskShape ?? params.defaultTaskShape;
  const informationRegime =
    input?.informationRegime ??
    inferInformationRegime(taskShape, params.readPartitions);
  const continuityChoice = input?.continuityChoice ?? params.defaultContinuity;

  // Detect active Level 3 guardrails for this exact operation
  const activeGuardrails: string[] = [];
  const scope = deps.catalog.scoped(teamId, branchId);
  const allAttempts = deps.store.list<Attempt>("attempts", teamId);
  const runSiblings = scope.works.filter(
    (w) =>
      w.runId === run.id &&
      !w.reviewOf &&
      !w.interaction &&
      w.kind !== "collaboration" &&
      scope.members.find((m) => m.id === w.memberId)?.kind !== "host" &&
      !["superseded", "failed", "interrupted"].includes(w.status),
  );

  if (
    !params.isReview &&
    !params.isIntegration &&
    informationRegime === "shared_info" &&
    runSiblings.length >= 1 &&
    !arePartitionsDisjoint(params.readPartitions)
  ) {
    // Check whether this work and existing siblings have orthogonal writePaths
    const siblingMembers = new Set(runSiblings.map((w) => w.memberId));
    const distinctWorker = !params.recipientMember || !siblingMembers.has(params.recipientMember.id);
    const hasOrthogonalWrite =
      taskShape === "parallel_orthogonal" &&
      Boolean(params.writePaths?.length) &&
      runSiblings.every(
        (s) =>
          Boolean(s.writePaths?.length) &&
          !s.writePaths!.some((sp) => params.writePaths!.some((wp) => WorkspaceAccess.overlaps(sp, wp))),
      );
    if (distinctWorker && !hasOrthogonalWrite) {
      activeGuardrails.push("redundant_shared_info_swarm");
    }
  }
  if (taskShape === "single_deep_serial" && runSiblings.length >= 1 && !params.isReview) {
    const siblingMembers = new Set(runSiblings.map((w) => w.memberId));
    if (!params.recipientMember || !siblingMembers.has(params.recipientMember.id)) {
      activeGuardrails.push("serial_task_multi_worker");
    }
  }
  if (params.recipientMember && continuityChoice === "reuse_resume") {
    const vit = memberVitalitySummary(deps.vitality, params.recipientMember, scope.works, allAttempts, vitalityMode);
    if (vit.status === "rotate_recommended") {
      activeGuardrails.push("aging_member_reuse");
    }
  }
  if (taskShape === "micro_inline" && deps.inlineStreak?.(teamId, branchId)?.escalateAdvised) {
    activeGuardrails.push("inline_escalation_advised");
  }

  // Enforce strict justification whenever caller passes allocationDecision/guardrailOverrides OR explicitly overrides a guardrail
  const strictEnforcement = Boolean(input !== undefined);
  const guardrailOverrides = validateGuardrailOverrides(
    input?.guardrailOverrides,
    activeGuardrails,
    strictEnforcement,
  );
  if (guardrailOverrides.length && !params.selectionReason.trim()) {
    throw badRequest(
      "guardrail_justification_required",
      "A non-empty selectionReason is required when overriding a Level 3 engineering guardrail.",
    );
  }

  const consideredCandidateCount = Math.max(
    1,
    deps.catalog.effectiveWorkbenches(teamId).length * Math.max(1, employees.length),
  );

  return {
    schemaVersion: 1,
    policyVersion: ALLOCATION_POLICY_VERSION,
    taskShape,
    informationRegime,
    ...(input?.partitionBasis !== undefined
      ? { partitionBasis: input.partitionBasis }
      : params.readPartitions?.length
        ? { partitionBasis: `readPartitions: ${params.readPartitions.join(", ")}` }
        : params.writePaths?.length && taskShape === "parallel_orthogonal"
          ? { partitionBasis: `writePaths: ${params.writePaths.join(", ")}` }
          : {}),
    continuityChoice,
    workbenchId: params.workbenchId,
    modelKey,
    effort: params.effort,
    priorityMode,
    vitalityMode,
    consideredCandidateCount,
    blockedSummary: [],
    guardrailOverrides,
    selectionReason: params.selectionReason.trim() || `${taskShape} (${informationRegime})`,
    decidedAt: new Date().toISOString(),
  };
}
