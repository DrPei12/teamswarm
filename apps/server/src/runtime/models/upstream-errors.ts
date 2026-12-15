import type { ConnectionProtocol } from "@team/contracts/allocation";
import type { ModelRequestReceipt } from "../core/types.js";

export type TargetWire = ConnectionProtocol | "gemini-generate-content";

export type UpstreamFaultKind =
  | "context_overflow"
  | "auth"
  | "quota"
  | "rate_limit"
  | "overloaded"
  | "network"
  | "upstream_server"
  | "bad_request";

export interface ClassifiedUpstreamFault {
  kind: UpstreamFaultKind;
  httpStatus: number;
  message: string;
  code: string;
  /** Undefined for normal lifecycle triggers like context_overflow so SessionVitality is never polluted. */
  receiptFault: ModelRequestReceipt["fault"];
  retryable: boolean;
  retryAfterSeconds?: number;
  overflow?: { reported: number; limit: number };
}

const CONTEXT_OVERFLOW_CODE_RE =
  /\b(context_length_exceeded|max_tokens_exceeded|prompt_too_long|context_window_exceeded|request_too_large)\b/i;

const CONTEXT_OVERFLOW_MSG_RE =
  /(?:context_length_exceeded|prompt is too long|maximum context length|exceeds the context window|exceeds?\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?(?:context|token|input)\s*(?:length|limit|window|number of tokens)|input(?:\s+token\s+count|\s+tokens?|\s+length)?\s*(?:\(\s*[\d,]+\s*\)\s*)?(?:exceed|too long)|range of input length should be\s*\[\s*\d+\s*,\s*[\d,]+\s*\]|too many (?:input )?tokens|reduce the length of the messages|context window of \d+)/i;

const QUOTA_RE =
  /(?:insufficient_quota|usage_limit_reached|billing_hard_limit_reached|credit balance is too low|exceeded your current quota|quota exceeded|payment required)/i;

const RATE_LIMIT_RE =
  /(?:rate_limit_exceeded|rate_limit_error|too many requests|requests per min|tokens per min|rate limit)/i;

const OVERLOADED_RE =
  /(?:overloaded_error|service_unavailable|server_overloaded|temporarily overloaded|high demand|capacity)/i;

const NETWORK_CODE_RE =
  /^(EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|ENOTFOUND|EPIPE|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_CLOSED)$/;

export function isTransientNetworkCode(code: string): boolean {
  return NETWORK_CODE_RE.test(code);
}

export function extractNetworkCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const err = error as any;
  if (typeof err.code === "string" && NETWORK_CODE_RE.test(err.code)) return err.code;
  if (err.cause && typeof err.cause === "object") {
    if (typeof err.cause.code === "string") return String(err.cause.code);
    if (err.cause.cause && typeof err.cause.cause === "object" && typeof err.cause.cause.code === "string") {
      return String(err.cause.cause.code);
    }
  }
  return "";
}

function extractErrorText(body: unknown): { code: string; type: string; message: string } {
  if (typeof body === "string") {
    return { code: "", type: "", message: body };
  }
  if (!body || typeof body !== "object") {
    return { code: "", type: "", message: "" };
  }
  const obj = body as any;
  const nested = obj.error && typeof obj.error === "object" ? obj.error : obj;
  const code = String(nested.code ?? obj.code ?? "");
  const type = String(nested.type ?? nested.status ?? obj.type ?? "");
  const message = String(
    nested.message ??
      obj.message ??
      obj.detail ??
      (typeof obj.error === "string" ? obj.error : "") ??
      "",
  );
  return { code, type, message };
}

function parseOverflowNumbers(
  message: string,
  contextWindowTokens?: number | null,
  estimatedInputTokens?: number | null,
): { reported: number; limit: number } {
  // Anthropic pattern: "prompt is too long: 215000 tokens > 200000 maximum"
  let m = /(\d[\d,]*)\s*tokens?\s*>\s*(\d[\d,]*)/i.exec(message);
  if (m) {
    const reported = Number(m[1].replaceAll(",", ""));
    const limit = Number(m[2].replaceAll(",", ""));
    if (Number.isSafeInteger(reported) && Number.isSafeInteger(limit) && limit > 0) {
      return { reported: Math.max(reported, limit + 1), limit };
    }
  }
  // OpenAI pattern: "maximum context length is 128000 tokens. However, your messages resulted in 135000 tokens"
  m = /maximum context length(?:\s+is)?\s+(\d[\d,]*)\s*tokens?.*?(\d[\d,]*)\s*tokens?/i.exec(message);
  if (m) {
    const limit = Number(m[1].replaceAll(",", ""));
    const reported = Number(m[2].replaceAll(",", ""));
    if (Number.isSafeInteger(reported) && Number.isSafeInteger(limit) && limit > 0) {
      return { reported: Math.max(reported, limit + 1), limit };
    }
  }
  // Gemini pattern: "input token count (1200000) exceeds the maximum number of tokens allowed (1048576)"
  m = /input token count\s*\(\s*(\d[\d,]*)\s*\).*?\(\s*(\d[\d,]*)\s*\)/i.exec(message);
  if (m) {
    const reported = Number(m[1].replaceAll(",", ""));
    const limit = Number(m[2].replaceAll(",", ""));
    if (Number.isSafeInteger(reported) && Number.isSafeInteger(limit) && limit > 0) {
      return { reported: Math.max(reported, limit + 1), limit };
    }
  }
  // DashScope / Qwen pattern: "Range of input length should be [1, 30720]"
  m = /range of input length should be\s*\[\s*\d+\s*,\s*(\d[\d,]*)\s*\]/i.exec(message);
  if (m) {
    const limit = Number(m[1].replaceAll(",", ""));
    if (Number.isSafeInteger(limit) && limit >= 1024) {
      const est =
        typeof estimatedInputTokens === "number" && Number.isSafeInteger(estimatedInputTokens) && estimatedInputTokens > 0
          ? estimatedInputTokens
          : 0;
      const reported = Math.max(est, limit + Math.max(1024, Math.floor(limit * 0.05)));
      return { reported, limit };
    }
  }
  // Generic "(reported) ... limit (limit)" or "exceeds the context window (limit)"
  m = /context window(?:\s+of)?\s+(\d[\d,]*)/i.exec(message);
  const parsedLimit = m ? Number(m[1].replaceAll(",", "")) : 0;
  const limit =
    (Number.isSafeInteger(parsedLimit) && parsedLimit >= 1024 ? parsedLimit : null) ??
    (typeof contextWindowTokens === "number" && Number.isSafeInteger(contextWindowTokens) && contextWindowTokens >= 1024
      ? contextWindowTokens
      : 200_000);
  const est =
    typeof estimatedInputTokens === "number" && Number.isSafeInteger(estimatedInputTokens) && estimatedInputTokens > 0
      ? estimatedInputTokens
      : 0;
  const reported = Math.max(est, limit + Math.max(1024, Math.floor(limit * 0.05)));
  return { reported, limit };
}

export function classifyUpstreamFault(input: {
  httpStatus?: number;
  body?: unknown;
  error?: unknown;
  message?: string;
  code?: string;
  retryAfterHeader?: string | null;
  contextWindowTokens?: number | null;
  estimatedInputTokens?: number | null;
}): ClassifiedUpstreamFault {
  const status = input.httpStatus ?? 0;
  const extracted = extractErrorText(input.body);
  const code = input.code || extracted.code || extractNetworkCode(input.error);
  const type = extracted.type;
  const message =
    input.message ||
    extracted.message ||
    (input.error instanceof Error ? input.error.message : "") ||
    (status >= 400 ? `Model request failed (${status}).` : "Model connection failed.");

  const combined = `${code} ${type} ${message}`;
  const retryAfter = input.retryAfterHeader ? Number(input.retryAfterHeader) : undefined;
  const retryAfterSeconds =
    typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter >= 0
      ? Math.ceil(retryAfter)
      : undefined;

  // 1. Context overflow (can arrive as HTTP 400, 413, or inside HTTP 200 SSE response.failed)
  if (CONTEXT_OVERFLOW_CODE_RE.test(code) || CONTEXT_OVERFLOW_MSG_RE.test(combined)) {
    const overflow = parseOverflowNumbers(message, input.contextWindowTokens, input.estimatedInputTokens);
    return {
      kind: "context_overflow",
      httpStatus: 400,
      message,
      code: "context_length_exceeded",
      receiptFault: undefined,
      retryable: false,
      overflow,
    };
  }

  // 2. Network / socket failure
  const netCode = extractNetworkCode(input.error) || (isTransientNetworkCode(code) ? code : "");
  if (netCode) {
    return {
      kind: "network",
      httpStatus: 502,
      message: message || `Upstream connection failed (${netCode}).`,
      code: netCode,
      receiptFault: "provider_network",
      retryable: true,
    };
  }

  // 3. Quota / billing exhaustion (NEVER retry)
  if (status === 402 || QUOTA_RE.test(combined) || [code, type].some(v => /^Arrearage$/i.test(v))) {
    return {
      kind: "quota",
      httpStatus: status === 402 ? 402 : 429,
      message,
      code: code || "insufficient_quota",
      receiptFault: "provider_quota",
      retryable: false,
    };
  }

  // 4. Auth / permission errors
  if (status === 401 || status === 403 || /\b(?:invalid_grant|ChatGPT authorization expired)\b/i.test(combined)) {
    return {
      kind: "auth",
      httpStatus: status,
      message,
      code: code || (status === 401 ? "authentication_error" : "permission_error"),
      receiptFault: "provider_access",
      retryable: false,
    };
  }

  // 5. Rate limit
  if (status === 429 || RATE_LIMIT_RE.test(combined)) {
    return {
      kind: "rate_limit",
      httpStatus: 429,
      message,
      code: code || "rate_limit_error",
      receiptFault: "provider_rate_limit",
      retryable: false,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }

  // 6. Overloaded / 529 / 503
  if (status === 529 || status === 503 || OVERLOADED_RE.test(combined)) {
    return {
      kind: "overloaded",
      httpStatus: status === 529 ? 529 : 503,
      message,
      code: code || "overloaded_error",
      receiptFault: "provider_unavailable",
      retryable: false,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }

  // 7. Other 5xx or 408
  if (status === 408 || status >= 500 || status === 0) {
    return {
      kind: "upstream_server",
      httpStatus: status >= 500 ? status : status === 408 ? 504 : 502,
      message,
      code: code || "upstream_error",
      receiptFault: "provider_unavailable",
      retryable: false,
    };
  }

  // 8. Other 4xx client errors
  return {
    kind: "bad_request",
    httpStatus: status,
    message,
    code: code || "invalid_request_error",
    receiptFault: undefined,
    retryable: false,
  };
}

export function formatProtocolError(
  wire: TargetWire,
  classified: ClassifiedUpstreamFault,
  upstream?: { status: number; body: unknown; requestId: string | null },
): { status: number; body: Record<string, unknown>; headers?: Record<string, string> } {
  const headers: Record<string, string> = {};
  if (classified.retryAfterSeconds !== undefined) {
    headers["retry-after"] = String(classified.retryAfterSeconds);
  }
  if (upstream?.requestId) {
    headers["x-request-id"] = upstream.requestId;
  }

  if (wire === "gemini-generate-content") {
    const statusMap: Record<UpstreamFaultKind, { http: number; grpc: string }> = {
      context_overflow: { http: 400, grpc: "INVALID_ARGUMENT" },
      auth: { http: classified.httpStatus, grpc: classified.httpStatus === 401 ? "UNAUTHENTICATED" : "PERMISSION_DENIED" },
      quota: { http: 429, grpc: "RESOURCE_EXHAUSTED" },
      rate_limit: { http: 429, grpc: "RESOURCE_EXHAUSTED" },
      overloaded: { http: 503, grpc: "UNAVAILABLE" },
      network: { http: 502, grpc: "UNAVAILABLE" },
      upstream_server: { http: classified.httpStatus, grpc: "INTERNAL" },
      bad_request: { http: classified.httpStatus, grpc: "INVALID_ARGUMENT" },
    };
    const mapped = statusMap[classified.kind];
    const message =
      classified.kind === "context_overflow" && classified.overflow
        ? `Input token count (${classified.overflow.reported}) exceeds the maximum number of tokens allowed (${classified.overflow.limit}).`
        : classified.message;
    return {
      status: mapped.http,
      headers,
      body: {
        error: {
          code: mapped.http,
          message,
          status: mapped.grpc,
        },
        ...(upstream ? { upstream } : {}),
      },
    };
  }

  if (wire === "anthropic-messages") {
    if (classified.kind === "context_overflow") {
      const { reported, limit } = classified.overflow ?? { reported: 201024, limit: 200000 };
      return {
        status: 400,
        headers,
        body: {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: `prompt is too long: ${reported} tokens > ${limit} maximum`,
          },
        },
      };
    }
    const anthropicType =
      classified.kind === "rate_limit"
        ? "rate_limit_error"
        : classified.kind === "overloaded"
          ? "overloaded_error"
          : classified.kind === "auth"
            ? classified.httpStatus === 401
              ? "authentication_error"
              : "permission_error"
            : classified.kind === "quota"
              ? classified.httpStatus === 402
                ? "billing_error"
                : "rate_limit_error"
              : classified.kind === "network" || classified.kind === "upstream_server"
                ? "api_error"
                : "invalid_request_error";
    const status = classified.kind === "overloaded" ? 529 : classified.httpStatus;
    return {
      status,
      headers,
      body: {
        type: "error",
        error: {
          type: anthropicType,
          code: classified.code,
          message: classified.message,
        },
        ...(upstream ? { upstream } : {}),
      },
    };
  }

  // OpenAI Responses & Chat Completions
  if (classified.kind === "context_overflow") {
    const { reported, limit } = classified.overflow ?? { reported: 201024, limit: 200000 };
    return {
      status: 400,
      headers,
      body: {
        type: "error",
        error: {
          type: "invalid_request_error",
          code: "context_length_exceeded",
          param: wire === "responses" ? "input" : "messages",
          message: `This model's maximum context length is ${limit} tokens. However, your messages resulted in ${reported} tokens.`,
        },
      },
    };
  }

  const openaiType =
    classified.kind === "rate_limit"
      ? "rate_limit_error"
      : classified.kind === "quota"
        ? "insufficient_quota"
        : classified.kind === "auth"
          ? "authentication_error"
          : classified.kind === "overloaded" || classified.kind === "upstream_server" || classified.kind === "network"
            ? "server_error"
            : "invalid_request_error";
  const status = classified.kind === "overloaded" ? 503 : classified.httpStatus;
  return {
    status,
    headers,
    body: {
      type: "error",
      error: {
        type: openaiType,
        code: classified.code,
        message: classified.message,
      },
      ...(upstream ? { upstream } : {}),
    },
  };
}
