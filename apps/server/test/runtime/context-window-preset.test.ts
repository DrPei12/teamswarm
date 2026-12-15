import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { executionConfig } from "../../src/runtime/core/validation.js";
import {
  resolveContextWindow,
  effectiveWindow,
} from "../../src/runtime/context/context-window.js";
import { ClaudeTurnUsage } from "../../src/runtime/models/claude-turn-usage.js";
import {
  planContext,
  PI_COMPACTION_KEEP_RECENT,
  pressureRequiresRebuild,
} from "../../src/runtime/context/context-budget.js";
import { contextWindowUsage } from "../../src/product/product-context.js";
import type { Attempt } from "../../src/runtime/core/types.js";

test("Pi leaves room for new input only when measured usage calls for pre-turn compaction", () => {
  const config = executionConfig.parse({ harness: "pi", model: "deepseek-flash", contextWindowTokens: 48000, maxOutputTokens: 4096 });
  const windowPlan = resolveContextWindow(config, "auto")!;
  const options = { windowPlan, nativeCompaction: true, preTurnCompaction: true, overheadTokens: 16000, requiredInputTokens: 24000 };
  const atThreshold = planContext(config, { ...options, observation: { inputTokens: windowPlan.usableTokens } });
  assert.equal(atThreshold.nativeCompactionDue, undefined);
  assert.equal(pressureRequiresRebuild(atThreshold), true);
  const over = planContext(config, { ...options, observation: { inputTokens: windowPlan.usableTokens, outputTokens: 1 } });
  assert.equal(over.nativeCompactionDue, true);
  assert.equal(pressureRequiresRebuild(over), false);
  assert.equal(over.inputTokens, windowPlan.usableTokens - options.overheadTokens - PI_COMPACTION_KEEP_RECENT);
  for (const budget of [
    planContext(config, { ...options, estimatedSessionTokens: windowPlan.usableTokens + 1 }),
    planContext(config, { ...options, preTurnCompaction: false, observation: { inputTokens: windowPlan.usableTokens + 1 } }),
    planContext(config, { ...options, overheadTokens: windowPlan.usableTokens, observation: { inputTokens: windowPlan.usableTokens + 1 } }),
  ]) assert.equal(pressureRequiresRebuild(budget), true);
});

test("window presets bound actual inputs and reconstruction; Codex's reported effective capacity is counted once", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "teamswarm-codex-window-")),
    prior = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = dir;
    writeFileSync(
      path.join(dir, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "model-fixture",
            context_window: 272000,
            max_context_window: 872000,
            effective_context_window_percent: 95,
          },
        ],
      }),
    );
    writeFileSync(
      path.join(dir, "config.toml"),
      "model_context_window=1000000\nmodel_auto_compact_token_limit=900000\n",
    );
    const c = executionConfig.parse({
      harness: "codex",
      model: "model-fixture",
    });
    for (const preset of ["auto", "1m"] as const) {
      const v = resolveContextWindow(c, preset)!;
      assert.equal(v.rawTokens, 872000);
      assert.equal(v.usableTokens, 828400);
      assert.equal(v.overrideNative, true);
      assert.equal(effectiveWindow(v, 828400, true), 828400);
      assert.equal(effectiveWindow(v, 250000, true), 250000);
      for (const [used, expected] of [
        [828399, false],
        [828400, true],
      ] as const) {
        const b = planContext(c, {
          windowPlan: v,
          observation: { inputTokens: used, contextWindowTokens: 828400 },
          nativeCompaction: true,
        });
        assert.equal(b.compactAtTokens, 828400);
        assert.equal(pressureRequiresRebuild(b), expected);
        assert(b.inputTokens <= 828400 - used);
      }
    }
    const small = resolveContextWindow(c, "128k")!;
    assert.equal(small.rawTokens, 128000);
    assert(small.usableTokens < small.rawTokens);
    const ds = executionConfig.parse({
      harness: "claude-code",
      model: "deepseek-v4-pro",
      baseUrl: "https://api.deepseek.com",
      protocol: "chat-completions",
      credentialEnv: "FIXTURE_KEY",
    });
    assert.equal(resolveContextWindow(ds, "auto")?.rawTokens, 1048576);
    assert.equal(resolveContextWindow(ds, "1m")?.usableTokens, 950000);
    const dsh = resolveContextWindow(
      { ...ds, harness: "deepseek-harness" },
      "1m",
    )!;
    assert.equal(dsh.usableTokens, 800000);
    assert.equal(
      resolveContextWindow(
        {
          ...ds,
          model: "model-fixture",
          harness: "codex",
          baseUrl: "https://another.invalid",
        },
        "auto",
      ),
      undefined,
    );
  } finally {
    if (prior === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prior;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude step usage recovers final deltas, cache tokens and native window while ignoring placeholder zeros and cumulative totals", () => {
  const parser = new ClaudeTurnUsage(),
    db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE host_context_frames(team_id TEXT,attempt_id TEXT,data TEXT);CREATE TABLE runtime_events(team_id TEXT,attempt_id TEXT,type TEXT,sequence INTEGER,data TEXT)",
  );
  const model = "deepseek-v4-pro",
    c = executionConfig.parse({
      harness: "claude-code",
      model,
      baseUrl: "https://api.deepseek.com",
      protocol: "chat-completions",
      credentialEnv: "FIXTURE_KEY",
    });
  const a = {
    id: "a",
    teamId: "t",
    config: c,
    usage: { cumulative: true, inputTokens: 87674, outputTokens: 2640 },
  } as unknown as Attempt;
  const stream = (event: any) => ({ type: "stream_event", event });
  const events = [
    stream({
      type: "message_start",
      message: {
        id: "first",
        usage: { input_tokens: 500, cache_read_input_tokens: 700 },
      },
    }),
    stream({ type: "message_delta", usage: { output_tokens: 100 } }),
    stream({
      type: "message_start",
      message: { id: "last", usage: { input_tokens: 0, output_tokens: 0 } },
    }),
    {
      type: "assistant",
      message: { id: "last", usage: { input_tokens: 0, output_tokens: 0 } },
    },
    stream({
      type: "message_delta",
      usage: { input_tokens: 31177, output_tokens: 2060 },
    }),
    {
      type: "assistant",
      message: { id: "last", usage: { input_tokens: 0, output_tokens: 0 } },
    },
    {
      parent_tool_use_id: "sub",
      ...stream({ type: "message_delta", usage: { input_tokens: 99999 } }),
    },
    {
      type: "result",
      usage: { input_tokens: 87674, output_tokens: 2640 },
      modelUsage: { [model]: { contextWindow: 200000 } },
    },
  ];
  try {
    const obs = events.map((e, index) => {
      db.prepare(
        "INSERT INTO runtime_events VALUES('t','a','native.event',?,?)",
      ).run(index + 1, JSON.stringify({ event: e }));
      return parser.observe(e, model);
    });
    assert.deepEqual(obs[1], { inputTokens: 1200, outputTokens: 100 });
    assert.equal(obs[2], undefined);
    assert.equal(obs[3], undefined);
    assert.deepEqual(obs[4], { inputTokens: 31177, outputTokens: 2060 });
    assert.equal(obs[5], undefined);
    assert.equal(obs[6], undefined);
    assert.deepEqual(obs[7], { contextWindowTokens: 200000 });
    db.prepare("insert into host_context_frames values('t','a',?)").run(
      JSON.stringify({
        context: { inputTokens: 0, outputTokens: 0 },
        usageObserved: true,
        budget: { windowTokens: 32768, windowSource: "estimate" },
        sessionEstimatedTokens: 0,
        inputTokensEstimate: 2527,
      }),
    );
    const next = resolveContextWindow(c, "1m")!;
    assert.deepEqual(contextWindowUsage(db, c, a, next), {
      used: 33237,
      limit: 200000,
      estimated: false,
      limitSource: "reported",
      nextLimit: 950000,
    });
    db.prepare(
      "INSERT INTO runtime_events VALUES('t','a','context.compacted',10,'{}')",
    ).run();
    db.exec(
      "UPDATE host_context_frames SET data=json_set(data,'$.compacted',1)",
    );
    assert.equal(contextWindowUsage(db, c, a, next)?.used, null);
  } finally {
    db.close();
  }
});

test("a guessed window yields to the capacity the Harness reported for the session", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE host_context_frames(team_id TEXT, attempt_id TEXT, data TEXT); CREATE TABLE runtime_events(team_id TEXT, attempt_id TEXT, type TEXT, sequence INTEGER, data TEXT)",
  );
  try {
    const c = executionConfig.parse({
      harness: "claude-code",
      model: "qwen-plus",
      baseUrl: "https://secondary.example/anthropic",
      credentialEnv: "TEST_SECONDARY",
    });
    const plan = resolveContextWindow(c, "auto")!;
    assert.deepEqual(
      [plan.source, plan.rawTokens, plan.overrideNative],
      ["estimate", 200000, false],
    );
    const a = {
      id: "a",
      teamId: "t",
      config: c,
      contextWindow: plan,
      usage: null,
    } as unknown as Attempt;
    const frame = (context: Record<string, unknown>) => {
      db.exec("DELETE FROM host_context_frames");
      db.prepare("insert into host_context_frames values('t','a',?)").run(
        JSON.stringify({ context }),
      );
    };
    // Before any native report the estimate is all there is.
    frame({ inputTokens: 100000, outputTokens: 100 });
    const estimated = contextWindowUsage(db, c, a)!;
    assert.equal(estimated.limit, plan.usableTokens);
    assert.equal(estimated.limitSource, "estimate");
    // The Harness kept its own, larger window; occupancy is measured against it.
    frame({ inputTokens: 260900, outputTokens: 100, contextWindowTokens: 828000 });
    const reported = contextWindowUsage(db, c, a)!;
    assert.deepEqual(
      [reported.used, reported.limit, reported.limitSource],
      [261000, 828000, "reported"],
    );
    // A window the user selected and that was applied to the Harness still bounds the session.
    const chosen = resolveContextWindow(c, "128k")!;
    assert.equal(chosen.overrideNative, true);
    const bounded = contextWindowUsage(db, c, { ...a, contextWindow: chosen } as Attempt)!;
    assert.equal(bounded.limit, chosen.usableTokens);
    assert.equal(bounded.limitSource, "configured");
  } finally {
    db.close();
  }
});
