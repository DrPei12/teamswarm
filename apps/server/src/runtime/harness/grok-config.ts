import { stringify } from "smol-toml";
import type { ExecutionConfig, HarnessNativeMode } from "../core/types.js";

/** Apply native isolation to subscription and user-supplied API access, distinguishing standard vs full mode (ADR-005 §3.5.3 #6). */
export function isolateGrokEnvironment(
  env: NodeJS.ProcessEnv,
  mode: HarnessNativeMode = "standard",
) {
  env.GROK_DISABLE_AUTOUPDATER = "1";
  for (const feature of [
    "MEMORY",
    "CRASH_HANDLER",
    "TITLE_REFRESH",
    "TURN_SUMMARY",
  ])
    env[`GROK_${feature}`] = "0";
  const allowNativeMulti = mode === "full" ? "1" : "0";
  env.GROK_SUBAGENTS = allowNativeMulti;
  env.GROK_GOAL = allowNativeMulti;
  for (const source of ["CURSOR", "CLAUDE", "CODEX"])
    for (const feature of [
      "SKILLS",
      "RULES",
      "AGENTS",
      "MCPS",
      "HOOKS",
      "SESSIONS",
    ])
      env[`GROK_${source}_${feature}_ENABLED`] = "0";
}

/** Native Grok configuration; model IDs and credentials belong to the connection, with optional multi-role gateway aliases. */
export function grokModelConfig(
  config: ExecutionConfig,
  roleModels?: ExecutionConfig["roleModels"],
): string {
  if (!config.model || !config.baseUrl || !config.credentialEnv)
    throw new Error(
      "Grok API access requires a model, endpoint and credential reference.",
    );
  const backend = {
    "chat-completions": "chat_completions",
    responses: "responses",
    "anthropic-messages": "messages",
  }[config.protocol ?? "chat-completions"];
  if (!backend) throw new Error("Unsupported Grok API protocol.");
  const base = config.baseUrl.replace(/\/$/, "");
  const resolvedBaseUrl =
    backend === "messages" && !base.endsWith("/v1") ? `${base}/v1` : base;
  const entry = (modelId: string) => ({
    model: modelId,
    base_url: resolvedBaseUrl,
    api_backend: backend,
    env_key: config.credentialEnv,
  });
  const modelsMap: Record<string, ReturnType<typeof entry>> = {
    [config.model]: entry(config.model),
  };
  if (roleModels?.subagent?.model) {
    modelsMap["tsw-subagent"] = entry("tsw-subagent");
  }
  if (roleModels?.utility?.model) {
    modelsMap["tsw-utility"] = entry("tsw-utility");
  }
  return stringify({
    models: { default: config.model },
    model: modelsMap,
  });
}
