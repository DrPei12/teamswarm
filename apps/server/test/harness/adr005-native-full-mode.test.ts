import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";
import { NativeHarness } from "../../src/runtime/harness/native.js";
import { CodexHarness } from "../../src/runtime/harness/codex.js";
import { AntigravityHarness, configureAntigravity } from "../../src/runtime/harness/antigravity.js";
import { observeAcpSubagentUpdate } from "../../src/runtime/harness/acp-harness.js";
import { ClaudeNativeTree } from "../../src/runtime/harness/claude-native-tree.js";
import { DshNativeTree } from "../../src/runtime/harness/dsh-probe-tree.js";
import { grokModelConfig, isolateGrokEnvironment } from "../../src/runtime/harness/grok-config.js";
import { loadHarnesses } from "../../src/runtime/harness/registry.js";
import { toolEndpoint } from "../../src/runtime/harness/native-support.js";
import { ModelGateway } from "../../src/runtime/models/model-gateway.js";
import { ChatGPTAccounts } from "../../src/runtime/models/model-auth.js";
import { executionConfig } from "../../src/runtime/core/validation.js";
import { resolveContextWindow } from "../../src/runtime/context/context-window.js";
import { openCodePermissions } from "../../src/runtime/permissions/permission-options.js";
import type { HarnessRequest, NativeExecutionNode } from "../../src/runtime/core/types.js";

test("Claude Code full mode unlocks Agent/roles/85% compact, projects ClaudeNativeTree, and denies subagent settlement tools", { timeout: 25000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teamswarm-adr005-claude-"));
  const savedBin = process.env.TEAM_CLAUDE_CODE_BIN;
  const savedHome = process.env.TEAM_HARNESS_HOME;
  const savedKey = process.env.ADR005_CLAUDE_KEY;
  const entry = path.join(root, "fake-claude.mjs");
  const fullRecord = path.join(root, "full-record.json");
  const stdRecord = path.join(root, "std-record.json");

  fs.writeFileSync(
    entry,
    `
import fs from "node:fs";
import { createInterface } from "node:readline";
const argv = process.argv.slice(2);
const mcpIdx = argv.indexOf("--mcp-config");
const mcpUrl = mcpIdx >= 0 ? JSON.parse(argv[mcpIdx + 1]).mcpServers.teamswarm.url : null;
const sessionIdx = argv.indexOf("--session-id");
const sessionId = sessionIdx >= 0 ? argv[sessionIdx + 1] : "unknown";
const outFile = process.env.ADR005_RECORD_FILE;
fs.writeFileSync(outFile, JSON.stringify({
  argv,
  env: {
    CLAUDE_CODE_MAX_RETRIES: process.env.CLAUDE_CODE_MAX_RETRIES,
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS,
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW,
    CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE,
    CLAUDE_CODE_SUBAGENT_MODEL: process.env.CLAUDE_CODE_SUBAGENT_MODEL,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    ANTHROPIC_DEFAULT_OPUS_MODEL: process.env.ANTHROPIC_DEFAULT_OPUS_MODEL,
  },
}));
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const callMcp = async (tool, toolUseId) => {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: toolUseId,
      method: "tools/call",
      params: { name: tool, arguments: {}, _meta: { "claudecode/toolUseId": toolUseId } },
    }),
  });
  return res.json();
};
createInterface({ input: process.stdin }).once("line", async () => {
  emit({ type: "system", subtype: "init", session_id: sessionId, model: "claude-sonnet-4-6" });
  if (process.env.ADR005_EXERCISE_SUBAGENT === "1" && mcpUrl) {
    emit({
      type: "assistant",
      session_id: sessionId,
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "tu_agent_1", name: "Agent", input: {} }] },
    });
    emit({ type: "system", subtype: "task_started", session_id: sessionId, task_id: "a0123456789abcdef", tool_use_id: "tu_agent_1" });
    emit({
      type: "assistant",
      session_id: sessionId,
      parent_tool_use_id: "tu_agent_1",
      message: {
        content: [
          { type: "text", text: "Subagent internal chatter should not pollute root text." },
          { type: "tool_use", id: "tu_sub_submit", name: "mcp__teamswarm__team_submit_result", input: {} },
          { type: "tool_use", id: "tu_sub_read", name: "mcp__teamswarm__team_read_file", input: {} },
        ],
      },
    });
    const subSubmit = await callMcp("team_submit_result", "tu_sub_submit");
    const subRead = await callMcp("team_read_file", "tu_sub_read");
    emit({ type: "system", subtype: "task_notification", session_id: sessionId, task_id: "a0123456789abcdef", tool_use_id: "tu_agent_1", status: "completed" });
    emit({
      type: "assistant",
      session_id: sessionId,
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "tu_root_submit", name: "mcp__teamswarm__team_submit_result", input: {} }] },
    });
    const rootSubmit = await callMcp("team_submit_result", "tu_root_submit");
    fs.writeFileSync(outFile + ".mcp.json", JSON.stringify({ subSubmit, subRead, rootSubmit }));
  }
  emit({ type: "assistant", session_id: sessionId, parent_tool_use_id: null, message: { content: [{ type: "text", text: "ROOT_DONE" }] } });
  emit({ type: "result", session_id: sessionId, is_error: false, result: "ROOT_DONE", usage: { input_tokens: 100, output_tokens: 20 } });
  process.exit(0);
});
`,
  );

  process.env.TEAM_CLAUDE_CODE_BIN = entry;
  process.env.TEAM_HARNESS_HOME = path.join(root, "harness-home");
  process.env.ADR005_CLAUDE_KEY = "test-key";

  const harness = new NativeHarness("claude-code");
  try {
    const sourceConfig = executionConfig.parse({
      harness: "claude-code",
      model: "claude-sonnet-4-6",
      baseUrl: "https://api.anthropic.com",
      credentialEnv: "ADR005_CLAUDE_KEY",
      protocol: "anthropic-messages",
      effort: "high",
      access: "workspace-write",
      permissions: { harness: "claude-code", mode: "bypassPermissions" },
      roleModels: {
        subagent: { model: "claude-haiku-4-5", protocol: "anthropic-messages" },
        utility: { model: "gpt-6-luna", protocol: "responses" },
      },
    });
    const windowPlan = resolveContextWindow(sourceConfig, "200k")!;
    const toolCalls: string[] = [];
    const events: any[] = [];
    let boundScope: any;

    process.env.ADR005_RECORD_FILE = fullRecord;
    process.env.ADR005_EXERCISE_SUBAGENT = "1";
    const fullResult = await harness.execute({
      config: { ...sourceConfig, effort: null },
      workspace: root,
      isolatedWorkspace: true,
      contextWindow: windowPlan,
      tools: [
        { name: "team_submit_result", description: "Submit", inputSchema: { type: "object" } },
        { name: "team_read_file", description: "Read", inputSchema: { type: "object" } },
      ],
      instructions: "Work",
      input: "Do full mode test",
      modelRoute: {
        token: "route-tok",
        sourceConfig,
        bindNativeSessionScope: (resolver) => {
          boundScope = resolver;
        },
        release: async () => {},
      },
      onSession() {},
      onTurn() {},
      onEvent(e) {
        events.push(e);
      },
      onTool: async (name, _args, _callId, _signal, scope) => {
        toolCalls.push(`${name}:${scope?.parentThreadId ? "child" : "root"}`);
        return { ok: true };
      },
    });
    assert.equal(fullResult.status, "completed");
    assert.equal(fullResult.text, "ROOT_DONE");
    assert.ok(typeof boundScope === "function");

    const rec = JSON.parse(fs.readFileSync(fullRecord, "utf8"));
    assert.equal(rec.argv.includes("--bare"), false);
    assert.equal(rec.argv.includes("--disable-slash-commands"), false);
    assert.equal(rec.argv.includes("--tools"), false);
    const effortIdx = rec.argv.indexOf("--effort");
    assert.ok(effortIdx >= 0);
    assert.equal(rec.argv[effortIdx + 1], "high");
    assert.equal(rec.env.CLAUDE_CODE_MAX_RETRIES, "3");
    assert.equal(rec.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, undefined);
    assert.ok(Number(rec.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS) > 8192);
    assert.equal(rec.env.CLAUDE_CODE_SUBAGENT_MODEL, "tsw-subagent");
    assert.equal(rec.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "tsw-utility");
    assert.equal(rec.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, "85");
    assert.equal(rec.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, String(windowPlan.autoCompactTokens));

    const mcp = JSON.parse(fs.readFileSync(fullRecord + ".mcp.json", "utf8"));
    assert.equal(mcp.subSubmit.result.isError, true);
    assert.match(mcp.subSubmit.result.content[0].text, /root settlement tool/i);
    assert.equal(mcp.subRead.result.isError, undefined);
    assert.equal(mcp.rootSubmit.result.isError, undefined);
    assert.deepEqual(toolCalls, ["team_read_file:child", "team_submit_result:root"]);

    const nodeEvents = events.filter((e) => e.type === "execution.node");
    assert.ok(nodeEvents.some((e) => e.data.threadId === "a0123456789abcdef" && e.data.status === "running"));
    assert.ok(nodeEvents.some((e) => e.data.threadId === "a0123456789abcdef" && e.data.status === "completed" && e.data.runtimeClosed === true));

    // Standard mode (shared workspace -> forced standard)
    process.env.ADR005_RECORD_FILE = stdRecord;
    process.env.ADR005_EXERCISE_SUBAGENT = "0";
    const stdResult = await harness.execute({
      config: { ...sourceConfig, effort: null },
      workspace: root,
      isolatedWorkspace: false,
      contextWindow: windowPlan,
      tools: [],
      instructions: "Work",
      input: "Do standard test",
      modelRoute: { token: "route-tok", sourceConfig },
      onSession() {},
      onTurn() {},
      onEvent() {},
      onTool: async () => ({}),
    });
    assert.equal(stdResult.status, "completed");
    const stdRec = JSON.parse(fs.readFileSync(stdRecord, "utf8"));
    assert.equal(stdRec.argv.includes("--bare"), true);
    assert.equal(stdRec.argv.includes("--tools"), true);
    assert.equal(stdRec.env.CLAUDE_CODE_MAX_RETRIES, "0");
    assert.equal(stdRec.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, "1");
  } finally {
    await harness.close();
    delete process.env.ADR005_RECORD_FILE;
    delete process.env.ADR005_EXERCISE_SUBAGENT;
    if (savedBin === undefined) delete process.env.TEAM_CLAUDE_CODE_BIN;
    else process.env.TEAM_CLAUDE_CODE_BIN = savedBin;
    if (savedHome === undefined) delete process.env.TEAM_HARNESS_HOME;
    else process.env.TEAM_HARNESS_HOME = savedHome;
    if (savedKey === undefined) delete process.env.ADR005_CLAUDE_KEY;
    else process.env.ADR005_CLAUDE_KEY = savedKey;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("ClaudeNativeTree denies all four root settlement tools for subagents and reconciles open children on exit", async () => {
  const nodes: NativeExecutionNode[] = [];
  const tree = new ClaudeNativeTree("root-sess", "turn-1", (e) => {
    if (e.type === "execution.node") nodes.push(e.data as NativeExecutionNode);
  });
  const ac = new AbortController();
  // Model request arriving ahead of task_started still auto-registers the child node
  const subScope = await tree.resolveModel("agent_early_1", ac.signal);
  assert.equal(subScope?.threadId, "agent_early_1");
  assert.equal(subScope?.parentThreadId, "root-sess");
  for (const tool of ["team_submit_result", "team_yield", "team_save_handoff_memo", "team_accept_work"]) {
    assert.throws(() => tree.assertToolAuthorized(tool, subScope), { code: "permission_denied" });
  }
  const rootScope = await tree.resolveModel("root-sess", ac.signal);
  assert.doesNotThrow(() => tree.assertToolAuthorized("team_submit_result", rootScope));
  assert.equal(tree.settled(), false);
  tree.processExited(true, true);
  assert.equal(tree.settled(), true);
  assert.equal(nodes.at(-1)?.status, "interrupted");
  assert.equal(nodes.at(-1)?.runtimeClosed, true);
});

test("Codex full mode unlocks multi_agent_v2 on isolated writable workspaces with 85% auto-compact and effort clamping", { timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teamswarm-adr005-codex-"));
  const entry = path.join(root, "fixture.cjs");
  const calls = path.join(root, "calls.jsonl");
  fs.writeFileSync(
    entry,
    `
const fs = require("node:fs");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const r = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(r) + "\\n");
  if (r.id === undefined) return;
  let result = {};
  if (r.method === "initialize") result = { userAgent: "codex-fixture" };
  else if (r.method === "config/read") result = { config: {} };
  else if (r.method === "thread/start") {
    const sandboxType = r.params.sandbox === "read-only" ? "readOnly" : "workspaceWrite";
    result = { thread: { id: "thr_" + r.id }, sandbox: { type: sandboxType }, model: r.params.model, modelProvider: r.params.modelProvider };
  } else if (r.method === "turn/start") {
    result = { turn: { id: "turn_" + r.id } };
    setTimeout(() => send({ method: "turn/completed", params: { threadId: r.params.threadId, turn: { id: "turn_" + r.id, status: "completed" } } }), 25);
  } else if (r.method === "thread/unsubscribe") {
    result = { status: "notLoaded" };
  }
  send({ id: r.id, result });
});
`,
  );
  const priorBin = process.env.TEAM_CODEX_BIN;
  const priorKey = process.env.ADR005_CODEX_KEY;
  process.env.TEAM_CODEX_BIN = entry;
  process.env.ADR005_CODEX_KEY = "test-codex-key";
  const harness = new CodexHarness();
  try {
    const sourceConfig = executionConfig.parse({
      harness: "codex",
      model: "gpt-6.2-sol",
      baseUrl: "https://api.openai.com/v1",
      credentialEnv: "ADR005_CODEX_KEY",
      protocol: "responses",
      effort: "none",
      access: "workspace-write",
      permissions: { harness: "codex", approvalPolicy: "never", sandbox: "workspace-write" },
    });
    const windowPlan = resolveContextWindow(sourceConfig, "200k")!;
    const actuals: any[] = [];
    const fullRes = await harness.execute({
      config: { ...sourceConfig, effort: null },
      workspace: root,
      isolatedWorkspace: true,
      contextWindow: windowPlan,
      tools: [{ name: "team_submit_result", description: "Submit", inputSchema: { type: "object" } }],
      instructions: "Work",
      input: "Full Codex run",
      modelRoute: { token: "tok", sourceConfig },
      onSession: (_id, actual) => actuals.push(actual),
      onTurn: () => {},
      onEvent: () => {},
      onTool: async () => ({}),
    });
    assert.equal(fullRes.status, "completed");
    assert.equal(actuals.at(-1)?.nativeMode, "full");
    assert.equal(actuals.at(-1)?.nativeCollaboration, "v2");

    const stdRes = await harness.execute({
      config: { ...sourceConfig, effort: null },
      workspace: root,
      isolatedWorkspace: false,
      contextWindow: windowPlan,
      tools: [],
      instructions: "Work",
      input: "Standard Codex run",
      modelRoute: { token: "tok", sourceConfig },
      onSession: (_id, actual) => actuals.push(actual),
      onTurn: () => {},
      onEvent: () => {},
      onTool: async () => ({}),
    });
    assert.equal(stdRes.status, "completed");
    assert.equal(actuals.at(-1)?.nativeMode, "standard");

    const starts = fs
      .readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((r) => r.method === "thread/start");
    assert.equal(starts.length, 2);
    assert.equal(starts[0].params.config["features.multi_agent"], true);
    assert.equal(starts[0].params.config["features.multi_agent_v2"], true);
    assert.equal(starts[0].params.config.model_auto_compact_token_limit, windowPlan.autoCompactTokens);
    assert.equal(starts[0].params.config.model_reasoning_effort, "low");
    assert.equal(starts[1].params.config["features.multi_agent"], false);
    assert.equal(starts[1].params.config["features.multi_agent_v2"], false);
  } finally {
    await harness.close();
    if (priorBin === undefined) delete process.env.TEAM_CODEX_BIN;
    else process.env.TEAM_CODEX_BIN = priorBin;
    if (priorKey === undefined) delete process.env.ADR005_CODEX_KEY;
    else process.env.ADR005_CODEX_KEY = priorKey;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Antigravity enables sharedModelResume, drops default-customizations disable in full mode, selects primary Gemini role, and projects ACP subagents", { timeout: 25000 }, async () => {
  const harness = new AntigravityHarness();
  assert.equal(harness.capabilities.sharedModelResume, true);

  // Verify configureAntigravity prefers primary wire model gemini-3.8-pro when offered
  const selected: Array<{ configId: string; value: string }> = [];
  const options = [
    {
      id: "model",
      category: "model",
      currentValue: "gemini-3.8-flash",
      options: [
        { value: "gemini-3.8-pro", name: "Gemini 3.8 Pro" },
        { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
      ],
    },
    {
      id: "mode",
      currentValue: "default",
      options: [{ value: "plan", name: "Plan" }, { value: "default", name: "Default" }],
    },
  ];
  const configured = await configureAntigravity(
    {
      config: executionConfig.parse({ harness: "antigravity", model: "gpt-6.2-sol", access: "workspace-write" }),
      modelRoute: { token: "t", sourceConfig: executionConfig.parse({ harness: "antigravity", model: "gpt-6.2-sol" }) },
    } as HarnessRequest,
    async (_method, params: any) => {
      selected.push({ configId: params.configId, value: params.value });
      options.find((o) => o.id === params.configId)!.currentValue = params.value;
      return { configOptions: options };
    },
    "ses-1",
    { configOptions: options },
  );
  assert.equal(configured.model, "gemini-3.8-pro");
  assert.ok(selected.some((s) => s.configId === "model" && s.value === "gemini-3.8-pro"));

  // Verify ACP subagent node projection
  const nodes = new Map<string, NativeExecutionNode>();
  const emitted: any[] = [];
  observeAcpSubagentUpdate(
    { sessionUpdate: "subagent_started", childSessionId: "sub_agy_1", status: "running" },
    "root_agy",
    "turn_1",
    nodes,
    (type, data) => emitted.push({ type, data }),
  );
  observeAcpSubagentUpdate(
    { sessionUpdate: "subagent_completed", childSessionId: "sub_agy_1", status: "completed" },
    "root_agy",
    "turn_1",
    nodes,
    (type, data) => emitted.push({ type, data }),
  );
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].data.status, "running");
  assert.equal(emitted[0].data.runtimeClosed, false);
  assert.equal(emitted[1].data.status, "completed");
  assert.equal(emitted[1].data.runtimeClosed, true);

  // Verify full vs standard CLI argv on fixture Antigravity binary
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teamswarm-adr005-agy-"));
  const savedBin = process.env.TEAM_ANTIGRAVITY_BIN;
  const savedHome = process.env.TEAM_HARNESS_HOME;
  const trace = path.join(root, "argv.jsonl");
  const entry = path.join(root, "agy.mjs");
  fs.writeFileSync(
    entry,
    `
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(trace)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const options = [
  { id: "model", category: "model", currentValue: "fixture", options: [{ value: "fixture", name: "Fixture" }] },
  { id: "mode", currentValue: "default", options: [{ value: "plan", name: "Plan" }, { value: "default", name: "Default" }] },
];
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentInfo: { version: "1.6.0" }, agentCapabilities: { loadSession: true } } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "agy-ses", configOptions: options } });
  else if (m.method === "session/set_config_option") { options.find((o) => o.id === m.params.configId).currentValue = m.params.value; send({ id: m.id, result: { configOptions: options } }); }
  else if (m.method === "session/prompt") send({ id: m.id, result: { stopReason: "end_turn" } });
});
`,
  );
  process.env.TEAM_ANTIGRAVITY_BIN = entry;
  process.env.TEAM_HARNESS_HOME = path.join(root, "state");
  try {
    const fullCfg = executionConfig.parse({
      harness: "antigravity",
      model: "fixture",
      access: "workspace-write",
      permissions: { harness: "antigravity", mode: "bypassPermissions" },
    });
    const res1 = await harness.execute({
      config: fullCfg,
      workspace: root,
      isolatedWorkspace: true,
      tools: [],
      instructions: "Work",
      input: "hi",
      onSession() {},
      onTurn() {},
      onEvent() {},
      onTool: async () => ({}),
    });
    assert.equal(res1.status, "completed");

    const stdRes = await harness.execute({
      config: { ...fullCfg, nativeMode: "standard" },
      workspace: root,
      isolatedWorkspace: true,
      tools: [],
      instructions: "Work",
      input: "hi",
      onSession() {},
      onTurn() {},
      onEvent() {},
      onTool: async () => ({}),
    });
    assert.equal(stdRes.status, "completed");

    const argvs = fs.readFileSync(trace, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
    assert.equal(argvs[0].includes("--include-default-customizations=false"), false);
    assert.equal(argvs[1].includes("--include-default-customizations=false"), true);
  } finally {
    await harness.close();
    if (savedBin === undefined) delete process.env.TEAM_ANTIGRAVITY_BIN;
    else process.env.TEAM_ANTIGRAVITY_BIN = savedBin;
    if (savedHome === undefined) delete process.env.TEAM_HARNESS_HOME;
    else process.env.TEAM_HARNESS_HOME = savedHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("DSH full mode unlocks thinking/output/subagents/workflow-ptc, 85% compaction, and DshNativeTree depth-2 + settlement guard", { timeout: 20000 }, async () => {
  // Unit test DshNativeTree depth-2 & settlement guard
  const rootId = randomUUID();
  const child1 = randomUUID();
  const grandchild = randomUUID();
  const nodes: NativeExecutionNode[] = [];
  const tree = new DshNativeTree(rootId, "root-turn", (e) => {
    if (e.type === "execution.node") nodes.push(e.data as NativeExecutionNode);
  });
  assert.equal(tree.begin(), true);
  tree.observe({ method: "subagent.started", params: { parentSessionId: rootId, childSessionId: child1 } });
  tree.observe({ method: "session.event", params: { sessionId: child1, event: { type: "turn/start", data: { turn: 1 } } } });
  tree.observe({ method: "subagent.started", params: { parentSessionId: child1, childSessionId: grandchild } });
  tree.observe({ method: "session.event", params: { sessionId: grandchild, event: { type: "turn/start", data: { turn: 1 } } } });
  const ac = new AbortController();
  const gcScope = await tree.resolveTool({ threadId: grandchild, tool: "team_submit_result" }, ac.signal);
  assert.equal(gcScope?.parentThreadId, child1);
  assert.throws(() => tree.assertToolAuthorized("team_submit_result", gcScope), { code: "permission_denied" });
  tree.observe({ method: "subagent.finished", params: { parentSessionId: child1, childSessionId: grandchild, status: "ok", stopReason: "completed" } });
  tree.observe({ method: "subagent.finished", params: { parentSessionId: rootId, childSessionId: child1, status: "ok", stopReason: "completed" } });
  assert.equal(tree.settled(), true);
  assert.ok(nodes.some((n) => n.threadId === grandchild && n.parentThreadId === child1 && n.status === "completed"));

  // Integration check on DSH generated patch & initialize params
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teamswarm-adr005-dsh-"));
  const savedBin = process.env.TEAM_DEEPSEEK_HARNESS_BIN;
  const savedHome = process.env.TEAM_HARNESS_HOME;
  const savedKey = process.env.ADR005_DSH_KEY;
  const record = path.join(root, "dsh-record.json");
  const entry = path.join(root, "fake-dsh.mjs");
  fs.writeFileSync(
    entry,
    `
import fs from "node:fs";
import { createInterface } from "node:readline";
const patchIdx = process.argv.indexOf("--patch");
const patch = JSON.parse(fs.readFileSync(process.argv[patchIdx + 1], "utf8"));
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ patch, initParams: m.params }));
    send({ jsonrpc: "2.0", id: m.id, result: { ok: true } });
  } else if (m.method === "session/prompt") {
    send({ jsonrpc: "2.0", id: m.id, result: { ok: true } });
    send({ jsonrpc: "2.0", method: "session.event", params: { sessionId: m.params.sessionId, event: { type: "assistant/message", data: { message: { content: [{ type: "text", text: "DSH_OK" }] } } } } });
    send({ jsonrpc: "2.0", method: "session.event", params: { sessionId: m.params.sessionId, event: { type: "turn/end", data: { reason: { kind: "completed" } } } } });
    send({ jsonrpc: "2.0", method: "session.status", params: { sessionId: m.params.sessionId, status: "running" } });
    send({ jsonrpc: "2.0", method: "session.status", params: { sessionId: m.params.sessionId, status: "idle" } });
  } else if (m.method === "shutdown") {
    send({ jsonrpc: "2.0", id: m.id, result: { ok: true } });
    process.exit(0);
  }
});
`,
  );
  process.env.TEAM_DEEPSEEK_HARNESS_BIN = entry;
  process.env.TEAM_HARNESS_HOME = path.join(root, "state");
  process.env.ADR005_DSH_KEY = "test-dsh-key";
  const harness = new NativeHarness("deepseek-harness");
  try {
    const sourceConfig = executionConfig.parse({
      harness: "deepseek-harness",
      model: "deepseek-reasoner",
      baseUrl: "https://api.deepseek.com",
      credentialEnv: "ADR005_DSH_KEY",
      protocol: "anthropic-messages",
      effort: "high",
      access: "workspace-write",
      permissions: { harness: "deepseek-harness", sandbox: "danger-full-access", approval: "never" },
    });
    const windowPlan = resolveContextWindow(sourceConfig, "128k")!;
    const res = await harness.execute({
      config: { ...sourceConfig, effort: null },
      workspace: root,
      isolatedWorkspace: true,
      contextWindow: windowPlan,
      tools: [],
      instructions: "Work",
      input: "DSH full test",
      modelRoute: { token: "tok", sourceConfig, bindNativeSessionScope: () => {}, release: async () => {} },
      onSession() {},
      onTurn() {},
      onEvent() {},
      onTool: async () => ({}),
    });
    assert.equal(res.status, "completed");
    const rec = JSON.parse(fs.readFileSync(record, "utf8"));
    const llm = rec.patch.find((p: any) => p.id === "llm-deepseek");
    assert.equal(llm.config.thinking, "enabled");
    assert.ok(llm.config.maxTokens > 8192);
    assert.equal(rec.initParams.maxTokens, llm.config.maxTokens);
    const subagent = rec.patch.find((p: any) => p.id === "tool-subagent" && p.config);
    assert.equal(subagent.config.maxDepth, 2);
    assert.equal(rec.patch.some((p: any) => p.id === "workflow-ptc" && p.disabled), false);
    assert.equal(rec.patch.some((p: any) => p.id === "tool-workflow" && p.disabled), false);
    const compaction = rec.patch.find((p: any) => p.id === "compaction-basic");
    assert.equal(compaction.config.thresholdRatio, 0.85);
  } finally {
    await harness.close();
    if (savedBin === undefined) delete process.env.TEAM_DEEPSEEK_HARNESS_BIN;
    else process.env.TEAM_DEEPSEEK_HARNESS_BIN = savedBin;
    if (savedHome === undefined) delete process.env.TEAM_HARNESS_HOME;
    else process.env.TEAM_HARNESS_HOME = savedHome;
    if (savedKey === undefined) delete process.env.ADR005_DSH_KEY;
    else process.env.ADR005_DSH_KEY = savedKey;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("OpenCode full mode registers multi-role models, unlocks task subagent with root-tool denial, >8192 output, and 85% compaction", { timeout: 20000 }, async () => {
  const writeCfg = executionConfig.parse({
    harness: "opencode",
    model: "gpt-6.2-sol",
    baseUrl: "http://127.0.0.1:9999/v1",
    credentialEnv: "ADR005_OC_KEY",
    protocol: "chat-completions",
    access: "workspace-write",
    permissions: { harness: "opencode", permission: { "*": "allow" } },
  });
  assert.equal(openCodePermissions(writeCfg, true, false).task, "deny");
  assert.equal(openCodePermissions(writeCfg, true, true).task, "allow");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teamswarm-adr005-oc-"));
  const savedBin = process.env.TEAM_OPENCODE_BIN;
  const savedHome = process.env.TEAM_HARNESS_HOME;
  const savedKey = process.env.ADR005_OC_KEY;
  const record = path.join(root, "oc-record.json");
  const entry = path.join(root, "fake-oc.mjs");
  fs.writeFileSync(
    entry,
    `
import fs from "node:fs";
import { createInterface } from "node:readline";
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
  config: JSON.parse(process.env.OPENCODE_CONFIG_CONTENT),
  outputMax: process.env.OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX,
}));
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "oc-ses-1" } });
  else if (m.method === "session/prompt") send({ id: m.id, result: { stopReason: "end_turn" } });
});
`,
  );
  process.env.TEAM_OPENCODE_BIN = entry;
  process.env.TEAM_HARNESS_HOME = path.join(root, "state");
  process.env.ADR005_OC_KEY = "test-oc-key";
  const harness = new NativeHarness("opencode");
  try {
    const sourceConfig = executionConfig.parse({
      ...writeCfg,
      roleModels: {
        subagent: { model: "gpt-6-luna", protocol: "responses" },
        utility: { model: "deepseek-chat", protocol: "chat-completions" },
      },
    });
    const windowPlan = resolveContextWindow(sourceConfig, "200k")!;
    const res = await harness.execute({
      config: writeCfg,
      workspace: root,
      isolatedWorkspace: true,
      contextWindow: windowPlan,
      tools: [],
      instructions: "Work",
      input: "OC full test",
      modelRoute: { token: "tok", sourceConfig },
      onSession() {},
      onTurn() {},
      onEvent() {},
      onTool: async () => ({}),
    });
    assert.equal(res.status, "completed");
    const rec = JSON.parse(fs.readFileSync(record, "utf8"));
    assert.ok(Number(rec.outputMax) > 8192);
    assert.ok(rec.config.provider.teamswarm.models["gpt-6.2-sol"]);
    assert.ok(rec.config.provider.teamswarm.models["tsw-subagent"]);
    assert.ok(rec.config.provider.teamswarm.models["tsw-utility"]);
    assert.equal(rec.config.permission.task, "allow");
    assert.equal(rec.config.agent.teamswarm.steps, 128);
    assert.equal(rec.config.agent["teamswarm-subagent"].model, "teamswarm/tsw-subagent");
    assert.equal(rec.config.agent["teamswarm-subagent"].permission.teamswarm_team_submit_result, "deny");
    assert.equal(rec.config.agent["teamswarm-subagent"].permission.teamswarm_team_yield, "deny");
    assert.equal(rec.config.agent["teamswarm-subagent"].permission.teamswarm_team_accept_work, "deny");
    assert.equal(rec.config.compaction.reserved, windowPlan.rawTokens - windowPlan.autoCompactTokens!);
  } finally {
    await harness.close();
    if (savedBin === undefined) delete process.env.TEAM_OPENCODE_BIN;
    else process.env.TEAM_OPENCODE_BIN = savedBin;
    if (savedHome === undefined) delete process.env.TEAM_HARNESS_HOME;
    else process.env.TEAM_HARNESS_HOME = savedHome;
    if (savedKey === undefined) delete process.env.ADR005_OC_KEY;
    else process.env.ADR005_OC_KEY = savedKey;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Grok isolateGrokEnvironment distinguishes standard vs full while keeping third-party isolation, and registers role aliases", () => {
  const stdEnv: NodeJS.ProcessEnv = {};
  isolateGrokEnvironment(stdEnv, "standard");
  assert.equal(stdEnv.GROK_SUBAGENTS, "0");
  assert.equal(stdEnv.GROK_GOAL, "0");
  assert.equal(stdEnv.GROK_CURSOR_SKILLS_ENABLED, "0");
  assert.equal(stdEnv.GROK_CLAUDE_MCPS_ENABLED, "0");
  assert.equal(stdEnv.GROK_CODEX_AGENTS_ENABLED, "0");

  const fullEnv: NodeJS.ProcessEnv = {};
  isolateGrokEnvironment(fullEnv, "full");
  assert.equal(fullEnv.GROK_SUBAGENTS, "1");
  assert.equal(fullEnv.GROK_GOAL, "1");
  assert.equal(fullEnv.GROK_MEMORY, "0");
  assert.equal(fullEnv.GROK_CURSOR_SKILLS_ENABLED, "0");
  assert.equal(fullEnv.GROK_CLAUDE_HOOKS_ENABLED, "0");
  assert.equal(fullEnv.GROK_CODEX_SESSIONS_ENABLED, "0");

  const cfg = executionConfig.parse({
    harness: "grok",
    model: "claude-sonnet-4-6",
    baseUrl: "http://127.0.0.1:4321/v1",
    credentialEnv: "TEST_KEY",
    protocol: "anthropic-messages",
  });
  const parsed = parseToml(
    grokModelConfig(cfg, {
      subagent: { model: "gpt-6-luna" },
      utility: { model: "deepseek-chat" },
    }),
  ) as any;
  assert.ok(parsed.model["claude-sonnet-4-6"]);
  assert.equal(parsed.model["tsw-subagent"].model, "tsw-subagent");
  assert.equal(parsed.model["tsw-utility"].model, "tsw-utility");
  assert.equal(parsed.model["tsw-utility"].api_backend, "messages");
});

test("Pi subspaces lease exposes chat-completions wire locally for Anthropic Messages and ChatGPT OAuth upstreams", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teamswarm-adr005-pi-"));
  const accounts = new ChatGPTAccounts(path.join(root, "auth"));
  const gateway = new ModelGateway(path.join(root, "gw"), accounts);
  try {
    const anthropicPi = executionConfig.parse({
      harness: "pi",
      model: "claude-sonnet-4-6",
      baseUrl: "https://api.anthropic.com",
      credentialEnv: "TEST_ANTHROPIC_KEY",
      protocol: "anthropic-messages",
      access: "workspace-write",
    });
    const lease1 = await gateway.lease(anthropicPi, undefined, undefined, true);
    assert.equal(lease1.config.protocol, "chat-completions");
    await lease1.release();

    const chatgptPi = executionConfig.parse({
      harness: "pi",
      model: "gpt-6.2-sol",
      chatgptAccountId: "00000000-0000-4000-8000-000000000001",
      protocol: "responses",
      access: "workspace-write",
    });
    const lease2 = await gateway.lease(chatgptPi, undefined, undefined, true);
    assert.equal(lease2.config.protocol, "chat-completions");
    await lease2.release();
  } finally {
    await gateway.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("External ACP plugin (qwen-code) receives contextWindow, roleModels, and nativeMode in prepare()", { timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teamswarm-adr005-qwen-"));
  const savedBin = process.env.TEAM_QWEN_CODE_BIN;
  const savedHome = process.env.TEAM_HARNESS_HOME;
  const savedKey = process.env.ADR005_QWEN_KEY;
  const record = path.join(root, "qwen-record.json");
  const entry = path.join(root, "fake-qwen.mjs");
  fs.writeFileSync(
    entry,
    `
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
const settings = JSON.parse(fs.readFileSync(path.join(process.env.QWEN_HOME, "settings.json"), "utf8"));
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
  settings,
  autoCompactEnv: process.env.QWEN_AUTO_COMPACT_TOKENS,
}));
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "qwen-ses-1" } });
  else if (m.method === "session/prompt") send({ id: m.id, result: { stopReason: "end_turn" } });
});
`,
  );
  process.env.TEAM_QWEN_CODE_BIN = entry;
  process.env.TEAM_HARNESS_HOME = path.join(root, "state");
  process.env.ADR005_QWEN_KEY = "test-qwen-key";
  const modulePath = fileURLToPath(new URL("../../../../packages/harnesses/qwen-code/index.mjs", import.meta.url));
  const adapters = await loadHarnesses(JSON.stringify([modulePath]), "inspection");
  try {
    const qwen = adapters.find((a) => a.id === "qwen-code")!;
    const sourceConfig = executionConfig.parse({
      harness: "qwen-code",
      model: "qwen3-coder-plus",
      baseUrl: "http://127.0.0.1:4321/v1",
      credentialEnv: "ADR005_QWEN_KEY",
      protocol: "chat-completions",
      access: "workspace-write",
      permissions: { harness: "qwen-code", approvalMode: "yolo" },
      roleModels: {
        subagent: { model: "qwen-flash" },
        utility: { model: "qwen-turbo" },
      },
    });
    const windowPlan = resolveContextWindow(sourceConfig, "128k")!;
    const res = await qwen.execute({
      config: sourceConfig,
      workspace: root,
      isolatedWorkspace: true,
      contextWindow: windowPlan,
      tools: [],
      instructions: "Work",
      input: "Qwen full test",
      modelRoute: { token: "tok", sourceConfig },
      onSession() {},
      onTurn() {},
      onEvent() {},
      onTool: async () => ({}),
    });
    assert.equal(res.status, "completed");
    const rec = JSON.parse(fs.readFileSync(record, "utf8"));
    assert.equal(rec.settings.model.name, "qwen3-coder-plus");
    assert.equal(rec.settings.model.subagentModel, "tsw-subagent");
    assert.equal(rec.settings.model.utilityModel, "tsw-utility");
    assert.equal(rec.settings.model.contextWindow, windowPlan.rawTokens);
    assert.equal(rec.settings.agents.enabled, true);
    assert.deepEqual(
      rec.settings.modelProviders.openai.map((m: any) => m.id),
      ["qwen3-coder-plus", "tsw-subagent", "tsw-utility"],
    );
    assert.equal(rec.autoCompactEnv, String(windowPlan.autoCompactTokens));
  } finally {
    await Promise.all(adapters.map((a) => a.close()));
    if (savedBin === undefined) delete process.env.TEAM_QWEN_CODE_BIN;
    else process.env.TEAM_QWEN_CODE_BIN = savedBin;
    if (savedHome === undefined) delete process.env.TEAM_HARNESS_HOME;
    else process.env.TEAM_HARNESS_HOME = savedHome;
    if (savedKey === undefined) delete process.env.ADR005_QWEN_KEY;
    else process.env.ADR005_QWEN_KEY = savedKey;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("toolEndpoint sends Connection: close on MCP responses to prevent stale HTTP/1.1 keep-alive pool races", async () => {
  const endpoint = await toolEndpoint("codex");
  try {
    // Unleased route returns 403 with Connection: close
    const unleased = await fetch(endpoint.url, { method: "POST", body: "{}" });
    assert.equal(unleased.status, 403);
    assert.equal(unleased.headers.get("connection")?.toLowerCase(), "close");

    const lease = endpoint.bind({
      config: executionConfig.parse({ harness: "codex", model: "gpt-6.2-sol", access: "read-only" }),
      workspace: process.cwd(),
      instructions: "",
      input: "",
      tools: [{ name: "team_state", description: "Read state", inputSchema: { type: "object", properties: {} } }],
      onSession() {},
      onTurn() {},
      onEvent() {},
      onTool: async () => ({ ok: true }),
    });
    try {
      const initRes = await fetch(endpoint.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      assert.equal(initRes.status, 200);
      assert.equal(initRes.headers.get("connection")?.toLowerCase(), "close");

      const callRes = await fetch(endpoint.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "team_state", arguments: {} } }),
      });
      assert.equal(callRes.status, 200);
      assert.equal(callRes.headers.get("connection")?.toLowerCase(), "close");
      const callJson = (await callRes.json()) as any;
      assert.equal(JSON.parse(callJson.result.content[0].text).ok, true);

      const getRes = await fetch(endpoint.url, { method: "GET" });
      assert.equal(getRes.status, 405);
      assert.equal(getRes.headers.get("connection")?.toLowerCase(), "close");
    } finally {
      await lease.close();
    }
  } finally {
    await endpoint.close();
  }
});
