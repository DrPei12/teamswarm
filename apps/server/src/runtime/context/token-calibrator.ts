import type { ConnectionProtocol } from "@team/contracts/allocation";

const ALPHA = 0.3;
const MIN_RATIO = 0.45;
const MAX_RATIO = 2.5;
const MAX_RATIO_ENTRIES = 256;
const MAX_CACHE_KEY_ENTRIES = 256;
const IMAGE_FALLBACK_TOKENS = 1200;

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

export interface TokenEstimate {
  /** Non-cached input tokens (always >= 1 when payload is non-empty). */
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  totalInputTokens: number;
  /** Visible text characters counted (excluding opaque signatures / base64 images). */
  rawChars: number;
  /** Unscaled baseline token estimate before EMA ratio adjustment. */
  baselineTokens: number;
}

interface CacheHistory {
  rawChars: number;
  totalInput: number;
  cacheRead: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

interface CountAccumulator {
  rawChars: number;
  cjkChars: number;
  extraTokens: number;
}

function countString(str: string, acc: CountAccumulator) {
  if (!str) return;
  acc.rawChars += str.length;
  const matches = str.match(CJK_RE);
  if (matches) acc.cjkChars += matches.length;
}

function countJsonValue(value: unknown, acc: CountAccumulator) {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    countString(value, acc);
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    acc.rawChars += String(value).length;
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) countJsonValue(item, acc);
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      countString(k, acc);
      countJsonValue(v, acc);
    }
  }
}

function countContentPart(part: any, acc: CountAccumulator) {
  if (!part || typeof part !== "object") {
    if (typeof part === "string") countString(part, acc);
    return;
  }
  const type = part.type;
  // Explicitly skip opaque / encrypted signature blobs (ADR-005 Redline #2).
  if (type === "redacted_thinking") return;
  if (type === "thinking") {
    if (typeof part.thinking === "string") countString(part.thinking, acc);
    // Deliberately ignore part.signature & part.thoughtSignature!
    return;
  }
  if (type === "reasoning") {
    // OpenAI Responses reasoning item: count only visible summary text, never encrypted_content.
    if (Array.isArray(part.summary)) {
      for (const s of part.summary) {
        if (typeof s?.text === "string") countString(s.text, acc);
      }
    }
    return;
  }
  if (type === "image" || type === "image_url" || type === "input_image" || part.inlineData) {
    acc.extraTokens += IMAGE_FALLBACK_TOKENS;
    return;
  }
  if (type === "text" || type === "input_text" || type === "output_text") {
    if (typeof part.text === "string") countString(part.text, acc);
    return;
  }
  if (type === "tool_use") {
    acc.extraTokens += 10;
    if (typeof part.name === "string") countString(part.name, acc);
    countJsonValue(part.input, acc);
    return;
  }
  if (type === "tool_result") {
    acc.extraTokens += 8;
    if (typeof part.content === "string") countString(part.content, acc);
    else if (Array.isArray(part.content)) {
      for (const nested of part.content) countContentPart(nested, acc);
    }
    return;
  }
  if (part.functionCall) {
    acc.extraTokens += 10;
    if (typeof part.functionCall.name === "string") countString(part.functionCall.name, acc);
    countJsonValue(part.functionCall.args, acc);
    return;
  }
  if (part.functionResponse) {
    acc.extraTokens += 8;
    if (typeof part.functionResponse.name === "string") countString(part.functionResponse.name, acc);
    countJsonValue(part.functionResponse.response, acc);
    return;
  }
  if (typeof part.text === "string") {
    // Gemini thought or regular text part; ignore part.thoughtSignature!
    countString(part.text, acc);
    return;
  }
}

function measureVisiblePayload(body: any, protocol: ConnectionProtocol | "gemini-generate-content"): CountAccumulator {
  const acc: CountAccumulator = { rawChars: 0, cjkChars: 0, extraTokens: 0 };
  if (!body || typeof body !== "object") return acc;

  // System / instructions
  if (typeof body.system === "string") {
    countString(body.system, acc);
    acc.extraTokens += 8;
  } else if (Array.isArray(body.system)) {
    for (const s of body.system) countContentPart(s, acc);
    acc.extraTokens += 8;
  }
  if (typeof body.instructions === "string") {
    countString(body.instructions, acc);
    acc.extraTokens += 8;
  }
  if (body.systemInstruction?.parts && Array.isArray(body.systemInstruction.parts)) {
    for (const p of body.systemInstruction.parts) countContentPart(p, acc);
    acc.extraTokens += 8;
  }

  // Tools
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      acc.extraTokens += 14;
      countJsonValue(tool, acc);
    }
  }

  // Messages / input / contents
  if (protocol === "responses" && Array.isArray(body.input)) {
    for (const item of body.input) {
      acc.extraTokens += 8;
      if (!item || typeof item !== "object") continue;
      if (item.type === "reasoning") {
        countContentPart(item, acc);
        continue;
      }
      if (item.type === "function_call") {
        if (typeof item.name === "string") countString(item.name, acc);
        if (typeof item.arguments === "string") countString(item.arguments, acc);
        continue;
      }
      if (item.type === "custom_tool_call") {
        if (typeof item.name === "string") countString(item.name, acc);
        if (typeof item.input === "string") countString(item.input, acc);
        continue;
      }
      if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
        if (typeof item.output === "string") countString(item.output, acc);
        else countJsonValue(item.output, acc);
        continue;
      }
      if (typeof item.content === "string") countString(item.content, acc);
      else if (Array.isArray(item.content)) {
        for (const p of item.content) countContentPart(p, acc);
      }
    }
  } else if (protocol === "responses" && typeof body.input === "string") {
    acc.extraTokens += 8;
    countString(body.input, acc);
  } else if (protocol === "gemini-generate-content" && Array.isArray(body.contents)) {
    for (const turn of body.contents) {
      acc.extraTokens += 8;
      if (Array.isArray(turn?.parts)) {
        for (const p of turn.parts) countContentPart(p, acc);
      }
    }
  } else if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      acc.extraTokens += 8;
      if (!m || typeof m !== "object") continue;
      if (typeof m.content === "string") countString(m.content, acc);
      else if (Array.isArray(m.content)) {
        for (const p of m.content) countContentPart(p, acc);
      }
      if (typeof m.reasoning_content === "string") {
        countString(m.reasoning_content, acc);
      }
      // Deliberately ignore m.reasoning_signature!
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          acc.extraTokens += 10;
          if (typeof tc?.function?.name === "string") countString(tc.function.name, acc);
          if (typeof tc?.function?.arguments === "string") countString(tc.function.arguments, acc);
        }
      }
    }
  }

  return acc;
}

function baselineTokensFor(acc: CountAccumulator): number {
  const nonCjk = Math.max(0, acc.rawChars - acc.cjkChars);
  // Rough tokenizer baseline: ~4 ASCII chars/token, ~1.3 tokens per CJK char + structural overhead.
  const textTokens = nonCjk / 4 + acc.cjkChars * 1.3;
  return Math.max(1, Math.round(textTokens + acc.extraTokens));
}

/**
 * Online EMA token calibrator per (origin, model) and per cacheKey.
 * Deliberately excludes opaque thinking signatures and redacted_thinking payloads
 * so large encrypted reasoning blocks never inflate estimated input tokens.
 */
export class TokenCalibrator {
  private ratios = new Map<string, number>();
  private cacheHistory = new Map<string, CacheHistory>();

  private ratioKey(origin: string, model: string): string {
    return `${origin}\0${model}`;
  }

  getRatio(origin: string, model: string): number {
    return this.ratios.get(this.ratioKey(origin, model)) ?? 1.0;
  }

  estimatePayload(
    body: any,
    protocol: ConnectionProtocol | "gemini-generate-content",
    opts: { origin?: string; model?: string; cacheKey?: string } = {},
  ): TokenEstimate {
    const acc = measureVisiblePayload(body, protocol);
    const baseline = baselineTokensFor(acc);
    const ratio = opts.origin && opts.model ? this.getRatio(opts.origin, opts.model) : 1.0;
    const totalInputTokens = Math.max(1, Math.round(baseline * ratio));

    let cacheReadTokens = 0;
    if (opts.cacheKey) {
      const prev = this.cacheHistory.get(opts.cacheKey);
      if (prev && prev.totalInput > 0 && acc.rawChars >= prev.rawChars * 0.8) {
        // Estimate cached prefix from previous observed input on this session/cacheKey.
        const maxCacheable = Math.max(0, totalInputTokens - 1);
        const projected = Math.min(prev.totalInput, Math.round(totalInputTokens * 0.85));
        cacheReadTokens = Math.max(0, Math.min(maxCacheable, projected));
      }
    }
    const inputTokens = Math.max(1, totalInputTokens - cacheReadTokens);

    return {
      inputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens,
      totalInputTokens,
      rawChars: acc.rawChars,
      baselineTokens: baseline,
    };
  }

  observe(opts: {
    origin: string;
    model: string;
    cacheKey?: string;
    baselineTokens: number;
    rawChars: number;
    actualTotalInputTokens: number;
    actualCacheReadTokens?: number;
  }): number {
    const { origin, model, cacheKey, baselineTokens, rawChars, actualTotalInputTokens, actualCacheReadTokens } = opts;
    if (cacheKey && Number.isFinite(actualTotalInputTokens) && actualTotalInputTokens > 0) {
      setBounded(
        this.cacheHistory,
        cacheKey,
        {
          rawChars,
          totalInput: actualTotalInputTokens,
          cacheRead: Math.max(0, actualCacheReadTokens ?? 0),
        },
        MAX_CACHE_KEY_ENTRIES,
      );
    }
    const key = this.ratioKey(origin, model);
    if (rawChars < 200 || baselineTokens <= 0 || !Number.isFinite(actualTotalInputTokens) || actualTotalInputTokens <= 0) {
      return this.ratios.get(key) ?? 1.0;
    }
    const sample = clamp(actualTotalInputTokens / baselineTokens, MIN_RATIO, MAX_RATIO);
    const previous = this.ratios.get(key);
    const next = previous === undefined ? sample : clamp(ALPHA * sample + (1 - ALPHA) * previous, MIN_RATIO, MAX_RATIO);
    setBounded(this.ratios, key, next, MAX_RATIO_ENTRIES);
    return next;
  }
}
