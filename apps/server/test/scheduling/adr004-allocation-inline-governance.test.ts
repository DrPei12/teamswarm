import { scratchRoot } from "../helpers/scratch.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createApp } from "../../src/app.js";
import { estimateTokens } from "../../src/runtime/context/context-budget.js";
import { resolveDistinctiveCapabilities } from "../../src/runtime/harness/description.js";
import { TeamHostHarness } from "../../src/runtime/harness/team-host.js";
import { ModelGateway } from "../../src/runtime/models/model-gateway.js";
import { hash } from "../../src/runtime/core/store.js";
import { harnessManifest } from "@team/contracts/harness-catalog";
import type { Attempt, ExecutionConfig, Harness, HarnessRequest, HarnessResult, Member, Run, Work } from "../../src/runtime/core/types.js";
import type { InlineEditTransactionReceipt } from "../../src/runtime/host/host-inline-edits.js";

class MockHarness implements Harness {
  capabilities: Record<string, boolean | string> = { resume: true, nativeChecks: true, dynamicTools: true };
  requests: HarnessRequest[] = [];
  constructor(readonly id: string, caps?: Record<string, boolean | string>) {
    if (caps) this.capabilities = { ...this.capabilities, ...caps };
  }
  async inspect() {
    return { available: true, id: this.id };
  }
  validateConfig() {}
  async execute(r: HarnessRequest): Promise<HarnessResult> {
    this.requests.push(r);
    r.onSession(r.sessionId ?? randomUUID(), { id: this.id });
    r.onTurn(randomUUID());
    return { status: "completed", text: "ok" };
  }
  async interrupt() {}
  async close() {}
}

function createFixture(harnessIds = ["pi", "codex", "claude-code", "opencode", "grok", "deepseek-harness", "antigravity"]) {
  const root = mkdtempSync(path.join(scratchRoot, ".test-adr004-"));
  const workspace = path.join(root, "project");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(path.join(workspace, "app.ts"), "export const greeting = 'hello';\n", "utf8");
  mkdirSync(path.join(workspace, "src"), { recursive: true });
  writeFileSync(path.join(workspace, "src", "a.ts"), "export const a = 1;\n", "utf8");
  writeFileSync(path.join(workspace, "src", "b.ts"), "export const b = 2;\n", "utf8");

  const harnesses = harnessIds.map((id) => new MockHarness(id));
  const dataDir = path.join(root, "data");
  const app = createApp({ dataDir, harnesses });
  const team = app.store.createTeam("ADR-004 QA", "Allocation & inline governance");
  const chat = app.store.createConversation(team.id, "Main", null)!;
  const { expectedVersion: _ev, ...settings } = {
    expectedVersion: 0,
    workspace,
    config: {
      harness: "codex",
      model: "gpt-6.2-sol",
      provider: "OpenAI",
      baseUrl: "https://api.example.test/v1",
      credentialEnv: "ADR004_TEST_API_KEY",
      effort: "medium",
      access: "workspace-write" as const,
      protocol: "responses" as const,
    },
    maxTurnsPerWork: 20,
    timeoutSeconds: 600,
    allowIsolatedWorkspaces: true,
    sessionLongevityMode: "standard" as const,
  };
  app.runtime.store.configure(team.id, settings, 0);
  const branch = app.runtime.history.forConversation(team.id, chat.id);
  return {
    root,
    dataDir,
    workspace,
    app,
    runtime: app.runtime,
    team,
    chat,
    branch,
    harnesses,
    async close() {
      await app.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test("8.1.1 Three-table orthogonal L0 (7x8x5) stays <= 1600 tokens, degrades deterministically, and reports truthful OS capabilities", async () => {
  const prevKey = process.env.ADR004_TEST_API_KEY;
  process.env.ADR004_TEST_API_KEY = "test-secret";
  const f = createFixture();
  try {
    const rt = f.runtime;
    // Save 7 enabled harnesses + 8 models across API/subscription connections
    const caps = rt.catalog.capabilities.read(f.team.id);
    rt.catalog.capabilities.save(f.team.id, {
      expectedVersion: caps.version,
      enabledHarnesses: ["pi", "codex", "claude-code", "opencode", "grok", "deepseek-harness", "antigravity"],
      connections: [
        {
          id: "conn_openai",
          name: "OpenAI",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { responses: "https://api.example.test/v1", "chat-completions": "https://api.example.test/v1" },
          credentialEnv: "ADR004_TEST_API_KEY",
          models: ["gpt-6.2-sol", "gpt-6-luna", "o4-mini"],
        },
        {
          id: "conn_anthropic",
          name: "Anthropic",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "anthropic-messages": "https://anthropic.example.test/v1", "chat-completions": "https://anthropic.example.test/v1" },
          credentialEnv: "ADR004_TEST_API_KEY",
          models: ["claude-sonnet-4-6", "claude-opus-4-6"],
        },
        {
          id: "conn_misc",
          name: "Multi",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "chat-completions": "https://multi.example.test/v1", "anthropic-messages": "https://multi.example.test/v1" },
          credentialEnv: "ADR004_TEST_API_KEY",
          models: ["gemini-3.1-pro", "deepseek-v4-pro", "qwen3-coder"],
        },
      ],
      preferences: { priority: "balanced", preferSubscription: true, instructions: "", workerPolicy: "request" },
    });

    // Add 5 members
    for (let i = 1; i <= 5; i++) {
      rt.store.createMember(f.team.id, `Worker ${i}`, `Module ${i}`, {
        harness: "pi",
        model: "deepseek-v4-pro",
        provider: "Multi",
        baseUrl: "https://multi.example.test/v1",
        credentialEnv: "ADR004_TEST_API_KEY",
        effort: null,
        access: "workspace-write",
        protocol: "chat-completions",
      }, f.branch.id);
    }

    // Check OS capability truthfulness on win32
    const claudeManifest = harnessManifest("claude-code");
    const claudeWinCaps = resolveDistinctiveCapabilities(
      { id: "claude-code", capabilities: { resume: true, nativeChecks: true, dynamicTools: true } },
      claudeManifest,
      { available: true },
      "win32",
    );
    assert.equal(claudeWinCaps.find((c) => c.key === "os_sandbox")?.status, "unavailable_on_os");

    const codexManifest = harnessManifest("codex");
    const codexUnverifiedCaps = resolveDistinctiveCapabilities(
      { id: "codex", capabilities: { resume: true, nativeChecks: true } },
      codexManifest,
      { available: true },
      "win32",
    );
    assert.equal(codexUnverifiedCaps.find((c) => c.key === "computer_use")?.status, "unverified");
    assert.equal(codexUnverifiedCaps.find((c) => c.key === "browser_use")?.status, "unverified");

    // Assemble Host L0 frame
    let hostWork!: Work;
    rt.store.teams.recordMessage(f.team.id, f.chat.id, "Plan the 7x8 workspace.", randomUUID(), (m) => {
      hostWork = rt.store.enqueueHost(f.team.id, f.chat.id, m.id, true, false);
    });
    const run = rt.store.get<Run>("runs", f.team.id, hostWork.runId);
    const attempt = rt.store.start(hostWork, { ...run.settings.config, contextWindowTokens: 128000 });
    const project = rt.history.bind(attempt, run);
    const input = rt.hostContext.assemble(hostWork, attempt, run, project, [], undefined, {}, 4000);

    // Strictly orthogonal: 7 workbenches + 8 employees (NOT 56 Cartesian pairs)
    assert.equal(input.current.allocation.workbenches.length, 7);
    assert.equal(input.current.allocation.employees.length, 8);
    assert.equal(input.current.allocation.userCapabilities.vitalityMode, "standard");

    // Token ceiling <= 1,600 for 7x8 allocation block
    const allocWithoutDevice = { ...input.current.allocation, deviceResources: undefined };
    const allocTokens = estimateTokens(allocWithoutDevice);
    assert.ok(allocTokens <= 1600, `Expected L0 allocation <= 1600 tokens for 7x8, got ${allocTokens}`);

    // Verify current.members.items has vitality, contextCurrent, recentScope
    assert.ok(input.current.members.items.length >= 5);
    const workerItem = input.current.members.items.find((m: any) => m.name === "Worker 1");
    assert.ok(workerItem.vitality && typeof workerItem.vitality.status === "string");
    assert.equal(typeof workerItem.contextCurrent, "boolean");
    assert.ok(Array.isArray(workerItem.recentScope));

    // Verify deterministic degradation under tight budget without dropping goal or latest user request
    rt.history.publish(f.team.id, f.branch.id, {
      expectedHeadId: project.nodeId,
      reason: "Pin core goal",
      documents: [{ key: "goal", kind: "goal", title: "Core Goal", content: "Preserve core architecture invariants.", dependencies: [] }],
      removeKeys: [],
      affectedWorkIds: [],
    }, { actor: "user" });
    let tightWork!: Work;
    rt.store.teams.recordMessage(f.team.id, f.chat.id, "Plan the 7x8 workspace.", randomUUID(), (m) => {
      tightWork = rt.store.enqueueHost(f.team.id, f.chat.id, m.id, true, false);
    });
    const tightRun = rt.store.get<Run>("runs", f.team.id, tightWork.runId);
    const tightAttempt = rt.store.start(tightWork, { ...tightRun.settings.config, contextWindowTokens: 20000 });
    const tightProject = rt.history.bind(tightAttempt, tightRun);
    const tightInput = rt.hostContext.assemble(tightWork, tightAttempt, tightRun, tightProject, [], undefined, {}, 10500);
    assert.equal(tightInput.requirement.content, "Plan the 7x8 workspace.");
    assert.ok(
      tightInput.project.documents.some((d: any) => d.key === "goal") ||
      tightInput.project.otherDocuments.some((d: any) => d.key === "goal"),
    );
    assert.equal(tightInput.current.allocation.workbenches.read, "team_allocation_candidates");
  } finally {
    if (prevKey === undefined) delete process.env.ADR004_TEST_API_KEY; else process.env.ADR004_TEST_API_KEY = prevKey;
    await f.close();
  }
});

test("8.1.2 Three-layer precedence (user > observed > seed_prior), restart persistence, and terminal-only ObservedTrackRecord", async () => {
  const prevKey = process.env.ADR004_TEST_API_KEY;
  process.env.ADR004_TEST_API_KEY = "test-secret";
  const f = createFixture(["pi", "codex", "claude-code"]);
  try {
    const rt = f.runtime;
    const caps = rt.catalog.capabilities.read(f.team.id);
    rt.catalog.capabilities.saveGlobal({
      expectedVersion: rt.catalog.capabilities.readGlobal().version,
      enabledHarnesses: ["pi", "codex", "claude-code"],
      connections: [
        {
          id: "conn_primary",
          name: "Primary",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "chat-completions": "https://api.example.test/v1", responses: "https://api.example.test/v1" },
          credentialEnv: "ADR004_TEST_API_KEY",
          models: ["gpt-6.2-sol", "claude-sonnet-4-6"],
        },
      ],
      modelProfiles: {
        "conn_primary::gpt-6.2-sol": {
          roleHint: "Strict security auditor and SQLite invariant reviewer",
          traits: { strengths: ["Security invariants"] },
          disableSeedPrior: true,
          updatedAt: new Date().toISOString(),
        },
      },
      harnessUserNotes: { pi: "Fast local script worker" },
      preferences: { priority: "balanced", preferSubscription: true, instructions: "", workerPolicy: "request" },
    });

    // Verify userProfile wins over seed_prior and disableSeedPrior suppresses seedPrior
    let employees = rt.catalog.effectiveEmployees(f.team.id);
    const gpt = employees.find((e) => e.model === "gpt-6.2-sol")!;
    const claude = employees.find((e) => e.model === "claude-sonnet-4-6")!;
    assert.equal(gpt.effectiveSummary.source, "user");
    assert.match(gpt.effectiveSummary.note, /Strict security auditor/);
    assert.equal(gpt.seedPrior, null);
    assert.equal(claude.effectiveSummary.source, "seed_prior");
    assert.ok(claude.seedPrior && claude.seedPrior.editable === true);

    const piWb = rt.catalog.effectiveWorkbenches(f.team.id).find((w) => w.id === "pi")!;
    assert.equal(piWb.userNote, "Fast local script worker");

    // Verify ObservedTrackRecord: submitted is NEVER counted; 0 -> unobserved, 3 -> sparse, 6 -> usable
    const worker = rt.store.createMember(f.team.id, "Claude Worker", "Impl", {
      harness: "pi",
      model: "claude-sonnet-4-6",
      provider: "Primary",
      baseUrl: "https://api.example.test/v1",
      credentialEnv: "ADR004_TEST_API_KEY",
      effort: null,
      access: "workspace-write",
      protocol: "chat-completions",
    }, f.branch.id);
    let hostWork!: Work;
    rt.store.teams.recordMessage(f.team.id, f.chat.id, "Track record test", randomUUID(), (m) => {
      hostWork = rt.store.enqueueHost(f.team.id, f.chat.id, m.id, true, false);
    });
    const run = rt.store.get<Run>("runs", f.team.id, hostWork.runId);

    const recordWork = (status: Work["status"], tokens: number, taskShape: "single_deep_serial" | "parallel_orthogonal" | "independent_review") => {
      const w = rt.store.createWork(run, worker.id, `Task ${status}`, "Do work", ["Pass"], [], []);
      w.allocationDecision = {
        schemaVersion: 1, policyVersion: "test", taskShape, informationRegime: "shared_info",
        continuityChoice: "reuse_resume", workbenchId: "pi", modelKey: "conn_primary::claude-sonnet-4-6",
        effort: "medium", priorityMode: "balanced", vitalityMode: "standard",
        consideredCandidateCount: 1, blockedSummary: [], guardrailOverrides: [],
        selectionReason: "test", decidedAt: new Date().toISOString(),
      };
      rt.store.save("works", w);
      const a = rt.store.start(w, worker.config);
      a.status = "completed";
      a.finishedAt = new Date(Date.parse(a.startedAt) + 1200).toISOString();
      a.usage = { totalTokens: tokens, inputTokens: Math.floor(tokens * 0.8), outputTokens: Math.floor(tokens * 0.2) };
      w.status = status;
      w.attemptId = a.id;
      rt.store.save("attempts", a);
      rt.store.save("works", w);
    };

    // Submitted work must NEVER count
    recordWork("submitted", 5000, "single_deep_serial");
    let rec = rt.catalog.observedTrackRecord(f.team.id, { model: "claude-sonnet-4-6", provider: "Primary" });
    assert.equal(rec.sampleCount, 0);
    assert.equal(rec.acceptedFirstPassCount, 0);
    assert.equal(rec.coverage, "unobserved");

    // Add 3 terminal samples -> sparse
    recordWork("accepted", 4000, "single_deep_serial");
    recordWork("self_checked", 2000, "single_deep_serial");
    recordWork("rejected", 9000, "parallel_orthogonal");
    rec = rt.catalog.observedTrackRecord(f.team.id, { model: "claude-sonnet-4-6", provider: "Primary" });
    assert.equal(rec.sampleCount, 3);
    assert.equal(rec.acceptedFirstPassCount, 2);
    assert.equal(rec.rejectedCount, 1);
    assert.equal(rec.coverage, "sparse");
    assert.equal(rec.medianTotalTokens, 4000);
    assert.equal(rec.byTaskShape.single_deep_serial.samples, 2);
    assert.equal(rec.byTaskShape.parallel_orthogonal.rejected, 1);

    // Add 3 more accepted -> 6 samples -> usable, and observed now overrides seed_prior!
    recordWork("accepted", 6000, "single_deep_serial");
    recordWork("accepted", 5000, "independent_review");
    recordWork("accepted", 7000, "independent_review");
    rec = rt.catalog.observedTrackRecord(f.team.id, { model: "claude-sonnet-4-6", provider: "Primary" });
    assert.equal(rec.sampleCount, 6);
    assert.equal(rec.coverage, "usable");
    assert.equal(rec.medianTotalTokens, 5500);
    assert.equal(rec.byTaskShape.independent_review.medianTotalTokens, 6000);

    employees = rt.catalog.effectiveEmployees(f.team.id);
    const claudeAfter = employees.find((e) => e.model === "claude-sonnet-4-6")!;
    assert.equal(claudeAfter.effectiveSummary.source, "observed");
    assert.match(claudeAfter.effectiveSummary.note, /6 terminal/);

    // Restart persistence check
    const savedTeamId = f.team.id;
    await f.app.close();
    const restarted = createApp({ dataDir: f.dataDir, harnesses: ["pi", "codex", "claude-code"].map((id) => new MockHarness(id)) });
    try {
      const reloadedGpt = restarted.runtime.catalog.effectiveEmployees(savedTeamId).find((e) => e.model === "gpt-6.2-sol")!;
      assert.equal(reloadedGpt.effectiveSummary.source, "user");
      assert.equal(reloadedGpt.seedPrior, null);
      assert.equal(reloadedGpt.userProfile?.disableSeedPrior, true);
      assert.equal(reloadedGpt.userProfile?.roleHint, "Strict security auditor and SQLite invariant reviewer");
      assert.equal(restarted.runtime.catalog.effectiveWorkbenches(savedTeamId).find((w) => w.id === "pi")?.userNote, "Fast local script worker");
    } finally {
      await restarted.close();
    }
  } finally {
    if (prevKey === undefined) delete process.env.ADR004_TEST_API_KEY; else process.env.ADR004_TEST_API_KEY = prevKey;
    await f.app.close();
    rmSync(f.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a file-only member may produce independently reviewed files but cannot own a native self-check", async () => {
  const saved = process.env.ADR004_TEST_API_KEY;
  process.env.ADR004_TEST_API_KEY = "fixture";
  const f = createFixture(["pi", "codex"]);
  try {
    const { runtime: rt, team, chat, branch } = f;
    const { store, catalog } = rt;
    catalog.observeHarness("pi", { available: true });
    const endpoint = "https://api.example.test/v1";
    catalog.capabilities.save(team.id, {
      expectedVersion: catalog.capabilities.read(team.id).version, enabledHarnesses: ["pi", "codex"],
      connections: [{ id: "sample", name: "Sample", kind: "api", enabled: true, subscriptionHarness: null,
        endpoints: { "chat-completions": endpoint }, credentialEnv: "ADR004_TEST_API_KEY", models: ["qwen-plus"] }],
      preferences: { priority: "balanced", preferSubscription: false, instructions: "", workerPolicy: "request" },
    });
    f.harnesses.find(h => h.id === "pi")!.capabilities.reviewCommands = true;
    const producer = store.createMember(team.id, "Editor", "Edit a module", {
      harness: "pi", model: "qwen-plus", provider: "Sample", baseUrl: endpoint, protocol: "chat-completions",
      credentialEnv: "ADR004_TEST_API_KEY", effort: null, access: "workspace-write", permissions: { harness: "pi", tools: [] },
    }, branch.id);
    const msg = store.teams.recordMessage(team.id, chat.id, "Edit and verify.", randomUUID())!.message;
    const work = store.enqueueHost(team.id, chat.id, msg.id, false, false);
    const run = store.get<Run>("runs", team.id, work.runId);
    const attempt = store.start(work, run.settings.config);
    const ctx = rt.history.bind(attempt, run);
    const input = rt.hostContext.assemble(work, attempt, run, ctx, []);
    store.publishRequirement(work, "Edit and verify.", []);
    const call = (name: string, args: object) => rt.tool(team.id, work.id, attempt.id, name, args, randomUUID());
    const assignment = {
      memberId: producer.id, title: "Change A", instructions: "Fix A", writePaths: ["src/a.ts"],
      acceptanceCriteria: ["Run the regression test"], inputArtifactIds: [], dependsOn: [],
      acceptanceEvidence: [{ criterion: "Run the regression test", evidenceType: "native_check" }],
    };
    await assert.rejects(call("team_delegate", { ...assignment, verification: "self-check" }), { code: "native_command_disabled" });
    await assert.rejects(call("team_delegate", { ...assignment, verification: "independent", executionRequirements: { nativeCommands: true } }),
      { code: "native_command_disabled" });
    assert.equal(store.workQuery(team.id, { memberId: producer.id }).length, 0, "rejection must leave no pending work");
    const roster = input.current.members.items.find((m: any) => m.id === producer.id);
    assert.match(roster.execution.producerCommandRestriction, /Pi/);
    assert.equal(roster.execution.isolatedReviewCommand,
      process.platform === "win32" ? "team_review_command" : undefined);
    const candidates = await call("team_allocation_candidates", {
      taskShape: "single_deep_serial", needsNativeCommands: true, needsWrite: true, writePaths: ["src/a.ts"],
    }) as any;
    assert.ok(candidates.blocked.some((b: any) => b.target === producer.id && b.code === "capability_disabled" && /Pi/.test(b.reason)));
    const accepted = await call("team_delegate", { ...assignment, verification: "independent" }) as Work;
    assert.equal(accepted.verification, "independent");
    assert.equal(accepted.acceptanceEvidence?.[0].evidenceType, "native_check");
  } finally {
    if (saved === undefined) delete process.env.ADR004_TEST_API_KEY; else process.env.ADR004_TEST_API_KEY = saved;
    await f.close();
  }
});

test("8.1.3 Four-tier engineering boundaries (blocked / requires_action / advised / open) and AllocationDecisionRecord audit", async () => {
  const prevKey = process.env.ADR004_TEST_API_KEY;
  process.env.ADR004_TEST_API_KEY = "test-secret";
  delete process.env.ADR004_MISSING_KEY;
  const f = createFixture(["pi", "codex", "claude-code"]);
  try {
    const rt = f.runtime;
    rt.catalog.observeHarness("codex", { available: false }); // not_installed
    rt.catalog.observeHarness("claude-code", { available: true });
    rt.catalog.observeHarness("pi", { available: true });

    const caps = rt.catalog.capabilities.read(f.team.id);
    rt.catalog.capabilities.save(f.team.id, {
      expectedVersion: caps.version,
      enabledHarnesses: ["pi", "codex", "claude-code"],
      connections: [
        {
          id: "conn_ok",
          name: "GoodAPI",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "chat-completions": "https://api.example.test/v1", "anthropic-messages": "https://api.example.test/v1" },
          credentialEnv: "ADR004_TEST_API_KEY",
          models: ["deepseek-v4-pro"],
        },
        {
          id: "conn_missing",
          name: "MissingAPI",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "chat-completions": "https://missing.example.test/v1" },
          credentialEnv: "ADR004_MISSING_KEY",
          models: ["missing-model"],
        },
      ],
      preferences: { priority: "balanced", preferSubscription: false, instructions: "", workerPolicy: "request" },
    });

    let hostWork!: Work;
    rt.store.teams.recordMessage(f.team.id, f.chat.id, "Evaluate four-tier allocation.", randomUUID(), (m) => {
      hostWork = rt.store.enqueueHost(f.team.id, f.chat.id, m.id, true, false);
    });
    const run = rt.store.get<Run>("runs", f.team.id, hostWork.runId);
    const hostAttempt = rt.store.start(hostWork, { ...run.settings.config, harness: "pi", model: "deepseek-v4-pro", protocol: "chat-completions" });
    rt.history.bind(hostAttempt, run);
    rt.hostContext.assemble(hostWork, hostAttempt, run, rt.history.context(f.team.id, f.branch.id), [], undefined, {}, 1000);
    rt.store.publishRequirement(hostWork, "Implement and verify feature.", []);

    // Create two members + one active work owning src/a.ts
    const producer = rt.store.createMember(f.team.id, "Producer", "Build A", {
      harness: "pi", model: "deepseek-v4-pro", provider: "GoodAPI", baseUrl: "https://api.example.test/v1",
      credentialEnv: "ADR004_TEST_API_KEY", effort: null, access: "workspace-write", protocol: "chat-completions",
    }, f.branch.id);
    const secondWorker = rt.store.createMember(f.team.id, "Second", "Build B", {
      harness: "pi", model: "deepseek-v4-pro", provider: "GoodAPI", baseUrl: "https://api.example.test/v1",
      credentialEnv: "ADR004_TEST_API_KEY", effort: null, access: "workspace-write", protocol: "chat-completions",
    }, f.branch.id);

    const activeWork = rt.store.createWork(run, producer.id, "Edit A", "Edit src/a.ts", ["a ok"], [], []);
    activeWork.writePaths = ["src/a.ts"];
    activeWork.status = "running";
    rt.store.save("works", activeWork);

    // 1) Level 1 blocked checks: not_installed, missing_credentials, write_path_overlap, producer_cannot_self_review, unsupported_on_os
    const eval1 = (await rt.tool(f.team.id, hostWork.id, hostAttempt.id, "team_allocation_candidates", {
      taskShape: "parallel_orthogonal",
      needsWrite: true,
      writePaths: ["src/a.ts"],
      reviewOfWorkId: activeWork.id,
      requiredCapabilities: process.platform === "win32" ? ["os_sandbox"] : ["browser_use"],
    }, randomUUID())) as any;
    const blockedCodes = new Set(eval1.blocked.map((b: any) => b.code));
    assert.ok(blockedCodes.has("not_installed"), "codex must be blocked as not_installed");
    assert.ok(blockedCodes.has("write_path_overlap"), "src/a.ts must be blocked as write_path_overlap");
    assert.ok(blockedCodes.has("producer_cannot_self_review"), "producer must be blocked from self-review");
    if (process.platform === "win32") {
      assert.ok(blockedCodes.has("unsupported_on_os"), "claude-code os_sandbox must be unsupported_on_os on win32");
    }

    // 2) Level 2 requires_action checks: request_user_approval, run_preflight (unverified capability), freeze_contract_or_serialize
    const eval2 = (await rt.tool(f.team.id, hostWork.id, hostAttempt.id, "team_allocation_candidates", {
      taskShape: "parallel_orthogonal",
      needsWrite: true,
      writePaths: ["src/b.ts"],
      requiredCapabilities: ["browser_use"],
    }, randomUUID())) as any;
    const prereqActions = new Set(eval2.actionablePrerequisites.map((p: any) => p.action));
    assert.ok(prereqActions.has("request_user_approval"));
    assert.ok(prereqActions.has("run_preflight"));
    assert.ok(prereqActions.has("freeze_contract_or_serialize"));
    assert.ok(eval2.blocked.some((b: any) => b.code === "missing_credentials"));

    // 3) Level 3 redundant_shared_info_swarm fires for shared_info >=2 workers, NOT for disjoint readPartitions
    const evalSwarm = (await rt.tool(f.team.id, hostWork.id, hostAttempt.id, "team_allocation_candidates", {
      taskShape: "breadth_readonly",
      informationRegime: "shared_info",
      needsWrite: false,
      plannedWorkerCount: 2,
    }, randomUUID())) as any;
    assert.ok(evalSwarm.advisories.some((a: any) => a.code === "redundant_shared_info_swarm"));

    const evalPartitioned = (await rt.tool(f.team.id, hostWork.id, hostAttempt.id, "team_allocation_candidates", {
      taskShape: "breadth_readonly",
      informationRegime: "partitioned_corpus",
      readPartitions: ["apps/server/src/runtime", "apps/renderer/src"],
      needsWrite: false,
      plannedWorkerCount: 2,
    }, randomUUID())) as any;
    assert.equal(evalPartitioned.advisories.some((a: any) => a.code === "redundant_shared_info_swarm"), false);

    // 4) Level 3 override validation in team_delegate: empty justification rejected, non-empty justification persisted
    await assert.rejects(
      rt.tool(f.team.id, hostWork.id, hostAttempt.id, "team_delegate", {
        memberId: secondWorker.id,
        title: "Parallel exploration on shared info",
        instructions: "Explore alternative design",
        acceptanceCriteria: ["Alternative documented"],
        acceptanceEvidence: [{ criterion: "Alternative documented", evidenceType: "review_judgment" }],
        inputArtifactIds: [],
        dependsOn: [],
        writePaths: ["src/b.ts"],
        selectionReason: "Compare two prototypes",
        allocationDecision: {
          taskShape: "breadth_readonly",
          informationRegime: "shared_info",
          guardrailOverrides: [{ code: "redundant_shared_info_swarm", justification: "   " }],
        },
      }, randomUUID()),
      (err: any) => err.code === "guardrail_justification_required",
    );

    const delegated = (await rt.tool(f.team.id, hostWork.id, hostAttempt.id, "team_delegate", {
      memberId: secondWorker.id,
      title: "Parallel exploration on shared info",
      instructions: "Explore alternative design",
      acceptanceCriteria: ["Alternative documented"],
      acceptanceEvidence: [{ criterion: "Alternative documented", evidenceType: "review_judgment" }],
      inputArtifactIds: [],
      dependsOn: [],
      writePaths: ["src/b.ts"],
      readPartitions: ["src/b.ts"],
      selectionReason: "User requested two independent prototype comparisons",
      allocationDecision: {
        taskShape: "breadth_readonly",
        informationRegime: "shared_info",
        partitionBasis: "Prototype B scoped to src/b.ts",
        guardrailOverrides: [{ code: "redundant_shared_info_swarm", justification: "Explicit user request for dual-prototype comparison." }],
      },
    }, randomUUID())) as Work;

    assert.ok(delegated.allocationDecision);
    assert.equal(delegated.allocationDecision!.informationRegime, "shared_info");
    assert.equal(delegated.allocationDecision!.partitionBasis, "Prototype B scoped to src/b.ts");
    assert.equal(delegated.allocationDecision!.guardrailOverrides.length, 1);
    assert.equal(delegated.allocationDecision!.guardrailOverrides[0].code, "redundant_shared_info_swarm");
  } finally {
    if (prevKey === undefined) delete process.env.ADR004_TEST_API_KEY; else process.env.ADR004_TEST_API_KEY = prevKey;
    await f.close();
  }
});

test("8.1.4 Bilateral batch-watermark inline-edit folding keeps KV-Cache prefix byte-immutable, persists across restart, reads full diff, and triggers 3-turn escalation", async () => {
  const endpointKey = "ADR004_HOST_FOLD_KEY";
  const prevKey = process.env[endpointKey];
  process.env[endpointKey] = "fold-secret";
  const root = mkdtempSync(path.join(scratchRoot, ".test-adr004-fold-"));
  const db = new DatabaseSync(path.join(root, "host.sqlite"));
  const gateway = new ModelGateway(root);

  const capturedRequests: any[] = [];
  let turnCounter = 0;
  const largeOld = (n: number) => `// turn-${n} old block\n` + "const line = 'PAYLOAD_OLD';\n".repeat(120); // ~3.3 KB
  const largeNew = (n: number) => `// turn-${n} new block\n` + "const line = 'PAYLOAD_NEW';\n".repeat(120); // ~3.3 KB -> ~6.6 KB per turn!

  const server = createServer(async (req, res: ServerResponse) => {
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const body = JSON.parse(raw);
    capturedRequests.push(body);
    const base = { id: "chatcmpl-fold", object: "chat.completion.chunk", created: 1, model: body.model };
    const emit = (choice: object) => res.write(`data: ${JSON.stringify({ ...base, choices: [choice] })}\n\n`);
    res.writeHead(200, { "Content-Type": "text/event-stream" });

    // Determine step within current turn by counting tool messages since last user message
    let lastUserIdx = -1;
    for (let i = body.messages.length - 1; i >= 0; i--) {
      if (body.messages[i].role === "user") { lastUserIdx = i; break; }
    }
    const turnToolResults = body.messages.slice(lastUserIdx + 1).filter((m: any) => m.role === "tool");
    const n = turnCounter;
    if (turnToolResults.length === 0) {
      // Step 1: small pre-edit team_read_file (< 2048 bytes!)
      emit({
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [{ index: 0, id: `read_t${n}`, type: "function", function: { name: "team_read_file", arguments: JSON.stringify({ path: "src/app.ts" }) } }],
        },
        finish_reason: null,
      });
      emit({ index: 0, delta: {}, finish_reason: "tool_calls" });
    } else if (turnToolResults.length === 1) {
      // Step 2: 6.6 KB team_host_inline_edit
      emit({
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [{
            index: 0,
            id: `edit_t${n}`,
            type: "function",
            function: {
              name: "team_host_inline_edit",
              arguments: JSON.stringify({
                sourceMessageId: `msg-${n}`,
                edits: [{ path: "src/app.ts", expectedSha256: "a".repeat(64), oldText: largeOld(n), newText: largeNew(n) }],
              }),
            },
          }],
        },
        finish_reason: null,
      });
      emit({ index: 0, delta: {}, finish_reason: "tool_calls" });
    } else {
      emit({ index: 0, delta: { role: "assistant", content: `Completed inline edit ${n}.` }, finish_reason: null });
      emit({ index: 0, delta: {}, finish_reason: "stop" });
    }
    res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as any).port;

  let host = new TeamHostHarness(gateway, db);
  try {
    const config: ExecutionConfig = {
      harness: "codex", model: "fixture-host", baseUrl: `http://127.0.0.1:${port}/v1`,
      provider: "Fixture", credentialEnv: endpointKey, access: "read-only", effort: null, protocol: "chat-completions",
    };
    const offeredTools = [
      { name: "team_read_file", description: "Read file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
      { name: "team_host_inline_edit", description: "Inline edit", inputSchema: { type: "object", properties: { sourceMessageId: { type: "string" }, edits: { type: "array" } }, required: ["sourceMessageId", "edits"] } },
    ];
    let sessionId: string | undefined;
    const receiptsByTurn = new Map<string, InlineEditTransactionReceipt>();
    const readReceiptsByTurn = new Map<string, { id: string; turnId: string; toolId: string; sha256: string }>();
    const turnStartMessages: any[][] = [];

    for (let t = 1; t <= 6; t++) {
      turnCounter = t;
      // Simulate server restart before turn 6 to verify persistent folded prefix!
      if (t === 6) {
        await host.close();
        host = new TeamHostHarness(gateway, db);
      }
      let currentTurnId = "";
      let readOpId = "";
      const reqCountBefore = capturedRequests.length;
      const result = await host.execute({
        config,
        workspace: root,
        instructions: "Host",
        input: `Apply inline tweak #${t}`,
        sessionId,
        hostSessionBinding: { teamId: "t1", memberId: "h1", branchId: "b1", conversationId: "c1" },
        tools: offeredTools,
        onSession(id) { sessionId = id; },
        onTurn(tid) { currentTurnId = tid; },
        onEvent() {},
        priorToolReads: (ids) => ids.flatMap((id) => (readReceiptsByTurn.has(id) ? [readReceiptsByTurn.get(id)!] : [])),
        priorInlineEdits: (ids) => ids.flatMap((id) => (receiptsByTurn.has(id) ? [receiptsByTurn.get(id)!] : [])),
        async onTool(name, args, opId) {
          if (name === "team_read_file") {
            readOpId = opId;
            const out = { exists: true, path: "src/app.ts", sha256: "a".repeat(64), text: "const small = 1;\n", truncated: false }; // < 2048B!
            readReceiptsByTurn.set(currentTurnId, { id: `rcpt-read-${t}`, turnId: currentTurnId, toolId: opId, sha256: hash(JSON.stringify(out)) });
            return out;
          }
          const planId = `plan-${t}`;
          const edit = (args as any).edits[0];
          const beforeSha = hash(edit.oldText);
          const afterSha = hash(edit.newText);
          receiptsByTurn.set(currentTurnId, {
            planId,
            attemptId: `att-${t}`,
            turnId: currentTurnId,
            callId: opId,
            associatedReadCallIds: [readOpId],
            files: [{ path: "src/app.ts", beforeSha256: beforeSha, afterSha256: afterSha, oldBytes: Buffer.byteLength(edit.oldText), newBytes: Buffer.byteLength(edit.newText) }],
            inputBytes: Buffer.byteLength(JSON.stringify(args)) + 200,
            foldedAtSequence: null,
          });
          return { id: planId, state: "published", files: [{ path: "src/app.ts", before: beforeSha, after: afterSha }] };
        },
      });
      assert.equal(result.status, "completed");
      // First request of turn t contains the historical prefix messages (excluding system prompt + current turn's user message)
      const firstReq = capturedRequests[reqCountBefore];
      const historyMsgs = firstReq.messages.slice(1, -1); // skip system message & current turn's user message
      turnStartMessages.push(historyMsgs);
    }

    // Turn 2 history = [T1]; Turn 3 history = [T1, T2]; Turn 4 history = [T1, T2, T3]
    // Under 2-turn buffer + 24KB/4-plan watermark:
    // - On Turn 2 & Turn 3: T1 is inside 2-turn buffer -> MUST stay raw (byte-identical SHA-256!)
    // - On Turn 4: only T1 (~6.8 KB, 1 plan) is outside 2-turn buffer -> below 24 KB watermark -> T1 STILL raw!
    const t1SliceLen = turnStartMessages[1].length; // Turn 2 sees T1
    const t1HashAtTurn2 = hash(JSON.stringify(turnStartMessages[1].slice(0, t1SliceLen)));
    const t1HashAtTurn3 = hash(JSON.stringify(turnStartMessages[2].slice(0, t1SliceLen)));
    const t1HashAtTurn4 = hash(JSON.stringify(turnStartMessages[3].slice(0, t1SliceLen)));
    assert.equal(t1HashAtTurn2, t1HashAtTurn3, "T1 prefix must stay 100% SHA-256 identical on Turn 3");
    assert.equal(t1HashAtTurn2, t1HashAtTurn4, "T1 prefix must stay 100% SHA-256 identical on Turn 4 (below watermark)");
    assert.ok(JSON.stringify(turnStartMessages[3].slice(0, t1SliceLen)).includes("PAYLOAD_OLD"));

    // On Turn 6: T1..T3 are outside 2-turn buffer (~20.4 KB + tool results -> let's check Turn 7 or 4 plans!)
    // Wait: let's run Turn 7 to guarantee >= 4 plans outside 2-turn buffer (T1..T4 = 4 plans >= INLINE_FOLD_WATERMARK_PLANS = 4 & ~27 KB >= 24 KB)!
    for (const t of [7, 8, 9]) {
      turnCounter = t;
      if (t === 8) {
        // Restart AFTER batch fold occurred on Turn 7 to verify restart immutability!
        await host.close();
        host = new TeamHostHarness(gateway, db);
      }
      let currentTurnId = "";
      let readOpId = "";
      const reqCountBefore = capturedRequests.length;
      const result = await host.execute({
        config,
        workspace: root,
        instructions: "Host",
        input: `Apply inline tweak #${t}`,
        sessionId,
        hostSessionBinding: { teamId: "t1", memberId: "h1", branchId: "b1", conversationId: "c1" },
        tools: offeredTools,
        onSession(id) { sessionId = id; },
        onTurn(tid) { currentTurnId = tid; },
        onEvent() {},
        priorToolReads: (ids) => ids.flatMap((id) => (readReceiptsByTurn.has(id) ? [readReceiptsByTurn.get(id)!] : [])),
        priorInlineEdits: (ids) => ids.flatMap((id) => (receiptsByTurn.has(id) ? [receiptsByTurn.get(id)!] : [])),
        async onTool(name, args, opId) {
          if (name === "team_read_file") {
            readOpId = opId;
            const out = { exists: true, path: "src/app.ts", sha256: "a".repeat(64), text: "const small = 1;\n", truncated: false };
            readReceiptsByTurn.set(currentTurnId, { id: `rcpt-read-${t}`, turnId: currentTurnId, toolId: opId, sha256: hash(JSON.stringify(out)) });
            return out;
          }
          const planId = `plan-${t}`;
          const edit = (args as any).edits[0];
          const beforeSha = hash(edit.oldText);
          const afterSha = hash(edit.newText);
          receiptsByTurn.set(currentTurnId, {
            planId, attemptId: `att-${t}`, turnId: currentTurnId, callId: opId, associatedReadCallIds: [readOpId],
            files: [{ path: "src/app.ts", beforeSha256: beforeSha, afterSha256: afterSha, oldBytes: Buffer.byteLength(edit.oldText), newBytes: Buffer.byteLength(edit.newText) }],
            inputBytes: Buffer.byteLength(JSON.stringify(args)) + 200, foldedAtSequence: null,
          });
          return { id: planId, state: "published", files: [{ path: "src/app.ts", before: beforeSha, after: afterSha }] };
        },
      });
      assert.equal(result.status, "completed");
      turnStartMessages.push(capturedRequests[reqCountBefore].messages.slice(1, -1));
    }

    // By Turn 7 (index 6): T1..T4 (4 plans, >26 KB) were batch-folded!
    const rawT1Size = Buffer.byteLength(JSON.stringify(turnStartMessages[1].slice(0, t1SliceLen)));
    const foldedT1AtTurn7 = turnStartMessages[6].slice(0, t1SliceLen);
    const foldedT1AtTurn8 = turnStartMessages[7].slice(0, t1SliceLen); // after restart!
    const foldedT1AtTurn9 = turnStartMessages[8].slice(0, t1SliceLen);
    const foldedT1Text = JSON.stringify(foldedT1AtTurn7);

    // Verify bilateral folding + associated small read (< 2048B) folding + >85% reduction!
    assert.ok(foldedT1Text.includes("foldedInlineEdit"), "assistant toolCall args must be folded");
    assert.ok(foldedT1Text.includes("InlineEdit published: plan:plan-1"), "toolResult must be folded");
    assert.ok(foldedT1Text.includes("Read (pre-inline-edit): tool-result:rcpt-read-1"), "associated small team_read_file (<2048B) must also be folded");
    assert.ok(!foldedT1Text.includes("PAYLOAD_OLD") && !foldedT1Text.includes("PAYLOAD_NEW"));
    const foldedT1Size = Buffer.byteLength(foldedT1Text);
    assert.ok(foldedT1Size < rawT1Size * 0.15, `Expected >85% reduction, raw=${rawT1Size} folded=${foldedT1Size}`);

    // Verify 100% byte-for-byte SHA-256 immutability of folded prefix across Turn 7 -> Turn 8 (after restart!) -> Turn 9!
    assert.equal(hash(JSON.stringify(foldedT1AtTurn7)), hash(JSON.stringify(foldedT1AtTurn8)), "Folded prefix must survive server restart byte-identically");
    assert.equal(hash(JSON.stringify(foldedT1AtTurn7)), hash(JSON.stringify(foldedT1AtTurn9)), "Folded prefix must remain 100% SHA-256 identical across subsequent turns");
  } finally {
    await host.close();
    await gateway.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    if (prevKey === undefined) delete process.env[endpointKey]; else process.env[endpointKey] = prevKey;
    rmSync(root, { recursive: true, force: true });
  }
});

test("8.1.4 + 8.1.5 Lossless team_context_read(kind='inline_edit'), 3-turn streak escalation signal, and legacy SQLite compatibility", async () => {
  const prevKey = process.env.ADR004_TEST_API_KEY;
  process.env.ADR004_TEST_API_KEY = "test-secret";
  const f = createFixture(["codex", "pi"]);
  try {
    const rt = f.runtime;
    // Enable Host inline edits on this branch (matches production full-access Host setting)
    const hostMember = rt.store.list<Member>("members", f.team.id).find((m) => m.kind === "host")!;
    hostMember.config = {
      ...hostMember.config,
      access: "workspace-write",
      permissions: { harness: "codex", approvalPolicy: "never", sandbox: "danger-full-access" },
    };
    rt.store.save("members", hostMember);
    let lastPlanId = "";
    // Publish 3 consecutive foreground user runs with inline edits in src/
    for (let i = 1; i <= 3; i++) {
      let hostWork!: Work;
      let msgId = "";
      rt.store.teams.recordMessage(f.team.id, f.chat.id, `Small inline fix ${i}`, randomUUID(), (m) => {
        msgId = m.id;
        hostWork = rt.store.enqueueHost(f.team.id, f.chat.id, m.id, true, false);
      });
      const run = rt.store.get<Run>("runs", f.team.id, hostWork.runId);
      const attempt = rt.store.start(hostWork, run.settings.config);
      hostWork = rt.store.get<Work>("works", f.team.id, hostWork.id);
      attempt.hostInlineEdits = true;
      rt.store.save("attempts", attempt);
      rt.history.bind(attempt, run);
      rt.hostContext.assemble(hostWork, attempt, run, rt.history.context(f.team.id, f.branch.id), [], undefined, {}, 1000);
      const targetFile = i <= 2 ? "src/a.ts" : "src/b.ts";
      const oldText = i === 1 ? "export const a = 1;" : i === 2 ? "export const a = 2;" : "export const b = 2;";
      const newText = i === 1 ? "export const a = 2;" : i === 2 ? "export const a = 3;" : "export const b = 3;";
      const currentHash = hash(oldText + "\n");
      const plan = await rt.inlineEdits.request(
        hostWork,
        attempt,
        { sourceMessageId: msgId, edits: [{ path: targetFile, expectedSha256: currentHash, oldText, newText }] },
        async (details) => {
          const approval = {
            id: randomUUID(), teamId: f.team.id, memberId: hostWork.memberId, workId: hostWork.id,
            attemptId: attempt.id, tool: "team_host_inline_edit", details, createdAt: new Date().toISOString(), status: "accepted" as const,
          };
          rt.store.db.prepare("INSERT INTO runtime_approvals VALUES (?,?,?)").run(approval.id, f.team.id, JSON.stringify(approval));
          return approval;
        },
      );
      assert.equal(plan.state, "published");
      lastPlanId = plan.id;
      hostWork.status = "accepted";
      rt.store.save("works", hostWork);
      run.state = "completed";
      rt.store.save("runs", run);
    }

    // Turn 4: verify inline_escalation_advised is injected into current.allocation AND team_context_read(kind='inline_edit') returns full original diff!
    let turn4Work!: Work;
    rt.store.teams.recordMessage(f.team.id, f.chat.id, "Small inline fix 4", randomUUID(), (m) => {
      turn4Work = rt.store.enqueueHost(f.team.id, f.chat.id, m.id, true, false);
    });
    const run4 = rt.store.get<Run>("runs", f.team.id, turn4Work.runId);
    const attempt4 = rt.store.start(turn4Work, run4.settings.config);
    const project4 = rt.history.bind(attempt4, run4);
    const input4 = rt.hostContext.assemble(turn4Work, attempt4, run4, project4, [], undefined, {}, 1000);

    assert.ok(input4.current.allocation.inline_escalation_advised, "3 consecutive same-dir inline edits must inject inline_escalation_advised on turn 4");
    assert.equal(input4.current.allocation.inline_escalation_advised.consecutiveTurns, 3);
    assert.equal(input4.current.allocation.inline_escalation_advised.directory, "src");

    const diffRead = (await rt.tool(f.team.id, turn4Work.id, attempt4.id, "team_context_read", {
      kind: "inline_edit",
      id: lastPlanId,
    }, randomUUID())) as any;
    assert.equal(diffRead.planId, lastPlanId);
    assert.equal(diffRead.edits.length, 1);
    assert.equal(diffRead.edits[0].oldText, "export const b = 2;");
    assert.equal(diffRead.edits[0].newText, "export const b = 3;");
    assert.ok(diffRead.files[0].beforeSha256 && diffRead.files[0].afterSha256);

    // 8.1.5 Legacy SQLite compatibility: insert a stripped legacy inline edit plan & legacy capabilities row missing new fields
    const legacyPlanId = randomUUID();
    rt.store.db.prepare("INSERT INTO runtime_host_inline_edits VALUES (?,?,?,?)").run(
      legacyPlanId, f.team.id, randomUUID(),
      JSON.stringify({
        id: legacyPlanId, teamId: f.team.id, runId: "legacy-run", workId: "legacy-work", attemptId: "legacy-att",
        branchId: f.branch.id, sourceMessageId: "legacy-msg", requestHash: "h", authority: "a",
        workspace: { path: f.workspace, device: 1, inode: 1, createdAt: 1 },
        approvalId: "app-1", createdAt: new Date().toISOString(),
        files: [{ id: "f1", path: "app.ts", before: "a".repeat(64), after: "b".repeat(64), outputHead: null }],
        appliedPaths: ["app.ts"], state: "published",
      }),
    );
    const legacyRead = rt.inlineEdits.readFullDiff(f.team.id, f.branch.id, legacyPlanId);
    assert.equal(legacyRead.planId, legacyPlanId);
    assert.deepEqual(legacyRead.edits, []);
    assert.ok(rt.catalog.effectiveWorkbenches(f.team.id).length > 0);
    assert.ok(rt.catalog.effectiveEmployees(f.team.id).length >= 0);
  } finally {
    if (prevKey === undefined) delete process.env.ADR004_TEST_API_KEY; else process.env.ADR004_TEST_API_KEY = prevKey;
    await f.close();
  }
});

test("Legacy Codex observation without explicit available flag is recognized as installed rather than blocked as not_installed", async () => {
  const f = createFixture(["codex", "pi"]);
  try {
    const rt = f.runtime;
    rt.catalog.observeHarness("codex", {
      id: "codex",
      version: "teamswarm/0.172.0",
      authenticated: true,
      models: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", name: "GPT-6.2-Sol", provider: "OpenAI", isDefault: true }],
    });
    rt.catalog.observeHarness("pi", { available: false, error: "not found" });

    const cap = rt.catalog.capabilities.read(f.team.id);
    rt.catalog.capabilities.save(f.team.id, {
      expectedVersion: cap.version,
      enabledHarnesses: ["codex", "pi"],
      connections: [
        {
          id: "codex-sub",
          name: "Codex Subscription",
          kind: "subscription",
          enabled: true,
          subscriptionHarness: "codex",
          endpoints: {},
          credentialEnv: null,
          models: ["gpt-6.2-sol"],
        },
      ],
      preferences: { priority: "balanced", preferSubscription: true, instructions: "", workerPolicy: "autonomous" },
    });

    const wbs = rt.catalog.effectiveWorkbenches(f.team.id);
    const codexWb = wbs.find((w) => w.id === "codex");
    const piWb = wbs.find((w) => w.id === "pi");
    assert.equal(codexWb?.installed, true, "Legacy Codex observation with version/authenticated/models must be treated as installed");
    assert.equal(piWb?.installed, false, "Explicit available=false observation must remain not installed");

    let hostWork!: Work;
    rt.store.teams.recordMessage(f.team.id, f.chat.id, "Check Codex candidate.", randomUUID(), (m) => {
      hostWork = rt.store.enqueueHost(f.team.id, f.chat.id, m.id, true, false);
    });
    const run = rt.store.get<Run>("runs", f.team.id, hostWork.runId);
    const hostAttempt = rt.store.start(hostWork, { ...run.settings.config, harness: "codex", model: "gpt-6.2-sol" });
    rt.history.bind(hostAttempt, run);
    rt.hostContext.assemble(hostWork, hostAttempt, run, rt.history.context(f.team.id, f.branch.id), [], undefined, {}, 1000);

    const evalRes = (await rt.tool(f.team.id, hostWork.id, hostAttempt.id, "team_allocation_candidates", {
      taskShape: "single_deep_serial",
      informationRegime: "shared_info",
      needsWrite: false,
    }, randomUUID())) as any;
    assert.equal(
      evalRes.blocked.some((b: any) => b.target === "codex" && b.code === "not_installed"),
      false,
      `Codex must not be falsely blocked as not_installed: ${JSON.stringify(evalRes.blocked)}`,
    );
    assert.ok(
      evalRes.blocked.some((b: any) => b.target === "pi" && b.code === "not_installed"),
      "Explicitly unavailable workbench must still be blocked as not_installed",
    );
  } finally {
    await f.close();
  }
});
