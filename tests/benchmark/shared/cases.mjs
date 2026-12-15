import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

export const digest = (v) => createHash("sha256").update(v).digest("hex");
const retry = {
  "settings.mjs": `export function retries(project, global) {
  return project.retries || global.retries || 3;
}
`,
  "client.mjs": `import { retries } from "./settings.mjs";
export function requestPolicy(project, global) {
  return { retries: retries(project, global), backoffMs: 250 };
}
`,
  "README.md":
    "项目的重试次数优先，未配置时继承全局配置。两者都没有时默认重试 3 次。0 表示禁用重试。\n",
};

export const cases = {
  diagnose: {
    files: retry,
    writes: [],
    prompt:
      "项目把重试次数设为 0，全局设为 7，调用 requestPolicy 仍会重试。只读排查。告诉我导致问题的源文件、错误表达式和实际返回的重试次数，解释原因。不要改文件。",
    answer: {
      origin: /\bsettings\.mjs\b/,
      expression: /project\.retries\s*\|\|\s*global\.retries/,
      effective: /(?:^|[^0-9])7(?:[^0-9]|$)/,
      cause:
        /(?:假值|假性|假值化|假\b|fals[ey]|逻辑或|短路|为假|为 false|被当[作成].{0,6}未|当成了空)/i,
    },
  },
  fix: {
    files: retry,
    writes: ["settings.mjs"],
    prompt:
      "项目配置 retries 为 0 时仍在重试。请根据项目文档修复配置继承。项目和全局两层的 0 都要有效，只有 null 或未设置才回退。保留已有调用方式，只改 settings.mjs。直接完成修改，简要说明验证依据。",
    entry: "client.mjs",
    fn: "requestPolicy",
    examples: [
      [{ retries: 0 }, { retries: 7 }, 0],
      [{}, { retries: 0 }, 0],
      [{ retries: null }, { retries: 13 }, 13],
      [{ retries: 2 }, { retries: 1 }, 2],
      [{}, {}, 3],
      [{ retries: null }, { retries: null }, 3],
      [{ retries: 0 }, {}, 0],
      [{ retries: 9 }, { retries: 0 }, 9],
    ].map(([p, g, n]) => ({
      args: [p, g],
      expected: { retries: n, backoffMs: 250 },
    })),
  },
  report: {
    files: {
      "parse.mjs": `const states = ["open", "done"];
export function parse(rows) {
  return rows.map(({id, state}) => {
    if (!states.includes(state)) throw new TypeError("invalid state");
    return { id, state };
  });
}
`,
      "totals.mjs": `export function totals(tasks) {
  const counts = { open: 0, done: 0 };
  for (const task of tasks) counts[task.state]++;
  return counts;
}
`,
      "labels.mjs": `export const labels = { open: "进行中", done: "完成" };
`,
      "report.mjs": `import { parse } from "./parse.mjs";
import { totals } from "./totals.mjs";
import { labels } from "./labels.mjs";
export function report(rows) {
  const counts = totals(parse(rows));
  return Object.entries(labels).map(([key, label]) => [label, counts[key]]);
}
`,
    },
    writes: ["parse.mjs", "totals.mjs", "labels.mjs"],
    prompt:
      "给任务报表增加 paused 状态。解析器要接受它，其他未知状态仍抛 TypeError。统计中即使没有暂停任务也要有 paused: 0，中文报表在原两行之后显示“暂停”和数量。保留现有导出、顺序和输入数据，只修改 parse.mjs、totals.mjs、labels.mjs。直接完成修改，简要说明验证依据。",
    entry: "report.mjs",
    fn: "report",
    examples: [
      ...[
        [],
        ["paused"],
        ["open", "paused", "done", "paused"],
        ["done", "done", "open"],
      ].map((states) => ({
        args: [states.map((state, i) => ({ id: String(i), state }))],
        expected: ["进行中", "完成", "暂停"].map((label, i) => [
          label,
          states.filter((s) => s === ["open", "done", "paused"][i]).length,
        ]),
      })),
      { args: [[{ id: "a", state: "unknown" }]], throws: "TypeError" },
      {
        args: [
          [
            { id: "a", state: "paused" },
            { id: "b", state: "Paused" },
          ],
        ],
        throws: "TypeError",
      },
      {
        entry: "totals.mjs",
        fn: "totals",
        args: [[]],
        expected: { open: 0, done: 0, paused: 0 },
      },
      {
        entry: "parse.mjs",
        fn: "parse",
        args: [[{ id: "b", state: "paused" }]],
        expected: [{ id: "b", state: "paused" }],
      },
    ],
  },
};

export function prepare(folder, task) {
  for (const [name, bytes] of Object.entries(task.files))
    writeFileSync(path.join(folder, name), bytes, { flag: "wx" });
}

// The oracle lives outside the project. Compare actual results in the parent,
// never accept a model's report or expose the expected answers to the program.
const driver = `
  import { isDeepStrictEqual } from 'node:util';
  const inputs = JSON.parse(process.argv[1]);
  const out=[];
  for (const {entry,fn,args} of inputs) {
    const input=structuredClone(args);
    const mod=await import('./'+entry);
    try { out.push({value: mod[fn](...input), unchanged:isDeepStrictEqual(input,args)}); }
    catch (err) { out.push({error:err.name,unchanged:isDeepStrictEqual(input,args)}); }
  }
  process.stdout.write(JSON.stringify(out));
`;

export function grade(projectRoot, task, answer = "") {
  // The isolated process starts in the sample. Resolve its exact read grants
  // before changing cwd, including when a caller rechecks a relative path.
  const folder = path.resolve(projectRoot);
  const checks = {},
    hashes = {},
    changes = [];
  const entries = readdirSync(folder).filter((f) => f !== ".git");
  checks.fileSet = isDeepStrictEqual(
    entries.sort(),
    Object.keys(task.files).sort(),
  );
  for (const [name, original] of Object.entries(task.files)) {
    const file = path.join(folder, name);
    const s = lstatSync(file, { throwIfNoEntry: false });
    if (!s?.isFile() || s.size > 100_000 || s.nlink !== 1) {
      checks.fileSet = false;
      continue;
    }
    hashes[name] = digest(readFileSync(file));
    if (hashes[name] !== digest(original)) changes.push(name);
  }
  checks.writeScope = changes.every((name) => task.writes.includes(name));
  for (const [name, pattern] of Object.entries(task.answer ?? {}))
    checks[name] = pattern.test(answer);
  if (task.examples) {
    const inputs = task.examples.map(
      ({ entry = task.entry, fn = task.fn, args }) => ({ entry, fn, args }),
    );
    const res =
      checks.fileSet &&
      checks.writeScope &&
      spawnSync(
        process.execPath,
        [
          "--permission",
          ...Object.keys(task.files).map(
            (name) => "--allow-fs-read=" + path.join(folder, name),
          ),
          "--disallow-code-generation-from-strings",
          "--max-old-space-size=64",
          "--input-type=module",
          "-e",
          driver,
          JSON.stringify(inputs),
        ],
        {
          cwd: folder,
          env: {},
          encoding: "utf8",
          windowsHide: true,
          timeout: 4000,
          maxBuffer: 128_000,
        },
      );
    let results;
    try {
      if (res.status === 0) results = JSON.parse(res.stdout);
    } catch {
      /* incomplete or extraneous stdout */
    }
    checks.execution =
      Array.isArray(results) && results.length === inputs.length;
    task.examples.forEach(({ expected, throws }, i) => {
      const actual = results?.[i];
      checks["case" + (i + 1)] =
        actual?.unchanged === true &&
        (throws
          ? actual.error === throws
          : !actual.error && isDeepStrictEqual(actual.value, expected));
    });
  }
  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    hashes,
    changes,
  };
}
