import {
  apiEffortPolicy,
  canonicalApiEffort,
} from "@team/contracts/model-effort";
import { permissionsForHarness } from "../execution/permissions";
import type { ModelAccess, TeamCapabilities } from "@team/contracts/allocation";
import type { ExecutionConfig } from "@team/contracts/runtime";
import type { HarnessInspection } from "./harnessCatalog";
import {
  harnessManifest,
  harnessManifests,
} from "@team/contracts/harness-catalog";

// Search spelling is independent of connection and model identity.
// Preserve periods in version numbers and never change a submitted model ID.
const searchText = (value: string) => value.normalize("NFKC").toLowerCase();
const compactModel = (value: string) =>
  searchText(value).replace(/[\s_\u2010-\u2015-]/gu, "");
export function matchesModelQuery(
  model: Pick<ModelChoice, "model" | "name" | "detail">,
  query: string,
) {
  const text = searchText(query.trim());
  if (!text) return true;
  // Query terms may refer to different parts of a model choice. Never
  // concatenate fields: the tail of an ID and a source are not one alias.
  const terms = text.split(/\s+/u).map(compactModel).filter(Boolean);
  const fields = [model.name, model.model, model.detail]
    .filter((value): value is string => !!value)
    .map(compactModel);
  return (
    terms.length > 0 &&
    terms.every((term) =>
      /^\d+(?:\.\d+)*$/u.test(term)
        ? fields.some((field) => field.match(/\d+(?:\.\d+)*/gu)?.includes(term))
        : fields.some((field) => field.includes(term)),
    )
  );
}

export function subscriptionCatalogId(
  connection: Pick<ModelAccess, "chatgptAccountId" | "subscriptionHarness">,
) {
  return connection.chatgptAccountId
    ? `chatgpt:${connection.chatgptAccountId}`
    : connection.subscriptionHarness;
}

export type ModelChoice = NonNullable<HarnessInspection["models"]>[number] & {
  key?: string;
  connection?: ModelAccess;
  detail?: string;
  executionMode?: string;
  unavailable?: string;
};

export function connectionUnavailable(
  connection: ModelAccess,
  harness: string,
  inspection?: HarnessInspection,
) {
  if (
    harnessManifest(harness)?.models.nativeOnly &&
    (connection.kind !== "subscription" ||
      connection.subscriptionHarness !== harness)
  )
    return "Use this Harness's native account";
  if (connection.kind === "subscription") {
    if (connection.chatgptAccountId)
      return inspection?.authenticated === false
        ? "Reconnect ChatGPT"
        : undefined;
    if (connection.subscriptionHarness !== harness)
      return connection.subscriptionHarness === "codex"
        ? "Authorize ChatGPT for TeamSwarm"
        : "Native sign-in cannot be shared across Harnesses";
    return inspection?.authenticated === false
      ? "Sign in to this account"
      : undefined;
  }
  return Object.values(connection.endpoints).some(Boolean)
    ? undefined
    : "Configure a model endpoint";
}

export function connectionSource(connection: ModelAccess) {
  if (connection.kind === "api") return "API connection";
  if (connection.chatgptAccountId) return "ChatGPT account";
  const nativeSources: Record<string, string> = {
    codex: "Codex local sign-in",
    "claude-code": "Claude Code local sign-in",
    grok: "Grok local sign-in",
    antigravity: "Antigravity local sign-in",
  };
  return (
    nativeSources[connection.subscriptionHarness ?? ""] ??
    "Subscription account"
  );
}

/** Account authorization and the model directory belong to each connection. */
export function modelChoices(
  capabilities: TeamCapabilities,
  inspections: Record<string, HarnessInspection>,
  harness: string,
): ModelChoice[] {
  const result: ModelChoice[] = [];
  for (const connection of capabilities.connections.filter((c) => c.enabled)) {
    const native =
      connection.kind === "subscription"
        ? (inspections[subscriptionCatalogId(connection) ?? ""]?.models ?? [])
        : [];
    const models = connection.models.length
      ? connection.models.map(
          (model) =>
            native.find((m) => m.model === model) ?? { model, name: model },
        )
      : native;
    for (const model of models)
      result.push({
        ...model,
        key: JSON.stringify([connection.id, model.model]),
        connection,
        detail:
          connection.name === "ChatGPT"
            ? connectionSource(connection)
            : connection.name,
        // API providers may host models from several vendors. The model ID groups them.
        provider:
          connection.kind === "subscription" ? model.provider : undefined,
        unavailable: connectionUnavailable(
          connection,
          harness,
          inspections[subscriptionCatalogId(connection) ?? ""],
        ),
      });
  }
  // Legacy teams can use a native account before configuring a capabilities directory.
  if (capabilities.version === 0) {
    for (const { id, name } of harnessManifests().filter(
      (h) => h.models.nativeLogin,
    )) {
      if (
        capabilities.connections.some(
          (c) => c.kind === "subscription" && c.subscriptionHarness === id,
        )
      )
        continue;
      const connection: ModelAccess = {
        id: `native:${id}`,
        name,
        kind: "subscription",
        enabled: true,
        subscriptionHarness: id,
        endpoints: {},
        credentialEnv: null,
        models: [],
      };
      result.push(
        ...(inspections[id]?.models ?? []).map((model) => ({
          ...model,
          key: JSON.stringify([connection.id, model.model]),
          connection,
          detail: connection.name,
          unavailable: connectionUnavailable(
            connection,
            harness,
            inspections[id],
          ),
        })),
      );
    }
  }
  return result;
}

export function selectedModelChoice(
  models: ModelChoice[],
  config: ExecutionConfig,
) {
  return models.find((choice) => {
    if (choice.model !== config.model) return false;
    const connection = choice.connection;
    if (connection?.chatgptAccountId)
      return config.chatgptAccountId === connection.chatgptAccountId;
    if (!connection || connection.kind === "subscription")
      return (
        !config.baseUrl &&
        !config.credentialEnv &&
        (!connection || connection.subscriptionHarness === config.harness)
      );
    return (
      connection.credentialEnv === config.credentialEnv &&
      Object.values(connection.endpoints).includes(config.baseUrl ?? "") &&
      connection.name === config.provider
    );
  });
}

type Resolve = (
  connection: Pick<
    ModelAccess,
    "name" | "endpoints" | "credentialEnv" | "models"
  >,
  harness: string,
  model: string,
  access: ExecutionConfig["access"],
) => Promise<ExecutionConfig>;

export async function chooseModel(
  config: ExecutionConfig,
  model: string | null,
  choice: ModelChoice | undefined,
  resolve: Resolve,
): Promise<ExecutionConfig> {
  if (choice?.unavailable) throw new Error(choice.unavailable);
  const connection = choice?.connection;
  if (connection?.kind === "api")
    return {
      thinkingFormat: null,
      maxOutputTokens: null,
      contextWindowTokens: null,
      ...(await resolve(connection, config.harness, model!, config.access)),
      chatgptAccountId: null,
      permissions: config.permissions,
    };
  if (connection?.kind === "subscription" || model === null)
    return {
      harness: config.harness,
      permissions:
        config.harness === "antigravity" &&
        config.permissions?.mode === "teamswarmAuto" &&
        !connection?.chatgptAccountId
          ? { harness: "antigravity", mode: "default" }
          : config.permissions,
      model,
      access: config.access,
      effort: null,
      provider: null,
      baseUrl: null,
      credentialEnv: null,
      chatgptAccountId: connection?.chatgptAccountId ?? null,
      protocol: connection?.chatgptAccountId ? "responses" : null,
      thinkingFormat: null,
      maxOutputTokens: null,
      contextWindowTokens: null,
    };
  return {
    ...config,
    model,
    effort: null,
    thinkingFormat: null,
    maxOutputTokens: null,
    contextWindowTokens: null,
  };
}

export async function switchHarness(
  config: ExecutionConfig,
  harness: string,
  connections: ModelAccess[],
  resolve: Resolve,
): Promise<ExecutionConfig> {
  if (harness === config.harness) return config;
  const { nativeReadProbes: _probe, ...previous } = config;
  config = {
    ...previous,
    permissions: permissionsForHarness(config, harness),
  };
  if (
    harnessManifest(harness)?.models.nativeOnly ||
    harnessManifest(config.harness)?.models.nativeOnly
  )
    return chooseModel({ ...config, harness }, null, undefined, resolve);
  if (config.chatgptAccountId)
    return {
      ...config,
      harness,
      thinkingFormat: null,
      maxOutputTokens: null,
      contextWindowTokens: null,
    };
  if (config.baseUrl || config.credentialEnv) {
    const connection = connections.find(
      (c) =>
        c.enabled &&
        c.kind === "api" &&
        c.name === config.provider &&
        c.credentialEnv === config.credentialEnv &&
        Object.values(c.endpoints).includes(config.baseUrl ?? "") &&
        c.models.includes(config.model ?? ""),
    );
    if (connection && config.model) {
      const resolved = await resolve(
        connection,
        harness,
        config.model,
        config.access,
      );
      const sameProvider = apiEffortPolicy(config) && apiEffortPolicy(resolved);
      return {
        thinkingFormat: null,
        maxOutputTokens: null,
        contextWindowTokens: null,
        ...resolved,
        effort: sameProvider
          ? canonicalApiEffort(sameProvider, config.effort)
          : resolved.effort,
        permissions: config.permissions,
      };
    }
    // Advanced manual connections retain their identity; the server checks compatibility.
    return {
      ...config,
      harness,
      effort: canonicalApiEffort(apiEffortPolicy(config), config.effort),
      thinkingFormat: null,
      maxOutputTokens: null,
      contextWindowTokens: null,
    };
  }
  return chooseModel({ ...config, harness }, null, undefined, resolve);
}
