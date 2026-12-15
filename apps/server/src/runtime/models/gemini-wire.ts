import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import {
  formatProtocolError,
  type ClassifiedUpstreamFault,
} from "./upstream-errors.js";

type Part = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType?: string; fileUri: string };
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
};
type Content = { role: "user" | "model"; parts: Part[] };

export const antigravityWireModel = "gemini-3.8-flash";
export const antigravityRoleWireModels = {
  primary: "gemini-3.8-pro",
  subagent: "gemini-3.8-flash",
  utility: "gemini-3.8-flash-lite",
} as const;

const packSignature = (signature: string) =>
  "tsw_" + Buffer.from(JSON.stringify({ signature })).toString("base64url");

const unpackSignature = (value?: string): string | undefined => {
  if (!value) return undefined;
  if (!value.startsWith("tsw_")) return value;
  try {
    const parsed = JSON.parse(Buffer.from(value.slice(4), "base64url").toString("utf8"));
    return typeof parsed?.signature === "string" ? parsed.signature : value;
  } catch {
    return value;
  }
};

/** Translate Gemini-native tool & thinking history into the gateway's chat decoder. */
export function geminiRequest(body: {
  contents?: Content[];
  systemInstruction?: { parts: Part[] };
  tools?: {
    functionDeclarations?: {
      name: string;
      description?: string;
      parameters?: unknown;
      parametersJsonSchema?: unknown;
    }[];
  }[];
  generationConfig?: {
    maxOutputTokens?: number;
    temperature?: number;
    topP?: number;
    stopSequences?: string[];
    thinkingConfig?: {
      thinkingBudget?: number;
      thinkingLevel?: string;
      includeThoughts?: boolean;
    };
  };
  toolConfig?: {
    functionCallingConfig?: { mode?: string; allowedFunctionNames?: string[] };
  };
}, model: string, streaming: boolean) {
  const messages: Record<string, unknown>[] = [];
  const pending: { id: string; name: string; nativeId?: string }[] = [];
  let sequence = 0;

  if (body.systemInstruction?.parts?.length) {
    messages.push({
      role: "system",
      content: body.systemInstruction.parts
        .filter((part) => typeof part.text === "string" && !part.thought)
        .map((part) => part.text ?? "")
        .join("\n"),
    });
  }

  for (const turn of body.contents ?? []) {
    const content: Record<string, unknown>[] = [];
    const calls: Record<string, unknown>[] = [];
    const thoughts: string[] = [];
    let thoughtSignature: string | undefined;

    const flush = () => {
      if (content.length || calls.length || thoughts.length || thoughtSignature) {
        const msg: Record<string, unknown> = {
          role: turn.role === "model" ? "assistant" : "user",
          content: content.splice(0),
        };
        if (calls.length) msg.tool_calls = calls.splice(0);
        if (thoughts.length || thoughtSignature) {
          msg.reasoning_content = thoughts.splice(0).join("");
          if (thoughtSignature) {
            msg.reasoning_signature = packSignature(thoughtSignature);
            thoughtSignature = undefined;
          }
        }
        messages.push(msg);
      }
    };

    for (const part of turn.parts ?? []) {
      if (part.fileData) {
        throw new Error(
          `Antigravity fileData URI references (${part.fileData.fileUri ?? "unknown"}) are unavailable on shared model connections. Send inline content instead.`,
        );
      }
      if (part.thought === true) {
        if (typeof part.text === "string") thoughts.push(part.text);
        if (typeof part.thoughtSignature === "string" && part.thoughtSignature) {
          thoughtSignature = part.thoughtSignature;
        }
        continue;
      }
      if (part.functionCall) {
        const call = part.functionCall;
        const id = call.id ?? "agy_" + ++sequence;
        pending.push({ id, name: call.name, nativeId: call.id });
        calls.push({
          id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
          ...(typeof part.thoughtSignature === "string" && part.thoughtSignature
            ? { thought_signature: part.thoughtSignature }
            : {}),
        });
      } else if (part.functionResponse) {
        flush();
        const reply = part.functionResponse;
        // Match exact nativeId first (preserves parallel calls to same tool), then FIFO by name.
        let index = reply.id
          ? pending.findIndex((call) => call.nativeId === reply.id || call.id === reply.id)
          : -1;
        if (index < 0) index = pending.findIndex((call) => call.name === reply.name);
        if (index < 0) {
          throw new Error("Antigravity returned a tool result without its original call.");
        }
        const [call] = pending.splice(index, 1);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(reply.response ?? {}),
        });
      } else if (part.inlineData) {
        content.push({
          type: "image_url",
          image_url: {
            url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`,
          },
        });
      } else if (typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
        if (typeof part.thoughtSignature === "string" && part.thoughtSignature && !thoughtSignature) {
          thoughtSignature = part.thoughtSignature;
        }
      } else if (typeof part.thoughtSignature === "string" && part.thoughtSignature) {
        thoughtSignature = part.thoughtSignature;
      } else {
        throw new Error("This Antigravity input type is unavailable on shared model connections.");
      }
    }
    flush();
  }

  const tools = (body.tools ?? []).flatMap((group) =>
    (group.functionDeclarations ?? []).map((declaration) => ({
      type: "function",
      function: {
        name: declaration.name,
        description: declaration.description,
        parameters: declaration.parametersJsonSchema ?? declaration.parameters,
      },
    })),
  );
  const choice = body.toolConfig?.functionCallingConfig;
  const allowed = choice?.allowedFunctionNames;
  const gen = body.generationConfig;

  return {
    model,
    messages,
    stream: streaming,
    ...(tools.length
      ? {
          tools: allowed?.length
            ? tools.filter((tool) => allowed.includes(tool.function.name))
            : tools,
        }
      : {}),
    ...(choice?.mode === "NONE"
      ? { tool_choice: "none" }
      : choice?.mode === "ANY"
        ? { tool_choice: "required" }
        : {}),
    ...(gen?.maxOutputTokens !== undefined ? { max_tokens: gen.maxOutputTokens } : {}),
    ...(gen?.temperature !== undefined ? { temperature: gen.temperature } : {}),
    ...(gen?.topP !== undefined ? { top_p: gen.topP } : {}),
    ...(gen?.stopSequences?.length ? { stop: gen.stopSequences } : {}),
    ...(gen?.thinkingConfig ? { _geminiThinkingConfig: gen.thinkingConfig } : {}),
  };
}

export function geminiEvent(event: AssistantMessageEvent): Record<string, unknown> | undefined {
  if (event.type === "thinking_delta" && event.delta) {
    return {
      candidates: [
        {
          index: 0,
          content: {
            role: "model",
            parts: [{ thought: true, text: event.delta }],
          },
        },
      ],
    };
  }
  if (event.type === "thinking_end") {
    const block = event.partial.content[event.contentIndex];
    if (block?.type === "thinking" && block.thinkingSignature) {
      const sig = unpackSignature(block.thinkingSignature) ?? block.thinkingSignature;
      return {
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: [{ thought: true, text: "", thoughtSignature: sig }],
            },
          },
        ],
      };
    }
    return undefined;
  }
  if (event.type === "text_delta") {
    return {
      candidates: [
        {
          index: 0,
          content: { role: "model", parts: [{ text: event.delta }] },
        },
      ],
    };
  }
  if (event.type === "toolcall_end") {
    const thoughtSig = (event.toolCall as any).thoughtSignature;
    return {
      candidates: [
        {
          index: 0,
          content: {
            role: "model",
            parts: [
              {
                functionCall: {
                  id: event.toolCall.id,
                  name: event.toolCall.name,
                  args: event.toolCall.arguments,
                },
                ...(typeof thoughtSig === "string" && thoughtSig
                  ? { thoughtSignature: thoughtSig }
                  : {}),
              },
            ],
          },
        },
      ],
    };
  }
  if (event.type === "done") {
    const { usage, stopReason } = event.message;
    const thoughtsTokens = Number((usage as any).reasoning ?? (usage as any).reasoningTokens ?? 0) || 0;
    return {
      candidates: [
        {
          index: 0,
          finishReason: stopReason === "length" ? "MAX_TOKENS" : "STOP",
        },
      ],
      usageMetadata: {
        promptTokenCount: usage.input + usage.cacheRead + usage.cacheWrite,
        cachedContentTokenCount: usage.cacheRead,
        candidatesTokenCount: usage.output,
        ...(thoughtsTokens > 0 ? { thoughtsTokenCount: thoughtsTokens } : {}),
        totalTokenCount: usage.totalTokens,
      },
    };
  }
  return undefined;
}

export function geminiError(
  classified: ClassifiedUpstreamFault,
  upstream?: { status: number; body: unknown; requestId: string | null },
) {
  return formatProtocolError("gemini-generate-content", classified, upstream);
}
