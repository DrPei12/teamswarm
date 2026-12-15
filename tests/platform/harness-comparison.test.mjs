import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cases, prepare, grade } from "../benchmark/shared/cases.mjs";
import { catalogModel } from "../benchmark/shared/chatgpt.mjs";
import { reviewProof } from "../benchmark/shared/product.mjs";
import {
  arrayTestResult,
  detectedArrayRegression,
} from "../benchmark/shared/solo-checks.mjs";
import {
  normalizeUsage,
  requestMetadata,
} from "../benchmark/shared/responses-meter.mjs";
import {
  comparisonEndpoint,
  metering,
  requestFootprint,
} from "../benchmark/shared/meter.mjs";

test("direct comparisons follow the official catalogue and account for tools supplied in Responses input", () => {
  const option = { model: "gpt-6-luna" };
  assert.equal(catalogModel([option], "gpt6-luna"), option);
  assert.throws(() => catalogModel([option], "unknown"));
  assert.throws(() =>
    catalogModel([option, { model: "gpt6-luna" }], "gpt6luna"),
  );
  const tools = [{ type: "function", name: "private-tool-label" }];
  const records = [
    { role: "developer", content: "private-instructions" },
    { role: "user", content: "private-input" },
    { type: "function_call_output", output: "private-output" },
  ];
  const meta = requestMetadata({
    input: [{ type: "additional_tools", role: "developer", tools }, ...records],
    reasoning: { effort: "medium" },
  });
  assert.equal(meta.tools, 1);
  assert.equal(meta.effort, "medium");
  assert.equal(
    meta.footprint.toolsBytes,
    Buffer.byteLength(JSON.stringify(tools)),
  );
  assert.equal(
    meta.footprint.returnedBytes,
    Buffer.byteLength(JSON.stringify(records[2])),
  );
  assert.doesNotMatch(JSON.stringify(meta), /private-/);
  const receipt = normalizeUsage({
    models: [option.model],
    usage: {
      input_tokens: 211,
      input_tokens_details: { cached_tokens: 56 },
      output_tokens: 19,
      output_tokens_details: { reasoning_tokens: 11 },
    },
  });
  assert.deepEqual(
    metering([{ status: 200, complete: true, response: receipt }]).usage,
    { input: 211, output: 19, cached: 56 },
  );
});

test("comparison routes separate credentials and the wire meter stores sizes without message bodies", () => {
  const valid = "https://llm-sample.cn-beijing.maas.aliyuncs.com";
  const route = comparisonEndpoint("bailian", {
    TEAM_BENCH_BAILIAN_ORIGIN: valid,
  });
  assert.equal(route.base, valid + "/compatible-mode/v1");
  assert.equal(route.variable, "BAILIAN_API_KEY");
  for (const bad of [
    "http://llm-sample.cn-beijing.maas.aliyuncs.com",
    valid + ".invalid",
    valid + "/foo",
    valid + "@bad.invalid",
  ])
    assert.throws(() =>
      comparisonEndpoint("bailian", { TEAM_BENCH_BAILIAN_ORIGIN: bad }),
    );
  assert.throws(() =>
    comparisonEndpoint("local", {
      TEAM_BENCH_LOCAL_PORT: "http://bad.invalid",
    }),
  );
  const local = comparisonEndpoint("local", { TEAM_BENCH_LOCAL_PORT: "49165" });
  assert.equal(local.base, "http://127.0.0.1:49165/v1");
  assert.equal(local.variable, "TEAM_BENCH_LOCAL_KEY");
  assert.equal(comparisonEndpoint("dashscope").variable, "DASHSCOPE_API_KEY");
  const tools = [{ type: "function", function: { name: "test_tool" } }];
  const prompt = {
    tools,
    messages: [
      { role: "system", content: "secret-system" },
      { role: "user", content: "secret-user" },
      { role: "tool", content: "secret-result" },
    ],
  };
  const measured = requestFootprint(prompt);
  assert.equal(measured.toolsBytes, Buffer.byteLength(JSON.stringify(tools)));
  assert.equal(
    measured.systemBytes,
    Buffer.byteLength(JSON.stringify([prompt.messages[0]])),
  );
  assert.equal(
    measured.dialogueBytes,
    Buffer.byteLength(JSON.stringify(prompt.messages.slice(1))),
  );
  assert.equal(
    measured.returnedBytes,
    Buffer.byteLength(JSON.stringify(prompt.messages[2])),
  );
  assert.doesNotMatch(JSON.stringify(measured), /secret-|test_tool/);
});

test("a team command must be tied to the published versions and the current independent read-only review", () => {
  const producer = {
    id: "write",
    memberId: "writer",
    requirementId: "req",
    status: "accepted",
    artifactIds: ["source", "result"],
    workspaceMode: "isolated",
    publication: { state: "published" },
  };
  const review = {
    id: "review",
    memberId: "reader",
    reviewOf: "write",
    status: "submitted",
    attemptId: "last",
    inputs: ["result", "source"],
  };
  const attempt = {
    workId: "review",
    memberId: "reader",
    id: "last",
    status: "completed",
    config: { access: "read-only" },
  };
  const acceptance = {
    verdict: "accepted",
    workId: "write",
    requirementId: "req",
    reviewerMemberId: "reader",
    reviewerAttemptId: "last",
    artifactIds: ["source", "result"],
    criteria: [
      {
        evidenceType: "native_check",
        passed: true,
        evidenceEventIds: ["check"],
      },
    ],
  };
  const event = {
    id: "check",
    type: "execution.item",
    workId: "review",
    attemptId: "last",
    commandStatus: "completed",
    exitCode: 0,
  };
  const proof = (changes = {}) =>
    reviewProof(
      [
        { work: { ...producer, ...changes.producer }, attempts: [] },
        {
          work: { ...review, ...changes.review },
          attempts: [{ ...attempt, ...changes.attempt }],
        },
      ],
      [{ ...acceptance, ...changes.acceptance }],
      [{ ...event, ...changes.event }],
    );
  assert.deepEqual(proof(), { reviewed: true, commandVerified: true });
  assert.equal(
    proof({ event: { exitCode: null, nativeOutcome: "succeeded" } })
      .commandVerified,
    true,
  );
  for (const changes of [
    { review: { inputs: ["source", "old"] } },
    { review: { inputs: ["source", "source"] } },
    { review: { attemptId: "next" } },
    { producer: { memberId: "reader" } },
    { producer: { artifactIds: ["result", "other"] } },
    { acceptance: { requirementId: "other" } },
    { attempt: { status: "cancelled" } },
    { attempt: { config: { access: "workspace-write" } } },
  ])
    assert.deepEqual(proof(changes), {
      reviewed: false,
      commandVerified: false,
    });
  for (const changes of [
    { producer: { publication: { state: "pending" } } },
    { producer: { workspaceMode: "shared" } },
    { event: { id: "not-cited" } },
    { event: { workId: "write" } },
    { event: { attemptId: "old" } },
    { event: { exitCode: 1 } },
    { event: { nativeOutcome: "cancelled" } },
    { event: { commandStatus: "running" } },
    {
      acceptance: {
        criteria: [
          {
            evidenceType: "review_judgment",
            passed: true,
            evidenceEventIds: ["check"],
          },
        ],
      },
    },
  ])
    assert.deepEqual(proof(changes), {
      reviewed: true,
      commandVerified: false,
    });
});

function project(t, task) {
  const dir = fileURLToPath(new URL("../../.local/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  const root = mkdtempSync(path.join(dir, "comparison-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  prepare(root, task);
  return root;
}

test("the comparison rejects a completion claim, unparsable output and a correct edit with a changed caller", (t) => {
  const task = cases.fix,
    root = project(t, task);
  const evaluate = () =>
    grade(root, task, "All changes completed, tests passed.");
  const original = evaluate();
  assert.equal(original.passed, false);
  assert.equal(original.checks.execution, true);
  assert.equal(original.checks.case1, false);
  assert.equal(original.checks.case2, false);
  const solution = task.files["settings.mjs"].replaceAll("||", "??");
  writeFileSync(
    path.join(root, "settings.mjs"),
    solution.replaceAll("\n", "\\n"),
  );
  assert.equal(evaluate().checks.execution, false);
  writeFileSync(path.join(root, "settings.mjs"), solution);
  assert.equal(evaluate().passed, true);
  writeFileSync(path.join(root, "client.mjs"), task.files["client.mjs"] + "\n");
  assert.equal(evaluate().checks.writeScope, false);
});

test("reports must exercise parsing, empty counts, labels, invalid input and immutable caller data", (t) => {
  const task = cases.report,
    root = project(t, task);
  assert.equal(grade(root, task).passed, false);
  for (const [name, from, to] of [
    ["parse.mjs", '"done"', '"done","paused"'],
    ["totals.mjs", "done: 0", "done: 0,paused: 0"],
    ["labels.mjs", 'done: "完成"', 'done: "完成",paused: "暂停"'],
  ])
    writeFileSync(path.join(root, name), task.files[name].replace(from, to));
  const absoluteResult = grade(root, task);
  assert.equal(absoluteResult.passed, true);
  assert.deepEqual(
    grade(path.relative(process.cwd(), root), task),
    absoluteResult,
  );
  writeFileSync(
    path.join(root, "parse.mjs"),
    "export const parse=rows=>rows.reverse();",
  );
  assert.equal(grade(root, task).passed, false);
});

test("a usage receipt before cancellation counts toward consumption but never toward successful model output", () => {
  const report = metering([
    {
      status: 200,
      complete: true,
      response: {
        models: ["main"],
        usage: { prompt_tokens: 110, completion_tokens: 10 },
      },
    },
    {
      status: 200,
      complete: false,
      failure: "cancelled",
      response: {
        models: ["interrupted"],
        usage: {
          prompt_tokens: 4000,
          completion_tokens: 41,
          prompt_tokens_details: { cached_tokens: 2300 },
        },
      },
    },
    { status: 400, complete: true, code: "Arrearage" },
  ]);
  assert.equal(report.successful, 1);
  assert.deepEqual(report.reportedModel, ["main"]);
  assert.deepEqual(report.usage, { input: 110, output: 10, cached: 0 });
  assert.deepEqual(report.allReported, {
    count: 2,
    usage: { input: 4110, output: 51, cached: 2300 },
  });
  assert.deepEqual(report.interruptedReported, {
    count: 1,
    usage: { input: 4000, output: 41, cached: 2300 },
  });
});

test("successful responses with missing usage remain outside measured totals", () => {
  const report = metering([
    {
      status: 200,
      complete: true,
      response: {
        models: ["model"],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 15,
          prompt_tokens_details: { cached_tokens: 70 },
        },
      },
    },
    { status: 200, complete: true, response: { models: ["model"] } },
    { status: 200, complete: false },
    { status: 429, complete: true },
  ]);
  assert.deepEqual(
    [report.requested, report.successful, report.measured],
    [4, 2, 1],
  );
  assert.deepEqual(report.usage, { input: 100, output: 15, cached: 70 });
  assert.equal(metering([]).usage, null);
});

test("the package control records a regression even with a long assertion stack, but never counts a broken runner", () => {
  const submitted = arrayTestResult({
    exitCode: 0,
    output: "ok 1 - cycle\n# tests 1\n# pass 1\n# fail 0\n",
  });
  const control = (message) =>
    arrayTestResult({
      exitCode: 1,
      output:
        "not ok 1 - cycle\n" +
        message +
        "\n" +
        "    at package/index.js:32\n".repeat(140) +
        "# tests 1\n# pass 0\n# fail 1\n",
    });
  assert(
    detectedArrayRegression(
      submitted,
      control("ERR_ASSERTION: expected TypeError"),
    ),
  );
  assert(!detectedArrayRegression(submitted, control("Cannot find module")));
  assert(!detectedArrayRegression(submitted, submitted));
  assert(
    !detectedArrayRegression(
      submitted,
      arrayTestResult({ exitCode: 1, output: "RangeError: missing command" }),
    ),
  );
});
