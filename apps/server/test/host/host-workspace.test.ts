import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HostWorkspace } from "../../src/runtime/host/host-workspace.js";
import { WorkspaceAccess } from "../../src/runtime/workspace/workspace-access.js";
import { diagnosticLocations } from "../../src/runtime/harness/host-verification.js";
import { HostFeedback } from "../../src/runtime/harness/host-feedback.js";
import { pathToFileURL } from "node:url";

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "host-workspace-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const directory = path.join(root, "project");
  const write = (key: string, data: string) => {
    const p = path.join(directory, key);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, data);
  };
  write("src/入口.ts", "first match\r\nsecond MATCH\r\nthird match");
  write("test/main.ts", "test Match");
  for (const p of [
    ".git/info",
    "docs/.env.local",
    "docs/.aws/config",
    ".npmrc",
    ".credentials.json",
    ".ssh/keys.ts",
    "node_modules/a/test",
    "dist/test.js",
    ".local/storage",
    "app-state/session",
    "bin.dat",
  ])
    write(p, (p === "bin.dat" ? "\0" : "") + "excluded MATCH");
  const guarded = [path.join(directory, "app-state")];
  return {
    directory,
    write,
    host: new HostWorkspace(directory, guarded),
    access: new WorkspaceAccess(directory, ["src/", "test/"], guarded),
  };
}

test("project search visits only readable sources, advances within a file and keeps line numbers stable", async (t) => {
  const { host } = fixture(t),
    signal = new AbortController().signal;
  const first = await host.search({ query: "match", limit: 2 }, signal);
  assert.deepEqual(
    first.matches.map((item) => [item.path, item.line]),
    [
      ["src/入口.ts", 1],
      ["src/入口.ts", 2],
    ],
  );
  assert.equal(first.more, true);
  const more = await host.search({ query: "match", after: first.next }, signal);
  assert.deepEqual(
    more.matches.map((item) => [item.path, item.line]),
    [
      ["src/入口.ts", 3],
      ["test/main.ts", 1],
    ],
  );
  assert.equal(more.more, false);
  assert.equal(
    (await host.search({ query: "MATCH", caseSensitive: true }, signal)).matches
      .length,
    1,
  );
  assert.deepEqual(
    (
      await host.search(
        { mode: "paths", query: "main", directory: "./test/" },
        signal,
      )
    ).matches,
    [{ path: "test/main.ts" }],
  );
  assert.equal(
    (await host.search({ query: "Match", pathFilter: "入口" }, signal)).matches
      .length,
    3,
  );
  await assert.rejects(
    host.search({ query: "match", directory: "../" }, signal),
    { code: "invalid_workspace_path" },
  );
  await assert.rejects(host.search({ query: "match" }, AbortSignal.abort()), {
    name: "AbortError",
  });
});

test("batched reads pin the observed bytes, preserve line endings and refuse stale and overlapping replacements", (t) => {
  const { host, access, write, directory } = fixture(t);
  const [excerpt, missing] = host.read({
    files: [
      { path: "src/入口.ts", startLine: 2, endLine: 2 },
      { path: "test/new.ts" },
    ],
  });
  assert.equal(excerpt.text, "second MATCH\r\n");
  assert.equal(missing.exists, false);
  const input = (oldText: string, newText: string) => ({
    path: "src/入口.ts",
    oldText,
    newText,
  });
  const changes = host.editInput(
    { edits: [input("first match", "one"), input("third match", "three")] },
    "current",
  );
  assert(changes.edits.every((e) => e.expectedSha256 === excerpt.sha256));
  const result = access.prepareReplacements("src/入口.ts", changes.edits);
  assert.equal(result.bytes.toString(), "one\r\nsecond MATCH\r\nthree");
  assert.throws(
    () =>
      access.prepareReplacements(
        "src/入口.ts",
        host.editInput(
          { edits: [input("first", "x"), input("first match", "y")] },
          "current",
        ).edits,
      ),
    { code: "edit_overlap" },
  );
  write("src/入口.ts", "external");
  assert.throws(
    () => access.prepareReplacements("src/入口.ts", changes.edits),
    { code: "file_changed" },
  );
  assert.equal(
    readFileSync(path.join(directory, "src/入口.ts"), "utf8"),
    "external",
  );
  assert.throws(
    () =>
      host.editInput(
        { edits: [{ path: "test/main.ts", oldText: "test", newText: "new" }] },
        "current",
      ),
    { code: "inline_read_required" },
  );
  assert.throws(
    () =>
      host.editInput(
        { edits: [{ path: "test/new.ts", oldText: "", newText: "new" }] },
        "current",
      ),
    { code: "inline_read_required" },
  );
  assert.equal(
    host.editInput(
      {
        edits: [
          {
            path: "test/new.ts",
            oldText: "",
            newText: "new",
            expectedSha256: null,
          },
        ],
      },
      "current",
    ).edits[0].expectedSha256,
    null,
  );
  assert.throws(
    () =>
      host.read({ files: [{ path: "src/入口.ts" }, { path: ".env.local" }] }),
    { code: "invalid_workspace_path" },
  );
  renameSync(directory, directory + "-old");
  mkdirSync(directory);
  assert.throws(() => host.read({ files: [{ path: "src/入口.ts" }] }), {
    code: "workspace_identity",
  });
});

test("test diagnostics point at actual project lines and never open private or parent files", (t) => {
  const { directory, write } = fixture(t);
  write("src/reader.ts", "const input=[];\ncheck(input);\n");
  const outside = path.join(directory, "..", "outside.js");
  writeFileSync(outside, "private");
  const file = path.join(directory, "src", "reader.ts");
  const log = [
    "test at src/reader.ts:1:1",
    " at test (" + pathToFileURL(file).toString() + ":2:3)",
    " at " + outside + ":1:1",
    " at .local/hidden.ts:1:1",
    " at .ssh/keys.ts:1:1",
  ].join("\n");
  write(".local/hidden.ts", "secret");
  assert.deepEqual(diagnosticLocations(directory, log), [
    {
      path: "src/reader.ts",
      line: 2,
      startLine: 1,
      text: "const input=[];\ncheck(input);\n",
    },
  ]);
});

test("source reaches the Host literally and identical command failures are distinguished from a new cause", () => {
  const feedback = new HostFeedback();
  const code = "const path = /\\s+/;\n";
  assert(
    feedback.render("team_read_files", {}, [{ text: code }], "").includes(code),
  );
  const result = (output: string) =>
    feedback.render(
      "team_host_check",
      { argv: ["node", "--test"] },
      { exitCode: 1, output },
      "",
    );
  assert(!result("failure A (12.312ms)").includes("same check"));
  assert(result("failure A (180.39ms)").includes("same check"));
  assert(!result("failure B (180.39ms)").includes("same check"));
});

test("recursive project lookup respects nested ignore files in both modes even with a starting directory", async (t) => {
  const { host, write } = fixture(t);
  write(".gitignore", "*.log\nignored/\n");
  write("detail/.gitignore", "!show.log\nsecret.*\n");
  write("detail/show.log", "keyword");
  write("detail/secret.md", "keyword");
  write("detail/hidden.log", "keyword");
  write("ignored/leak.txt", "keyword");
  write("other.log", "keyword");
  const signal = new AbortController().signal;
  assert.deepEqual(
    (await host.search({ query: "keyword" }, signal)).matches.map(
      (m) => m.path,
    ),
    ["detail/show.log"],
  );
  assert.deepEqual(
    (
      await host.search(
        {
          directory: process.platform === "win32" ? "DETAIL" : "detail",
          query: ".log",
          mode: "paths",
        },
        signal,
      )
    ).matches,
    [{ path: "detail/show.log" }],
  );
  assert.deepEqual(
    (await host.search({ directory: "ignored", query: "keyword" }, signal))
      .matches,
    [],
  );
});
