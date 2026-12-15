import { scratchRoot } from "../helpers/scratch.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import {
  applyCapabilityProfilePayload,
  clampModelEffort,
  resolveModelCapabilityProfile,
} from "@team/contracts/model-capabilities";
import { harnessManifest } from "@team/contracts/harness-catalog";
import { rememberAccountWindows, resolveContextWindow } from "../../src/runtime/context/context-window.js";
import { ModelGateway } from "../../src/runtime/models/model-gateway.js";
import {
  effectiveNativeMode,
  executionCompatibility,
  modelRouteIssues,
  supportsPiSubspaces,
} from "../../src/runtime/models/model-routing.js";
import { executionConfig } from "../../src/runtime/core/validation.js";
import type { ModelRequestReceipt } from "../../src/runtime/core/types.js";

test("8.1.5 ModelCapabilityProfile effort clamping, dialects, Kimi forced temperature, Qwen thinking_budget, Anthropic effort unlock, and 85% safe context ceiling", () => {
  // 1. OpenAI mandatory reasoning (gpt-6.2-sol): clamps none/minimal/thinking.disabled -> low, ceiling 925k, 85% auto-compact
  const solCfg = executionConfig.parse({
    harness: "claude-code",
    model: "gpt-6.2-sol",
    protocol: "responses",
    chatgptAccountId: "11111111-1111-4111-8111-111111111111",
    effort: null,
  });
  const solProfile = resolveModelCapabilityProfile(solCfg);
  assert.equal(solProfile.supportsDisableThinking, false);
  assert.equal(solProfile.supportsZstdRequest, true);
  assert.equal(solProfile.supportsPromptCacheKey, true);
  assert.equal(solProfile.safeContextCeilingTokens, 925_000);
  assert.equal(solProfile.safeAutoCompactRatio, 0.85);
  assert.equal(clampModelEffort(solProfile, "none"), "low");
  assert.equal(clampModelEffort(solProfile, "minimal"), "low");
  assert.equal(clampModelEffort(solProfile, null, { thinkingDisabled: true }), "low");
  assert.equal(clampModelEffort(solProfile, "ultra"), "xhigh");

  const solPayload: Record<string, any> = { model: "gpt-6.2-sol", input: [] };
  applyCapabilityProfilePayload(solPayload, solProfile, solCfg, "responses", { thinking: { type: "disabled" } });
  assert.equal(solPayload.reasoning?.effort, "low", "thinking.disabled on gpt-6.2-sol must clamp to low");

  // Simulate an upstream /models catalog advertising 1,050,000 -> must clamp to 925,000 safe ceiling!
  rememberAccountWindows(solCfg.chatgptAccountId!, [
    { slug: "gpt-6.2-sol", context_window: 1_050_000, max_context_window: 1_050_000, effective_context_window_percent: 95 },
  ]);
  const solWin = resolveContextWindow(solCfg, "auto")!;
  assert.equal(solWin.rawTokens, 925_000, "auto rawTokens must clamp 1.05M to 925k safe ceiling");
  assert.equal(solWin.safeAutoCompactRatio, 0.85);
  assert.equal(solWin.autoCompactTokens, Math.floor(925_000 * 0.85));

  const solWin1m = resolveContextWindow(solCfg, "1m")!;
  assert.equal(solWin1m.rawTokens, 925_000, "1m preset on gpt-6.2-sol must clamp to 925k safe ceiling");
  assert.equal(solWin1m.autoCompactTokens, Math.floor(925_000 * 0.85));

  const solWin128 = resolveContextWindow(solCfg, "128k")!;
  assert.equal(solWin128.rawTokens, 128_000);
  assert.equal(solWin128.autoCompactTokens, Math.floor(128_000 * 0.85));

  // 2. Qwen family & legacy thinkingFormat="qwen" -> enable_thinking + thinking_budget
  const qwenCfg = executionConfig.parse({
    harness: "opencode",
    model: "qwen3-coder-plus",
    protocol: "chat-completions",
    baseUrl: "https://dashscope.example.test/v1",
    credentialEnv: "DASHSCOPE_API_KEY",
    effort: "high",
  });
  const qwenProfile = resolveModelCapabilityProfile(qwenCfg);
  assert.equal(qwenProfile.dialect, "qwen-chat");
  assert.equal(qwenProfile.preserveReasoningContentInToolLoop, true);
  const qwenPayload: Record<string, any> = { model: "qwen3-coder-plus", messages: [] };
  applyCapabilityProfilePayload(qwenPayload, qwenProfile, qwenCfg, "chat-completions");
  assert.equal(qwenPayload.enable_thinking, true);
  assert.equal(qwenPayload.thinking_budget, 24576);

  const legacyQwen = resolveModelCapabilityProfile({
    model: "custom-model",
    protocol: "chat-completions",
    thinkingFormat: "qwen",
  });
  assert.equal(legacyQwen.dialect, "qwen-chat");

  // 3. Kimi K2.5 thinking -> forced temperature = 1.0
  const kimiCfg = executionConfig.parse({
    harness: "pi",
    model: "kimi-k2.5-thinking",
    protocol: "chat-completions",
    baseUrl: "https://api.moonshot.example.test/v1",
    credentialEnv: "MOONSHOT_API_KEY",
    effort: "high",
  });
  const kimiProfile = resolveModelCapabilityProfile(kimiCfg);
  assert.equal(kimiProfile.dialect, "kimi-chat");
  assert.equal(kimiProfile.forcedTemperature, 1.0);
  assert.equal(kimiProfile.preserveReasoningContentInToolLoop, true);
  const kimiPayload: Record<string, any> = { model: "kimi-k2.5-thinking", messages: [], temperature: 0.2 };
  applyCapabilityProfilePayload(kimiPayload, kimiProfile, kimiCfg, "chat-completions");
  assert.equal(kimiPayload.temperature, 1.0);
  assert.equal(kimiPayload.reasoning_effort, "high");

  // 4. DeepSeek Chat Completions strips conflicting `thinking` object
  const dsCfg = executionConfig.parse({
    harness: "codex",
    model: "deepseek-v4-pro",
    protocol: "chat-completions",
    baseUrl: "https://api.deepseek.com/v1",
    credentialEnv: "DEEPSEEK_API_KEY",
    effort: "high",
  });
  const dsPayload: Record<string, any> = { model: "deepseek-v4-pro", thinking: { type: "disabled" } };
  applyCapabilityProfilePayload(dsPayload, resolveModelCapabilityProfile(dsCfg), dsCfg, "chat-completions");
  assert.equal(dsPayload.thinking, undefined);
  assert.equal(dsPayload.reasoning_effort, "high");

  // 5. Anthropic protocol effort is NO LONGER blocked (ADR-005 §3.1.2)
  const anthropicCfg = executionConfig.parse({
    harness: "codex",
    model: "claude-sonnet-4-6",
    protocol: "anthropic-messages",
    baseUrl: "https://api.anthropic.example.test",
    credentialEnv: "ANTHROPIC_API_KEY",
    effort: "high",
  });
  assert.deepEqual(modelRouteIssues(anthropicCfg), []);
  assert.deepEqual(executionCompatibility(anthropicCfg), []);
  const claudePayload: Record<string, any> = { model: "claude-sonnet-4-6", messages: [] };
  applyCapabilityProfilePayload(claudePayload, resolveModelCapabilityProfile(anthropicCfg), anthropicCfg, "anthropic-messages");
  assert.deepEqual(claudePayload.thinking, { type: "enabled" });
  assert.equal(claudePayload.output_config?.effort, "high");
});

test("8.1.5 Multi-role cross-connection routing, unauthorized rejection, secondary ChatGPT disconnect revocation, and Antigravity 3-role Gemini aliases", async () => {
  const dir = mkdtempSync(path.join(scratchRoot, ".test-adr005-p2-"));
  const received: { url: string; auth: string; body: any }[] = [];
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(ch as Buffer);
    const raw = Buffer.concat(chunks);
    const buf = req.headers["content-encoding"] === "zstd" ? zlib.zstdDecompressSync(raw) : raw;
    const body = JSON.parse(buf.toString("utf8"));
    received.push({ url: req.url ?? "", auth: String(req.headers.authorization ?? req.headers["x-api-key"] ?? ""), body });

    if ((req.url ?? "").includes("/chat/completions")) {
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ id: "chatcmpl_1", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: `from:${body.model}` }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: "chatcmpl_1", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "chatcmpl_1",
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: `from:${body.model}` } }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      }));
      return;
    }
    // Responses SSE
    res.writeHead(200, { "content-type": "text/event-stream" });
    const item = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: `from:${body.model}`, annotations: [] }],
    };
    const send = (t: string, p: any) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...p })}\n\n`);
    send("response.created", { response: { id: "r1", object: "response", status: "in_progress", model: body.model, output: [] } });
    send("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
    send("response.content_part.added", { output_index: 0, item_id: item.id, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
    send("response.output_text.delta", { output_index: 0, item_id: item.id, content_index: 0, delta: `from:${body.model}` });
    send("response.output_text.done", { output_index: 0, item_id: item.id, content_index: 0, text: `from:${body.model}` });
    send("response.content_part.done", { output_index: 0, item_id: item.id, content_index: 0, part: item.content[0] });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", {
      response: {
        id: "r1", object: "response", status: "completed", model: body.model, output: [item],
        usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
      },
    });
    res.end();
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const port = (upstream.address() as { port: number }).port;
  const upstreamBase = `http://127.0.0.1:${port}/v1`;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const s = String(input);
    if (s.startsWith("https://api.openai.com/v1")) {
      return origFetch(s.replace("https://api.openai.com/v1", upstreamBase), init);
    }
    return origFetch(input, init);
  };
  process.env.ADR005_UTIL_KEY = "util-secret-key";

  const gateway = new ModelGateway(dir);
  const acc1 = "11111111-1111-4111-8111-111111111111";
  const acc2 = "22222222-2222-4222-8222-222222222222";
  gateway.accounts.accessToken = async (id) => (id === acc1 ? "oauth-primary-token" : "oauth-subagent-token");
  gateway.accounts.signOut = async () => ({ id: acc2, connected: false } as any);

  try {
    // 1. Claude Code 3-role cross-connection routing (primary=OAuth#1 gpt-6.2-sol, subagent=OAuth#2 gpt-6-luna, utility=API deepseek-flash)
    const cfg = executionConfig.parse({
      harness: "claude-code",
      model: "gpt-6.2-sol",
      protocol: "responses",
      chatgptAccountId: acc1,
      roleModels: {
        subagent: { model: "gpt-6-luna", protocol: "responses", chatgptAccountId: acc2 },
        utility: { model: "deepseek-flash", protocol: "chat-completions", baseUrl: upstreamBase, credentialEnv: "ADR005_UTIL_KEY" },
      },
    });
    const lease = await gateway.lease(cfg);
    lease.session("root_session_1", dir);
    const receipts: ModelRequestReceipt[] = [];
    lease.observe((r) => receipts.push(r));

    // Root primary request with thinking.disabled -> clamped to low, routed to gpt-6.2-sol (OAuth#1)
    const rPrimary = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json", "x-claude-code-session-id": "root_session_1" },
      body: JSON.stringify({ model: "claude-opus-4-6", max_tokens: 128, thinking: { type: "disabled" }, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(rPrimary.status, 200);
    const jPrimary = (await rPrimary.json()) as any;
    assert.equal(jPrimary.content[0].text, "from:gpt-6.2-sol");
    assert.equal(received.at(-1)?.auth, "Bearer oauth-primary-token");
    assert.equal(received.at(-1)?.body.reasoning?.effort, "low");
    assert.equal(receipts.at(-1)?.role, "primary");

    // Subagent request via x-claude-code-agent-id -> routed to gpt-6-luna (OAuth#2)
    const rSub = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: {
        "x-api-key": lease.token,
        "content-type": "application/json",
        "x-claude-code-session-id": "root_session_1",
        "x-claude-code-agent-id": "agent_sub_77",
      },
      body: JSON.stringify({ model: "gpt-6.2-sol", max_tokens: 128, messages: [{ role: "user", content: "sub" }] }),
    });
    assert.equal(rSub.status, 200);
    const jSub = (await rSub.json()) as any;
    assert.equal(jSub.content[0].text, "from:gpt-6-luna");
    assert.equal(received.at(-1)?.auth, "Bearer oauth-subagent-token");
    assert.equal(receipts.at(-1)?.role, "subagent");

    // Utility alias (claude-haiku-*) -> routed to deepseek-flash (API key)
    const rUtil = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-4-5-20251001", max_tokens: 128, messages: [{ role: "user", content: "title" }] }),
    });
    assert.equal(rUtil.status, 200);
    const jUtil = (await rUtil.json()) as any;
    assert.equal(jUtil.content[0].text, "from:deepseek-flash");
    assert.equal(received.at(-1)?.auth, "Bearer util-secret-key");
    assert.equal(receipts.at(-1)?.role, "utility");

    // Unauthorized unknown model -> strictly rejected 400!
    const rUnauth = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "unauthorized-secret-model", max_tokens: 128, messages: [{ role: "user", content: "x" }] }),
    });
    assert.equal(rUnauth.status, 400);

    // Disconnecting secondary slot ChatGPT account (#2) immediately invalidates the ENTIRE route!
    assert.equal(lease.valid(), true);
    await gateway.disconnect(acc2);
    assert.equal(lease.valid(), false, "Disconnecting subagent ChatGPT account must invalidate the route");
    const rAfterDisconnect = await fetch(lease.config.baseUrl + "/messages", {
      method: "POST",
      headers: { "x-api-key": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", max_tokens: 128, messages: [{ role: "user", content: "after" }] }),
    });
    assert.equal(rAfterDisconnect.status, 403);

    // 2. Antigravity 3 virtual Gemini aliases + 404 for unknown models
    const agyCfg = executionConfig.parse({
      harness: "antigravity",
      model: "gpt-6.2-sol",
      protocol: "responses",
      chatgptAccountId: acc1,
      roleModels: {
        subagent: { model: "deepseek-flash", protocol: "chat-completions", baseUrl: upstreamBase, credentialEnv: "ADR005_UTIL_KEY" },
        utility: { model: "deepseek-flash", protocol: "chat-completions", baseUrl: upstreamBase, credentialEnv: "ADR005_UTIL_KEY" },
      },
    });
    const agyLease = await gateway.lease(agyCfg);
    const agyPro = await fetch(agyLease.config.baseUrl + "/v1beta/models/gemini-3.8-pro:streamGenerateContent", {
      method: "POST",
      headers: { "x-goog-api-key": agyLease.token, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "pro" }] }] }),
    });
    assert.equal(agyPro.status, 200);
    assert.match(await agyPro.text(), /from:gpt-6\.2-sol/);

    const agyFlash = await fetch(agyLease.config.baseUrl + "/v1beta/models/gemini-3.8-flash:streamGenerateContent", {
      method: "POST",
      headers: { "x-goog-api-key": agyLease.token, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "flash" }] }] }),
    });
    assert.equal(agyFlash.status, 200);
    assert.match(await agyFlash.text(), /from:deepseek-flash/);

    const agyLite = await fetch(agyLease.config.baseUrl + "/v1beta/models/gemini-3.8-flash-lite:streamGenerateContent", {
      method: "POST",
      headers: { "x-goog-api-key": agyLease.token, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "lite" }] }] }),
    });
    assert.equal(agyLite.status, 200);

    const agyUnknown = await fetch(agyLease.config.baseUrl + "/v1beta/models/gemini-unknown-99:streamGenerateContent", {
      method: "POST",
      headers: { "x-goog-api-key": agyLease.token, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "no" }] }] }),
    });
    assert.equal(agyUnknown.status, 404);
    await agyLease.release();
  } finally {
    globalThis.fetch = origFetch;
    delete process.env.ADR005_UTIL_KEY;
    await gateway.close();
    upstream.closeAllConnections();
    await new Promise<void>((r) => upstream.close(() => r()));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("8.1.5 effectiveNativeMode 5-condition boundary lock, Pi non-DeepSeek subspaces unlock, and legacy SQLite ExecutionConfig compatibility", () => {
  const baseCfg = executionConfig.parse({
    harness: "claude-code",
    model: "gpt-6.2-sol",
    protocol: "responses",
    chatgptAccountId: "11111111-1111-4111-8111-111111111111",
    access: "workspace-write",
  });
  const manifest = harnessManifest("claude-code")!;

  // All 5 preconditions satisfied -> full
  assert.equal(effectiveNativeMode({ config: baseCfg, isolatedWorkspace: true }, manifest), "full");
  // Condition 1: manifest lacks supportsFullMode -> standard
  assert.equal(
    effectiveNativeMode({ config: baseCfg, isolatedWorkspace: true }, { ...manifest, nativeCapabilities: { supportsFullMode: false, fullModeFeatures: [] } }),
    "standard",
  );
  // Condition 2: explicit nativeMode: "standard" -> standard
  assert.equal(effectiveNativeMode({ config: { ...baseCfg, nativeMode: "standard" }, isolatedWorkspace: true }, manifest), "standard");
  // Condition 3: shared workspace (isolatedWorkspace !== true) -> standard
  assert.equal(effectiveNativeMode({ config: baseCfg, isolatedWorkspace: false }, manifest), "standard");
  // Condition 4: read-only OR workspaceBoundary -> standard
  assert.equal(effectiveNativeMode({ config: { ...baseCfg, access: "read-only" }, isolatedWorkspace: true }, manifest), "standard");
  assert.equal(effectiveNativeMode({ config: baseCfg, isolatedWorkspace: true, workspaceBoundary: "/tmp/shared" }, manifest), "standard");
  // Condition 5: independent verification / signedRootReview / nativeReadProbes -> standard
  assert.equal(effectiveNativeMode({ config: baseCfg, isolatedWorkspace: true, verificationDirectory: "/tmp/ver" }, manifest), "standard");
  assert.equal(effectiveNativeMode({ config: baseCfg, isolatedWorkspace: true, signedRootReview: true }, manifest), "standard");
  assert.equal(effectiveNativeMode({ config: { ...baseCfg, nativeReadProbes: true }, isolatedWorkspace: true }, manifest), "standard");

  // Pi subspaces unlocked across ALL shared protocols (Responses, ChatGPT OAuth, Anthropic Messages)
  assert.equal(
    supportsPiSubspaces(executionConfig.parse({
      harness: "pi", model: "gpt-6.2-sol", protocol: "responses",
      chatgptAccountId: "11111111-1111-4111-8111-111111111111", access: "workspace-write",
    })),
    true,
  );
  assert.equal(
    supportsPiSubspaces(executionConfig.parse({
      harness: "pi", model: "claude-sonnet-4-6", protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.example.test", credentialEnv: "ANTHROPIC_API_KEY", access: "workspace-write",
    })),
    true,
  );
  assert.equal(
    supportsPiSubspaces(executionConfig.parse({
      harness: "pi", model: "gpt-5.4", protocol: "responses",
      baseUrl: "https://api.openai.com/v1", credentialEnv: "OPENAI_API_KEY", access: "workspace-write",
    })),
    true,
  );
  // Still blocked for read-only
  assert.equal(
    supportsPiSubspaces(executionConfig.parse({
      harness: "pi", model: "gpt-6.2-sol", protocol: "responses",
      chatgptAccountId: "11111111-1111-4111-8111-111111111111", access: "read-only",
    })),
    false,
  );

  // Legacy ExecutionConfig JSON (no roleModels, no nativeMode) parses cleanly with zero errors
  const legacy = executionConfig.parse({
    harness: "codex",
    model: "gpt-5.4",
    provider: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    credentialEnv: "OPENAI_API_KEY",
    effort: "medium",
    access: "workspace-write",
    protocol: "responses",
  });
  assert.equal(legacy.roleModels, undefined);
  assert.equal(legacy.nativeMode, undefined);
});

test("applyCapabilityProfilePayload clamps oversized max_tokens from cross-harness callers to target model ceiling", () => {
  const qwenPlus = resolveModelCapabilityProfile({ model: "qwen-plus", protocol: "chat-completions" });
  assert.equal(qwenPlus.family, "qwen");
  assert.equal(qwenPlus.maxOutputTokens, 32768);
  const pPlus: any = { model: "qwen-plus", max_tokens: 65536, messages: [] };
  applyCapabilityProfilePayload(pPlus, qwenPlus, { model: "qwen-plus", effort: "medium" }, "chat-completions", {});
  assert.equal(pPlus.max_tokens, 32768);
  assert.equal(pPlus.enable_thinking, true);

  const qwenMax = resolveModelCapabilityProfile({ model: "qwen-max", protocol: "chat-completions" });
  assert.equal(qwenMax.family, "qwen");
  assert.equal(qwenMax.maxOutputTokens, 8192);
  const pMax: any = { model: "qwen-max", max_tokens: 65536, messages: [] };
  applyCapabilityProfilePayload(pMax, qwenMax, { model: "qwen-max" }, "chat-completions", {});
  assert.equal(pMax.max_tokens, 8192);
});
