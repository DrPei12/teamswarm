/**
 * Universal data-driven ModelCapabilityProfile matrix (ADR-005 §3.1).
 * Resolution precedence: user_override > catalog_metadata > provider_contract > family_default.
 * Single source of truth for effort clamping, thinking dialects, zstd support,
 * prompt cache features, temperature constraints, safe context ceiling, and 85% auto-compact ratio.
 */

const OFFICIAL_DEEPSEEK_MODELS = new Set(["deepseek-flash", "deepseek-v4-pro"]);
const QWEN_THINKING_BUDGETS = Object.freeze({
  low: 2048,
  medium: 8192,
  high: 24576,
  max: 32768,
});

export function isOfficialDeepSeekEndpoint(baseUrl) {
  if (!baseUrl || typeof baseUrl !== "string") return false;
  try {
    const url = new URL(baseUrl);
    return (
      url.origin === "https://api.deepseek.com" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/(?:v1\/?|anthropic(?:\/v1)?\/?)?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function isOfficialOpenAIEndpoint(baseUrl) {
  if (!baseUrl || typeof baseUrl !== "string") return false;
  try {
    const url = new URL(baseUrl);
    return (
      url.origin === "https://api.openai.com" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function isOpenAIForceReasoning(model) {
  return /^(?:gpt-6\.2-(?:sol|astra)|gpt-6\.1(?:$|-)|gpt-5(?:\.\d+)?(?:$|-(?:pro|codex|high|medium|low|chat|thinking))|o[134](?:$|-(?!mini))|codex-mini)/i.test(
    model,
  );
}

function isOpenAILightReasoning(model) {
  return /^(?:gpt-6-luna|gpt-5-(?:mini|nano)|o[134]-mini)/i.test(model);
}

function baseProfile(config) {
  const model = String(config?.model ?? "").trim();
  const lower = model.toLowerCase();
  const isChatGPT = Boolean(config?.chatgptAccountId);
  const officialOpenAI = isChatGPT || isOfficialOpenAIEndpoint(config?.baseUrl);
  const officialDeepSeek = !isChatGPT && isOfficialDeepSeekEndpoint(config?.baseUrl);
  const protocol = isChatGPT
    ? "responses"
    : config?.protocol ??
      (config?.baseUrl && /\/anthropic(?:\/v1)?\/?$/i.test(config.baseUrl)
        ? "anthropic-messages"
        : "chat-completions");

  // 1. Official DeepSeek Provider Contract (Origin + Model ID verified)
  if (officialDeepSeek && OFFICIAL_DEEPSEEK_MODELS.has(model)) {
    return {
      family: "deepseek-official",
      dialect: protocol === "anthropic-messages" ? "anthropic-messages" : "deepseek-chat",
      supportedEfforts: Object.freeze(["none", "low", "high", "max"]),
      defaultEffort: "high",
      supportsDisableThinking: true,
      effortClampMap: Object.freeze({ minimal: "low", medium: "high", xhigh: "high", ultra: "max" }),
      supportsZstdRequest: false,
      supportsPromptCacheKey: false,
      supportsAnthropicCacheControl: protocol === "anthropic-messages",
      supportsStopSequences: true,
      preserveReasoningContentInToolLoop: true,
      forcedTemperature: null,
      maxOutputTokens: 32768,
      safeContextCeilingTokens: 1_048_576,
      safeAutoCompactRatio: 0.85,
      source: "provider_contract",
    };
  }

  // 2. OpenAI Mandatory Reasoning Family (gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-*, gpt-5*, o1/o3/o4)
  if (isOpenAIForceReasoning(lower)) {
    const isSol = /^gpt-6\.2-sol(?:$|[-_])/i.test(lower);
    return {
      family: isSol ? "openai-gpt-6.2-sol" : "openai-reasoning",
      dialect: protocol === "chat-completions" ? "openai-responses" : "openai-responses",
      supportedEfforts: Object.freeze(["low", "medium", "high", "xhigh"]),
      defaultEffort: "medium",
      supportsDisableThinking: false,
      effortClampMap: Object.freeze({ none: "low", minimal: "low", ultra: "xhigh", max: "xhigh" }),
      supportsZstdRequest: officialOpenAI,
      supportsPromptCacheKey: true,
      supportsAnthropicCacheControl: false,
      supportsStopSequences: false,
      preserveReasoningContentInToolLoop: false,
      forcedTemperature: null,
      maxOutputTokens: 32768,
      // ChatGPT direct gpt-6.2-sol safe ceiling avoids ~928k hard limit (ADR-005 §3.1.2)
      safeContextCeilingTokens: isSol && officialOpenAI ? 925_000 : null,
      safeAutoCompactRatio: 0.85,
      source: officialOpenAI ? "provider_contract" : "family_default",
    };
  }

  // 3. OpenAI Lightweight Reasoning Family (gpt-6-luna, gpt-5-mini/nano, o4-mini)
  if (isOpenAILightReasoning(lower)) {
    return {
      family: "openai-light-reasoning",
      dialect: "openai-responses",
      supportedEfforts: Object.freeze(["low", "medium", "high"]),
      defaultEffort: "medium",
      supportsDisableThinking: false,
      effortClampMap: Object.freeze({ none: "low", minimal: "low", xhigh: "high", max: "high", ultra: "high" }),
      supportsZstdRequest: officialOpenAI,
      supportsPromptCacheKey: true,
      supportsAnthropicCacheControl: false,
      supportsStopSequences: false,
      preserveReasoningContentInToolLoop: false,
      forcedTemperature: null,
      maxOutputTokens: 32768,
      safeContextCeilingTokens: null,
      safeAutoCompactRatio: 0.85,
      source: officialOpenAI ? "provider_contract" : "family_default",
    };
  }

  // 4. Anthropic Claude Family
  if (/^claude(?:[-_.]|$)/i.test(lower)) {
    return {
      family: "anthropic-claude",
      dialect: "anthropic-messages",
      supportedEfforts: Object.freeze(["none", "low", "medium", "high", "max"]),
      defaultEffort: "high",
      supportsDisableThinking: true,
      effortClampMap: Object.freeze({ minimal: "low", xhigh: "high", ultra: "max" }),
      supportsZstdRequest: false,
      supportsPromptCacheKey: false,
      supportsAnthropicCacheControl: true,
      supportsStopSequences: true,
      preserveReasoningContentInToolLoop: false,
      forcedTemperature: null,
      maxOutputTokens: 32768,
      safeContextCeilingTokens: null,
      safeAutoCompactRatio: 0.85,
      source: "family_default",
    };
  }

  // 5. Google Gemini Family
  if (/^gemini(?:[-_.]|$)/i.test(lower)) {
    return {
      family: "google-gemini",
      dialect: "gemini-thinking",
      supportedEfforts: Object.freeze(["none", "low", "medium", "high", "max"]),
      defaultEffort: "medium",
      supportsDisableThinking: true,
      effortClampMap: Object.freeze({ minimal: "low", xhigh: "high", ultra: "max" }),
      supportsZstdRequest: false,
      supportsPromptCacheKey: false,
      supportsAnthropicCacheControl: false,
      supportsStopSequences: true,
      preserveReasoningContentInToolLoop: false,
      forcedTemperature: null,
      maxOutputTokens: 65536,
      safeContextCeilingTokens: null,
      safeAutoCompactRatio: 0.85,
      source: "family_default",
    };
  }

  // 6. DeepSeek Generic Family (third-party / self-hosted / reasoner)
  if (/^deepseek(?:[-_.]|$)/i.test(lower)) {
    return {
      family: "deepseek",
      dialect: protocol === "anthropic-messages" ? "anthropic-messages" : "deepseek-chat",
      supportedEfforts: Object.freeze(["none", "low", "high", "max"]),
      defaultEffort: "high",
      supportsDisableThinking: true,
      effortClampMap: Object.freeze({ minimal: "low", medium: "high", xhigh: "high", ultra: "max" }),
      supportsZstdRequest: false,
      supportsPromptCacheKey: false,
      supportsAnthropicCacheControl: protocol === "anthropic-messages",
      supportsStopSequences: true,
      preserveReasoningContentInToolLoop: true,
      forcedTemperature: null,
      maxOutputTokens: 32768,
      safeContextCeilingTokens: null,
      safeAutoCompactRatio: 0.85,
      source: "family_default",
    };
  }

  // 7. Qwen Family (also honors legacy thinkingFormat: "qwen")
  if (/^(?:qwen3|qwen-plus|qwen-flash|qwen-coder|qwq|qwen[-_.]?\d)/i.test(lower) || config?.thinkingFormat === "qwen") {
    const legacyQwen2 = /^qwen[-_.]?2(?:\.|$|-)/i.test(lower);
    return {
      family: "qwen",
      dialect: legacyQwen2 ? "none" : "qwen-chat",
      supportedEfforts: legacyQwen2 ? Object.freeze([]) : Object.freeze(["none", "low", "medium", "high", "max"]),
      defaultEffort: legacyQwen2 ? null : "medium",
      supportsDisableThinking: true,
      effortClampMap: Object.freeze({ minimal: "low", xhigh: "high", ultra: "max" }),
      supportsZstdRequest: false,
      supportsPromptCacheKey: false,
      supportsAnthropicCacheControl: false,
      supportsStopSequences: true,
      preserveReasoningContentInToolLoop: !legacyQwen2,
      forcedTemperature: null,
      maxOutputTokens: legacyQwen2 ? 8192 : 32768,
      safeContextCeilingTokens: null,
      safeAutoCompactRatio: 0.85,
      source: "family_default",
    };
  }
  if (/^qwen-(?:max|turbo|long)(?:[-_.]|$)/i.test(lower)) {
    return {
      family: "qwen",
      dialect: "none",
      supportedEfforts: Object.freeze([]),
      defaultEffort: null,
      supportsDisableThinking: true,
      effortClampMap: Object.freeze({}),
      supportsZstdRequest: false,
      supportsPromptCacheKey: false,
      supportsAnthropicCacheControl: false,
      supportsStopSequences: true,
      preserveReasoningContentInToolLoop: false,
      forcedTemperature: null,
      maxOutputTokens: 8192,
      safeContextCeilingTokens: null,
      safeAutoCompactRatio: 0.85,
      source: "family_default",
    };
  }

  // 8. Kimi / Moonshot Family
  if (/^(?:kimi|moonshot)(?:[-_.]|$)/i.test(lower)) {
    const needsFixedTemp = /k2\.5|thinking/i.test(lower);
    return {
      family: "kimi",
      dialect: "kimi-chat",
      supportedEfforts: Object.freeze(["none", "low", "medium", "high"]),
      defaultEffort: "medium",
      supportsDisableThinking: true,
      effortClampMap: Object.freeze({ minimal: "low", xhigh: "high", max: "high", ultra: "high" }),
      supportsZstdRequest: false,
      supportsPromptCacheKey: false,
      supportsAnthropicCacheControl: false,
      supportsStopSequences: true,
      preserveReasoningContentInToolLoop: true,
      forcedTemperature: needsFixedTemp ? 1.0 : null,
      maxOutputTokens: 32768,
      safeContextCeilingTokens: null,
      safeAutoCompactRatio: 0.85,
      source: "family_default",
    };
  }

  // 9. Unknown third-party / custom endpoint (maximum standard compatibility)
  return {
    family: "generic",
    dialect:
      protocol === "responses"
        ? "openai-responses"
        : protocol === "anthropic-messages"
          ? "anthropic-messages"
          : "none",
    supportedEfforts:
      protocol === "responses" || protocol === "anthropic-messages"
        ? Object.freeze(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
        : Object.freeze([]),
    defaultEffort: null,
    supportsDisableThinking: true,
    effortClampMap: Object.freeze({}),
    supportsZstdRequest: officialOpenAI,
    supportsPromptCacheKey: protocol === "responses",
    supportsAnthropicCacheControl: protocol === "anthropic-messages",
    supportsStopSequences: protocol !== "responses",
    preserveReasoningContentInToolLoop: false,
    forcedTemperature: null,
    maxOutputTokens: null,
    safeContextCeilingTokens: null,
    safeAutoCompactRatio: 0.85,
    source: "family_default",
  };
}

export function resolveModelCapabilityProfile(config, overrides) {
  const base = baseProfile(config);
  if (!overrides) return Object.freeze(base);
  const ratio =
    typeof overrides.safeAutoCompactRatio === "number" &&
    overrides.safeAutoCompactRatio > 0.3 &&
    overrides.safeAutoCompactRatio <= 0.98
      ? overrides.safeAutoCompactRatio
      : base.safeAutoCompactRatio;
  return Object.freeze({
    ...base,
    ...(overrides.supportedEfforts ? { supportedEfforts: Object.freeze([...overrides.supportedEfforts]) } : {}),
    ...(overrides.defaultEffort !== undefined ? { defaultEffort: overrides.defaultEffort } : {}),
    ...(overrides.supportsDisableThinking !== undefined
      ? { supportsDisableThinking: overrides.supportsDisableThinking }
      : {}),
    ...(overrides.effortClampMap
      ? { effortClampMap: Object.freeze({ ...base.effortClampMap, ...overrides.effortClampMap }) }
      : {}),
    ...(overrides.supportsZstdRequest !== undefined
      ? { supportsZstdRequest: overrides.supportsZstdRequest }
      : {}),
    ...(overrides.safeContextCeilingTokens !== undefined
      ? { safeContextCeilingTokens: overrides.safeContextCeilingTokens }
      : {}),
    safeAutoCompactRatio: ratio,
    ...(overrides.maxOutputTokens !== undefined ? { maxOutputTokens: overrides.maxOutputTokens } : {}),
    ...(overrides.forcedTemperature !== undefined ? { forcedTemperature: overrides.forcedTemperature } : {}),
    source: overrides.source ?? "user_override",
  });
}

const EFFORT_RANK = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

export function clampModelEffort(profile, requestedEffort, opts) {
  if (!profile) return null;
  const supported = profile.supportedEfforts;
  const wantDisable = opts?.thinkingDisabled === true || requestedEffort === "none";

  if (wantDisable) {
    if (profile.supportsDisableThinking && (supported.includes("none") || supported.length === 0)) {
      return "none";
    }
    const clamped =
      profile.effortClampMap["none"] ??
      supported.find((e) => e !== "none") ??
      profile.defaultEffort ??
      "low";
    return clamped;
  }

  if (!requestedEffort) return null;
  const mapped = profile.effortClampMap[requestedEffort] ?? requestedEffort;
  if (supported.length === 0) return mapped;
  if (supported.includes(mapped)) return mapped;

  // Deterministic nearest-effort clamp within supportedEfforts
  const targetIdx = EFFORT_RANK.indexOf(mapped);
  if (targetIdx < 0) return profile.defaultEffort ?? supported[0] ?? null;
  let best = supported[0];
  let bestDist = Infinity;
  for (const candidate of supported) {
    const idx = EFFORT_RANK.indexOf(candidate);
    if (idx < 0) continue;
    const dist = Math.abs(idx - targetIdx);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best ?? profile.defaultEffort ?? null;
}

/**
 * Apply unified capability-profile controls to an outbound upstream payload.
 * Covers OpenAI Responses, Anthropic Messages, Gemini Thinking, DeepSeek, Qwen, and Kimi
 * without scattering model-specific if-chains across gateway/harness code (ADR-005 Redline #6).
 */
export function applyCapabilityProfilePayload(payload, profile, config, protocol, inboundBody) {
  const contractDefault = profile.family === "deepseek-official" && !config?.effort;
  const inboundThinkingDisabled =
    !contractDefault &&
    (inboundBody?.thinking?.type === "disabled" ||
      inboundBody?.enable_thinking === false ||
      inboundBody?._geminiThinkingConfig?.thinkingBudget === 0);
  const inboundEffort = !contractDefault
    ? (inboundBody?.output_config?.effort ??
      inboundBody?.reasoning?.effort ??
      inboundBody?.reasoning_effort ??
      inboundBody?._geminiThinkingConfig?.thinkingLevel ??
      null)
    : null;

  const requested = config?.effort ?? (typeof inboundEffort === "string" ? inboundEffort : null);
  const explicit = Boolean(config?.effort || inboundThinkingDisabled || inboundEffort);
  const clamped = clampModelEffort(profile, requested, {
    thinkingDisabled: !config?.effort && inboundThinkingDisabled,
  });

  // 1. Forced temperature clamping (e.g. Kimi K2.5 / thinking models)
  if (profile.forcedTemperature !== null && profile.forcedTemperature !== undefined) {
    const thinkingActive = clamped !== "none";
    if (thinkingActive) {
      payload.temperature = profile.forcedTemperature;
    }
  }

  // 2. Strip stop sequences if protocol/profile forbids them
  if (!profile.supportsStopSequences) {
    delete payload.stop;
    delete payload.stop_sequences;
  }

  // 2b. Clamp outbound max output tokens against the target model's capability ceiling
  // (prevents e.g. Gemini/Antigravity 65536 maxOutputTokens from triggering HTTP 400 on 32768/8192 targets).
  if (typeof profile.maxOutputTokens === "number" && profile.maxOutputTokens > 0) {
    const cap = profile.maxOutputTokens;
    if (typeof payload.max_tokens === "number" && payload.max_tokens > cap) {
      payload.max_tokens = cap;
    }
    if (typeof payload.max_completion_tokens === "number" && payload.max_completion_tokens > cap) {
      payload.max_completion_tokens = cap;
    }
    if (typeof payload.max_output_tokens === "number" && payload.max_output_tokens > cap) {
      payload.max_output_tokens = cap;
    }
  }

  // 3. Apply effort / thinking per target protocol & dialect
  if (protocol === "responses") {
    if (contractDefault) {
      if (payload.reasoning) {
        delete payload.reasoning.effort;
        if (!Object.keys(payload.reasoning).length) delete payload.reasoning;
      }
      return {
        effectiveEffort: profile.defaultEffort,
        effortParameter: null,
        effortParameterValue: null,
        effortSource: "provider_default",
      };
    }
    if (clamped && clamped !== "none") {
      payload.reasoning = { ...payload.reasoning, effort: clamped };
      return {
        effectiveEffort: clamped,
        effortParameter: "reasoning.effort",
        effortParameterValue: clamped,
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    if (clamped === "none" && profile.supportsDisableThinking) {
      payload.reasoning = { ...payload.reasoning, effort: "none" };
      return {
        effectiveEffort: "none",
        effortParameter: "reasoning.effort",
        effortParameterValue: "none",
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    if (!config?.effort && payload.reasoning?.effort && !profile.supportsDisableThinking) {
      const safe = clampModelEffort(profile, payload.reasoning.effort);
      if (safe) payload.reasoning = { ...payload.reasoning, effort: safe };
    }
    const existing = payload.reasoning?.effort ?? null;
    return {
      effectiveEffort: existing ?? profile.defaultEffort,
      effortParameter: existing ? "reasoning.effort" : null,
      effortParameterValue: existing,
      effortSource: existing ? "explicit" : "provider_default",
    };
  }

  if (protocol === "anthropic-messages") {
    if (clamped === "none") {
      payload.thinking = { type: "disabled" };
      if (payload.output_config) {
        delete payload.output_config.effort;
        if (!Object.keys(payload.output_config).length) delete payload.output_config;
      }
      return {
        effectiveEffort: "none",
        effortParameter: "thinking.type",
        effortParameterValue: "disabled",
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    if (clamped) {
      if (profile.source === "provider_contract" || profile.dialect === "anthropic-messages") {
        payload.thinking = payload.thinking?.type === "enabled" ? payload.thinking : { type: "enabled" };
        payload.output_config = { ...payload.output_config, effort: clamped };
      }
      return {
        effectiveEffort: clamped,
        effortParameter: "output_config.effort",
        effortParameterValue: clamped,
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    if (profile.source === "provider_contract") {
      delete payload.thinking;
      if (payload.output_config) {
        delete payload.output_config.effort;
        if (!Object.keys(payload.output_config).length) delete payload.output_config;
      }
    }
    return {
      effectiveEffort: profile.defaultEffort,
      effortParameter: null,
      effortParameterValue: null,
      effortSource: "provider_default",
    };
  }

  // protocol === "chat-completions"
  if (profile.dialect === "qwen-chat") {
    delete payload.reasoning_effort;
    if (clamped === "none") {
      payload.enable_thinking = false;
      delete payload.thinking_budget;
      return {
        effectiveEffort: "none",
        effortParameter: "enable_thinking",
        effortParameterValue: "false",
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    if (clamped) {
      const budget = QWEN_THINKING_BUDGETS[clamped] ?? QWEN_THINKING_BUDGETS.medium;
      payload.enable_thinking = true;
      payload.thinking_budget = budget;
      return {
        effectiveEffort: clamped,
        effortParameter: "thinking_budget",
        effortParameterValue: String(budget),
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    return {
      effectiveEffort: profile.defaultEffort,
      effortParameter: null,
      effortParameterValue: null,
      effortSource: "provider_default",
    };
  }

  if (profile.dialect === "deepseek-chat") {
    // DeepSeek: inherited `thinking` object overrides `reasoning_effort` — always delete it!
    delete payload.thinking;
    if (clamped) {
      payload.reasoning_effort = clamped;
      return {
        effectiveEffort: clamped,
        effortParameter: "reasoning_effort",
        effortParameterValue: clamped,
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    delete payload.reasoning_effort;
    return {
      effectiveEffort: profile.defaultEffort,
      effortParameter: null,
      effortParameterValue: null,
      effortSource: "provider_default",
    };
  }

  if (profile.dialect === "kimi-chat") {
    if (clamped === "none") {
      payload.thinking = { type: "disabled" };
      delete payload.reasoning_effort;
      return {
        effectiveEffort: "none",
        effortParameter: "thinking.type",
        effortParameterValue: "disabled",
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    if (clamped) {
      payload.reasoning_effort = clamped;
      return {
        effectiveEffort: clamped,
        effortParameter: "reasoning_effort",
        effortParameterValue: clamped,
        effortSource: explicit ? "explicit" : "provider_default",
      };
    }
    return {
      effectiveEffort: profile.defaultEffort,
      effortParameter: null,
      effortParameterValue: null,
      effortSource: "provider_default",
    };
  }

  // Generic / OpenAI-compatible chat-completions
  if (clamped && clamped !== "none") {
    payload.reasoning_effort = clamped;
    return {
      effectiveEffort: clamped,
      effortParameter: "reasoning_effort",
      effortParameterValue: clamped,
      effortSource: explicit ? "explicit" : "provider_default",
    };
  }
  if (clamped === "none" && profile.supportsDisableThinking) {
    payload.reasoning_effort = "none";
    return {
      effectiveEffort: "none",
      effortParameter: "reasoning_effort",
      effortParameterValue: "none",
      effortSource: explicit ? "explicit" : "provider_default",
    };
  }
  return {
    effectiveEffort: profile.defaultEffort,
    effortParameter: null,
    effortParameterValue: null,
    effortSource: "provider_default",
  };
}
