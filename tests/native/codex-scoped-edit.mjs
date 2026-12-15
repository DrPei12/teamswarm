// Windows Codex protocol regression. Uses an actual CLI/MCP server and a loopback model.
// Run with node --import tsx tests/native/codex-scoped-edit.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CodexHarness,
  isBoundedReviewSandbox,
} from "../../apps/server/src/runtime/harness/codex.ts";
import { ModelGateway } from "../../apps/server/src/runtime/models/model-gateway.ts";
import { WorkspaceAccess } from "../../apps/server/src/runtime/workspace/workspace-access.ts";
import { toolSpecs } from "../../apps/server/src/runtime/core/validation.ts";
import { prepareExecutionEnvironment } from "../../apps/server/src/runtime/harness/execution-environment.ts";

const root = path.resolve(
  ".local/rework",
  "scoped-edit-" + randomUUID().slice(0, 8),
);
const workspace = path.join(root, "project"),
  scratch = path.join(root, "scratch");
const credentialEnv = "TEAM_SCOPED_EDIT_FIXTURE";
process.env[credentialEnv] = randomUUID();
process.env.TEAM_CODEX_HOME = path.join(root, "codex");
process.env.TEAM_HARNESS_HOME = path.join(root, "harness");
for (const dir of [workspace, scratch, process.env.TEAM_CODEX_HOME])
  mkdirSync(dir, { recursive: true });
writeFileSync(path.join(workspace, "owned.txt"), "before\n");
writeFileSync(path.join(workspace, "other.txt"), "preserve\n");
const access = new WorkspaceAccess(workspace, ["owned.txt"]);
const requests = [],
  calls = [],
  failures = [];
const model = "qwen-plus";
let review = false;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(
      req.headers.authorization,
      "Bearer " + process.env[credentialEnv],
    );
    let raw = "";
    for await (const b of req) raw += b;
    const body = JSON.parse(raw);
    const tool = body.tools.find((t) =>
      t.function?.name.includes(
        review ? "team_execution_environment" : "team_edit_file",
      ),
    );
    assert.ok(tool, "The CLI must advertise the tool in the assigned scope");
    const n = requests.length;
    requests.push(
      body.messages.filter((m) => m.role === "tool").map((m) => m.content),
    );
    const name = n === 0 ? "other.txt" : "owned.txt";
    const delta =
      n < (review ? 1 : 2)
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "file_" + n,
                type: "function",
                function: {
                  name: tool.function.name,
                  arguments: review
                    ? "{}"
                    : JSON.stringify({
                        path: name,
                        expectedSha256: access.read(name).sha256,
                        oldText: n === 0 ? "preserve" : "before",
                        newText: "after",
                      }),
                },
              },
            ],
          }
        : { role: "assistant", content: "Finished." };
    const id = "chatcmpl-" + randomUUID();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (choices) =>
      res.write(
        "data: " +
          JSON.stringify({
            id,
            model,
            object: "chat.completion.chunk",
            created: 1,
            choices,
          }) +
          "\n\n",
      );
    emit([{ index: 0, delta, finish_reason: null }]);
    emit([
      { index: 0, delta: {}, finish_reason: n < 2 ? "tool_calls" : "stop" },
    ]);
    res.end("data: [DONE]\n\n");
  } catch (e) {
    failures.push(e);
    res.writeHead(400);
    res.end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const gateway = new ModelGateway(root);
const harness = gateway.wrap(new CodexHarness());
let actual, turn;
const timer = setTimeout(() => void harness.close(), 55000);
try {
  const input = {
    workspace,
    isolatedWorkspace: true,
    workspaceBoundary: { writePaths: ["owned.txt"] },
    verificationDirectory: scratch,
    executionRequirements: { scratchWrite: true },
    config: {
      harness: "codex",
      access: "workspace-write",
      model,
      provider: "Fixture",
      protocol: "chat-completions",
      effort: "none",
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      credentialEnv,
      permissions: {
        harness: "codex",
        sandbox: "read-only",
        approvalPolicy: "on-request",
      },
    },
    contextIsolation: "branch",
    input: "Edit the assigned fixture only.",
    instructions: "Use the Team file contract.",
    tools: toolSpecs.filter((t) => t.name === "team_edit_file"),
    onSession: (_, value) => {
      actual = value;
    },
    onTurn: (id) => {
      turn = id;
    },
    onEvent: () => {},
    onPermission: async () => "deny",
    onTool: async (name, args) => {
      assert.equal(name, "team_edit_file");
      calls.push(args.path);
      return access.edit(
        args.path,
        args.oldText,
        args.newText,
        args.expectedSha256,
      );
    },
  };
  const result = await harness.execute(input);
  if (failures.length) throw failures[0];
  assert.equal(result.status, "completed", result.error);
  assert.ok(turn);
  assert.ok(isBoundedReviewSandbox(actual.sandbox, scratch));
  assert.equal(actual.nativeSourceAccess, "read-only");
  assert.equal(
    readFileSync(path.join(workspace, "other.txt"), "utf8"),
    "preserve\n",
  );
  assert.deepEqual(
    calls,
    ["other.txt", "owned.txt"],
    JSON.stringify(requests.slice(-1)).slice(0, 550),
  );
  assert.equal(
    readFileSync(path.join(workspace, "owned.txt"), "utf8"),
    "after\n",
  );
  console.log("Scoped edit OK", actual.userAgent, requests.length, turn);
  review = true;
  for (const approvalPolicy of ["never", "on-request"]) {
    requests.length = 0;
    let environments = 0;
    const checked = await harness.execute({
      ...input,
      input: "Inspect the prepared scratch location.",
      workspaceBoundary: { writePaths: [] },
      config: {
        ...input.config,
        access: "read-only",
        permissions: { ...input.config.permissions, approvalPolicy },
      },
      tools: toolSpecs.filter((t) => t.name === "team_execution_environment"),
      onTool: async (name) => {
        assert.equal(name, "team_execution_environment");
        environments++;
        return prepareExecutionEnvironment(scratch, { scratchWrite: true });
      },
    });
    if (failures.length) throw failures[0];
    assert.equal(checked.status, "completed", checked.error);
    assert.ok(isBoundedReviewSandbox(actual.sandbox, scratch));
    assert.equal(
      environments,
      approvalPolicy === "never" ? 0 : 1,
      JSON.stringify(requests.at(-1)).slice(0, 350),
    );
    if (approvalPolicy === "never")
      assert.match(JSON.stringify(requests.at(-1)), /approval policy is never/);
    assert.equal(
      readFileSync(path.join(workspace, "owned.txt"), "utf8"),
      "after\n",
    );
    console.log("Scoped environment OK", approvalPolicy, environments, turn);
  }
} finally {
  clearTimeout(timer);
  await harness.close();
  await gateway.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}
