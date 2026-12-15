// Opt-in shared-model comparison. Each run starts from the installed open-source
// package. The official account stays behind TeamSwarm's local model gateway.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, isDeepStrictEqual } from "node:util";
import {
  verifyBuild,
  filesUnder,
  digest,
} from "../../scripts/release/release-identity.mjs";
import {
  officialMeter,
  officialSelection,
} from "./shared/chatgpt.mjs";
import { product } from "./shared/product.mjs";
import { metering } from "./shared/meter.mjs";
import { installResponsesMeter } from "./shared/responses-meter.mjs";
import {
  runArrayTests,
  detectedArrayRegression,
  verifySoloProject,
} from "./shared/solo-checks.mjs";

const { values } = parseArgs({
  options: {
    live: { type: "boolean" },
    route: { type: "string" },
    model: { type: "string", default: "gpt6-luna" },
    effort: { type: "string", default: "low" },
    "account-profile": { type: "string", default: "default" },
    requests: { type: "string", default: "18" },
    seconds: { type: "string", default: "240" },
  },
});
const { route, effort } = values,
  requests = Number(values.requests),
  timeout = Number(values.seconds) * 1000;
assert(
  process.platform === "win32" &&
    values.live &&
    ["host", "codex", "claude"].includes(route),
  "Use --live --route host|codex|claude on Windows with an existing ChatGPT connection.",
);
assert(
  Number.isInteger(requests) &&
    requests >= 1 &&
    requests <= 50 &&
    Number.isInteger(timeout) &&
    timeout >= 10000 &&
    timeout <= 600000,
);
const root = fileURLToPath(new URL("../../", import.meta.url)),
  build = verifyBuild(root);
const official = await officialSelection(
  root,
  values.model,
  values["account-profile"],
  effort,
);
const task = {
  prompt:
    "这个包在数组直接或间接引用自身时，对 cycles 选项的处理和普通对象不一致。请修复数组及混合嵌套的环处理，保持既有排序、比较器、共享引用和普通数据的输出语义。只修改 index.js 和 README.md，新增 test/array-cycles.test.js，用 node:test 覆盖直接循环、混合循环和普通共享引用，并在 README 里补充用法。只完成实现、测试编写和文档，不运行测试，外部会统一执行验证。可以使用工具检查项目文件。独立完成，不创建成员或子代理。最后简短说明改动。",
  writes: ["index.js", "README.md", "test/array-cycles.test.js"],
  hostOnly: true,
};
const source = path.join(root, "node_modules/fast-json-stable-stringify");
assert.equal(realpathSync.native(source), source);
const pkg = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8"));
assert.equal(pkg.name, "fast-json-stable-stringify");
const files = filesUnder(source, [
  "index.js",
  "index.d.ts",
  "package.json",
  "test",
  "README.md",
  "LICENSE",
  "example",
  "benchmark",
]);
assert(
  !files[task.writes[2]],
  "The project already contains the requested regression file.",
);
const id = "compare-project-" + route + "-" + randomUUID().slice(0, 8);
const base = path.join(root, ".local/rework", id),
  folder = path.join(base, "projects/source");
const save = (name, value) =>
  writeFileSync(
    path.join(base, name + ".json"),
    JSON.stringify(value, null, 2),
    { flag: "wx" },
  );
function copyProject(destination) {
  mkdirSync(destination, { recursive: true });
  assert.equal(realpathSync.native(destination), destination);
  for (const [f, h] of Object.entries(files)) {
    const from = path.join(source, f),
      to = path.join(destination, f);
    assert.equal(realpathSync.native(from), from);
    assert.equal(digest(readFileSync(from)), h);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}
copyProject(folder);
const git = (...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=" + path.join(base, "no-hooks"),
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: folder, windowsHide: true },
  );
git("init", "--quiet");
git("add", "--all", "--", ".");
git(
  "-c",
  "user.name=TeamSwarm local evaluation",
  "-c",
  "user.email=local@invalid.example",
  "-c",
  "commit.gpgSign=false",
  "commit",
  "--quiet",
  "-m",
  "Project baseline",
);
const model = official.model;
const input = {
  id,
  route,
  model,
  effort,
  requests,
  timeout,
  build: build.sourceSha256,
  package: pkg.name,
  version: pkg.version,
  prompt: task.prompt,
  allowed: task.writes,
  files,
  inputSha256: digest(
    JSON.stringify({ files, task, model, effort, requests, timeout }),
  ),
};
save("input", input);
console.log(id, input.inputSha256);
async function cli() {
  const { native } = await import("./shared/native.mjs");
  const { ModelGateway } =
    await import("../../apps/server/dist/runtime/models/model-gateway.js");
  const guard = await officialMeter({ base, official, timeout, requests });
  const data = path.join(base, "data");
  let gateway, restore, lease;
  try {
    restore = installResponsesMeter({ ...guard.env, TEAM_DATA_DIR: data });
    gateway = new ModelGateway(data);
    lease = await gateway.lease({
      harness: route === "codex" ? "codex" : "claude-code",
      model,
      effort,
      protocol: "responses",
      chatgptAccountId: official.accountId,
      access: "workspace-write",
    });
    const result = await native({
      route,
      task,
      folder,
      timeout,
      model,
      lease,
      base,
    });
    const measured = metering(guard.log);
    return {
      ...result,
      cliModel: result.reportedModel,
      cliUsage: result.usage,
      ...measured,
      ok: !!(
        result.ok &&
        !guard.blocked.length &&
        measured.successful &&
        measured.reportedModel.includes(model)
      ),
      ...(guard.blocked.length ? { reason: "comparison_boundary" } : {}),
    };
  } finally {
    try {
      try {
        await lease?.release();
      } finally {
        await gateway?.close();
      }
    } finally {
      restore?.();
      await guard.close();
    }
  }
}
const report = {
  id,
  route,
  passed: false,
  startedAt: new Date().toISOString(),
};
try {
  const run =
    route === "host"
      ? await product({
          root,
          base,
          id,
          folder,
          route,
          task,
          connection: "chatgpt",
          official,
          placement: "request",
          model,
          effort,
          requests,
          timeout,
        })
      : await cli();
  report.run = run;
  const log = path.join(base, "requests.jsonl");
  const wire = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((s) => JSON.parse(s))
    : [];
  report.observedEfforts = [...new Set(wire.map((r) => r.effort))];
  report.matched =
    wire.length > 0 &&
    wire.every((r) => r.model === model && r.effort === effort) &&
    wire.length <= requests;
  if (route === "host")
    report.hostOnly =
      !!run.work.length &&
      run.work.every(
        (w) =>
          w.attempts.length &&
          w.attempts.every((a) => a.executor === "teamswarm-host"),
      );
  const final = filesUnder(
    folder,
    readdirSync(folder).filter((f) => f !== ".git"),
  );
  report.changed = [...new Set([...Object.keys(files), ...Object.keys(final)])]
    .filter((f) => files[f] !== final[f])
    .sort();
  report.scope =
    isDeepStrictEqual(report.changed, task.writes.slice().sort()) &&
    task.writes.every((f) => !!final[f]);
  if (report.scope) {
    // Never execute generated code in the evaluator process. Both candidates
    // and original-version controls get the same read-only, offline sandbox.
    report.external = await verifySoloProject("arrays", folder, base);
    report.submitted = await runArrayTests(folder, base);
    const control = path.join(base, "control-project");
    copyProject(control);
    copyFileSync(
      path.join(folder, task.writes[2]),
      path.join(control, task.writes[2]),
    );
    report.control = await runArrayTests(control, base);
    report.regression = detectedArrayRegression(
      report.submitted,
      report.control,
    );
  }
  report.passed = !!(
    run.ok &&
    report.matched &&
    report.hostOnly !== false &&
    report.scope &&
    report.external?.passed &&
    report.regression
  );
} finally {
  report.leaseRemoved = !existsSync(
    path.join(base, "data/chatgpt-accounts.json"),
  );
  report.passed = report.passed && report.leaseRemoved;
  report.finishedAt = new Date().toISOString();
  save("result", report);
  console.log(
    JSON.stringify({
      id,
      passed: report.passed,
      source: report.scope,
      tests: report.submitted?.count,
      regression: report.regression,
      external: report.external?.passed,
      reason: report.run?.reason,
      ms: report.run?.durationMs,
      requests: report.run?.requested,
      effort: report.observedEfforts,
      leaseRemoved: report.leaseRemoved,
    }),
  );
}
if (!report.passed) process.exitCode = 1;
