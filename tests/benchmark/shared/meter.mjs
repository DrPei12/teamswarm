import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { responseMetadata } from "../../../scripts/diagnostics/harness-test-gateway.mjs";

// Compare command bytes before/after protocol translation without storing commands.
export function commandShape(value) {
  if (typeof value !== "string") return undefined;
  return {
    sha256: createHash("sha256").update(value).digest("hex"),
    literalNewlines: value.split("\\n").length - 1,
    lineFeeds: value.split("\n").length - 1,
    writes: /Set-Content|WriteAllText|Out-File|apply_patch/i.test(value),
  };
}
function signatures(buffer) {
  const calls = new Map();
  for (const line of buffer.toString("utf8").split(/\r?\n/)) {
    let packet;
    try {
      packet = JSON.parse(line.replace(/^data:\s*/, ""));
    } catch {
      continue;
    }
    const choice = packet?.choices?.[0];
    for (const [i, call] of (
      (choice?.delta ?? choice?.message)?.tool_calls ?? []
    ).entries()) {
      const index = call.index ?? i,
        fn = call.function,
        ref = calls.get(index) ?? { name: "", args: "" };
      ref.name += fn?.name ?? "";
      ref.args += fn?.arguments ?? "";
      calls.set(index, ref);
    }
  }
  return Array.from(calls.values()).flatMap(({ name, args }) => {
    if (!["exec_command", "apply_patch", "shell_command"].includes(name))
      return [];
    try {
      const obj = JSON.parse(args);
      return [
        {
          name,
          fields: Object.keys(obj).filter((k) => /^[a-zA-Z_]{1,40}$/.test(k)),
          ...commandShape(obj.cmd ?? obj.command ?? obj.input),
        },
      ];
    } catch {
      return [{ name, invalid: true }];
    }
  });
}

// Measure the actual wire definitions independently of inference usage. Never
// retain incoming messages, tool returns or credentials in the measurement.
export function requestFootprint(body) {
  const size = (v) => Buffer.byteLength(JSON.stringify(v));
  const messages = body.messages ?? [];
  const list = body.tools ?? [];
  const system = messages.filter((m) =>
    ["system", "developer"].includes(m.role),
  );
  const data = messages.filter(
    (m) => !["system", "developer"].includes(m.role),
  );
  return {
    toolsBytes: list.length ? size(list) : 0,
    toolsSha256: createHash("sha256")
      .update(JSON.stringify(list))
      .digest("hex"),
    systemBytes: system.length ? size(system) : 0,
    dialogueBytes: data.length ? size(data) : 0,
    returnedBytes: data
      .filter((m) => m.role === "tool")
      .reduce((sum, m) => sum + size(m), 0),
  };
}

// Keep the real key out of the product, the fixture and every executable it starts.
// A single loopback token buys only the selected model, endpoint and request cap.
export function comparisonEndpoint(connection, env = process.env) {
  switch (connection) {
    case "dashscope":
      return {
        base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        variable: "DASHSCOPE_API_KEY",
      };
    case "bailian": {
      const origin = env.TEAM_BENCH_BAILIAN_ORIGIN;
      if (
        !origin ||
        !/^https:\/\/llm-[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(
          origin,
        )
      )
        throw Error(
          "Use the HTTPS origin of the configured Beijing Bailian workspace.",
        );
      return {
        base: origin + "/compatible-mode/v1",
        variable: "BAILIAN_API_KEY",
      };
    }
    case "local": {
      const port = Number(env.TEAM_BENCH_LOCAL_PORT);
      if (!Number.isInteger(port) || port < 1024 || port > 65535)
        throw Error("Choose a loopback model port from 1024 to 65535.");
      return {
        base: "http://127.0.0.1:" + port + "/v1",
        variable: "TEAM_BENCH_LOCAL_KEY",
      };
    }
    default:
      throw Error("Unknown comparison connection");
  }
}

export async function meter({
  model,
  requests,
  file,
  port = 0,
  connection = "dashscope",
}) {
  const target = comparisonEndpoint(connection);
  const key = process.env[target.variable];
  if (!key || /[\r\n]/.test(key))
    throw Error("A valid " + target.variable + " is required");
  const token = randomBytes(32).toString("hex");
  const log = [];
  const blocked = [];
  const server = createServer(async (req, res) => {
    const stop = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) stop.abort();
    });
    function reject(code, message) {
      if (res.headersSent) return res.destroy();
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message, type: "comparison_limit" } }));
    }
    let row;
    const parts = [];
    try {
      if (
        req.method !== "POST" ||
        req.url !== "/v1/chat/completions" ||
        req.headers.authorization !== "Bearer " + token
      )
        return reject(403, "Unknown comparison route");
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 512000) return reject(413, "Comparison input limit");
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (body.model !== model || body.n > 1 || body.enable_search)
        return reject(400, "Unselected inference options");
      if (log.length >= requests) {
        blocked.push("request_limit");
        return reject(400, "Comparison request limit reached");
      }
      const field =
        body.max_completion_tokens !== undefined
          ? "max_completion_tokens"
          : "max_tokens";
      body[field] = Math.min(body[field] ?? 4096, 4096);
      const previous =
        (body.messages ?? []).findLast((m) => m.role === "assistant")
          ?.tool_calls ?? [];
      const lastTools = previous.map(({ function: fn }) => {
        if (!/^[\w.-]{1,100}$/.test(fn?.name)) return { tool: "other" };
        if (
          ["exec_command", "apply_patch", "shell_command"].includes(fn.name)
        ) {
          try {
            const a = JSON.parse(fn.arguments);
            return {
              tool: fn.name,
              fields: Object.keys(a).filter((k) => /^[a-zA-Z_]{1,40}$/.test(k)),
              ...commandShape(a.cmd ?? a.command ?? a.input),
            };
          } catch {}
        }
        if (!["team_list_files", "probe_list"].includes(fn.name))
          return { tool: fn.name };
        let dir;
        try {
          dir = JSON.parse(fn.arguments).path;
        } catch {
          return { tool: fn.name, path: "invalid_json" };
        }
        return {
          tool: fn.name,
          path:
            dir === undefined
              ? "omitted"
              : ["", ".", "./", "/"].includes(dir)
                ? dir
                : "other",
        };
      });
      row = {
        sequence: log.length + 1,
        model,
        bytes,
        footprint: requestFootprint(body),
        startedAt: new Date().toISOString(),
        maxTokens: body[field],
        tools: body.tools?.length ?? 0,
        toolNames: body.tools
          ?.map((t) => t.function?.name)
          .filter((n) => /^[\w.-]{1,100}$/.test(n)),
        thinking: body.enable_thinking,
        lastTools,
      };
      log.push(row);
      const upstream = await fetch(target.base + "/chat/completions", {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: "Bearer " + key,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(90000)]),
      });
      row.status = upstream.status;
      row.id =
        upstream.headers.get("x-request-id") ??
        upstream.headers.get("x-dashscope-request-id");
      const type = upstream.headers.get("content-type") ?? "application/json";
      res.writeHead(upstream.status, { "content-type": type });
      for await (const chunk of upstream.body) {
        parts.push(chunk);
        res.write(chunk);
      }
      const buffer = Buffer.concat(parts);
      row.response = responseMetadata(buffer, type);
      row.commands = signatures(buffer);
      if (!upstream.ok) {
        try {
          const err = JSON.parse(buffer);
          row.code = err?.error?.code ?? err?.code;
        } catch {}
      }
      row.complete = true;
      res.end();
    } catch (error) {
      if (row)
        row.failure = stop.signal.aborted
          ? "cancelled"
          : (error.cause?.code ?? error.name);
      reject(502, "Comparison provider unavailable");
    } finally {
      if (row && !row.complete && parts.length) {
        const partial = Buffer.concat(parts);
        row.commands = signatures(partial);
        row.response = responseMetadata(partial, "text/event-stream");
      }
      if (row) {
        row.endedAt = new Date().toISOString();
        appendFileSync(file, JSON.stringify(row) + "\n");
      }
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    token,
    log,
    blocked,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

function sumUsage(rows) {
  if (!rows.length) return null;
  const total = { input: 0, output: 0, cached: 0 };
  for (const {
    response: { usage },
  } of rows) {
    total.input += usage.prompt_tokens;
    total.output += usage.completion_tokens;
    const cached = usage.prompt_tokens_details?.cached_tokens;
    if (Number.isSafeInteger(cached) && cached >= 0) total.cached += cached;
  }
  return total;
}

export function metering(log) {
  const success = log.filter((r) => r.status === 200 && r.complete);
  const reported = log.filter((r) => {
    const u = r.response?.usage;
    return (
      Number.isSafeInteger(u?.prompt_tokens) &&
      u.prompt_tokens >= 0 &&
      Number.isSafeInteger(u.completion_tokens) &&
      u.completion_tokens >= 0
    );
  });
  const measured = reported.filter((r) => r.status === 200 && r.complete);
  const interrupted = reported.filter((r) => !r.complete);
  return {
    requested: log.length,
    successful: success.length,
    measured: measured.length,
    reportedModel: [...new Set(success.flatMap((r) => r.response.models))],
    usage: sumUsage(measured),
    // Some clients close a stream after the provider reports usage. Preserve
    // those receipts without promoting a disconnected response to success.
    allReported: { count: reported.length, usage: sumUsage(reported) },
    interruptedReported: {
      count: interrupted.length,
      usage: sumUsage(interrupted),
    },
  };
}
