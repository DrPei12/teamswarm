// Loaded only by the opted-in comparison service. Observe the actual Responses
// request after the gateway has applied protocol adaptation and compression.
import path from "node:path";
import { appendFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";
import { allowedResponsesTools } from "../../native/responses-tool-boundary.mjs";
import { responseMetadata } from "../../../scripts/diagnostics/harness-test-gateway.mjs";

const size = (v) => Buffer.byteLength(JSON.stringify(v));
export function requestMetadata(body) {
  const input = Array.isArray(body.input)
    ? body.input
    : [{ role: "user", content: body.input }];
  const tools = [
    ...(body.tools ?? []),
    ...input.flatMap((i) =>
      i?.type === "additional_tools" ? (i.tools ?? []) : [],
    ),
  ];
  const context = input.filter((i) => i?.type !== "additional_tools");
  const system = context.filter(
    (i) => i?.role === "developer" || i?.role === "system",
  );
  if (body.instructions)
    system.unshift({ role: "developer", content: body.instructions });
  const dialogue = context.filter(
    (i) => i?.role !== "developer" && i?.role !== "system",
  );
  return {
    tools: tools.length,
    effort: body.reasoning?.effort ?? null,
    footprint: {
      toolsBytes: tools.length ? size(tools) : 0,
      toolsSha256: createHash("sha256")
        .update(JSON.stringify(tools))
        .digest("hex"),
      systemBytes: system.length ? size(system) : 0,
      dialogueBytes: dialogue.length ? size(dialogue) : 0,
      returnedBytes: Array.isArray(input)
        ? input
            .filter(
              (i) =>
                i?.type === "function_call_output" ||
                i?.type === "custom_tool_call_output",
            )
            .reduce((n, i) => n + size(i), 0)
        : 0,
    },
  };
}
export function normalizeUsage(metadata) {
  const u = metadata.usage;
  if (u)
    metadata.usage = {
      prompt_tokens: u.input_tokens,
      completion_tokens: u.output_tokens,
      prompt_tokens_details: {
        cached_tokens: u.input_tokens_details?.cached_tokens ?? 0,
      },
      completion_tokens_details: {
        reasoning_tokens: u.output_tokens_details?.reasoning_tokens ?? 0,
      },
    };
  return metadata;
}

export function installResponsesMeter(env) {
  const profile = path.dirname(env.TEAM_DATA_DIR);
  const report = env.TEAM_COMPARE_REPORT;
  if (report && !/^report-[a-f0-9]{8}$/.test(report))
    throw Error("Invalid report path.");
  const resume = env.TEAM_COMPARE_RESUME;
  if (resume && (report || !/^resume-[a-f0-9]{8}$/.test(resume)))
    throw Error("Invalid continuation path.");
  const base = path.join(profile, report || resume || "");
  const model = env.TEAM_COMPARE_MODEL,
    cap = Number(env.TEAM_COMPARE_CAP),
    until = Number(env.TEAM_COMPARE_UNTIL);
  if (
    !model ||
    !Number.isInteger(cap) ||
    cap < 1 ||
    cap > 100 ||
    !Number.isFinite(until) ||
    !path.basename(profile).startsWith("compare-")
  )
    throw Error("Invalid isolated inference scope.");
  const log = path.join(base, "requests.jsonl");
  let count = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (target, init = {}) => {
    const url = new URL(target instanceof Request ? target.url : target);
    if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      return original(target, init);
    if (
      url.origin !== "https://api.openai.com" ||
      url.username ||
      url.password ||
      url.hash ||
      url.search
    )
      throw Error("Unapproved comparison destination.");
    const method = (
      init.method ?? (target instanceof Request ? target.method : "GET")
    ).toUpperCase();
    if (method === "GET" && url.pathname === "/v1/models")
      return original(target, { ...init, redirect: "error" });
    if (method !== "POST" || url.pathname !== "/v1/responses")
      throw Error("Unexpected official comparison request.");
    const raw =
      init.body != null
        ? Buffer.from(init.body)
        : Buffer.from(await target.clone().arrayBuffer());
    const encoded = new Headers(init.headers ?? target.headers).get(
      "content-encoding",
    );
    const decoded =
      encoded === "zstd"
        ? zstdDecompressSync(raw, { maxOutputLength: 4 * 1024 * 1024 })
        : raw;
    const body = JSON.parse(decoded.toString("utf8"));
    if (
      body.model !== model ||
      !allowedResponsesTools(body) ||
      (report && requestMetadata(body).tools > 0) ||
      count >= cap ||
      Date.now() >= until
    ) {
      const reason =
        body.model !== model
          ? "model"
          : !allowedResponsesTools(body) ||
              (report && requestMetadata(body).tools > 0)
            ? "tools"
            : count >= cap
              ? "requests"
              : "deadline";
      writeFileSync(path.join(base, "provider-blocked"), reason);
      throw Error("Outside comparison " + reason + " boundary.");
    }
    const row = {
      sequence: ++count,
      model,
      startedAt: new Date().toISOString(),
      bytes: decoded.length,
      wireBytes: raw.length,
      ...requestMetadata(body),
    };
    const packets = [];
    let finished = false;
    const save = (complete, fail) => {
      if (finished) return;
      finished = true;
      row.endedAt = new Date().toISOString();
      const bytes = Buffer.concat(packets);
      const stream =
        (row.status === 200 && body.stream === true) ||
        row.mime?.includes("text/event-stream");
      const metadata = normalizeUsage(
        responseMetadata(
          bytes,
          stream ? "text/event-stream" : "application/json",
        ),
      );
      row.response = metadata;
      row.complete = !!(complete && (!stream || metadata.protocolCompleted));
      if (fail) row.failure = fail;
      appendFileSync(log, JSON.stringify(row) + "\n", { mode: 0o600 });
    };
    try {
      const response = await original(target, { ...init, redirect: "error" });
      row.status = response.status;
      row.mime = response.headers.get("content-type") ?? "";
      row.id = response.headers.get("x-request-id");
      if (!response.body) {
        save(false, "empty");
        return response;
      }
      const reader = response.body.getReader();
      return new Response(
        new ReadableStream({
          async pull(controller) {
            try {
              const { value, done } = await reader.read();
              if (done) {
                save(true);
                controller.close();
                return;
              }
              packets.push(value);
              controller.enqueue(value);
            } catch (err) {
              save(false, "read");
              controller.error(err);
            }
          },
          async cancel(reason) {
            save(false, "cancelled");
            await reader.cancel(reason);
          },
        }),
        {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        },
      );
    } catch (error) {
      save(false, "transport");
      throw error;
    }
  };
  return () => {
    globalThis.fetch = original;
  };
}
if (
  path.basename(process.argv[1] ?? "") === "start-product.mjs" &&
  process.env.TEAM_COMPARE_MODEL
)
  installResponsesMeter(process.env);
