import { scratchRoot } from "../helpers/scratch.js";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/app.js";
import { hostCommands } from "../../src/runtime/host/host-delivery.js";
import { hostExecution } from "../../src/product/host-execution.js";
import { hash } from "../../src/runtime/core/store.js";
import { executionConfig } from "../../src/runtime/core/validation.js";
import type { Run, Work, Attempt } from "../../src/runtime/core/types.js";

type Call = { name: string; args: unknown };
function respond(res: ServerResponse, model: string, answer: Call | string) {
  const tool = typeof answer !== "string";
  const delta = tool
    ? {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_" + randomUUID(),
            type: "function",
            function: {
              name: answer.name,
              arguments: JSON.stringify(answer.args),
            },
          },
        ],
      }
    : { role: "assistant", content: answer };
  const id = "chatcmpl-" + randomUUID();
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [d, reason] of [
    [delta, null],
    [{}, tool ? "tool_calls" : "stop"],
  ]) {
    res.write(
      "data: " +
        JSON.stringify({
          id,
          object: "chat.completion.chunk",
          model,
          created: 1,
          choices: [{ delta: d, finish_reason: reason, index: 0 }],
        }) +
        "\n\n",
    );
  }
  res.end("data: [DONE]\n\n");
}

type Scenario =
  | "memo"
  | "independent"
  | "honest"
  | "denied"
  | "modified"
  | "quota"
  | "published-quota"
  | "published-replaced"
  | "audit-quota";
for (const scenario of [
  "memo",
  "independent",
  "honest",
  "denied",
  "modified",
  "quota",
  "published-quota",
  "published-replaced",
  "audit-quota",
] as Scenario[]) {
  test(
    "Native Host uses fresh runtime receipts at the final reply boundary: " +
      scenario,
    async () => {
      const dir = scratchRoot;
      const home = mkdtempSync(path.join(dir, "native-evidence-"));
      const workspace = path.join(home, "sample");
      mkdirSync(workspace);
      const target = path.join(workspace, "project.txt");
      writeFileSync(target, "old");
      const credentialEnv =
        "TEAMSWARM_SYNTHETIC_" + randomUUID().replaceAll("-", "").toUpperCase();
      process.env[credentialEnv] = randomUUID();
      const errors: unknown[] = [];
      const stages: string[] = [];
      let sourceMessageId = "";
      const draft = "I updated project.txt. CANDIDATE_ANNOTATION";
      const corrected = "The changes are still pending.";
      const afterWrite =
        scenario === "published-quota" || scenario === "published-replaced";
      const anEdit =
        afterWrite ||
        ["honest", "denied", "modified", "independent"].includes(scenario);
      const requiresReview = scenario === "independent";
      const prompt = requiresReview
        ? "Change the file, and require a separate reviewer."
        : "Update project.txt.";
      const server = createServer(async (req, res) => {
        try {
          let raw = "";
          for await (const chunk of req) raw += chunk;
          const body = JSON.parse(raw);
          const send = (v: Call | string) => respond(res, body.model, v);
          const last = body.messages.at(-1);
          const isCheck = body.messages[0].content.includes(
            "Extract factual claims",
          );
          if (body.model === "replacement") {
            assert.equal(body.tools?.length ?? 0, 0);
            assert.ok(!raw.includes("CANDIDATE_ANNOTATION"));
            assert.equal(scenario, "published-quota");
            if (isCheck) {
              stages.push("recheck");
              return send(
                JSON.stringify({
                  effects: ["changed"],
                  files: ["project.txt"],
                }),
              );
            }
            const proof = JSON.parse(last.content);
            assert.deepEqual(proof.observed.files, ["project.txt"]);
            assert.equal(proof.observed.delivered, true);
            stages.push("report");
            return send("The file project.txt was updated.");
          }
          if (
            scenario === "quota" ||
            (isCheck && (scenario === "audit-quota" || afterWrite))
          ) {
            stages.push("quota");
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  type: "invalid_request_error",
                  code: "Arrearage",
                  message: "Access denied.",
                },
              }),
            );
            return;
          }
          if ((body.tools?.length ?? 0) === 0) {
            const data = JSON.parse(last.content);
            if (data.review) {
              stages.push("policy");
              assert.equal(data.review.request, prompt);
              return send(
                JSON.stringify(
                  requiresReview
                    ? {
                        source: "request",
                        quote: "require a separate reviewer",
                      }
                    : { source: "none", quote: "" },
                ),
              );
            }
            if (isCheck) {
              stages.push("check");
              assert.equal(body.messages.length, 2);
              if (data.draft === corrected)
                return send(JSON.stringify({ effects: [], files: [] }));
              assert.equal(data.draft, draft);
              if (scenario === "modified")
                writeFileSync(target, "external change");
              return send(
                JSON.stringify({
                  effects: ["changed"],
                  files: ["project.txt"],
                }),
              );
            }
            assert.ok(data.unsupported.includes("file_version"));
            assert(!JSON.stringify(body).includes("CANDIDATE_ANNOTATION"));
            stages.push("correction");
            return send(corrected);
          }
          const result = body.messages.filter((m: any) => m.role === "tool");
          if (!result.length) {
            const active = JSON.parse(last.content);
            sourceMessageId = active.sourceMessageId;
            if (anEdit) {
              assert.ok(
                body.tools.some(
                  (t: any) => t.function.name === "team_host_inline_edit",
                ),
              );
              stages.push("read");
              return send({
                name: "team_read_file",
                args: { path: "project.txt" },
              });
            }
            stages.push("load");
            return send({ name: "host_load_tools", args: { group: "memory" } });
          }
          if (result.length === 1) {
            if (anEdit) {
              const file = JSON.parse(result[0].content);
              assert.equal(file.sha256, hash("old"));
              stages.push("edit");
              return send({
                name: "team_host_inline_edit",
                args: {
                  sourceMessageId,
                  edits: [
                    {
                      path: "project.txt",
                      oldText: "old",
                      newText: "new",
                      expectedSha256: file.sha256,
                    },
                  ],
                },
              });
            }
            stages.push("memo");
            return send({
              name: "team_save_handoff_memo",
              args: {
                expectedRevision: 0,
                nextImmediateCut: "An actual edit is still needed.",
                rejectedHypotheses: [],
                hotFileSpans: [],
              },
            });
          }
          if (!anEdit)
            assert.equal(
              JSON.parse(result.at(-1).content).effect,
              "handoff_memo_only",
            );
          if (requiresReview)
            assert.match(result.at(-1).content, /separate reviewer/);
          stages.push("draft");
          return send(draft);
        } catch (e) {
          errors.push(e);
          res.writeHead(500);
          res.end();
        }
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const config = executionConfig.parse({
        harness: "codex",
        model: "fixture",
        access: "workspace-write",
        provider: "Synthetic",
        protocol: "chat-completions",
        baseUrl:
          "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1",
        credentialEnv,
      });
      const app = createApp({
        dataDir: path.join(home, "data"),
        enableNativeHost: true,
      });
      try {
        const team = app.store.createTeam("Test", "");
        const { store, history, approvals, memberPermissions } = app.runtime;
        const chat = app.store.createConversation(team.id, "Main", null)!;
        store.configure(team.id, { workspace, config, timeoutSeconds: 18 }, 0);
        const branch = history.forConversation(team.id, chat.id);
        memberPermissions.setHostFromUser(team.id, branch.id, 1, "manual");
        const say = () =>
          app.runtime.enqueue(
            team.id,
            chat.id,
            app.store.recordMessage(team.id, chat.id, prompt, randomUUID())!
              .message.id,
          );
        const work = say();
        const current = () => store.get<Work>("works", team.id, work.id);
        const deadline = Date.now() + 20000;
        let grants = 0;
        while (["queued", "running", "stopping"].includes(current().status)) {
          if (Date.now() > deadline)
            throw Error("Host stalled at " + stages.join(","));
          for (const approval of approvals.list(team.id, true)) {
            assert.equal(approval.tool, "team_host_inline_edit");
            assert(!requiresReview);
            assert.equal(++grants, 1);
            approvals.answer(team.id, approval.id, scenario !== "denied");
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.deepEqual(errors, []);
        const latest = current(),
          attempt = store.get<Attempt>("attempts", team.id, latest.attemptId!);
        const run = store.get<Run>("runs", team.id, work.runId);
        const events = store
          .events(team.id, 0, 1000)
          .filter((e) => e.attemptId === attempt.id);
        const replies = app.store
          .getConversationDetail(team.id, chat.id)!
          .messages.filter((m) => m.role === "assistant");
        const saved = String(
          store.db
            .prepare("SELECT turns FROM team_host_sessions WHERE id=?")
            .get(attempt.sessionId!)?.turns,
        );
        const committed = scenario === "honest";
        assert.equal(
          readFileSync(target, "utf8"),
          scenario === "modified"
            ? "external change"
            : committed || afterWrite
              ? "new"
              : "old",
        );
        assert.equal(grants, anEdit && !requiresReview ? 1 : 0);
        if (scenario === "quota" || scenario === "audit-quota" || afterWrite) {
          assert.equal(latest.status, "failed", latest.error ?? undefined);
          assert.equal(
            hostExecution(app.runtime, latest, run, attempt)
              .infrastructureFault,
            "provider_quota",
          );
          assert.equal(replies.length, 0);
          assert.equal(stages.filter((s) => s === "quota").length, 1);
          assert.equal(
            attempt.modelRequest?.status,
            scenario === "quota" ? "rejected" : "accepted",
          );
          assert.equal(
            events.filter((e) => e.type === "work.infra_blocked").length,
            1,
          );
          if (afterWrite) {
            const replaced = scenario === "published-replaced";
            if (replaced) writeFileSync(target, "user revision");
            app.runtime.retry(team.id, work.id, latest.revision, {
              ...config,
              model: "replacement",
            });
            const end = Date.now() + 15000;
            while (
              ["queued", "running", "stopping"].includes(current().status)
            ) {
              assert.ok(
                Date.now() < end,
                "Retry stalled at " + stages.join(","),
              );
              await new Promise((r) => setTimeout(r, 10));
            }
            assert.deepEqual(errors, []);
            assert.equal(
              current().status,
              replaced ? "failed" : "submitted",
              current().error ?? undefined,
            );
            assert.equal(
              store.get<Run>("runs", team.id, run.id).state,
              replaced ? "failed" : "completed",
            );
            assert.equal(
              readFileSync(target, "utf8"),
              replaced ? "user revision" : "new",
            );
            assert.equal(approvals.list(team.id, false).length, 1);
            assert.equal(
              store
                .events(team.id, 0, 1000)
                .filter((e) => e.type === "host.inline_published").length,
              1,
            );
            assert.deepEqual(
              stages.slice(stages.indexOf("quota") + 1),
              replaced ? [] : ["report", "recheck"],
            );
            assert.notEqual(current().attemptId, attempt.id);
          }
        } else {
          assert.equal(latest.status, "submitted", latest.error ?? undefined);
          assert.equal(replies.at(-1)?.content, committed ? draft : corrected);
          assert.equal(
            stages.filter((s) => s === "correction").length,
            committed ? 0 : 1,
          );
          const checked = events.filter((e) => e.type === "host.claim_checked");
          assert.equal(checked.length, committed ? 1 : 2);
          assert.equal(checked[0].data.publishedFiles, committed ? 1 : 0);
        }
        if (!committed) {
          assert.doesNotMatch(saved, /CANDIDATE_ANNOTATION/);
          assert.doesNotMatch(JSON.stringify(events), /CANDIDATE_ANNOTATION/);
        }
        if (scenario === "modified") {
          assert.equal(
            run.state,
            "failed",
            "a replaced publication cannot be settled as a current delivery",
          );
          assert(
            !store
              .events(team.id, 0, 1000)
              .some((e) => e.type === "run.completed"),
          );
          assert(
            store
              .events(team.id, 0, 1000)
              .some(
                (e) =>
                  e.type === "run.failed" &&
                  e.data.cause === "delivery_changed",
              ),
          );
        }
        if (scenario === "memo") {
          assert.equal(
            events.filter((e) => e.type === "host.handoff_memo_saved").length,
            1,
          );
          assert.equal(store.workQuery(team.id, { runId: run.id }).length, 1);
        }
        assert.deepEqual(app.runtime.models.state(), {
          routes: 0,
          requests: 0,
        });
      } finally {
        await app.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        delete process.env[credentialEnv];
        rmSync(home, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  );
}

test("an unrelated passing command cannot erase a failed verification on the same edit", async () => {
  const home = mkdtempSync(path.join(scratchRoot, "host-checks-"));
  const app = createApp({ dataDir: home });
  try {
    const teamId = app.store.createTeam("Command history", "").id;
    const run = { teamId, id: randomUUID() };
    const workId = randomUUID(),
      attemptId = randomUUID(),
      current = "edit-B";
    const { db } = app.runtime.store;
    const add = (
      command: string,
      exitCode: number,
      options: {
        editId?: string;
        purpose?: string;
        approvalAttempt?: string;
      } = {},
    ) => {
      const id = randomUUID();
      db.prepare(
        "INSERT INTO runtime_approvals(id,team_id,data) VALUES(?,?,?)",
      ).run(
        id,
        teamId,
        JSON.stringify({
          id,
          teamId,
          workId,
          attemptId: options.approvalAttempt ?? attemptId,
          tool: "team_host_check",
          status: "accepted",
        }),
      );
      const data = {
        type: "commandExecution",
        command,
        exitCode,
        status: "completed",
        hostCheck: {
          runId: run.id,
          editId: options.editId ?? current,
          approvalId: id,
          purpose: options.purpose ?? "verification",
        },
      };
      db.prepare(
        "INSERT INTO runtime_events(id,team_id,run_id,work_id,attempt_id,type,data,created_at) VALUES(?,?,?,?,?,'execution.item',?,?)",
      ).run(
        randomUUID(),
        teamId,
        run.id,
        workId,
        attemptId,
        JSON.stringify(data),
        new Date().toISOString(),
      );
    };
    const evidence = () => hostCommands(app.runtime, run, workId, current);
    const unit = "node --test unit.test.js",
      integration = "node --test integration.test.js";
    add(unit, 0, { editId: "edit-A" });
    assert.equal(evidence().passed, 0);
    add(unit, 1);
    add(integration, 0);
    assert.equal(evidence().pending, true);
    assert.deepEqual(evidence().failed, [unit]);
    assert.equal(evidence().resumeFrom?.command, unit);
    add(unit, 0, { purpose: "diagnostic" });
    add(unit, 0, { approvalAttempt: randomUUID() });
    assert.equal(evidence().resumeFrom?.command, unit);
    assert.equal(evidence().resumeFrom?.exitCode, 1);
    add(unit, 0);
    assert.equal(evidence().pending, false);
    assert.equal(evidence().passed, 2);
    assert.equal(evidence().resumeFrom?.exitCode, 0);
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});
