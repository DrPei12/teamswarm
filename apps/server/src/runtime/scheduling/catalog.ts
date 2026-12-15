import { apiEffortPolicy, type ApiEffortPolicy } from "@team/contracts/model-effort";
import { harnessManifest } from "@team/contracts/harness-catalog";
import type {
  EffectiveModelProfile,
  EffectiveWorkbenchProfile,
  ObservedTaskShapeRecord,
  ObservedTrackRecord,
} from "@team/contracts/allocation";
import { readOnlyExecution } from "../harness/permissions.js";
import { memberPermissions, hostPermissions } from "../permissions/permission-options.js";
import { z } from "zod";
import { conflict, notFound } from "../../api/errors.js";
import { RuntimeStore, activeStates, hash } from "../core/store.js";
import { ProjectHistory } from "../history/project-history.js";
import { executionConfig, key } from "../core/validation.js";
import { executionObservation } from "./resource-planning.js";
import { attemptExecution, executionConfiguration, executionStatusGuidance, isCurrentAttempt } from "../core/execution-status.js";
import { CapabilityStore } from "./capabilities.js";
import { ConnectionHealthStore } from "../models/connection-health.js";
import type { ChatGPTAccounts } from "../models/model-auth.js";
import { RuntimeSelections } from "./selection-source.js";
import { harnessDescription, resolveDistinctiveCapabilities, resolveOsSandboxStatus } from "../harness/description.js";
import { resolveConnection } from "../models/connections.js";
import { executionCompatibility } from "../models/model-routing.js";
import { resolveContextWindow } from "../context/context-window.js";
import { inferredModalitiesForModel, seedPriorForModel } from "../models/model-seed-priors.js";
import { threadOf } from "../collaboration/collaboration-records.js";
import type {
  Acceptance,
  Attempt,
  ExecutionConfig,
  Harness,
  Member,
  Run,
  Work,
} from "../core/types.js";

export const resourceInput = z
  .object({
    expectedVersion: z.number().int().min(0),
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(2000).default(""),
    config: executionConfig,
  })
  .strict();
export const directoryQuery = z
  .object({
    kind: z
      .enum(["resources", "models", "members", "harnesses", "runs"])
      .default("resources"),
    query: z.string().max(200).default(""),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(30).default(10),
  })
  .strict();
export const directoryDetail = z
  .object({
    kind: z.enum(["resource", "model", "member", "harness", "run"]),
    id: key,
  })
  .strict();
export interface Resource {
  id: string;
  teamId: string;
  version: number;
  name: string;
  description: string;
  config: ExecutionConfig;
}
const matches = (value: unknown, query: string) =>
  JSON.stringify(value).toLowerCase().includes(query.toLowerCase());

function medianNumber(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function attemptTotalTokens(attempt?: Attempt): number | null {
  const usage = attempt?.usage;
  if (!usage || typeof usage !== "object") return null;
  const values = usage.last && typeof usage.last === "object"
    ? (usage.last as Record<string, unknown>)
    : (usage as Record<string, unknown>);
  const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  const total = num(values.totalTokens);
  if (total !== null) return total;
  const input = num(values.inputTokens);
  const output = num(values.outputTokens);
  if (input !== null && output !== null) return input + output;
  return null;
}

function attemptElapsedMs(attempt?: Attempt): number | null {
  if (!attempt?.startedAt || !attempt.finishedAt) return null;
  const start = Date.parse(attempt.startedAt);
  const end = Date.parse(attempt.finishedAt);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
}

// Hosts/reviewers may narrow access without selecting a different model connection.
function matchesConfiguration(actual: ExecutionConfig, configured: ExecutionConfig) {
  const { permissions: _actualPolicy, ...effective } = actual;
  const { permissions: _configuredPolicy, ...resource } = configured;
  return (actual.access === configured.access || actual.access === "read-only") &&
    hash(JSON.stringify({ ...effective, access: configured.access })) === hash(JSON.stringify(resource));
}

/** A configured execution option, not an assertion about task quality or remaining credit. */
export class TeamCatalog {
  readonly selections: RuntimeSelections;
  readonly capabilities: CapabilityStore;
  readonly connectionHealth: ConnectionHealthStore;
  constructor(
    readonly store: RuntimeStore,
    readonly history: ProjectHistory,
    readonly harnesses: Map<string, Harness>,
    readonly manualResourceConfiguration = false,
    private readonly accounts?: ChatGPTAccounts,
  ) {
    this.connectionHealth = new ConnectionHealthStore(store.db);
    this.selections = new RuntimeSelections(store, manualResourceConfiguration);
    store.db.exec(`CREATE TABLE IF NOT EXISTS runtime_resources (
      team_id TEXT NOT NULL REFERENCES teams(id), id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(team_id,id));
      CREATE TABLE IF NOT EXISTS runtime_harness_observations (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)));`);
    this.capabilities = new CapabilityStore(store, id => this.legacyResources(id), () => [...harnesses.keys()]);
  }
  private accountHealth(id?: string | null) {
    return id ? this.accounts?.list().find(a => a.id === id) : undefined;
  }
  private resolveProviderHealth(account: ReturnType<TeamCatalog["accountHealth"]>, health?: import("@team/contracts/allocation").ConnectionHealth) {
    if (account?.authorizationExpiredAt) return { status: "auth_expired" as const, reason: "ChatGPT authorization expired. Reconnect this account.", updatedAt: account.authorizationExpiredAt, cooldownUntil: null };
    if (account?.connected && account.authorizedAt && (!health || account.authorizedAt >= health.updatedAt && health.reason === "provider_access"))
      return { status: "healthy" as const, reason: "", updatedAt: account.authorizedAt, cooldownUntil: null };
    return health;
  }
  providerHealth(connection: import("@team/contracts/allocation").ModelAccess) {
    return this.resolveProviderHealth(this.accountHealth(connection.chatgptAccountId), this.connectionHealth.connection(connection));
  }
  configHealth(config: ExecutionConfig) {
    return this.resolveProviderHealth(this.accountHealth(config.chatgptAccountId), this.connectionHealth.config(config));
  }
  capabilityView(state: import("@team/contracts/allocation").TeamCapabilities) {
    return { ...state, connectionHealth: Object.fromEntries(state.connections.flatMap(c => {
      const health = this.providerHealth(c);
      return health ? [[c.id, health]] : [];
    })) };
  }
  resources(teamId: string): Resource[] {
    return [...this.legacyResources(teamId), ...this.capabilities.combinations(teamId)];
  }
  legacyResources(teamId: string): Resource[] {
    if (!this.store.teams.getTeam(teamId)) throw notFound();
    const configured = this.store.db
      .prepare("SELECT data FROM runtime_resources WHERE team_id=? ORDER BY id")
      .all(teamId)
      .map((r) => JSON.parse(String(r.data)) as Resource);
    const settings = this.store.settings(teamId);
    return settings
      ? [
          {
            id: "team-default",
            teamId,
            version: settings.version,
            name: "Team default",
            description:
              "Current Team execution configuration. No task-quality ranking is implied.",
            config: settings.config,
          },
          ...configured,
        ]
      : configured;
  }
  resource(teamId: string, id: string) {
    const item = this.resources(teamId).find((r) => r.id === id);
    if (!item) throw notFound();
    return item;
  }
  models(teamId: string) {
    const models = new Map<
      string,
      {
        id: string;
        provider: string | null;
        model: string | null;
        resourceIds: string[];
        harnesses: string[];
        effortPolicy?: ApiEffortPolicy;
      }
    >();
    for (const resource of this.resources(teamId)) {
      if (!this.capabilities.allowed(teamId, resource.config)) continue;
      const { provider, model } = resource.config;
      const id = hash(JSON.stringify([provider, model])).slice(0, 24);
      const policy = apiEffortPolicy(resource.config);
      const entry = models.get(id) ?? {
        id,
        provider,
        model,
        ...(policy ? {effortPolicy: policy} : {}),
        resourceIds: [],
        harnesses: [],
      };
      entry.resourceIds.push(resource.id);
      if (!entry.harnesses.includes(resource.config.harness))
        entry.harnesses.push(resource.config.harness);
      models.set(id, entry);
    }
    return [...models.values()];
  }
  put(teamId: string, id: string, input: z.infer<typeof resourceInput>) {
    if (id === "team-default" || id.startsWith("cap_"))
      throw conflict(
        "reserved_resource",
        "Change the default through runtime settings.",
      );
    return this.store.transaction(() => {
      const current = this.resources(teamId).find((r) => r.id === id);
      if ((current?.version ?? 0) !== input.expectedVersion)
        throw conflict(
          "version_conflict",
          "Reload the resource before updating it.",
        );
      const { expectedVersion, ...fields } = input;
      const value = { ...fields, id, teamId, version: expectedVersion + 1 };
      this.store.db
        .prepare(
          "INSERT INTO runtime_resources VALUES (?,?,?) ON CONFLICT(team_id,id) DO UPDATE SET data=excluded.data",
        )
        .run(teamId, id, JSON.stringify(value));
      this.store.event(teamId, "resource.updated", {
        resourceId: id,
        version: value.version,
      });
      return value;
    });
  }
  observeHarness(id: string, observation: Record<string, unknown>) {
    const value = { ...observation, checkedAt: new Date().toISOString() };
    this.store.db
      .prepare(
        "INSERT INTO runtime_harness_observations VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(id, JSON.stringify(value));
    return value;
  }
  harness(id: string) {
    const harness = this.harnesses.get(id);
    if (!harness) throw notFound();
    const row = this.store.db
      .prepare("SELECT data FROM runtime_harness_observations WHERE id=?")
      .get(id);
    return {
      id,
      capabilities: harness.capabilities,
      description: harnessDescription(harness, row ? JSON.parse(String(row.data)) : null),
      observation: row ? JSON.parse(String(row.data)) : null,
      availability: row ? "last_observation" : "not_checked",
      guidance:
        "Capabilities describe native Harness connections. Shared model connections can apply effort through the model gateway. Read currentExecution and modelRequest for the active turn; nextExecution is a future default. Use observed capabilities and task requirements. Installation does not prove provider access, quota or task quality.",
    };
  }
  harnessIndex(teamId: string) {
    const enabled = new Set(this.capabilities.read(teamId).enabledHarnesses);
    return [...this.harnesses.keys()].filter(id => enabled.has(id)).map(id => {
      const { description } = this.harness(id);
      return { id, name: description.name, summary: description.summary, ref: description.ref, revision: description.revision,
        sections: Object.keys(description.sections).map(section => `${description.ref}/${section}`) };
    });
  }
  /** Strictly aggregates formal terminal outcomes (accepted / rejected / self_checked); never counts submitted. */
  observedTrackRecord(
    teamId: string,
    filter: {
      harness?: string;
      model?: string;
      provider?: string | null;
      chatgptAccountId?: string | null;
    } = {},
  ): ObservedTrackRecord {
    const members = this.store.list<Member>("members", teamId);
    const hostIds = new Set(members.filter(m => m.kind === "host").map(m => m.id));
    const memberById = new Map(members.map(m => [m.id, m]));
    const works = this.store.list<Work>("works", teamId);
    const attempts = this.store.list<Attempt>("attempts", teamId);
    const acceptances = this.store.list<Acceptance>("acceptances", teamId);

    const attemptsByWork = new Map<string, Attempt[]>();
    for (const attempt of attempts) {
      const list = attemptsByWork.get(attempt.workId) ?? [];
      list.push(attempt);
      attemptsByWork.set(attempt.workId, list);
    }

    // Track threads that had any rejection so continuations after a rejection are not miscounted as first-pass.
    const rejectedWorkIds = new Set<string>(
      acceptances.filter(a => a.verdict === "rejected").map(a => a.workId),
    );
    const rejectedThreadAt = new Map<string, string>();
    for (const w of works) {
      if (w.status === "rejected" || rejectedWorkIds.has(w.id)) {
        const tid = threadOf(w);
        const prev = rejectedThreadAt.get(tid);
        if (!prev || w.createdAt < prev) rejectedThreadAt.set(tid, w.createdAt);
      }
    }

    let sampleCount = 0;
    let acceptedFirstPassCount = 0;
    let rejectedCount = 0;
    let reworkTotal = 0;
    let rotationTriggeredCount = 0;
    const elapsedSamples: number[] = [];
    const tokenSamples: number[] = [];
    const shapeBuckets = new Map<string, { samples: number; firstPassAccepted: number; rejected: number; tokens: number[] }>();

    for (const w of works) {
      if (hostIds.has(w.memberId) || w.interaction || w.kind === "collaboration") continue;
      // Redline #5: ONLY terminal outcomes (accepted / rejected / self_checked). NEVER submitted.
      if (w.status !== "accepted" && w.status !== "rejected" && w.status !== "self_checked") continue;

      const workAttempts = attemptsByWork.get(w.id) ?? [];
      const latestAttempt = (w.attemptId ? workAttempts.find(a => a.id === w.attemptId) : undefined) ?? workAttempts.at(-1);
      const cfg = latestAttempt?.config ?? memberById.get(w.memberId)?.config;
      if (!cfg) continue;

      if (filter.harness !== undefined && cfg.harness !== filter.harness) continue;
      if (filter.model !== undefined && (cfg.model ?? "") !== filter.model) continue;
      if (filter.chatgptAccountId !== undefined && (cfg.chatgptAccountId ?? null) !== filter.chatgptAccountId) continue;
      if (filter.provider !== undefined && filter.chatgptAccountId === undefined && (cfg.provider ?? null) !== filter.provider) continue;

      sampleCount++;
      const tid = threadOf(w);
      const priorRejectAt = rejectedThreadAt.get(tid);
      const isRejected = w.status === "rejected";
      const isFirstPassAccepted =
        !isRejected &&
        (!priorRejectAt || priorRejectAt > w.createdAt) &&
        !(w.continuationOf && rejectedWorkIds.has(w.continuationOf));

      if (isRejected) {
        rejectedCount++;
        reworkTotal++;
      } else if (isFirstPassAccepted) {
        acceptedFirstPassCount++;
      } else {
        reworkTotal++;
      }

      if (workAttempts.some(a => Boolean(a.sessionRotation)) || Boolean(w.continuation?.sessionRotation)) {
        rotationTriggeredCount++;
      }

      const elapsed = attemptElapsedMs(latestAttempt);
      if (elapsed !== null) elapsedSamples.push(elapsed);
      const tokens = attemptTotalTokens(latestAttempt);
      if (tokens !== null) tokenSamples.push(tokens);

      const shape =
        w.allocationDecision?.taskShape ??
        latestAttempt?.allocation?.decision?.taskShape ??
        (w.reviewOf ? "independent_review" : w.integratesWorkIds?.length ? "integration" : "single_deep_serial");
      const bucket = shapeBuckets.get(shape) ?? { samples: 0, firstPassAccepted: 0, rejected: 0, tokens: [] };
      bucket.samples++;
      if (isFirstPassAccepted) bucket.firstPassAccepted++;
      if (isRejected) bucket.rejected++;
      if (tokens !== null) bucket.tokens.push(tokens);
      shapeBuckets.set(shape, bucket);
    }

    const byTaskShape: Record<string, ObservedTaskShapeRecord> = {};
    for (const [shape, bucket] of shapeBuckets) {
      byTaskShape[shape] = {
        samples: bucket.samples,
        firstPassAccepted: bucket.firstPassAccepted,
        rejected: bucket.rejected,
        medianTotalTokens: medianNumber(bucket.tokens),
      };
    }

    return {
      sampleCount,
      acceptedFirstPassCount,
      rejectedCount,
      reworkTotal,
      medianElapsedMs: medianNumber(elapsedSamples),
      medianTotalTokens: medianNumber(tokenSamples),
      rotationTriggeredCount,
      byTaskShape,
      coverage: sampleCount === 0 ? "unobserved" : sampleCount < 5 ? "sparse" : "usable",
    };
  }
  effectiveWorkbenches(
    teamId: string,
    options: { includeDisabled?: boolean; platform?: NodeJS.Platform } = {},
  ): EffectiveWorkbenchProfile[] {
    const state = this.capabilities.read(teamId);
    const enabled = new Set(state.enabledHarnesses);
    const platform = options.platform ?? process.platform;
    const workerPolicy = state.preferences.workerPolicy ?? "request";
    const notes = state.harnessUserNotes ?? {};
    const ids = [...this.harnesses.keys()].filter(id => options.includeDisabled || enabled.has(id));
    return ids.map(id => {
      const harness = this.harnesses.get(id)!;
      const manifest = harnessManifest(id);
      const info = this.harness(id);
      const obs = info.observation as Record<string, unknown> | null;
      const specialCapabilities = resolveDistinctiveCapabilities(harness, manifest, obs, platform, workerPolicy);
      const osSandbox = resolveOsSandboxStatus(specialCapabilities);
      const installed: boolean | "not_checked" =
        obs === null
          ? "not_checked"
          : obs.available === true ||
            obs.installed === true ||
            (obs.available !== false &&
              obs.installed !== false &&
              !obs.error &&
              (typeof obs.version === "string" ||
                obs.authenticated === true ||
                (Array.isArray(obs.models) && obs.models.length > 0)));
      const wp = manifest?.workbenchProfile;
      return {
        id,
        name: info.description.name,
        installed,
        weightClass: wp?.weightClass ?? "standard-cli",
        senescenceSensitivity: wp?.senescenceSensitivity ?? "unknown",
        osSandbox,
        nativeChecks: harness.capabilities.nativeChecks === true,
        resume: (manifest?.session.resume ?? harness.capabilities.resume) === true &&
          specialCapabilities.find(c => c.key === "session_resume")?.declared !== false,
        bestFor: wp?.bestFor ? [...wp.bestFor] : [],
        watchouts: wp?.watchouts ? [...wp.watchouts] : [],
        specialCapabilities,
        userNote: notes[id]?.trim() || null,
        observed: this.observedTrackRecord(teamId, { harness: id }),
        precedenceRule: "user > observed > manifest",
        ref: info.description.ref,
        revision: info.description.revision,
      };
    });
  }
  effectiveEmployees(teamId: string): EffectiveModelProfile[] {
    const state = this.capabilities.read(teamId);
    const enabledHarnesses = state.enabledHarnesses.filter(id => this.harnesses.has(id));
    const access = this.store.settings(teamId)?.config.access ?? "workspace-write";
    const profiles = state.modelProfiles ?? {};
    const disableAllPriors = state.disableSeedPriors === true;
    const employees: EffectiveModelProfile[] = [];
    const seenKeys = new Set<string>();

    const buildEntry = (
      connectionId: string,
      connectionName: string,
      connectionKind: "subscription" | "api",
      provider: string | null,
      model: string,
      compatibleHarnesses: string[],
      sampleConfig: ExecutionConfig | null,
      chatgptAccountId: string | null,
    ): EffectiveModelProfile => {
      const modelKey = `${connectionId}::${model}`;
      const userProfile = profiles[modelKey] ?? null;
      const observed = this.observedTrackRecord(teamId, {
        model,
        ...(chatgptAccountId ? { chatgptAccountId } : connectionKind === "api" && provider ? { provider } : {}),
      });
      const seedPrior =
        disableAllPriors || userProfile?.disableSeedPrior === true
          ? null
          : seedPriorForModel(model);

      // Context window: ONLY report known provider/model or explicit configuration metadata; never fabricate.
      let contextWindowTokens: number | null = null;
      if (sampleConfig) {
        if (typeof sampleConfig.contextWindowTokens === "number" && sampleConfig.contextWindowTokens >= 1024) {
          contextWindowTokens = sampleConfig.contextWindowTokens;
        } else {
          const plan = resolveContextWindow(sampleConfig, "auto");
          if (plan && plan.source === "model") {
            contextWindowTokens = plan.modelMaxTokens ?? plan.rawTokens;
          }
        }
      }

      // Effort capabilities
      let supportedEffort: string[] = [];
      let defaultEffort: string | null = null;
      let enforcement: EffectiveModelProfile["effort"]["enforcement"] = "unknown";
      const gatewayPolicy = sampleConfig ? apiEffortPolicy(sampleConfig) : null;
      if (gatewayPolicy) {
        supportedEffort = [...gatewayPolicy.supported];
        defaultEffort = gatewayPolicy.defaultEffort;
        enforcement = "gateway";
      } else if (compatibleHarnesses.length) {
        const collected = new Set<string>();
        let anyNative = false;
        for (const harnessId of compatibleHarnesses) {
          const ne = harnessManifest(harnessId)?.models.nativeEffort;
          if (!ne) continue;
          if (ne.nativeLoginOnly && connectionKind !== "subscription") continue;
          if (ne.protocols?.length && sampleConfig?.protocol && !ne.protocols.includes(sampleConfig.protocol)) continue;
          anyNative = true;
          if (ne.values === "any") {
            for (const tier of ["low", "medium", "high", "xhigh"]) collected.add(tier);
          } else {
            for (const tier of ne.values) collected.add(tier);
          }
        }
        if (anyNative) {
          supportedEffort = [...collected];
          enforcement = "native";
        } else {
          enforcement = "provider_default_only";
        }
      }

      // Strictly enforce precedence: user > observed > seed_prior
      const hasUserContent = Boolean(
        userProfile &&
          (userProfile.roleHint?.trim() ||
            userProfile.traits?.strengths?.length ||
            userProfile.traits?.tendencies?.length ||
            userProfile.traits?.avoidWhen?.length),
      );
      let effectiveSummary: EffectiveModelProfile["effectiveSummary"];
      if (hasUserContent && userProfile) {
        const strengths = userProfile.traits?.strengths ?? [];
        const tendencies = userProfile.traits?.tendencies ?? [];
        const avoidWhen = userProfile.traits?.avoidWhen;
        const note =
          userProfile.roleHint?.trim() ||
          [...strengths.slice(0, 1), ...tendencies.slice(0, 1)].join("; ");
        effectiveSummary = {
          source: "user",
          note,
          strengths,
          tendencies,
          ...(avoidWhen?.length ? { avoidWhen } : {}),
        };
      } else if (observed.coverage === "usable") {
        const rate = Math.round((observed.acceptedFirstPassCount / observed.sampleCount) * 100);
        const tokenText = observed.medianTotalTokens !== null ? `, median ${observed.medianTotalTokens} tok` : "";
        effectiveSummary = {
          source: "observed",
          note: `Observed (${observed.sampleCount} terminal): ${rate}% first-pass accepted, ${observed.rejectedCount} rejected${tokenText}`,
          strengths: [],
          tendencies: [],
        };
      } else if (seedPrior) {
        const sparseSuffix =
          observed.coverage === "sparse"
            ? ` [sparse observed: ${observed.acceptedFirstPassCount}/${observed.sampleCount}]`
            : "";
        effectiveSummary = {
          source: "seed_prior",
          note: `${seedPrior.strengths[0] ?? ""}${seedPrior.tendencies[0] ? `; ${seedPrior.tendencies[0]}` : ""}${sparseSuffix}`,
          strengths: seedPrior.strengths,
          tendencies: seedPrior.tendencies,
          ...(seedPrior.avoidWhen?.length ? { avoidWhen: seedPrior.avoidWhen } : {}),
        };
      } else if (observed.coverage === "sparse") {
        effectiveSummary = {
          source: "observed",
          note: `Observed sparse (${observed.sampleCount} terminal): ${observed.acceptedFirstPassCount} first-pass, ${observed.rejectedCount} rejected`,
          strengths: [],
          tendencies: [],
        };
      } else {
        effectiveSummary = {
          source: "none",
          note: "No user profile, terminal track record, or active seed prior.",
          strengths: [],
          tendencies: [],
        };
      }

      return {
        modelKey,
        connectionId,
        connectionName,
        connectionKind,
        provider,
        model,
        compatibleHarnesses,
        contextWindowTokens,
        modalities: inferredModalitiesForModel(model),
        effort: {
          supported: supportedEffort,
          defaultEffort,
          enforcement,
        },
        userProfile,
        observed,
        seedPrior,
        precedenceRule: "user > observed > seed_prior",
        effectiveSummary,
      };
    };

    for (const connection of state.connections.filter(c => c.enabled)) {
      const models = connection.models.length ? connection.models : [null];
      for (const rawModel of models) {
        const model = rawModel ?? "default";
        const modelKey = `${connection.id}::${model}`;
        if (seenKeys.has(modelKey)) continue;
        const compatible: string[] = [];
        let sampleConfig: ExecutionConfig | null = null;
        for (const harness of enabledHarnesses) {
          let config: ExecutionConfig;
          if (connection.chatgptAccountId) {
            config = executionConfig.parse({
              harness,
              model: rawModel,
              access,
              provider: "ChatGPT",
              protocol: "responses",
              chatgptAccountId: connection.chatgptAccountId,
            });
          } else if (connection.kind === "subscription") {
            if (connection.subscriptionHarness !== harness) continue;
            config = executionConfig.parse({ harness, model: rawModel, access });
          } else {
            if (!rawModel || !connection.credentialEnv) continue;
            try {
              config = resolveConnection(
                {
                  name: connection.name,
                  endpoints: connection.endpoints,
                  credentialEnv: connection.credentialEnv,
                  models: connection.models,
                },
                harness,
                rawModel,
                access,
              ).config;
            } catch {
              continue;
            }
          }
          if (executionCompatibility(config).length) continue;
          compatible.push(harness);
          sampleConfig ??= config;
        }
        if (!compatible.length) continue;
        seenKeys.add(modelKey);
        employees.push(
          buildEntry(
            connection.id,
            connection.name,
            connection.kind,
            connection.chatgptAccountId ? "ChatGPT" : connection.kind === "api" ? connection.name : null,
            model,
            compatible,
            sampleConfig,
            connection.chatgptAccountId ?? null,
          ),
        );
      }
    }

    // Legacy fallback when capabilities have never been saved (version === 0).
    if (!employees.length && !state.version) {
      const grouped = new Map<string, { config: ExecutionConfig; harnesses: string[]; name: string }>();
      for (const res of this.legacyResources(teamId)) {
        const cfg = res.config;
        if (!enabledHarnesses.includes(cfg.harness) || executionCompatibility(cfg).length) continue;
        const model = cfg.model ?? "default";
        const connId = cfg.chatgptAccountId
          ? `chatgpt_${cfg.chatgptAccountId.slice(0, 8)}`
          : cfg.baseUrl
            ? `api_${hash(cfg.baseUrl).slice(0, 8)}`
            : `native_${cfg.harness}`;
        const keyId = `${connId}::${model}`;
        const existing = grouped.get(keyId);
        if (existing) {
          if (!existing.harnesses.includes(cfg.harness)) existing.harnesses.push(cfg.harness);
        } else {
          grouped.set(keyId, { config: cfg, harnesses: [cfg.harness], name: cfg.provider ?? res.name });
        }
      }
      for (const [keyId, entry] of grouped) {
        const sep = keyId.indexOf("::");
        const connId = keyId.slice(0, sep);
        const model = keyId.slice(sep + 2);
        const kind = entry.config.baseUrl || entry.config.credentialEnv ? "api" : "subscription";
        employees.push(
          buildEntry(
            connId,
            entry.name,
            kind,
            entry.config.provider,
            model,
            entry.harnesses,
            entry.config,
            entry.config.chatgptAccountId ?? null,
          ),
        );
      }
    }

    return employees;
  }
  scoped(teamId: string, branchId: string) {
    this.history.branch(teamId, branchId);
    const runs = this.store
      .list<Run>("runs", teamId)
      .filter((r) => this.history.forRun(r).id === branchId);
    const ids = new Set(runs.map((r) => r.id));
    return {
      runs,
      works: this.store
        .list<Work>("works", teamId)
        .filter((w) => ids.has(w.runId)),
      members: this.store
        .list<Member>("members", teamId)
        .filter(m => !m.removedAt)
        .filter(
          (m) =>
            m.kind === "host" ||
            (m.branchId ?? this.history.ensure(teamId).id) === branchId,
        ),
    };
  }
  resourceSharing(teamId: string, branchId: string, resourceId: string) {
    const scope = this.scoped(teamId, branchId);
    const defaultConfig = resourceId === "team-default" ? this.store.settings(teamId)?.config : undefined;
    const usesDefault = (selection: Member["selection"] | null, config: ExecutionConfig) =>
      !selection && defaultConfig && matchesConfiguration(config, defaultConfig);
    const selected = scope.members.filter(m => {
      const selection = m.kind === "host" ? m.hostSelections?.[branchId]?.selection : m.selection;
      return selection?.resourceId === resourceId ||
        usesDefault(selection, m.kind === "host" ? defaultConfig ?? m.config : m.config);
    });
    const workIds = new Set(scope.works.map(w => w.id));
    const running = this.store.list<Attempt>("attempts", teamId).filter(a =>
      workIds.has(a.workId) && activeStates.has(a.status) &&
      (a.allocation?.selection?.resourceId === resourceId || usesDefault(a.allocation?.selection, a.config)));
    return { mode: "shared" as const, selectedMemberCount: selected.length,
      activeAttemptCount: running.length,
      // Activity describes this branch, not an exclusive resource reservation.
      scope: "current_branch" as const };
  }
  list(
    teamId: string,
    branchId: string,
    input: z.infer<typeof directoryQuery>,
  ) {
    const scope = this.scoped(teamId, branchId);
    const executionScope = { works: scope.works,
      attempts: input.kind === "members" ? this.store.list<Attempt>("attempts", teamId) : [] };
    let items: unknown[];
    if (input.kind === "harnesses")
      items = [...this.harnesses.keys()].map((id) => {
        const item = this.harness(id), d = item.description;
        return { id, name: d.name, summary: d.summary, ref: d.ref, revision: d.revision,
          sections: Object.keys(d.sections).map(section => `${d.ref}/${section}`), capabilities: item.capabilities,
          enabled: this.capabilities.read(teamId).enabledHarnesses.includes(id) };
      });
    else if (input.kind === "models") items = this.models(teamId);
    else if (input.kind === "runs")
      items = scope.runs.map((r) => ({
        id: r.id,
        state: r.state,
        requirementId: r.requirementId,
        sourceMessageId: r.sourceMessageId,
        conversationId: r.conversationId,
        continuedWorkIds: r.continuedWorkIds ?? [],
        detail: { kind: "run", id: r.id },
      }));
    else if (input.kind === "resources")
      items = this.resources(teamId).filter(r=>this.capabilities.allowed(teamId,r.config)).map((r) => ({
        id: r.id,
        name: r.name,
        version: r.version,
        harness: r.config.harness,
        provider: r.config.provider,
        model: r.config.model,
        effort: r.config.effort,
        description: r.description.slice(0, 180),
        sharing: this.resourceSharing(teamId, branchId, r.id),
        credentialSource: r.config.credentialEnv
          ? "environment"
          : "native_harness",
        credentialAvailable: r.config.credentialEnv
          ? !!process.env[r.config.credentialEnv]
          : null,
        detail: { kind: "resource", id: r.id },
      }));
    else
      items = scope.members.map((m) => {
        const works = scope.works.filter(
          (w) =>
            w.memberId === m.id &&
            !["accepted", "self_checked", "superseded"].includes(w.status),
        );
        return {
          id: m.id,
          name: m.name,
          kind: m.kind,
          responsibility: m.responsibility.slice(0, 160),
          ...this.memberExecution(teamId, branchId, m),
          ...this.memberExecutionStatus(teamId, branchId, m, executionScope),
          activeCount: works.length,
          workIds: works.slice(-5).map((w) => w.id),
          busy: works.some((w) => activeStates.has(w.status)),
          detail: { kind: "member", id: m.id },
        };
      });
    items = items.filter((item) => matches(item, input.query));
    return {
      ...(input.kind === "members" ? { executionGuidance: executionStatusGuidance } : {}),
      ...(input.kind === "resources" || input.kind === "models" ? { catalogue: {
        scope: "configured_enabled_choices" as const,
        capabilityVersion: this.capabilities.read(teamId).version,
        remainingQuota: "unknown" as const,
        guidance: "Counts describe configured enabled choices matching this query, not provider inventory or free-quota balances. Omission or disabling does not establish exhaustion; use explicit provider evidence. Installation and execution compatibility require separate observations.",
      } } : {}),
      items: items.slice(input.offset, input.offset + input.limit),
      total: items.length,
      nextOffset:
        input.offset + input.limit < items.length
          ? input.offset + input.limit
          : null,
    };
  }
  memberExecutionStatus(teamId: string, branchId: string, member: Member,
    snapshot?: { works: Work[]; attempts: Attempt[] }) {
    const scope = snapshot ?? { works: this.scoped(teamId, branchId).works,
      attempts: this.store.list<Attempt>("attempts", teamId) };
    const workIds = new Set(scope.works.filter(w => w.memberId === member.id).map(w => w.id));
    const attempts = scope.attempts.filter(a => workIds.has(a.workId));
    const current = attempts.find(isCurrentAttempt);
    const last = attempts.filter(a => !isCurrentAttempt(a)).at(-1);
    const next = this.memberExecution(teamId, branchId, member);
    return {
      currentExecution: current ? attemptExecution(current) : null,
      lastExecution: last ? attemptExecution(last) : null,
      nextExecution: { ...executionConfiguration(next.config), scope: "member_default" as const,
        allocationRevision: next.allocationRevision, selection: next.selection,
        available: next.selectionCurrent || next.selectionRetained },
    };
  }
  memberExecution(teamId: string, branchId: string, member: Member) {
    const choice = member.kind === "host" ? member.hostSelections?.[branchId] : undefined;
    const saved = member.kind === "host"
      ? this.selections.active(teamId, "host", branchId, choice)
      : this.selections.active(teamId, "member", member.id, member);
    // Older Host choices pinned the synthetic default; preserve its follow-default meaning.
    const selection = member.kind === "host" && saved?.resourceId === "team-default" ? null : saved;
    const selected = selection ? this.resources(teamId).find(r => r.id === selection.resourceId) : undefined;
    const selectionCurrent = !selection || selected?.version === selection.resourceVersion;
    const selectionRetained = !selectionCurrent && !!choice?.config && !!selection?.resourceId.startsWith("cap_");
    const branchConfig = choice?.selection === null ? choice.config : undefined;
    const configuration = memberPermissions(selectionCurrent ? selected?.config ?? branchConfig ?? member.config : choice?.config ?? member.config, member);
    return {
      harness: configuration.harness, model: configuration.model, effort: configuration.effort,
      config: member.kind === "host" ? hostPermissions(configuration,member,branchId,this.harnesses) : member.config.access === "read-only" ? readOnlyExecution(configuration) : configuration,
      selection, allocationRevision: member.kind === "host" ? choice?.revision ?? 1 : member.allocationVersion ?? 1,
      selectionCurrent,
      selectionRetained,
    };
  }
  detail(
    teamId: string,
    branchId: string,
    input: z.infer<typeof directoryDetail>,
  ) {
    const scope = this.scoped(teamId, branchId);
    if (input.kind === "harness") return this.harness(input.id);
    if (input.kind === "run") {
      const run = scope.runs.find((r) => r.id === input.id);
      if (!run) throw notFound();
      const { maxWorksPerRun: _workLimit, maxConcurrent: _concurrency, ...settings } = run.settings;
      return {
        run: { ...run, settings },
        requirement: this.store.get("requirements", teamId, run.requirementId),
        hostWorks: scope.works
          .filter(
            (w) =>
              w.runId === run.id &&
              scope.members.some(
                (m) => m.id === w.memberId && m.kind === "host",
              ),
          )
          .map((w) => ({
            id: w.id,
            status: w.status,
            error: w.error,
            result: w.result,
          })),
        workIds: scope.works.filter((w) => w.runId === run.id).map((w) => w.id),
      };
    }
    if (input.kind === "model") {
      const model = this.models(teamId).find((m) => m.id === input.id);
      if (!model) throw notFound();
      return {
        ...model,
        resources: model.resourceIds.map((id) => this.resource(teamId, id)),
        quality: "unranked",
        quota: "unknown",
      };
    }
    if (input.kind === "resource") {
      const resource = this.resource(teamId, input.id);
      const workIds = new Set(scope.works.map((w) => w.id));
      const attempts = this.store
        .list<Attempt>("attempts", teamId)
        .filter(
          (a) =>
            workIds.has(a.workId) &&
            ((a.allocation?.selection?.resourceId === resource.id && a.allocation.selection.resourceVersion === resource.version) ||
              matchesConfiguration(a.config, resource.config)),
        );
      return {
        resource,
        sharing: this.resourceSharing(teamId, branchId, resource.id),
        harness: this.harness(resource.config.harness),
        credentialSource: resource.config.credentialEnv
          ? "environment"
          : "native_harness",
        credentialAvailable: resource.config.credentialEnv
          ? !!process.env[resource.config.credentialEnv]
          : null,
        observations: attempts.slice(-5).map(executionObservation),
        price: "unknown",
        remainingQuota: "unknown",
        guidance:
          "This resource is reusable by multiple independent members. Activity is descriptive, not an exclusive reservation. Weigh task difficulty, needed tools, user preferences, context reuse, latency and coordination overhead. Descriptions are advisory, observations cover their recorded executions, and unknown prices or quota must not be invented. Choose verification by task impact, not Harness name.",
      };
    }
    const member = scope.members.find((m) => m.id === input.id);
    if (!member) throw notFound();
    const works = scope.works.filter((w) => w.memberId === member.id);
    const ids = new Set(works.map((w) => w.id));
    const attempts = this.store
      .list<Attempt>("attempts", teamId)
      .filter((a) => ids.has(a.workId))
      .slice(-5);
    const version = this.history.context(teamId, branchId).contextVersion;
    return {
      member,
      allocation: this.memberExecution(teamId, branchId, member),
      ...this.memberExecutionStatus(teamId, branchId, member),
      recentWorks: works.slice(-10).map((w) => ({
        id: w.id,
        title: w.title,
        status: w.status,
        revision: w.revision,
        selection: w.selection ?? null,
        continuation: w.continuation,
        artifactIds: w.artifactIds,
      })),
      workCount: works.length,
      sessions: attempts.map((a) => ({
        attemptId: a.id,
        workId: a.workId,
        sessionId: a.sessionId,
        status: a.status,
        execution: attemptExecution(a),
        contextCurrent:
          (a.acknowledgedContextVersion ?? a.contextVersion) === version,
        sameConfig: JSON.stringify(a.config) === JSON.stringify(member.config),
        nativeResumeSupported:
          this.harnesses.get(a.config.harness)?.capabilities.resume === true,
      })),
      guidance:
        executionStatusGuidance + " Recent work is evidence of participation, not guaranteed retained understanding. Resume requires compatible configuration, definition, tools and session state.",
    };
  }
}
