import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/app.js";
import { ProductStore } from "../../src/product/product.js";
import {
  aggregateSubagents,
  inspectWorkspaceChanges,
} from "../../src/product/team-overview.js";

function git(cwd: string, args: string[]) {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@teamswarm.local",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@teamswarm.local",
    },
  });
}

test("an overview never reports files outside the bound folder, including staged renames or non-ASCII names", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "overview-scope-"));
  try {
    git(root, ["init", "-b", "feature/nested"]);
    const nested = path.join(root, "模块");
    mkdirSync(nested);
    writeFileSync(path.join(root, "unrelated.txt"), "ignore\n");
    writeFileSync(path.join(nested, "原名.txt"), "unchanged\n");
    writeFileSync(path.join(nested, "文档.txt"), "first\n");
    git(root, ["add", "."]);
    git(root, ["commit", "-m", "Baseline"]);
    git(root, ["mv", "模块/原名.txt", "模块/新 文件.txt"]);
    writeFileSync(path.join(root, "unrelated.txt"), "not shown\n");
    writeFileSync(path.join(root, "new.txt"), "outside\n");
    writeFileSync(path.join(nested, "文档.txt"), "first\n中文\n");
    const view = await inspectWorkspaceChanges(nested);
    assert.equal(view.branch, "feature/nested");
    assert.equal(view.dirtyCount, 2);
    assert.deepEqual(
      view.files.map((f) => f.path).sort(),
      ["文档.txt", "新 文件.txt"].sort(),
    );
    assert.equal(
      view.files.find((f) => f.path === "新 文件.txt")?.status,
      "renamed",
    );
    assert.equal(view.additions, 1);
    assert.equal(view.deletions, 0);
    assert.equal(view.files.find((f) => f.path === "文档.txt")?.additions, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inspectWorkspaceChanges reports real git branch, dirty count, additions, deletions and falls back cleanly", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-overview-git-"));
  try {
    // Non-git directory falls back cleanly without throwing
    const nonGit = await inspectWorkspaceChanges(root);
    assert.equal(nonGit.isGitRepo, false);
    assert.equal(nonGit.dirtyCount, 0);
    assert.deepEqual(nonGit.files, []);

    // Initialize real git repo
    git(root, ["init", "-b", "main"]);
    writeFileSync(path.join(root, "app.ts"), "const a = 1;\nconst b = 2;\n");
    git(root, ["add", "app.ts"]);
    git(root, ["commit", "-m", "initial"]);

    const clean = await inspectWorkspaceChanges(root);
    assert.equal(clean.isGitRepo, true);
    assert.equal(clean.branch, "main");
    assert.equal(clean.dirtyCount, 0);
    assert.equal(clean.additions, 0);
    assert.equal(clean.deletions, 0);

    // Modify tracked file + add untracked file
    writeFileSync(
      path.join(root, "app.ts"),
      "const a = 10;\nconst b = 2;\nconst c = 3;\n",
    );
    writeFileSync(path.join(root, "notes.md"), "hello\n");

    const dirty = await inspectWorkspaceChanges(root);
    assert.equal(dirty.isGitRepo, true);
    assert.equal(dirty.branch, "main");
    assert.equal(dirty.dirtyCount, 2);
    assert.equal(dirty.additions, 2);
    assert.equal(dirty.deletions, 1);
    assert.ok(
      dirty.files.some((f) => f.path === "app.ts" && f.status === "modified"),
    );
    assert.ok(
      dirty.files.some(
        (f) => f.path === "notes.md" && f.status === "untracked",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("aggregateSubagents groups native threads and derives accurate running vs finished status", () => {
  const summaries = aggregateSubagents(
    [
      {
        id: "1",
        kind: "tool",
        title: "Audit API routes",
        status: "running",
        nativeThreadId: "thread-alpha-01",
        createdAt: "2026-11-29T00:00:00Z",
      },
      {
        id: "2",
        kind: "tool",
        title: "Inspect git diff",
        status: "completed",
        nativeThreadId: "thread-beta-02",
        createdAt: "2026-11-29T00:00:01Z",
      },
      {
        id: "3",
        kind: "tool",
        title: "Non-subagent root tool",
        status: "completed",
        createdAt: "2026-11-29T00:00:02Z",
      },
    ],
    { id: "host:t1", name: "Host", kind: "host" },
  );
  assert.equal(summaries.length, 2);
  const alpha = summaries.find((s) => s.id === "thread-alpha-01")!;
  const beta = summaries.find((s) => s.id === "thread-beta-02")!;
  assert.equal(alpha.status, "running");
  assert.equal(alpha.isFinished, false);
  assert.equal(beta.status, "completed");
  assert.equal(beta.isFinished, true);
});

test("GET /api/product/teams/:teamId/overview enforces auth, team isolation, and returns real workspace overview", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-overview-http-"));
  const repoDir = path.join(root, "repo");
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  const app = createApp({
    apiPort: port,
    dataDir: path.join(root, "data"),
    harnesses: [],
  });
  server.on("request", app.app);
  try {
    git(root, ["init", "-b", "feat-overview", repoDir]);
    writeFileSync(path.join(repoDir, "index.ts"), "export const v = 1;\n");
    git(repoDir, ["add", "index.ts"]);
    git(repoDir, ["commit", "-m", "init"]);
    writeFileSync(
      path.join(repoDir, "index.ts"),
      "export const v = 2;\nexport const w = 3;\n",
    );

    const team = app.store.createTeam("Overview QA", repoDir);
    const product = new ProductStore(app.runtime);
    product.configureDefault(team.id, repoDir);

    // Unauthenticated rejected
    const unauth = await fetch(
      `${origin}/api/product/teams/${team.id}/overview`,
    );
    assert.equal(unauth.status, 401);

    // Missing team returns 404
    const missing = await fetch(
      `${origin}/api/product/teams/nonexistent-team/overview`,
      { headers: { authorization: `Bearer ${app.controlToken}` } },
    );
    assert.equal(missing.status, 404);

    // Authorized team overview returns real git changes & empty subagents cleanly
    const res = await fetch(`${origin}/api/product/teams/${team.id}/overview`, {
      headers: { authorization: `Bearer ${app.controlToken}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      teamId: string;
      changes: {
        isGitRepo: boolean;
        branch?: string;
        dirtyCount: number;
        additions: number;
        deletions: number;
      };
      hostSubagents: unknown[];
      memberGroups: unknown[];
    };
    assert.equal(body.teamId, team.id);
    assert.equal(body.changes.isGitRepo, true);
    assert.equal(body.changes.branch, "feat-overview");
    assert.equal(body.changes.dirtyCount, 1);
    assert.equal(body.changes.additions, 2);
    assert.equal(body.changes.deletions, 1);
    assert.deepEqual(body.hostSubagents, []);
    assert.deepEqual(body.memberGroups, []);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Git status failure is not a clean or non-repository result and a later read recovers", async () => {
  const root = mkdtempSync(
    path.join(tmpdir(), "teamswarm-overview-unreadable-"),
  );
  try {
    git(root, ["init", "-b", "main"]);
    writeFileSync(path.join(root, "note.txt"), "pending");
    const index = path.join(root, ".git", "index");
    writeFileSync(index, "invalid index", { flag: "wx" });
    const failed = await inspectWorkspaceChanges(root);
    assert.equal(failed.inspection, "unavailable");
    assert.notEqual(failed.branch, "main");
    rmSync(index);
    const ready = await inspectWorkspaceChanges(root);
    assert.equal(ready.inspection, undefined);
    assert.equal(ready.isGitRepo, true);
    assert.equal(ready.dirtyCount, 1);
    assert.equal(ready.files[0].path, "note.txt");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
