// Opt-in integration test. Use only synthetic projects; consumes real model quota.
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { verifyBuild } from "../../scripts/release/release-identity.mjs";
import { cases, prepare, grade, digest } from "./shared/cases.mjs";
import { product, routeInstructions } from "./shared/product.mjs";
import { native, sharedNative } from "./shared/native.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { values } = parseArgs({
  options: {
    live: { type: "boolean" },
    "require-command": { type: "boolean" },
    cohort: { type: "string" },
    connection: { type: "string" },
    "account-profile": { type: "string" },
    placement: { type: "string", default: "preference" },
    shared: { type: "boolean" },
    route: { type: "string" },
    task: { type: "string" },
    model: { type: "string" },
    producer: { type: "string", default: "codex" },
    reviewer: { type: "string" },
    effort: { type: "string", default: "none" },
    seconds: { type: "string", default: "180" },
    requests: { type: "string", default: "24" },
  },
});
const { route, task: name, producer, placement } = values;
let model = values.model;
const reviewer = values.reviewer ?? "codex";
const cli = route === "codex" || route === "claude";
const connection = values.connection ?? "dashscope";
const effort =
  values.effort === "default" ||
  (connection === "chatgpt" && values.effort === "none")
    ? null
    : values.effort;
const timeout = Number(values.seconds) * 1000,
  requests = Number(values.requests);
const routes = ["codex", "claude", "host", "worker", "team", "auto"];
if (
  !values.live ||
  (values["require-command"] &&
    (route !== "team" || !cases[name]?.writes?.length)) ||
  !["dashscope", "bailian", "local", "chatgpt"].includes(connection) ||
  (connection === "chatgpt" && (!model || cli)) ||
  (values["account-profile"] !== undefined && connection !== "chatgpt") ||
  (cli && !values.shared && values.connection !== undefined) ||
  (connection === "local" && !model) ||
  (values.cohort !== undefined && !/^[a-z0-9]{1,12}$/.test(values.cohort)) ||
  !["preference", "request"].includes(placement) ||
  (values.shared && !cli) ||
  (model !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(model)) ||
  !["codex", "pi"].includes(producer) ||
  (values.reviewer !== undefined &&
    (route !== "team" || !["codex", "pi"].includes(reviewer))) ||
  !routes.includes(route) ||
  !Object.hasOwn(cases, name) ||
  !Number.isInteger(timeout) ||
  timeout < 10000 ||
  timeout > 900000 ||
  !Number.isInteger(requests) ||
  requests < 1 ||
  requests > 100
)
  throw Error(
    "Use --live --route " +
      routes.join("|") +
      " --task " +
      Object.keys(cases).join("|") +
      " [--shared] [--connection dashscope|bailian|local|chatgpt] [--account-profile default] [--model ID] [--effort none] [--placement request|preference] [--producer codex|pi] [--reviewer codex|pi] [--require-command] [--seconds 180] [--requests 24]",
  );
const build = verifyBuild(root);
let official;
if (connection === "chatgpt") {
  const { officialSelection } =
    await import("./shared/chatgpt.mjs");
  official = await officialSelection(
    root,
    model,
    values["account-profile"] ?? "default",
    effort,
  );
  model = official.model;
}
const id =
  "compare-" +
  (values.cohort ? values.cohort + "-" : "") +
  route +
  "-" +
  (values.shared ? "shared-" : "") +
  name +
  "-" +
  randomUUID().slice(0, 8);
const base = path.join(root, ".local", "rework", id),
  folder = path.join(base, "projects", "sample");
const constraint = routeInstructions[route] ?? "";
const task = { ...cases[name], requireCommand: !!values["require-command"] };
if (placement === "request" && constraint) task.prompt += "\n" + constraint;
if (task.requireCommand)
  task.prompt +=
    "\n请在隔离工作副本中完成修改。独立评审成员必须在候选版本上实际运行 Node 验证正常情况和边界情况，用成功的命令回执作为必要验收条件。通过后将验收过的同一版本发布到项目。若不能运行，请说明阻塞，不要仅凭阅读代码验收。";
mkdirSync(folder, { recursive: true });
execFileSync("git", ["init", "--quiet"], { cwd: folder, windowsHide: true });
prepare(folder, task);
const input = {
  id,
  cohort: values.cohort,
  route,
  name,
  producer: ["worker", "team"].includes(route) ? producer : undefined,
  reviewer: route === "team" ? reviewer : undefined,
  requireCommand: task.requireCommand,
  shared: !!values.shared,
  placement: constraint ? placement : undefined,
  constraint: constraint || undefined,
  connection: cli && !values.shared ? "native" : connection,
  selectedModel: model ?? (cli && !values.shared ? "default" : "qwen-plus"),
  effort:
    (route === "claude" || route === "codex") && !values.shared
      ? undefined
      : effort,
  startedAt: new Date().toISOString(),
  build: build.sourceSha256,
  platform: process.platform,
  node: process.version,
  prompt: task.prompt,
  inputSha256: digest(
    JSON.stringify({ files: task.files, prompt: task.prompt }),
  ),
  timeoutMs: timeout,
  requests,
};
const save = (name, obj) =>
  writeFileSync(
    path.join(base, name + ".json"),
    JSON.stringify(obj, null, 2) + "\n",
    { flag: "wx" },
  );
save("input", input);
console.log("Project", id);
const run =
  route === "codex" || route === "claude"
    ? values.shared
      ? sharedNative
      : native
    : product;
let result, outcome;
try {
  result = await run({
    root,
    base,
    id,
    folder,
    route,
    task,
    producer,
    reviewer,
    official,
    connection,
    placement,
    model,
    effort,
    timeout,
    requests,
  });
  outcome = grade(folder, task, result.answer);
} catch (error) {
  // Do not invent an outcome or store an exception containing configuration
  // when a launcher, network bridge or external check stops unexpectedly.
  save("result", {
    ...input,
    ok: false,
    passed: false,
    reason: result ? "grading_error" : "runner_error",
    outcome: null,
    exitCode: Number.isInteger(error?.exitCode) ? error.exitCode : undefined,
  });
  throw error;
}
const { answer, ...diagnostics } = result;
const summary = {
  ...input,
  ...diagnostics,
  outcome,
  ...(!result.reason && !outcome.passed ? { reason: "outcome_mismatch" } : {}),
  passed: result.ok && outcome.passed,
};
save("result", summary);
if (answer) save("answer", { answer });
console.log(
  JSON.stringify({
    id,
    passed: summary.passed,
    reason: summary.reason,
    ok: result.ok,
    durationMs: result.durationMs,
    version: result.version,
    reportedModel: result.reportedModel,
    usage: result.usage,
    allReported: result.allReported,
    interruptedReported: result.interruptedReported,
    operations: result.operations?.length,
    checks: outcome.checks,
  }),
);
if (!summary.passed) process.exitCode = 1;
