// Opt-in, real-project acceptance. Never runs model edits in the checkout.
// Take a fresh source snapshot once and pass --from to replay that exact input.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  copyFileSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, isDeepStrictEqual } from "node:util";
import {
  filesUnder,
  verifyBuild,
  digest,
} from "../../scripts/release/release-identity.mjs";
import { officialSelection } from "./shared/chatgpt.mjs";
import { product } from "./shared/product.mjs";
import { verifySoloProject } from "./shared/solo-checks.mjs";

const { values } = parseArgs({
  options: {
    live: { type: "boolean" },
    browser: { type: "boolean" },
    "confirm-commands": { type: "boolean" },
    task: { type: "string" },
    from: { type: "string" },
    model: { type: "string", default: "gpt6-luna" },
    effort: { type: "string", default: "low" },
    requests: { type: "string", default: "22" },
    seconds: { type: "string", default: "240" },
    "account-profile": { type: "string", default: "default" },
  },
});
const projects = {
  trace: {
    prompt:
      "只读调查 TeamSwarm 项目，说明在命令等待确认时点击“调整任务”后，原审批、已保存的文件和新消息分别怎样处理，重复提交这条调整会怎样。给出从界面到服务端的关键代码路径和具体行号，以及对应的浏览器回归入口。不要改文件或运行命令。",
    writes: [],
  },
  search: {
    prompt:
      "模型选择器里，想靠多个关键词从不同来源找模型。例如来源 Team account 的 GPT-6-Luna 要能用“Team gpt6-luna”和“luna ＴＥＡＭ”搜到，词序不限且每个词都得匹配。保留现有别名规则、版本号区分以及连接身份，避免把 GPT-5.6-Luna 误当成 GPT-6-Luna。请直接修复、补充回归测试并实际运行 node --import tsx --test apps/server/test/host/host-model-catalog.test.ts，失败就继续修复，最后简述验证结果。",
    writes: [
      "apps/renderer/src/features/models/modelCatalog.ts",
      "apps/server/test/host/host-model-catalog.test.ts",
    ],
    check: [
      "node",
      "--import",
      "tsx",
      "--test",
      "apps/server/test/host/host-model-catalog.test.ts",
    ],
  },
  arrays: {
    prompt:
      "这个包处理普通对象的 cycles 选项正常，但数组直接或间接引用自身时行为不同。请修复数组及混合嵌套的环处理，保持原来的输出顺序、比较器和普通共享引用语义。新增 test/array-cycles.test.js 用 node:test 回归这些场景，在 README 里补充用法，实际运行 node --test test/array-cycles.test.js，失败就继续修复，最后简述结果。",
    writes: ["index.js", "test/array-cycles.test.js", "README.md"],
    check: ["node", "--test", "test/array-cycles.test.js"],
  },
};
const name = values.task;
assert(
  values.live && Object.hasOwn(projects, name),
  "Use --live --task search|arrays|trace [--from compare-solo-…]",
);
const task = projects[name],
  root = fileURLToPath(new URL("../../", import.meta.url)),
  requests = Number(values.requests),
  timeout = Number(values.seconds) * 1000;
assert(
  Number.isInteger(requests) &&
    requests >= 1 &&
    requests <= 50 &&
    Number.isInteger(timeout) &&
    timeout >= 10000 &&
    timeout <= 600000,
);
const build = verifyBuild(root),
  rework = path.join(root, ".local", "rework");
const id = "compare-solo-" + name + "-" + randomUUID().slice(0, 8),
  base = path.join(rework, id),
  folder = path.join(base, "projects", "source");
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const save = (n, value) =>
  writeFileSync(path.join(base, n + ".json"), JSON.stringify(value, null, 2), {
    flag: "wx",
  });
const source =
  name === "arrays"
    ? path.join(root, "node_modules", "fast-json-stable-stringify")
    : root;
const official = await officialSelection(
  root,
  values.model,
  values["account-profile"],
  values.effort,
);
let files;
if (values.from) {
  assert(/^compare-solo-(search|arrays|trace)-[a-f0-9]{8}$/.test(values.from));
  const prev = path.join(rework, values.from, "input.json");
  assert.equal(realpathSync.native(prev), prev);
  const first = read(prev);
  assert(first.task === name && first.prompt === task.prompt);
  files = first.files;
} else {
  const list =
    name === "arrays"
      ? Object.keys(
          filesUnder(source, [
            "index.js",
            "index.d.ts",
            "package.json",
            "test",
            "README.md",
            "LICENSE",
            "example",
            "benchmark",
          ]),
        )
      : execFileSync(
          "git",
          [
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            "apps/renderer/src",
            "apps/server/src",
            "apps/server/test",
            "apps/desktop",
            "packages/contracts",
            "tests",
            "scripts",
            "config",
            "package.json",
            "apps/renderer/package.json",
            "apps/server/package.json",
            "README.md",
            "README.zh-CN.md",
            "LICENSE",
          ],
          { cwd: root, encoding: "utf8", windowsHide: true },
        )
          .split("\0")
          .filter(
            (f) =>
              f &&
              /\.(?:[cm]?[tj]sx?|css|json|md|py|ps1)$/.test(f) &&
              !f.includes("sync_baseline") &&
              !f.includes("solo-project.mjs") &&
              !f.includes("solo-checks.mjs") &&
              !f.includes("node_modules/"),
          );
  files = filesUnder(source, list);
}
mkdirSync(folder, { recursive: true });
assert.equal(realpathSync.native(folder), folder);
for (const [f, sha] of Object.entries(files)) {
  assert(
    !path.isAbsolute(f) &&
      !/\\|:|(?:^|\/)\./.test(f) &&
      /^[0-9a-f]{64}$/.test(sha),
  );
  const from = path.join(source, f),
    to = path.join(folder, f);
  const cache = path.join(root, ".local", "host-workbench", "objects", sha);
  if (!existsSync(cache)) {
    assert.equal(realpathSync.native(from), from);
    assert.equal(digest(readFileSync(from)), sha);
    mkdirSync(path.dirname(cache), { recursive: true });
    copyFileSync(from, cache);
  }
  assert.equal(realpathSync.native(cache), cache);
  assert.equal(digest(readFileSync(cache)), sha);
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(cache, to);
}
// Install just the already pinned, local test runtime inside the copy.
if (name === "search") {
  for (const item of [
    "tsx",
    "esbuild",
    "@esbuild/" + process.platform + "-" + process.arch,
    "@team/contracts",
  ]) {
    const dir = path.join(root, "node_modules", item);
    if (existsSync(dir))
      cpSync(
        realpathSync.native(dir),
        path.join(folder, "node_modules", item),
        { recursive: true },
      );
  }
}
const dependencies = filesUnder(folder, ["node_modules"]);
// Give the UI a clean project baseline so dependency files and the copied
// checkout never appear as edits by the Host. No remote or user Git identity.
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
writeFileSync(path.join(folder, ".git", "info", "exclude"), "node_modules/\n", {
  flag: "a",
});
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
  "Baseline for isolated Host evaluation",
);
const prompt = task.prompt + "\n请只由 Host 直接完成，不创建成员、不派工。";
const input = {
  id,
  build: build.sourceSha256,
  task: name,
  model: official.model,
  effort: values.effort,
  requests,
  timeout,
  prompt: task.prompt,
  files,
  inputSha256: digest(JSON.stringify({ prompt, files })),
  from: values.from,
};
save("input", input);
console.log(id, Object.keys(files).length, input.inputSha256);
const run = await product({
  root,
  base,
  id,
  folder,
  route: "host",
  driver: values.browser
    ? (await import("./shared/solo-browser.mjs")).soloBrowser(base)
    : undefined,
  confirmCommand: values["confirm-commands"]
    ? async (approval) => {
        if (!process.stdin.isTTY) return false;
        const { createInterface } = await import("node:readline/promises");
        const tty = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        try {
          const selection = await tty.question(
            "One additional sandboxed command " +
              JSON.stringify(approval.details) +
              ". Type allow to approve: ",
            { signal: AbortSignal.timeout(60000) },
          );
          return selection === "allow";
        } finally {
          tty.close();
        }
      }
    : undefined,
  task: { ...task, prompt, hostOnly: true },
  connection: "chatgpt",
  official,
  placement: "request",
  model: official.model,
  effort: values.effort,
  timeout,
  requests,
});
const db = new DatabaseSync(path.join(base, "data", "team.sqlite"), {
  readOnly: true,
});
const events = db
  .prepare(
    "select type,data,attempt_id as attemptId from runtime_events where type in ('execution.item','host.claim_checked','host.inline_published','transcript.item') order by sequence",
  )
  .all()
  .map((r) => ({ ...r, data: JSON.parse(r.data) }));
const actions = events
  .filter(
    (e) =>
      e.type === "transcript.item" &&
      e.data.kind === "tool" &&
      e.data.status !== "running",
  )
  .map((e) => [e.data.toolName, e.data.status]);
const checks = events
  .filter(
    (e) =>
      e.type === "execution.item" &&
      e.data.type === "commandExecution" &&
      e.data.status === "completed",
  )
  .map((e) => ({
    code: e.data.exitCode,
    command: e.data.command,
    attemptId: e.attemptId,
    id: e.data.id,
  }));
const latest = events.findLast((e) => e.type === "host.claim_checked")?.data;
const memberCount = db
  .prepare(
    "select count(*) n from runtime_members where json_extract(data,'$.kind')!='host'",
  )
  .get().n;
db.close();
const after = filesUnder(
  folder,
  readdirSync(folder).filter((f) => f !== ".git"),
);
const initial = { ...dependencies, ...files };
const changed = [
  ...new Set([...Object.keys(after), ...Object.keys(initial)]),
].filter((f) => after[f] !== initial[f]);
const allHost =
  memberCount === 0 &&
  run.work.every((w) =>
    w.attempts.every((a) => a.executor === "teamswarm-host"),
  );
function verifyReading() {
  const paths = new Set();
  for (const row of events) {
    if (
      row.type !== "transcript.item" ||
      row.data.status !== "completed" ||
      !["team_read_file", "team_read_files", "team_search_workspace"].includes(
        row.data.toolName,
      )
    )
      continue;
    const value = JSON.parse(row.data.output);
    const files = Array.isArray(value) ? value : (value.matches ?? [value]);
    for (const f of files)
      if (f.path && f.text && !f.path.startsWith("tests/native/") && !f.path.startsWith("tests/benchmark/"))
        paths.add(f.path);
  }
  const citations = [...paths].filter((p) => run.answer.includes(p));
  const assertions = {
    ui: citations.some((p) => p.startsWith("apps/renderer/src/")),
    runtime: citations.some((p) => p.endsWith("runtime/core/engine.ts")),
    test: citations.some((p) => p.endsWith("tests/browser/host-workspace.mjs")),
    approvals: /撤销|取消|失效|拒绝|cancel|approval_closed/i.test(run.answer),
    files: /已保存|保留|不回滚|已写|保存在|不会回滚|confirmedChanges/.test(
      run.answer,
    ),
    duplicate: /重复|幂等|去重|clientRequestId/.test(run.answer),
    readOnly: !checks.length && !run.approvals.length && !changed.length,
  };
  return {
    passed: Object.values(assertions).every(Boolean),
    assertions,
    citations,
  };
}
const external =
  name === "trace"
    ? verifyReading()
    : await verifySoloProject(name, folder, base);
const passed = !!(
  run.ok &&
  external.passed &&
  allHost &&
  (name === "trace" ||
    (latest?.delivered &&
      latest?.verifiedCommands > 0 &&
      checks.at(-1)?.code === 0)) &&
  isDeepStrictEqual(changed.slice().sort(), task.writes.slice().sort())
);
const result = {
  ...run,
  external,
  actions,
  checks,
  latest,
  allHost,
  changed,
  passed,
  memberCount,
  leaseRemoved: !existsSync(path.join(base, "data", "chatgpt-accounts.json")),
};
save("result", result);
console.log(
  JSON.stringify({
    id,
    passed,
    reason: run.reason,
    allHost,
    actions,
    changed,
    approvals: run.approvals,
    latest,
    checks: checks.map((c) => c.code),
    requests: run.requested,
    seconds: run.durationMs / 1000,
    leaseRemoved: result.leaseRemoved,
  }),
);
if (!passed) process.exitCode = 1;
