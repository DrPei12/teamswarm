import { isOfficialDeepSeekEndpoint, resolveModelCapabilityProfile } from "./model-capabilities.js";

/** DeepSeek's published /models effort metadata and per-protocol thinking controls.
 * https://api-docs.deepseek.com/api/list-models/ · https://api-docs.deepseek.com/guides/thinking_mode/
 * Scope by both actual origin and model ID. A connection label or a third-party proxy is not a provider contract.
 * Delegates to the unified ModelCapabilityProfile matrix (ADR-005 §3.1).
 */
const deepseek = Object.freeze({
  provider: "DeepSeek",
  supported: Object.freeze(["none", "low", "high", "max"]),
  defaultEffort: "high",
  source: "provider_contract",
});
const deepseekModels = new Set(["deepseek-flash", "deepseek-v4-pro"]);
export function apiEffortPolicy(config) {
  if (
    !config?.baseUrl ||
    config.chatgptAccountId ||
    !deepseekModels.has(config.model) ||
    !isOfficialDeepSeekEndpoint(config.baseUrl)
  )
    return null;
  const profile = resolveModelCapabilityProfile(config);
  return profile.source === "provider_contract" ? deepseek : null;
}
const aliases = new Map([
  ["minimal", "low"],
  ["medium", "high"],
  ["xhigh", "high"],
  ["ultra", "max"],
]);
export function canonicalApiEffort(policy, value) {
  if (!policy || !value) return null;
  const normalized = aliases.get(value) ?? value;
  return policy.supported.includes(normalized) ? normalized : null;
}
