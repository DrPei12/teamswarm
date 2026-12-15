import { randomUUID, createHash } from "node:crypto";
import type {
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Message,
  Model,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { ConnectionProtocol } from "@team/contracts/allocation";

type Obj = Record<string, any>;
export type ToolNamespaces = Map<string, { name: string; namespace: string }>;

/** Preserve Responses namespace identity through protocols with one flat tool-name field. */
export function flattenToolNamespaces(body: Obj): {
  body: Obj;
  namespaces: ToolNamespaces;
} {
  const namespaces: ToolNamespaces = new Map();
  const bareNames = new Set<string>();
  const alias = (namespace: unknown, name: unknown) => {
    if (typeof name !== "string" || !name)
      throw new Error("A tool name is required.");
    if (namespace == null) {
      bareNames.add(name);
      return name;
    }
    if (typeof namespace !== "string" || !namespace)
      throw new Error("A tool namespace is required.");
    const readable = `${namespace.slice(0, 12)}_${name.slice(0, 26)}`.replace(
      /[^a-zA-Z0-9_-]/g,
      "_",
    );
    const id = `tsn_${readable}_${createHash("sha256")
      .update(JSON.stringify([namespace, name]))
      .digest("hex")
      .slice(0, 16)}`;
    const previous = namespaces.get(id);
    if (
      previous &&
      (previous.namespace !== namespace || previous.name !== name)
    )
      throw new Error("Ambiguous tool namespace.");
    namespaces.set(id, { namespace, name });
    return id;
  };
  const flatten = (tools: Obj[]) =>
    tools.flatMap((tool) => {
      if (tool.type !== "namespace") {
        const definition = tool.function ?? tool;
        if (definition.name) bareNames.add(definition.name);
        return [tool];
      }
      if (!Array.isArray(tool.tools) || !tool.tools.length)
        throw new Error("A namespace must contain tools.");
      return tool.tools.map((nested: Obj) => {
        if (!["function", "custom"].includes(nested.type))
          throw new Error("A namespace supports function and custom tools.");
        return {
          ...nested,
          name: alias(tool.name, nested.name),
          description: [
            `${tool.name}.${nested.name}`,
            tool.description,
            nested.description,
          ]
            .filter(Boolean)
            .join("\n"),
        };
      });
    });
  const tools = flatten(body.tools ?? []);
  const input = Array.isArray(body.input)
    ? body.input.flatMap((item: Obj) => {
        if (item.type === "additional_tools") {
          tools.push(...flatten(item.tools ?? []));
          return [];
        }
        if (
          ["function_call", "custom_tool_call"].includes(item.type) &&
          item.namespace
        )
          return [
            {
              ...item,
              name: alias(item.namespace, item.name),
              namespace: undefined,
            },
          ];
        return [item];
      })
    : body.input;
  let choice = body.tool_choice;
  if (choice && typeof choice === "object" && choice.namespace)
    choice = {
      ...choice,
      name: alias(choice.namespace, choice.name),
      namespace: undefined,
    };
  for (const name of namespaces.keys())
    if (bareNames.has(name))
      throw new Error("A tool name conflicts with a namespace alias.");
  return {
    body: { ...body, tools, input, ...(choice ? { tool_choice: choice } : {}) },
    namespaces,
  };
}
/** The public ChatGPT plan route accepts stateless streaming Responses requests. */
export function chatGPTPayload(payload: Obj): Obj {
  payload.store = false;
  payload.stream = true;
  for (const field of [
    "previous_response_id",
    "background",
    "conversation",
    "max_output_tokens",
    "max_tool_calls",
    "metadata",
    "moderation",
    "multi_agent",
    "prompt",
    "prompt_cache_retention",
    "prompt_cache_options",
    "safety_identifier",
    "temperature",
    "top_logprobs",
    "top_p",
    "truncation",
    "user",
  ])
    delete payload[field];
  payload.input =
    typeof payload.input === "string"
      ? [{ role: "user", content: payload.input }]
      : (payload.input ?? []).map((item: Obj) =>
          item.role === "system" ? { ...item, role: "developer" } : item,
        );
  payload.include = [
    ...new Set([...(payload.include ?? []), "reasoning.encrypted_content"]),
  ];
  // Responses may infer strict mode when this field is absent. Native Harness
  // schemas use omitted properties for optional arguments, not required nulls.
  const tools = (payload.tools ?? [])
    .filter((tool: Obj) => ["function", "custom"].includes(tool.type))
    .map((tool: Obj) =>
      tool.type === "function"
        ? { ...tool, strict: tool.strict ?? false }
        : tool,
    );
  if (tools.length) {
    payload.input.unshift({
      type: "additional_tools",
      role: "developer",
      tools,
    });
    payload.tools = payload.tools.filter(
      (tool: Obj) => !["function", "custom"].includes(tool.type),
    );
    if (!payload.tools.length) delete payload.tools;
  }
  return payload;
}

/** Map request-level controls alongside the shared message/tool representation. */
export function requestOptions(
  source: ConnectionProtocol,
  body: Obj,
  payload: Obj,
) {
  if (source === "responses" && body.tools) {
    const declarations = new Map(
      body.tools.map((tool: Obj) => {
        const definition = tool.function ?? tool;
        return [definition.name, definition];
      }),
    );
    for (const tool of payload.tools ?? []) {
      const definition = declarations.get(tool.name) as Obj | undefined;
      if (tool.type === "function" && definition)
        tool.strict = definition.strict ?? false;
    }
  }
  const format =
    body.text?.format ?? body.output_config?.format ?? body.response_format;
  if (format && format.type !== "text") {
    const schema = format.json_schema ?? format;
    if (format.type === "json_object") {
      if (source === "anthropic-messages")
        throw new Error(
          "This model protocol does not support JSON object mode. Use a JSON schema.",
        );
      if (source === "responses")
        payload.text = { ...payload.text, format: { type: "json_object" } };
      else payload.response_format = { type: "json_object" };
    } else if (format.type === "json_schema") {
      const value = {
        type: "json_schema",
        name: schema.name ?? "response",
        schema: schema.schema,
        strict: schema.strict ?? true,
      };
      if (source === "responses")
        payload.text = { ...payload.text, format: value };
      else if (source === "anthropic-messages")
        payload.output_config = {
          ...payload.output_config,
          format: { type: "json_schema", schema: value.schema },
        };
      else
        payload.response_format = {
          type: "json_schema",
          json_schema: {
            name: value.name,
            schema: value.schema,
            strict: value.strict,
          },
        };
    } else throw new Error(`Unsupported response format: ${format.type}.`);
  }
  const stop = body.stop_sequences ?? body.stop;
  if (stop && (!Array.isArray(stop) || stop.length)) {
    if (source === "responses")
      throw new Error("This model protocol does not support stop sequences.");
    payload[source === "anthropic-messages" ? "stop_sequences" : "stop"] = stop;
  }
  if (body.top_p != null) payload.top_p = body.top_p;
}
export const zeroUsage = () => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});
const pack = (value: unknown) =>
  "tsw_" + Buffer.from(JSON.stringify(value)).toString("base64url");
const unpack = (value: string) =>
  value?.startsWith("tsw_")
    ? JSON.parse(Buffer.from(value.slice(4), "base64url").toString())
    : null;
export const wireCallId = (id: string) =>
  /^[-a-zA-Z0-9_]{1,64}$/.test(id)
    ? id
    : "tsc_" + createHash("sha256").update(id).digest("base64url");
const callId = wireCallId;
const originalId = (id: string) => id;
const text = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value);
function content(value: any): any[] {
  if (typeof value === "string") return [{ type: "text", text: value }];
  return (value ?? []).map((c: Obj) => {
    if (["text", "input_text", "output_text"].includes(c.type))
      return { type: "text", text: String(c.text ?? "") };
    const data =
      c.source?.type === "base64"
        ? `data:${c.source.media_type};base64,${c.source.data}`
        : (c.image_url?.url ?? c.image_url);
    if (
      ["image", "image_url", "input_image"].includes(c.type) &&
      typeof data === "string"
    ) {
      const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([a-zA-Z0-9+/=]+)$/.exec(
        data,
      );
      if (m) return { type: "image", mimeType: m[1], data: m[2] };
    }
    throw new Error(
      `Unsupported model input block: ${c.type}. Use text or embedded images.`,
    );
  });
}
function assistant(model: Model<any>, blocks: any[]): AssistantMessage {
  return {
    role: "assistant",
    content: blocks,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: zeroUsage(),
    stopReason: blocks.some((c) => c.type === "toolCall") ? "toolUse" : "stop",
    timestamp: Date.now(),
  };
}

/** Convert a complete native request, preserving tool call/result identities and opaque reasoning. */
export function decodeRequest(
  wire: ConnectionProtocol,
  body: Obj,
  model: Model<any>,
): Context {
  const messages: Message[] = [],
    tools: any[] = [];
  const addTool = (t: Obj) => {
    if (t.type && !["function", "custom"].includes(t.type))
      throw new Error(`Unsupported server tool: ${t.type}.`);
    if (t.type === "custom") {
      tools.push({
        name: t.name,
        description:
          (t.description ?? "") +
          "\nReturn the complete raw tool input in the input string.\n" +
          (t.format?.grammar?.definition ?? ""),
        parameters: {
          type: "object",
          properties: { input: { type: "string" } },
          required: ["input"],
          additionalProperties: false,
        },
      });
      return;
    }
    const f = t.function ?? t;
    if (typeof f.name !== "string") throw new Error("A tool name is required.");
    tools.push({
      name: f.name,
      description: f.description ?? "",
      parameters: f.input_schema ??
        f.parameters ?? { type: "object", properties: {} },
    });
  };
  for (const t of body.tools ?? []) addTool(t);
  const result = (id: string, value: any, error = false) =>
    messages.push({
      role: "toolResult",
      toolCallId: originalId(id),
      toolName: "",
      content: content(value),
      isError: error,
      timestamp: Date.now(),
    });
  let system =
    wire === "anthropic-messages"
      ? content(body.system ?? "")
          .map((c) => c.text)
          .join("\n")
      : (body.instructions ?? "");
  if (wire === "responses") {
    for (const m of typeof body.input === "string"
      ? [{ role: "user", content: body.input }]
      : (body.input ?? [])) {
      if (
        m.type === "function_call_output" ||
        m.type === "custom_tool_call_output"
      )
        result(m.call_id, m.output);
      else if (m.type === "custom_tool_call")
        messages.push(
          assistant(model, [
            {
              type: "toolCall",
              id: originalId(m.call_id),
              name: m.name,
              arguments: { input: m.input },
            },
          ]),
        );
      else if (m.type === "function_call")
        messages.push(
          assistant(model, [
            {
              type: "toolCall",
              id: originalId(m.call_id),
              name: m.name,
              arguments: JSON.parse(m.arguments),
            },
          ]),
        );
      else if (m.type === "reasoning")
        messages.push(
          assistant(model, [
            {
              type: "thinking",
              thinking: (m.summary ?? []).map((v: Obj) => v.text).join("\n"),
              thinkingSignature:
                unpack(m.encrypted_content)?.signature ?? JSON.stringify(m),
              redacted: unpack(m.encrypted_content)?.redacted,
            },
          ]),
        );
      else if (m.type === "agent_message")
        messages.push({
          role: "user",
          timestamp: Date.now(),
          content: [
            {
              type: "text",
              text: JSON.stringify({
                type: "agent_message",
                author: m.author,
                recipient: m.recipient,
                content: m.content,
              }),
            },
          ],
        });
      else if (["system", "developer"].includes(m.role))
        system +=
          "\n" +
          content(m.content)
            .map((c) => c.text)
            .join("\n");
      else if (m.role === "assistant")
        messages.push(assistant(model, content(m.content)));
      else if (m.role === "user")
        messages.push({
          role: "user",
          content: content(m.content),
          timestamp: Date.now(),
        });
      else throw new Error(`Unsupported Responses input: ${m.type ?? m.role}.`);
    }
  } else
    for (const m of body.messages ?? []) {
      if (["system", "developer"].includes(m.role)) {
        system +=
          "\n" +
          content(m.content)
            .map((c) => c.text)
            .join("\n");
        continue;
      }
      if (m.role === "tool") {
        result(m.tool_call_id, m.content);
        continue;
      }
      if (m.role === "assistant") {
        const blocks: any[] = [];
        for (const c of typeof m.content === "string"
          ? [{ type: "text", text: m.content }]
          : (m.content ?? [])) {
          if (c.type === "tool_use")
            blocks.push({
              type: "toolCall",
              id: originalId(c.id),
              name: c.name,
              arguments: c.input,
            });
          else if (c.type === "thinking" || c.type === "redacted_thinking")
            blocks.push({
              type: "thinking",
              thinking: c.thinking ?? "",
              thinkingSignature:
                unpack(c.signature ?? c.data)?.signature ??
                c.signature ??
                c.data,
              redacted: c.type === "redacted_thinking",
            });
          else blocks.push(...content([c]));
        }
        for (const t of m.tool_calls ?? [])
          blocks.push({
            type: "toolCall",
            id: originalId(t.id),
            name: t.function.name,
            arguments: JSON.parse(t.function.arguments),
            ...(typeof t.thought_signature === "string" && t.thought_signature
              ? { thoughtSignature: t.thought_signature }
              : {}),
          });
        if (m.reasoning_content || m.reasoning_signature)
          blocks.unshift({
            type: "thinking",
            thinking: m.reasoning_content ?? "",
            thinkingSignature:
              unpack(m.reasoning_signature)?.signature ??
              (typeof m.reasoning_signature === "string" ? m.reasoning_signature : undefined),
          });
        messages.push(assistant(model, blocks));
      } else if (m.role === "user") {
        let blocks: any[] = [];
        const flush = () => {
          if (blocks.length) {
            messages.push({
              role: "user",
              content: blocks,
              timestamp: Date.now(),
            });
            blocks = [];
          }
        };
        for (const c of typeof m.content === "string"
          ? [{ type: "text", text: m.content }]
          : (m.content ?? [])) {
          if (c.type === "tool_result") {
            flush();
            result(c.tool_use_id, c.content ?? "", c.is_error);
          } else blocks.push(...content([c]));
        }
        flush();
      } else throw new Error(`Unsupported message role: ${m.role}.`);
    }
  const calls = new Map<string, string>();
  if (wire === "responses")
    for (let i = 1; i < messages.length;) {
      const previous = messages[i - 1],
        current = messages[i];
      if (previous.role === "assistant" && current.role === "assistant") {
        previous.content.push(...current.content);
        messages.splice(i, 1);
      } else i++;
    }
  for (const m of messages) {
    if (m.role === "assistant")
      for (const c of m.content)
        if (c.type === "toolCall") calls.set(c.id, c.name);
    if (m.role === "toolResult") m.toolName = calls.get(m.toolCallId) ?? "tool";
  }
  return { systemPrompt: system, messages, tools };
}

export const PRUNE_KEEP_MIN_MESSAGES = 40;
export const PRUNE_CHUNK_SIZE = 100;

/**
 * Fixed chunk-boundary cutoff formula (ADR-005 §3.1.4 & Redline #3).
 * Never uses a per-turn sliding window, preserving upstream Prompt Cache byte stability
 * across every turn within a 100-message chunk.
 */
export function computeReasoningPruneCutoff(
  totalMessages: number,
  opts: { keepMinMessages?: number; pruneChunkSize?: number; lastUserIndex?: number } = {},
): number {
  const keepMin = opts.keepMinMessages ?? PRUNE_KEEP_MIN_MESSAGES;
  const chunkSize = Math.max(1, opts.pruneChunkSize ?? PRUNE_CHUNK_SIZE);
  const rawCutoff =
    totalMessages > keepMin ? Math.floor((totalMessages - keepMin) / chunkSize) * chunkSize : 0;
  if (rawCutoff <= 0) return 0;
  if (typeof opts.lastUserIndex === "number" && opts.lastUserIndex >= 0) {
    // Protect the entire current active tool-call chain (starting at the last user message).
    return Math.min(rawCutoff, opts.lastUserIndex);
  }
  return rawCutoff;
}

/**
 * Prune ancient thinking blocks / encrypted signatures on decoded pi-ai Context messages
 * strictly at fixed chunk boundaries while protecting active tool loops (e.g. Kimi/DeepSeek).
 */
export function pruneContextReasoning(
  messages: Message[],
  opts: { keepMinMessages?: number; pruneChunkSize?: number } = {},
): { messages: Message[]; cutoff: number; prunedCount: number } {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  const cutoff = computeReasoningPruneCutoff(messages.length, { ...opts, lastUserIndex });
  if (cutoff <= 0) return { messages, cutoff: 0, prunedCount: 0 };

  let prunedCount = 0;
  const out = messages.map((m, idx) => {
    if (idx >= cutoff || m.role !== "assistant") return m;
    const hasThinking = m.content.some((c) => c.type === "thinking");
    if (!hasThinking) return m;
    const kept = m.content.filter((c) => c.type !== "thinking");
    prunedCount += m.content.length - kept.length;
    return {
      ...m,
      content: kept.length ? kept : [{ type: "text" as const, text: "(reasoning omitted)" }],
    };
  });
  return { messages: out, cutoff, prunedCount };
}

/**
 * Same-protocol pass-through chunk-boundary pruning for Responses, Anthropic Messages, and Chat Completions.
 */
export function pruneWirePayloadReasoning(
  wire: ConnectionProtocol,
  body: Obj,
  opts: { keepMinMessages?: number; pruneChunkSize?: number } = {},
): { body: Obj; cutoff: number; prunedCount: number } {
  if (wire === "responses" && Array.isArray(body.input)) {
    const items = body.input as Obj[];
    let lastUserIndex = -1;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]?.role === "user") {
        lastUserIndex = i;
        break;
      }
    }
    const cutoff = computeReasoningPruneCutoff(items.length, { ...opts, lastUserIndex });
    if (cutoff <= 0) return { body, cutoff: 0, prunedCount: 0 };
    let prunedCount = 0;
    const nextInput: Obj[] = [];
    for (let i = 0; i < items.length; i++) {
      if (i < cutoff && items[i]?.type === "reasoning") {
        prunedCount++;
        continue;
      }
      nextInput.push(items[i]);
    }
    return prunedCount > 0 ? { body: { ...body, input: nextInput }, cutoff, prunedCount } : { body, cutoff, prunedCount: 0 };
  }

  if (wire === "anthropic-messages" && Array.isArray(body.messages)) {
    const msgs = body.messages as Obj[];
    let lastUserIndex = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role === "user") {
        const isPureToolResult =
          Array.isArray(m.content) &&
          m.content.length > 0 &&
          m.content.every((b: any) => b?.type === "tool_result");
        if (!isPureToolResult) {
          lastUserIndex = i;
          break;
        }
      }
    }
    const cutoff = computeReasoningPruneCutoff(msgs.length, { ...opts, lastUserIndex });
    if (cutoff <= 0) return { body, cutoff: 0, prunedCount: 0 };
    let prunedCount = 0;
    const nextMsgs = msgs.map((m, idx) => {
      if (idx >= cutoff || m?.role !== "assistant" || !Array.isArray(m.content)) return m;
      const kept = m.content.filter((b: any) => b?.type !== "thinking" && b?.type !== "redacted_thinking");
      if (kept.length === m.content.length) return m;
      prunedCount += m.content.length - kept.length;
      return {
        ...m,
        content: kept.length ? kept : [{ type: "text", text: "(reasoning omitted)" }],
      };
    });
    return prunedCount > 0 ? { body: { ...body, messages: nextMsgs }, cutoff, prunedCount } : { body, cutoff, prunedCount: 0 };
  }

  if (wire === "chat-completions" && Array.isArray(body.messages)) {
    const msgs = body.messages as Obj[];
    let lastUserIndex = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]?.role === "user") {
        lastUserIndex = i;
        break;
      }
    }
    const cutoff = computeReasoningPruneCutoff(msgs.length, { ...opts, lastUserIndex });
    if (cutoff <= 0) return { body, cutoff: 0, prunedCount: 0 };
    let prunedCount = 0;
    const nextMsgs = msgs.map((m, idx) => {
      if (idx >= cutoff || m?.role !== "assistant") return m;
      if (m.reasoning_content === undefined && m.reasoning_signature === undefined) return m;
      prunedCount++;
      const copy = { ...m };
      delete copy.reasoning_content;
      delete copy.reasoning_signature;
      return copy;
    });
    return prunedCount > 0 ? { body: { ...body, messages: nextMsgs }, cutoff, prunedCount } : { body, cutoff, prunedCount: 0 };
  }

  return { body, cutoff: 0, prunedCount: 0 };
}

/** Deterministic prompt_cache_key for OpenAI Responses / ChatGPT sessions (per-thread isolated). */
export function buildPromptCacheKey(parts: {
  sessionId?: string | null;
  threadId?: string | null;
  harness?: string | null;
  model?: string | null;
}): string | undefined {
  const anchor = parts.threadId || parts.sessionId;
  if (!anchor) return undefined;
  return (
    "tsw_" +
    createHash("sha256")
      .update(JSON.stringify([parts.harness ?? "", parts.sessionId ?? "", anchor, parts.model ?? ""]))
      .digest("hex")
      .slice(0, 32)
  );
}

/**
 * Inject up to 4 Anthropic ephemeral cache_control breakpoints without exceeding
 * Anthropic's hard 4-breakpoint limit.
 */
export function injectAnthropicCacheControl(payload: Obj): Obj {
  const MAX_BREAKPOINTS = 4;
  let existing = 0;
  if (Array.isArray(payload.system)) {
    for (const s of payload.system) if (s?.cache_control) existing++;
  }
  if (Array.isArray(payload.tools)) {
    for (const t of payload.tools) if (t?.cache_control) existing++;
  }
  if (Array.isArray(payload.messages)) {
    for (const m of payload.messages) {
      if (Array.isArray(m?.content)) {
        for (const b of m.content) if (b?.cache_control) existing++;
      }
    }
  }
  let remaining = MAX_BREAKPOINTS - existing;
  if (remaining <= 0) return payload;

  // 1. Last tool declaration
  if (remaining > 0 && Array.isArray(payload.tools) && payload.tools.length > 0) {
    const lastTool = payload.tools[payload.tools.length - 1];
    if (lastTool && typeof lastTool === "object" && !lastTool.cache_control) {
      lastTool.cache_control = { type: "ephemeral" };
      remaining--;
    }
  }
  // 2. System prompt
  if (remaining > 0 && payload.system) {
    if (typeof payload.system === "string" && payload.system.length > 0) {
      payload.system = [{ type: "text", text: payload.system, cache_control: { type: "ephemeral" } }];
      remaining--;
    } else if (Array.isArray(payload.system) && payload.system.length > 0) {
      const lastSys = payload.system[payload.system.length - 1];
      if (lastSys && typeof lastSys === "object" && !lastSys.cache_control) {
        lastSys.cache_control = { type: "ephemeral" };
        remaining--;
      }
    }
  }
  // 3. Up to 2 recent user/tool_result breakpoints in messages (second-to-last & last user message)
  if (remaining > 0 && Array.isArray(payload.messages) && payload.messages.length > 0) {
    const userIndices: number[] = [];
    for (let i = payload.messages.length - 1; i >= 0 && userIndices.length < 2; i--) {
      if (payload.messages[i]?.role === "user") userIndices.push(i);
    }
    for (const idx of userIndices.reverse()) {
      if (remaining <= 0) break;
      const msg = payload.messages[idx];
      if (typeof msg.content === "string" && msg.content.length > 0) {
        msg.content = [{ type: "text", text: msg.content, cache_control: { type: "ephemeral" } }];
        remaining--;
      } else if (Array.isArray(msg.content) && msg.content.length > 0) {
        const lastBlock = msg.content[msg.content.length - 1];
        if (lastBlock && typeof lastBlock === "object" && !lastBlock.cache_control) {
          lastBlock.cache_control = { type: "ephemeral" };
          remaining--;
        }
      }
    }
  }
  return payload;
}

const anthropicUsage = (m: AssistantMessage) => ({
  input_tokens: Math.max(0, m.usage.input),
  cache_creation_input_tokens: Math.max(0, m.usage.cacheWrite),
  cache_read_input_tokens: Math.max(0, m.usage.cacheRead),
  output_tokens: Math.max(0, m.usage.output),
});
const responsesUsage = (m: AssistantMessage) => {
  const inputTokens = Math.max(0, m.usage.input + m.usage.cacheRead + m.usage.cacheWrite);
  const outputTokens = Math.max(0, m.usage.output);
  const reasoningTokens = Math.max(
    0,
    Number((m.usage as any).reasoning ?? (m.usage as any).reasoningTokens ?? 0) || 0,
  );
  return {
    input_tokens: inputTokens,
    input_tokens_details: { cached_tokens: Math.max(0, m.usage.cacheRead) },
    output_tokens: outputTokens,
    output_tokens_details: { reasoning_tokens: reasoningTokens },
    total_tokens: m.usage.totalTokens || inputTokens + outputTokens,
  };
};
const completionsUsage = (m: AssistantMessage) => {
  const promptTokens = Math.max(0, m.usage.input + m.usage.cacheRead + m.usage.cacheWrite);
  const completionTokens = Math.max(0, m.usage.output);
  const reasoningTokens = Math.max(
    0,
    Number((m.usage as any).reasoning ?? (m.usage as any).reasoningTokens ?? 0) || 0,
  );
  return {
    prompt_tokens: promptTokens,
    prompt_tokens_details: { cached_tokens: Math.max(0, m.usage.cacheRead) },
    completion_tokens: completionTokens,
    completion_tokens_details: { reasoning_tokens: reasoningTokens },
    total_tokens: m.usage.totalTokens || promptTokens + completionTokens,
  };
};
const anthropicBlock = (c: AssistantMessage["content"][number]): Obj =>
  c.type === "toolCall"
    ? { type: "tool_use", id: callId(c.id), name: c.name, input: c.arguments }
    : c.type === "thinking"
      ? c.redacted
        ? {
            type: "redacted_thinking",
            data: pack({ signature: c.thinkingSignature, redacted: true }),
          }
        : {
            type: "thinking",
            thinking: c.thinking,
            signature: pack({ signature: c.thinkingSignature }),
          }
      : { type: "text", text: c.text };
const responseBlock = (
  c: AssistantMessage["content"][number],
  i: number,
  id: string,
  custom = new Set<string>(),
  namespaces: ToolNamespaces = new Map(),
): Obj =>
  c.type === "toolCall"
    ? custom.has(c.name)
      ? {
          type: "custom_tool_call",
          id: "ctc_" + id + i,
          call_id: callId(c.id),
          name: namespaces.get(c.name)?.name ?? c.name,
          ...(namespaces.has(c.name)
            ? { namespace: namespaces.get(c.name)!.namespace }
            : {}),
          input: String(c.arguments.input ?? ""),
          status: "completed",
        }
      : {
          type: "function_call",
          id: "fc_" + id + i,
          call_id: callId(c.id),
          name: namespaces.get(c.name)?.name ?? c.name,
          ...(namespaces.has(c.name)
            ? { namespace: namespaces.get(c.name)!.namespace }
            : {}),
          arguments: JSON.stringify(c.arguments),
          status: "completed",
        }
    : c.type === "thinking"
      ? {
          type: "reasoning",
          id: "rs_" + id + i,
          summary: c.thinking
            ? [{ type: "summary_text", text: c.thinking }]
            : [],
          encrypted_content: pack({
            signature: c.thinkingSignature,
            redacted: c.redacted,
          }),
        }
      : {
          type: "message",
          id: "msg_" + id + i,
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: c.text, annotations: [] }],
        };

export function encodeResponse(
  wire: ConnectionProtocol,
  m: AssistantMessage,
  id = randomUUID().replaceAll("-", ""),
  custom = new Set<string>(),
  namespaces: ToolNamespaces = new Map(),
): Obj {
  if (wire === "anthropic-messages")
    return {
      id: "msg_" + id,
      type: "message",
      role: "assistant",
      model: m.model,
      content: m.content.map(anthropicBlock),
      stop_reason:
        m.stopReason === "toolUse"
          ? "tool_use"
          : m.stopReason === "length"
            ? "max_tokens"
            : "end_turn",
      stop_sequence: null,
      usage: anthropicUsage(m),
    };
  if (wire === "responses")
    return {
      id: "resp_" + id,
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      model: m.model,
      status: m.stopReason === "length" ? "incomplete" : "completed",
      output: m.content.map((c, i) =>
        responseBlock(c, i, id, custom, namespaces),
      ),
      usage: responsesUsage(m),
      ...(m.stopReason === "length"
        ? { incomplete_details: { reason: "max_output_tokens" } }
        : {}),
    };
  return {
    id: "chatcmpl_" + id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: m.model,
    choices: [
      {
        index: 0,
        finish_reason:
          m.stopReason === "toolUse"
            ? "tool_calls"
            : m.stopReason === "length"
              ? "length"
              : "stop",
        message: {
          role: "assistant",
          content: m.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join(""),
          ...(m.content.some((c) => c.type === "thinking")
            ? {
                reasoning_content: m.content
                  .filter((c) => c.type === "thinking")
                  .map((c) => c.thinking)
                  .join(""),
              }
            : {}),
          tool_calls: m.content
            .filter((c): c is ToolCall => c.type === "toolCall")
            .map((c) => ({
              id: callId(c.id),
              type: "function",
              function: {
                name: c.name,
                arguments: JSON.stringify(c.arguments),
              },
            })),
        },
      },
    ],
    usage: completionsUsage(m),
  };
}

export interface WireStreamOptions {
  initialUsage?: {
    input_tokens: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
  };
  onStreamStart?: () => void;
}

/** Framing only: execution and tool results remain in the calling Harness. */
export class WireStream {
  readonly id = randomUUID().replaceAll("-", "");
  private sequence = 0;
  private toolIndex = new Map<number, number>();
  private pendingStart: AssistantMessage | null = null;
  private startEmitted = false;
  constructor(
    readonly wire: ConnectionProtocol,
    readonly send: (data: string) => void,
    readonly custom = new Set<string>(),
    readonly namespaces: ToolNamespaces = new Map(),
    readonly options: WireStreamOptions = {},
  ) {}
  private event(type: string, data: Obj) {
    this.send(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  }
  private flushStart(fallback: AssistantMessage) {
    if (this.startEmitted) return;
    this.startEmitted = true;
    const m = this.pendingStart ?? fallback;
    this.pendingStart = null;
    this.options.onStreamStart?.();
    if (this.wire === "anthropic-messages") {
      const init = this.options.initialUsage;
      const startUsage = init
        ? {
            input_tokens: Math.max(1, init.input_tokens),
            cache_creation_input_tokens: Math.max(0, init.cache_creation_input_tokens ?? 0),
            cache_read_input_tokens: Math.max(0, init.cache_read_input_tokens ?? 0),
            output_tokens: Math.max(0, init.output_tokens ?? 0),
          }
        : {
            input_tokens: Math.max(1, m.usage.input || 1),
            cache_creation_input_tokens: Math.max(0, m.usage.cacheWrite),
            cache_read_input_tokens: Math.max(0, m.usage.cacheRead),
            output_tokens: Math.max(0, m.usage.output),
          };
      this.event("message_start", {
        message: {
          ...encodeResponse(this.wire, m, this.id),
          content: [],
          stop_reason: null,
          usage: startUsage,
        },
      });
    } else if (this.wire === "chat-completions") {
      this.send(
        `data: ${JSON.stringify({ id: "chatcmpl_" + this.id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: m.model, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}\n\n`,
      );
    } else {
      this.event("response.created", {
        sequence_number: this.sequence++,
        response: {
          ...encodeResponse(this.wire, m, this.id),
          status: "in_progress",
          output: [],
        },
      });
    }
  }
  eventFor(e: AssistantMessageEvent) {
    if (e.type === "error")
      throw new Error(e.error.errorMessage ?? "Model stream failed.");
    const m = e.type === "done" ? e.message : e.partial;
    const i = "contentIndex" in e ? e.contentIndex : 0;
    // Delay stream start until the first substantive event arrives so early upstream
    // errors (e.g., context_length_exceeded inside HTTP 200 SSE) can still return HTTP 400.
    if (e.type === "start") {
      this.pendingStart = m;
      return;
    }
    if (!this.startEmitted && this.pendingStart) {
      this.flushStart(m);
    } else if (!this.startEmitted && this.options.onStreamStart) {
      this.startEmitted = true;
      this.options.onStreamStart();
    }
    if (this.wire === "anthropic-messages") {
      if (e.type.endsWith("_start")) {
        const block = anthropicBlock(m.content[i]);
        if (block.type === "tool_use") block.input = {};
        else if (block.type === "thinking") {
          block.thinking = "";
          block.signature = "";
        } else if (block.type === "text") block.text = "";
        this.event("content_block_start", { index: i, content_block: block });
      } else if (e.type.endsWith("_delta"))
        this.event("content_block_delta", {
          index: i,
          delta:
            e.type === "text_delta"
              ? { type: "text_delta", text: e.delta }
              : e.type === "thinking_delta"
                ? { type: "thinking_delta", thinking: e.delta }
                : { type: "input_json_delta", partial_json: (e as any).delta },
        });
      else if (e.type.endsWith("_end")) {
        const c = m.content[i];
        if (c.type === "thinking" && !c.redacted)
          this.event("content_block_delta", {
            index: i,
            delta: {
              type: "signature_delta",
              signature: pack({ signature: c.thinkingSignature }),
            },
          });
        this.event("content_block_stop", { index: i });
      } else if (e.type === "done") {
        this.event("message_delta", {
          delta: {
            stop_reason: encodeResponse(this.wire, m).stop_reason,
            stop_sequence: null,
          },
          usage: anthropicUsage(m),
        });
        this.event("message_stop", {});
      }
    } else if (this.wire === "chat-completions") {
      let delta: Obj = {},
        finish: string | null = null;
      if (e.type === "text_delta") delta.content = e.delta;
      else if (e.type === "thinking_delta") delta.reasoning_content = e.delta;
      else if (e.type === "toolcall_start") {
        this.toolIndex.set(i, this.toolIndex.size);
        const c = m.content[i] as ToolCall;
        delta.tool_calls = [
          {
            index: this.toolIndex.get(i),
            id: callId(c.id),
            type: "function",
            function: { name: c.name, arguments: "" },
          },
        ];
      } else if (e.type === "toolcall_delta")
        delta.tool_calls = [
          { index: this.toolIndex.get(i), function: { arguments: e.delta } },
        ];
      else if (e.type === "done")
        finish = encodeResponse(this.wire, m).choices[0].finish_reason;
      else return;
      this.send(
        `data: ${JSON.stringify({ id: "chatcmpl_" + this.id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: m.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(e.type === "done" ? { usage: completionsUsage(m) } : {}) })}\n\n`,
      );
      if (e.type === "done") this.send("data: [DONE]\n\n");
    } else {
      const emit = (type: string, data: Obj) =>
        this.event(type, { sequence_number: this.sequence++, ...data });
      const item = m.content[i]
        ? responseBlock(m.content[i], i, this.id, this.custom, this.namespaces)
        : null;
      if (e.type.endsWith("_start")) {
        const empty = {
          ...item,
          status: "in_progress",
          ...(item?.type === "custom_tool_call"
            ? { input: "" }
            : item?.type === "function_call"
              ? { arguments: "" }
              : item?.type === "message"
                ? { content: [] }
                : { summary: [], encrypted_content: undefined }),
        };
        emit("response.output_item.added", { output_index: i, item: empty });
        if (e.type === "text_start")
          emit("response.content_part.added", {
            output_index: i,
            item_id: item!.id,
            content_index: 0,
            part: { type: "output_text", text: "", annotations: [] },
          });
      } else if (e.type === "text_delta")
        emit("response.output_text.delta", {
          output_index: i,
          item_id: item!.id,
          content_index: 0,
          delta: e.delta,
        });
      else if (e.type === "toolcall_delta" && item?.type !== "custom_tool_call")
        emit("response.function_call_arguments.delta", {
          output_index: i,
          item_id: item!.id,
          delta: e.delta,
        });
      else if (e.type === "thinking_delta")
        emit("response.reasoning_summary_text.delta", {
          output_index: i,
          item_id: item!.id,
          summary_index: 0,
          delta: e.delta,
        });
      else if (e.type.endsWith("_end")) {
        if (e.type === "text_end") {
          emit("response.output_text.done", {
            output_index: i,
            item_id: item!.id,
            content_index: 0,
            text: e.content,
          });
          emit("response.content_part.done", {
            output_index: i,
            item_id: item!.id,
            content_index: 0,
            part: item!.content[0],
          });
        }
        if (e.type === "toolcall_end" && item?.type === "custom_tool_call") {
          emit("response.custom_tool_call_input.delta", {
            output_index: i,
            item_id: item.id,
            delta: item.input,
          });
          emit("response.custom_tool_call_input.done", {
            output_index: i,
            item_id: item.id,
            input: item.input,
          });
        } else if (e.type === "toolcall_end")
          emit("response.function_call_arguments.done", {
            output_index: i,
            item_id: item!.id,
            arguments: item!.arguments,
          });
        emit("response.output_item.done", { output_index: i, item });
      } else if (e.type === "done")
        emit(
          m.stopReason === "length"
            ? "response.incomplete"
            : "response.completed",
          {
            response: encodeResponse(
              this.wire,
              m,
              this.id,
              this.custom,
              this.namespaces,
            ),
          },
        );
    }
  }
}
