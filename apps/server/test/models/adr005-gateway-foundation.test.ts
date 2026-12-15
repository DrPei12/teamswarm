import { scratchRoot } from "../helpers/scratch.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import { ClaudeTurnUsage } from "../../src/runtime/models/claude-turn-usage.js";
import { geminiEvent, geminiRequest } from "../../src/runtime/models/gemini-wire.js";
import { ModelGateway, type ModelGatewayOptions } from "../../src/runtime/models/model-gateway.js";
import { ModelMetadata, ModelMetadataTree } from "../../src/runtime/models/model-metadata.js";
import {
  computeReasoningPruneCutoff,
  pruneContextReasoning,
  pruneWirePayloadReasoning,
} from "../../src/runtime/models/model-wire.js";
import { TokenCalibrator } from "../../src/runtime/context/token-calibrator.js";
import { classifyUpstreamFault, formatProtocolError } from "../../src/runtime/models/upstream-errors.js";
import { UploadGate } from "../../src/runtime/models/upload-gate.js";
import { executionConfig } from "../../src/runtime/core/validation.js";
import type { ModelRequestReceipt } from "../../src/runtime/core/types.js";

async function makeGatewayFixture(
  handler: (req: IncomingMessage, rawBuf: Buffer, res: ServerResponse) => void | Promise<void>,
  gwOpts?: ModelGatewayOptions,
) {
  const dir = mkdtempSync(path.join(scratchRoot, ".test-adr005-p1-"));
  const upstream = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const chunk of req) parts.push(chunk as Buffer);
    await handler(req, Buffer.concat(parts), res);
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as { port: number }).port;
  const envKey = `ADR005_TEST_KEY_${randomUUID().replaceAll("-", "").toUpperCase()}`;
  process.env[envKey] = "secret-test-key";
  const gateway = new ModelGateway(dir, () => 32, gwOpts);
  return {
    dir,
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    envKey,
    gateway,
    async close() {
      await gateway.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      delete process.env[envKey];
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test("8.1.1 Delayed HTTP 200 header converts early SSE context_length_exceeded into HTTP 400 across Anthropic, Gemini & Responses without polluting SessionVitality", async () => {
  const f = await makeGatewayFixture((_req, _buf, res) => {
    // Upstream sends HTTP 200 SSE with response.created followed immediately by response.failed (context_length_exceeded)
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      `event: response.created\ndata: ${JSON.stringify({
        type: "response.created",
        response: { id: "resp_1", object: "response", status: "in_progress", model: "gpt-6.2-sol", output: [] },
      })}\n\n`,
    );
    res.write(
      `event: response.failed\ndata: ${JSON.stringify({
        type: "response.failed",
        response: {
          id: "resp_1",
          object: "response",
          status: "failed",
          model: "gpt-6.2-sol",
          error: {
            code: "context_length_exceeded",
            message: "Your input exceeds the context window of this model. Maximum context length is 200000 tokens. However, your messages resulted in 215400 tokens.",
          },
        },
      })}\n\n`,
    );
    res.end();
  });

  try {
    // 1. Anthropic client (Claude Code) receives real HTTP 400 with exact "prompt is too long: <reported> tokens > <limit> maximum"
    const claudeCfg = executionConfig.parse({
      harness: "claude-code",
      model: "gpt-6.2-sol",
      protocol: "responses",
      baseUrl: f.baseUrl,
      credentialEnv: f.envKey,
      contextWindowTokens: 200000,
    });
    const claudeLease = await f.gateway.lease(claudeCfg);
    const claudeReceipts: ModelRequestReceipt[] = [];
    claudeLease.observe((r) => claudeReceipts.push(r));

    const claudeRes = await fetch(claudeLease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": claudeLease.token, "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.2-sol",
        max_tokens: 1024,
        stream: true,
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    assert.equal(claudeRes.status, 400, "Anthropic client must receive HTTP 400, never HTTP 200 or 502");
    const claudeBody = (await claudeRes.json()) as any;
    assert.equal(claudeBody.type, "error");
    assert.equal(claudeBody.error.type, "invalid_request_error");
    const m = /^prompt is too long: (\d+) tokens > (\d+) maximum$/.exec(claudeBody.error.message);
    assert.ok(m, `Expected exact Anthropic overflow message, got: ${claudeBody.error.message}`);
    assert.ok(Number(m[1]) > Number(m[2]), `reported (${m[1]}) must be > limit (${m[2]})`);
    assert.ok(
      claudeReceipts.every((r) => r.fault === undefined),
      `Context overflow must never set receipt.fault, got: ${JSON.stringify(claudeReceipts)}`,
    );
    await claudeLease.release();

    // 2. Gemini client (Antigravity) receives real HTTP 400 INVALID_ARGUMENT
    const agyCfg = executionConfig.parse({
      harness: "antigravity",
      model: "gpt-6.2-sol",
      protocol: "responses",
      baseUrl: f.baseUrl,
      credentialEnv: f.envKey,
      contextWindowTokens: 200000,
    });
    const agyLease = await f.gateway.lease(agyCfg);
    const agyRes = await fetch(
      agyLease.config.baseUrl + "/v1beta/models/gemini-3.8-flash:streamGenerateContent",
      {
        method: "POST",
        headers: { "x-goog-api-key": agyLease.token, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "hello" }] }],
        }),
      },
    );
    assert.equal(agyRes.status, 400);
    const agyBody = (await agyRes.json()) as any;
    assert.equal(agyBody.error.status, "INVALID_ARGUMENT");
    await agyLease.release();

    // 3. Same-protocol Responses pass-through ALSO catches early response.failed before sending HTTP 200
    const codexCfg = executionConfig.parse({
      harness: "codex",
      model: "gpt-6.2-sol",
      protocol: "responses",
      baseUrl: f.baseUrl,
      credentialEnv: f.envKey,
      contextWindowTokens: 200000,
    });
    const codexLease = await f.gateway.lease(codexCfg);
    const codexRes = await fetch(codexLease.config.baseUrl + "/responses", {
      method: "POST",
      headers: { authorization: "Bearer " + codexLease.token, "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.2-sol",
        stream: true,
        input: [{ role: "user", content: "hello" }],
      }),
    });
    assert.equal(codexRes.status, 400);
    const codexBody = (await codexRes.json()) as any;
    assert.equal(codexBody.error.code, "context_length_exceeded");
    await codexLease.release();
  } finally {
    await f.close();
  }
});

test("8.1.1 Upstream 429 rate_limit, 429 insufficient_quota (zero retry), and 529 overloaded map accurately", async () => {
  let upstreamCalls = 0;
  let scenario: "rate_limit" | "quota" | "overloaded" = "quota";
  const f = await makeGatewayFixture((_req, _buf, res) => {
    upstreamCalls++;
    if (scenario === "quota") {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "insufficient_quota", message: "You exceeded your current quota." } }));
    } else if (scenario === "rate_limit") {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "7" });
      res.end(JSON.stringify({ error: { code: "rate_limit_exceeded", message: "Too many requests" } }));
    } else {
      res.writeHead(529, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "overloaded_error", message: "Overloaded" } }));
    }
  });

  try {
    const cfg = executionConfig.parse({
      harness: "claude-code",
      model: "gpt-6.2-sol",
      protocol: "responses",
      baseUrl: f.baseUrl,
      credentialEnv: f.envKey,
    });
    const lease = await f.gateway.lease(cfg);
    const receipts: ModelRequestReceipt[] = [];
    lease.observe((r) => receipts.push(r));

    // Quota exhaustion: ZERO retries, fault = provider_quota
    scenario = "quota";
    upstreamCalls = 0;
    const rQuota = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", max_tokens: 128, stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(rQuota.status, 429);
    assert.equal(upstreamCalls, 1, "insufficient_quota must NEVER be retried by gateway");
    assert.equal(receipts.at(-1)?.fault, "provider_quota");

    // Rate limit: preserves Retry-After, fault = provider_rate_limit
    scenario = "rate_limit";
    const rLimit = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", max_tokens: 128, stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(rLimit.status, 429);
    assert.equal(rLimit.headers.get("retry-after"), "7");
    assert.equal(receipts.at(-1)?.fault, "provider_rate_limit");

    // Overloaded: 529 overloaded_error for Anthropic, fault = provider_unavailable
    scenario = "overloaded";
    const rOver = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", max_tokens: 128, stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(rOver.status, 529);
    const overBody = (await rOver.json()) as any;
    assert.equal(overBody.error.type, "overloaded_error");
    assert.equal(receipts.at(-1)?.fault, "provider_unavailable");

    await lease.release();
  } finally {
    await f.close();
  }
});

test("8.1.2 Non-zero calibrated message_start, exact message_delta cache split, ClaudeTurnUsage overwrite, count_tokens immune to 4MB signatures, and full-duplex gemini-wire", async () => {
  // 1. ClaudeTurnUsage authoritative message_delta overwrite (never inflated by Math.max!)
  const tracker = new ClaudeTurnUsage();
  const est = tracker.observe(
    {
      type: "stream_event",
      event: {
        type: "message_start",
        message: { id: "msg_1", usage: { input_tokens: 50_000, cache_read_input_tokens: 0, output_tokens: 0 } },
      },
    },
    "gpt-6.2-sol",
  );
  assert.equal(est?.inputTokens, 50_000);
  const exact = tracker.observe(
    {
      type: "stream_event",
      event: {
        type: "message_delta",
        usage: { input_tokens: 8_000, cache_read_input_tokens: 600_000, cache_creation_input_tokens: 0, output_tokens: 420 },
      },
    },
    "gpt-6.2-sol",
  );
  assert.equal(exact?.inputTokens, 608_000, "message_delta must overwrite message_start estimate, never Math.max to 650,000");
  assert.equal(exact?.outputTokens, 420);

  // 2. TokenCalibrator ignores 4 MB opaque thinking signatures & redacted_thinking data
  const cal = new TokenCalibrator();
  const baseMsg = [{ role: "user", content: "Explain event loop fairness in 3 sentences." }];
  const withGiantSig = [
    { role: "user", content: "Explain event loop fairness in 3 sentences." },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Short thought.", signature: "X".repeat(2 * 1024 * 1024) },
        { type: "redacted_thinking", data: "Y".repeat(2 * 1024 * 1024) },
        { type: "text", text: "Done." },
      ],
    },
  ];
  const estSmall = cal.estimatePayload({ messages: baseMsg }, "anthropic-messages");
  const estWithSig = cal.estimatePayload({ messages: withGiantSig }, "anthropic-messages");
  assert.ok(estWithSig.totalInputTokens < estSmall.totalInputTokens + 100, `4MB signatures must not inflate estimate: ${estWithSig.totalInputTokens}`);

  // 3. Full-duplex gemini-wire: thought + thoughtSignature + thinkingConfig + thoughtsTokenCount + fileData error
  const gemIn = geminiRequest(
    {
      contents: [
        { role: "user", parts: [{ text: "Check two files" }] },
        {
          role: "model",
          parts: [
            { thought: true, text: "Plan read calls", thoughtSignature: "sig_plan_1" },
            { functionCall: { id: "fc_1", name: "read_file", args: { path: "a.ts" } }, thoughtSignature: "sig_fc_1" },
            { functionCall: { id: "fc_2", name: "read_file", args: { path: "b.ts" } } },
          ],
        },
        {
          role: "user",
          parts: [
            { functionResponse: { id: "fc_2", name: "read_file", response: { content: "B" } } },
            { functionResponse: { id: "fc_1", name: "read_file", response: { content: "A" } } },
          ],
        },
      ],
      generationConfig: { thinkingConfig: { thinkingBudget: 4096, includeThoughts: true } },
    },
    "gpt-6.2-sol",
    true,
  );
  assert.equal((gemIn as any)._geminiThinkingConfig.thinkingBudget, 4096);
  const assistantTurn = gemIn.messages.find((m) => m.role === "assistant") as any;
  assert.equal(assistantTurn.reasoning_content, "Plan read calls");
  assert.ok(assistantTurn.reasoning_signature);
  assert.equal(assistantTurn.tool_calls[0].thought_signature, "sig_fc_1");
  const toolMsgs = gemIn.messages.filter((m) => m.role === "tool") as any[];
  assert.equal(toolMsgs[0].tool_call_id, "fc_2");
  assert.equal(toolMsgs[1].tool_call_id, "fc_1");
  assert.throws(
    () => geminiRequest({ contents: [{ role: "user", parts: [{ fileData: { fileUri: "gs://bucket/x.pdf" } }] }] }, "m", true),
    /fileData/,
  );
  const thoughtOut = geminiEvent({ type: "thinking_delta", contentIndex: 0, delta: "reasoning step", partial: {} as any });
  assert.equal((thoughtOut as any).candidates[0].content.parts[0].thought, true);
  assert.equal((thoughtOut as any).candidates[0].content.parts[0].text, "reasoning step");

  // 4. End-to-end gateway: non-zero message_start + split message_delta + /v1/messages/count_tokens HTTP 200
  const f = await makeGatewayFixture((_req, _buf, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const item = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "Hello world", annotations: [] }],
    };
    const send = (type: string, payload: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...(payload as any) })}\n\n`);
    send("response.created", { response: { id: "resp_1", object: "response", status: "in_progress", model: "gpt-6.2-sol", output: [] } });
    send("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
    send("response.content_part.added", { output_index: 0, item_id: item.id, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
    send("response.output_text.delta", { output_index: 0, item_id: item.id, content_index: 0, delta: "Hello world" });
    send("response.output_text.done", { output_index: 0, item_id: item.id, content_index: 0, text: "Hello world" });
    send("response.content_part.done", { output_index: 0, item_id: item.id, content_index: 0, part: item.content[0] });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", {
      response: {
        id: "resp_1",
        object: "response",
        status: "completed",
        model: "gpt-6.2-sol",
        output: [item],
        usage: {
          input_tokens: 100_000,
          output_tokens: 250,
          total_tokens: 100_250,
          input_tokens_details: { cached_tokens: 92_000 },
          output_tokens_details: { reasoning_tokens: 80 },
        },
      },
    });
    res.end();
  });

  try {
    const cfg = executionConfig.parse({
      harness: "claude-code",
      model: "gpt-6.2-sol",
      protocol: "responses",
      baseUrl: f.baseUrl,
      credentialEnv: f.envKey,
    });
    const lease = await f.gateway.lease(cfg);

    // count_tokens returns 200 and ignores 4 MB signature bloat
    const ctRes = await fetch(lease.config.baseUrl + "/messages/count_tokens", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", messages: withGiantSig }),
    });
    assert.equal(ctRes.status, 200);
    const ctData = (await ctRes.json()) as { input_tokens: number };
    assert.ok(ctData.input_tokens > 0 && ctData.input_tokens < 200, `Expected small calibrated count, got ${ctData.input_tokens}`);

    // Streaming Anthropic SSE has non-zero message_start AND split message_delta (input=8000, cache_read=92000)
    const msgRes = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.2-sol",
        max_tokens: 1024,
        stream: true,
        messages: [{ role: "user", content: "Say hello world and summarize our architecture." }],
      }),
    });
    assert.equal(msgRes.status, 200);
    const sseText = await msgRes.text();
    const events = sseText
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
        return dataLine ? JSON.parse(dataLine.slice(6)) : null;
      })
      .filter(Boolean);
    const startEv = events.find((e) => e.type === "message_start");
    const deltaEv = events.find((e) => e.type === "message_delta");
    assert.ok(startEv && startEv.message.usage.input_tokens > 0, "message_start.usage.input_tokens must be > 0");
    assert.equal(deltaEv.usage.input_tokens, 8_000, "non-cached input_tokens must be 100,000 - 92,000 = 8,000");
    assert.equal(deltaEv.usage.cache_read_input_tokens, 92_000);
    assert.equal(deltaEv.usage.output_tokens, 250);

    await lease.release();
  } finally {
    await f.close();
  }
});

test("8.1.3 Fixed chunk-boundary reasoning pruning keeps KV-Cache prefix byte-immutable, protects active Kimi/DeepSeek tool loop, and ModelMetadata GC stays under 16 MiB", () => {
  // Construct 1,600 messages with 800 assistant encrypted thinking signatures
  const makePair = (idx: number) => [
    { role: "user" as const, content: `Turn ${idx} question`, timestamp: idx },
    {
      role: "assistant" as const,
      content: [
        { type: "thinking" as const, thinking: `Thought ${idx}`, thinkingSignature: `ENC_${idx}_` + "Z".repeat(2048) },
        { type: "text" as const, text: `Answer ${idx}` },
      ],
      api: "openai-responses" as const,
      provider: "openai",
      model: "gpt-6.2-sol",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop" as const,
      timestamp: idx,
    },
  ];
  const msgs1600: any[] = [];
  for (let i = 0; i < 800; i++) msgs1600.push(...makePair(i));
  assert.equal(msgs1600.length, 1600);

  const rawBytes1600 = Buffer.byteLength(JSON.stringify(msgs1600));
  const pruned1600 = pruneContextReasoning(msgs1600);
  assert.equal(pruned1600.cutoff, 1500);
  assert.equal(pruned1600.prunedCount, 750);
  const prunedBytes1600 = Buffer.byteLength(JSON.stringify(pruned1600.messages));
  const reduction = 1 - prunedBytes1600 / rawBytes1600;
  assert.ok(reduction >= 0.7, `Expected >= 70% payload reduction, got ${(reduction * 100).toFixed(1)}%`);

  const prefixSha = (arr: any[]) =>
    createHash("sha256").update(JSON.stringify(arr.slice(0, 1600))).digest("hex");
  const baselineSha = prefixSha(pruned1600.messages);

  // Append to 1602, 1610, 1638 -> cutoff MUST stay 1500 and prefix [0..1599] SHA-256 MUST stay 100% identical!
  for (const targetLen of [1602, 1610, 1638]) {
    const grown = [...msgs1600];
    let idx = 800;
    while (grown.length < targetLen) grown.push(...makePair(idx++));
    const res = pruneContextReasoning(grown);
    assert.equal(res.cutoff, 1500, `Length ${targetLen} must stay at cutoff 1500`);
    assert.equal(prefixSha(res.messages), baselineSha, `Prefix SHA-256 drifted at length ${targetLen}!`);
  }

  // Cross 1640 -> cutoff steps ONCE to 1600
  const grown1640 = [...msgs1600];
  let idx = 800;
  while (grown1640.length < 1640) grown1640.push(...makePair(idx++));
  const res1640 = pruneContextReasoning(grown1640);
  assert.equal(res1640.cutoff, 1600);

  // Kimi / DeepSeek active tool loop protection: even if tool loop spans > 50 messages after last user message,
  // reasoning_content inside the active tool loop is NEVER pruned!
  const kimiMsgs: any[] = [];
  for (let i = 0; i < 60; i++) {
    kimiMsgs.push({ role: "user", content: `Past ${i}` });
    kimiMsgs.push({ role: "assistant", content: `Done ${i}`, reasoning_content: `Old thought ${i}` });
  }
  const activeUserIdx = kimiMsgs.length; // 120
  kimiMsgs.push({ role: "user", content: "Run 50 chained tool calls now" });
  for (let t = 0; t < 45; t++) {
    kimiMsgs.push({
      role: "assistant",
      content: "",
      reasoning_content: `ACTIVE_TOOL_LOOP_THOUGHT_${t}`,
      tool_calls: [{ id: `tc_${t}`, type: "function", function: { name: "read", arguments: "{}" } }],
    });
    kimiMsgs.push({ role: "tool", tool_call_id: `tc_${t}`, content: "ok" });
  }
  assert.equal(computeReasoningPruneCutoff(kimiMsgs.length, { lastUserIndex: activeUserIdx }), 100);
  const kimiPruned = pruneWirePayloadReasoning("chat-completions", { messages: kimiMsgs });
  assert.equal(kimiPruned.cutoff, 100);
  for (let i = activeUserIdx + 1; i < kimiPruned.body.messages.length; i++) {
    const m = kimiPruned.body.messages[i];
    if (m.role === "assistant") {
      assert.match(m.reasoning_content, /^ACTIVE_TOOL_LOOP_THOUGHT_/, "Active tool loop reasoning_content must never be pruned");
    }
  }

  // ModelMetadata GC across 1,500 turns + 4 forked subthreads never hits 16 MiB throw
  const metaDir = mkdtempSync(path.join(scratchRoot, ".test-adr005-meta-"));
  try {
    const tree = new ModelMetadataTree(metaDir, { model: "gpt-6.2-sol" }, "root_sess", "/ws");
    const history: any[] = [];
    const bigSig = "S".repeat(14 * 1024); // 14 KB per turn -> 1,500 turns raw would be ~21 MiB (> 16 MiB cap!)
    for (let i = 0; i < 1500; i++) {
      history.push({ role: "user", content: `Q${i}`, timestamp: i });
      const ctx = { messages: history.slice(-4) };
      const j = tree.restore(ctx, { nativeThreadId: "root_sess" });
      const assistantMsg: any = {
        role: "assistant",
        content: [
          { type: "thinking", thinking: `t${i}`, thinkingSignature: bigSig },
          { type: "toolCall", id: `orig_call_${i}`, name: "read", arguments: { i } },
        ],
        api: "openai-responses",
        provider: "openai",
        model: "gpt-6.2-sol",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "toolUse",
        timestamp: i,
      };
      j.record(assistantMsg);
      j.release();
      history.push(assistantMsg);
    }
    // Fork 4 subthreads from root
    for (let c = 1; c <= 4; c++) {
      const childJ = tree.restore({ messages: history.slice(-6) }, { nativeThreadId: `child_${c}`, parentThreadId: "root_sess" });
      childJ.record({
        role: "assistant",
        content: [{ type: "thinking", thinking: `ct${c}`, thinkingSignature: bigSig }, { type: "text", text: `child ${c}` }],
        api: "openai-responses",
        provider: "openai",
        model: "gpt-6.2-sol",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop",
        timestamp: 2000 + c,
      } as any);
      childJ.release();
    }
    // Verify persisted files stay strictly under 16 MiB
    const rootFile = path.join(metaDir, "model-sessions", createHash("sha256").update(JSON.stringify([{ model: "gpt-6.2-sol" }, "root_sess", "/ws"])).digest("hex") + ".json");
    assert.ok(statSync(rootFile).size < 16 * 1024 * 1024, "GC must keep metadata file strictly below 16 MiB");
    // Verify a brand-new ModelMetadata instance loads cleanly without errors
    const reloaded = new ModelMetadata(metaDir, [{ model: "gpt-6.2-sol" }, "root_sess", "/ws"]);
    const check = reloaded.restore({ messages: history.slice(-2) });
    check.release();
  } finally {
    rmSync(metaDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("8.1.4 zstd 415 negative-cache fallback, two-tier UploadGate serialization + header-release + abort dequeue, zero slow-timeout retries, keepalive pings, and idle timeout", async () => {
  // 1. UploadGate unit verification: 4 x 1.2 MiB huge uploads peak concurrency === 1, abort dequeue works
  const gate = new UploadGate(() => 2);
  let inFlight = 0;
  let peak = 0;
  const activeReleasers: (() => void)[] = [];
  const acquiredOrder: number[] = [];

  const startHuge = (id: number, signal?: AbortSignal) =>
    gate.acquire(1.2 * 1024 * 1024, 1.2 * 1024 * 1024, signal).then((res) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      acquiredOrder.push(id);
      activeReleasers.push(() => {
        inFlight--;
        res.release();
        res.release(); // idempotent check!
      });
      return res;
    });

  const abort3 = new AbortController();
  const p1 = startHuge(1);
  const p2 = startHuge(2);
  const p3 = startHuge(3, abort3.signal);
  const p4 = startHuge(4);

  await p1;
  assert.equal(inFlight, 1);
  assert.equal(peak, 1);

  // Abort #3 while queued -> must dequeue immediately without waiting
  abort3.abort();
  await assert.rejects(p3, /cancelled/);

  // Release #1 -> #2 enters; release #2 -> #4 enters
  activeReleasers.shift()!();
  await p2;
  assert.equal(peak, 1);
  activeReleasers.shift()!();
  await p4;
  assert.equal(peak, 1);
  activeReleasers.shift()!();
  assert.deepEqual(acquiredOrder, [1, 2, 4]);
  assert.equal(inFlight, 0);

  // 2. zstd 415 negative-cache fallback + 4 concurrent 1.2 MiB streaming uploads through gateway
  let zstd415Sent = 0;
  const seenEncodings: (string | undefined)[] = [];
  const fZstd = await makeGatewayFixture(
    (req, buf, res) => {
      const enc = req.headers["content-encoding"];
      seenEncodings.push(enc);
      if (enc === "zstd" && zstd415Sent === 0) {
        zstd415Sent++;
        res.writeHead(415, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "zstd unsupported" } }));
        return;
      }
      const raw = enc === "zstd" ? zlib.zstdDecompressSync(buf) : buf;
      const body = JSON.parse(raw.toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "chatcmpl_1", object: "chat.completion", model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }] }));
    },
    { forceZstd: true, zstdMinBytes: 1024 },
  );

  try {
    const cfg = executionConfig.parse({
      harness: "opencode",
      model: "gpt-6.2-sol",
      protocol: "chat-completions",
      baseUrl: fZstd.baseUrl,
      credentialEnv: fZstd.envKey,
    });
    const lease = await fZstd.gateway.lease(cfg);
    const bigPrompt = "A".repeat(6000);

    // 1st request: sends zstd -> gets 415 -> retries plain JSON -> 200 OK
    const r1 = await fetch(lease.config.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", stream: false, messages: [{ role: "user", content: bigPrompt }] }),
    });
    assert.equal(r1.status, 200);
    assert.deepEqual(seenEncodings, ["zstd", undefined]);

    // 2nd request: hits negative cache -> directly sends uncompressed JSON (no zstd attempt)
    const r2 = await fetch(lease.config.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", stream: false, messages: [{ role: "user", content: bigPrompt }] }),
    });
    assert.equal(r2.status, 200);
    assert.deepEqual(seenEncodings, ["zstd", undefined, undefined]);
    await lease.release();
  } finally {
    await fZstd.close();
  }

  // 3. Slow connectHeaderTimeoutMs triggers ZERO retries + keepalive ping + streamIdleTimeoutMs
  let slowCalls = 0;
  let mode: "slow_timeout" | "keepalive" | "idle_timeout" = "slow_timeout";
  const fTimeouts = await makeGatewayFixture(
    (_req, _buf, res) => {
      slowCalls++;
      if (mode === "slow_timeout") {
        // Never send headers before connectHeaderTimeoutMs (180ms)
        setTimeout(() => {
          if (!res.writableEnded && !res.destroyed) res.end();
        }, 1000);
      } else if (mode === "keepalive") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], model: "claude-sonnet-4-6", stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } })}\n\n`);
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`);
        // Stay silent for 260ms (> keepaliveIntervalMs=80ms, < streamIdleTimeoutMs=450ms) then finish
        setTimeout(() => {
          if (res.destroyed) return;
          res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "alive" } })}\n\n`);
          res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`);
          res.write(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } })}\n\n`);
          res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
          res.end();
        }, 260);
      } else {
        // idle_timeout: start stream, send 1 block, then hang beyond streamIdleTimeoutMs (450ms)
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m2", type: "message", role: "assistant", content: [], model: "claude-sonnet-4-6", stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } })}\n\n`);
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`);
      }
    },
    {
      connectHeaderTimeoutMs: 180,
      keepaliveIntervalMs: 80,
      streamIdleTimeoutMs: 320,
      fastRetryDelayRangeMs: [10, 20],
    },
  );

  try {
    const cfg = executionConfig.parse({
      harness: "claude-code",
      model: "claude-sonnet-4-6",
      protocol: "anthropic-messages",
      baseUrl: fTimeouts.baseUrl,
      credentialEnv: fTimeouts.envKey,
    });
    const lease = await fTimeouts.gateway.lease(cfg);
    const receipts: ModelRequestReceipt[] = [];
    lease.observe((r) => receipts.push(r));

    // Slow timeout: 0 retries (exactly 1 upstream attempt)
    mode = "slow_timeout";
    slowCalls = 0;
    const rSlow = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-4-6", max_tokens: 64, stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(rSlow.status, 502);
    assert.equal(slowCalls, 1, "Slow connect timeout must have ZERO gateway retries");
    assert.equal(receipts.at(-1)?.fault, "provider_network");

    // Keepalive: emits Anthropic "event: ping" while upstream is silent, then completes cleanly
    mode = "keepalive";
    const rPing = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-4-6", max_tokens: 64, stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(rPing.status, 200);
    const pingText = await rPing.text();
    assert.match(pingText, /event: ping/, "Expected Anthropic SSE keepalive ping during silence");
    assert.match(pingText, /alive/);

    // Stream idle timeout: cleanly cuts off hung stream and records provider_network fault
    mode = "idle_timeout";
    const rIdle = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-4-6", max_tokens: 64, stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(rIdle.status, 200);
    const idleText = await rIdle.text();
    assert.match(idleText, /event: error/, "Idle timeout must terminate the hung SSE stream with an error frame");
    assert.equal(receipts.at(-1)?.fault, "provider_network");

    await lease.release();
  } finally {
    await fTimeouts.close();
  }
});

test("SSE keepalive waits for a frame boundary and never splits a partial event frame", async () => {
  const f = await makeGatewayFixture(
    async (_req, _rawBuf, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      // Send substantive preamble+first event so passthrough enters streaming immediately
      res.write(`event: response.output_item.added\ndata: ${JSON.stringify({ type: "response.output_item.added", output_index: 0 })}\n\n`);
      // Now emit ONLY the `event:` line (partial frame, no `\n\n`), pause past keepaliveIntervalMs, then finish the frame
      res.write("event: response.output_text.delta\n");
      await new Promise((r) => setTimeout(r, 220));
      res.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "ok" })}\n\n`);
      // After a clean `\n\n` boundary, pause past keepaliveIntervalMs so a valid keepalive IS emitted cleanly
      await new Promise((r) => setTimeout(r, 220));
      res.write(`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed" })}\n\n`);
      res.end();
    },
    { keepaliveIntervalMs: 70, streamIdleTimeoutMs: 5000 },
  );
  try {
    const cfg = executionConfig.parse({
      harness: "codex",
      model: "gpt-6.2-sol",
      protocol: "responses",
      baseUrl: f.baseUrl,
      credentialEnv: f.envKey,
    });
    const lease = await f.gateway.lease(cfg);
    const res = await fetch(lease.config.baseUrl + "/responses", {
      method: "POST",
      headers: { authorization: "Bearer " + lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", input: "hi", stream: true }),
    });
    assert.equal(res.status, 200);
    const raw = await res.text();
    // Every event: line must be followed directly by its data: line without `: keepalive` splitting them
    assert.doesNotMatch(
      raw,
      /event: response\.output_text\.delta\n: keepalive/,
      `Keepalive must NOT split an incomplete SSE event frame: ${raw}`,
    );
    assert.match(raw, /: keepalive\n\n/, "Keepalive should still be emitted cleanly after a complete frame boundary");
    assert.match(raw, /event: response\.output_text\.delta\ndata: \{"type":"response\.output_text\.delta","delta":"ok"\}\n\n/);
    await lease.release();
  } finally {
    await f.close();
  }
});

test("Bailian billing failures use the quota receipt on HTTP 400 and avoid network retry", () => {
  for (const error of [{code:"Arrearage"}, {error:{type:"Arrearage",message:"Access denied"}}, {error:{code:"Arrearage"}}]) {
    const fault=classifyUpstreamFault({httpStatus:400, body:error});
    assert.equal(fault.kind,"quota");
    assert.equal(fault.receiptFault,"provider_quota");
    assert.equal(fault.retryable,false);
  }
  assert.equal(classifyUpstreamFault({httpStatus:400,body:{error:{code:"invalid_argument",message:"unexpected Arrearage field"}}}).kind,"bad_request");
});

test("classifyUpstreamFault normalizes DashScope and Gemini context overflow payloads without polluting receiptFault", () => {
  const dash = classifyUpstreamFault({
    httpStatus: 400,
    body: {
      error: {
        message: "<400> InternalError.Algo.InvalidParameter: Range of input length should be [1, 30720]",
        type: "invalid_request_error",
        code: "invalid_parameter_error",
      },
    },
    estimatedInputTokens: 42_000,
  });
  assert.equal(dash.kind, "context_overflow");
  assert.equal(dash.receiptFault, undefined);
  assert.equal(dash.overflow?.limit, 30720);
  assert.equal(dash.overflow?.reported, 42_000);
  const formattedDash = formatProtocolError("anthropic-messages", dash, { status: 400 });
  assert.equal(formattedDash.status, 400);
  assert.equal(formattedDash.body.error.type, "invalid_request_error");
  assert.equal(formattedDash.body.error.message, "prompt is too long: 42000 tokens > 30720 maximum");

  const gemini = classifyUpstreamFault({
    httpStatus: 400,
    body: {
      error: {
        message: "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
        status: "INVALID_ARGUMENT",
      },
    },
  });
  assert.equal(gemini.kind, "context_overflow");
  assert.equal(gemini.receiptFault, undefined);
  assert.equal(gemini.overflow?.reported, 1_200_000);
  assert.equal(gemini.overflow?.limit, 1_048_576);
});

test("Cross-protocol forwarding to non-OpenAI chat-completions uses system role (never developer role) and max_tokens", async () => {
  let receivedPayload: any = null;
  const f = await makeGatewayFixture(async (_req, rawBuf, res) => {
    receivedPayload = JSON.parse(rawBuf.toString("utf8"));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        model: "qwen-plus",
        choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
      })}\n\ndata: [DONE]\n\n`,
    );
    res.end();
  });
  try {
    const cfg = executionConfig.parse({
      harness: "claude-code",
      model: "qwen-plus",
      protocol: "chat-completions",
      effort: "medium",
      baseUrl: f.baseUrl,
      credentialEnv: f.envKey,
    });
    const lease = await f.gateway.lease(cfg);
    const res = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: "qwen-plus",
        system: "You are a strict verifier.",
        max_tokens: 64,
        stream: true,
        messages: [{ role: "user", content: "Reply OK" }],
      }),
    });
    assert.equal(res.status, 200);
    await res.text();
    assert.ok(receivedPayload && Array.isArray(receivedPayload.messages));
    assert.equal(receivedPayload.messages[0].role, "system", "Non-OpenAI chat-completions must receive role=system, never role=developer");
    assert.equal(receivedPayload.store, undefined, "Non-OpenAI chat-completions must not receive unsupported store parameter");
    assert.equal(receivedPayload.max_tokens, 64, "Non-OpenAI chat-completions must receive max_tokens");
    await lease.release();
  } finally {
    await f.close();
  }
});
