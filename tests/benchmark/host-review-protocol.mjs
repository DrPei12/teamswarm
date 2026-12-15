// Local protocol integration fixture. Actual TeamRuntime, Codex workers, command and files.
// Model actions are scripted. This is never included in quality comparisons.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sendChatCompletion } from "./shared/fixture.mjs";
import { verifyBuild } from "../../scripts/release/release-identity.mjs";
import { cases, prepare, grade } from "./shared/cases.mjs";
import { product, routeInstructions } from "./shared/product.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url));
if (process.platform !== "win32")
  throw Error("The dedicated review command requires Windows.");
const build = verifyBuild(root);
const id = "review-protocol-" + randomUUID().slice(0, 8),
  base = path.join(root, ".local", "rework", id);
const folder = path.join(base, "projects", "sample");
const task = {
  ...cases.report,
  prompt:
    cases.report.prompt +
    "\n" +
    routeInstructions.team +
    "\n请独立运行报表，核对结果后再验收。",
};
const fixture = "protocol-fixture";
mkdirSync(folder, { recursive: true });
execFileSync("git", ["init", "--quiet"], { cwd: folder, windowsHide: true });
prepare(folder, task);
const changes = [
  ["parse.mjs", '"open", "done"', '"open", "done", "paused"'],
  ["totals.mjs", "open: 0, done: 0", "open: 0, done: 0, paused: 0"],
  ["labels.mjs", 'done: "完成"', 'done: "完成", paused: "暂停"'],
];
const criteria = [
  {
    key: "columns",
    text: "Accept paused and preserve existing report labels and order.",
  },
  {
    key: "example",
    text: "Run the report for paused and empty input to verify the totals.",
  },
];
const producerReply = "已派给执行成员，提交后需要独立验收。";
const reviewReply = "等待另一位成员独立检查候选。";
const deliveryReply =
  "已修改 parse.mjs、totals.mjs 和 labels.mjs。另一位成员运行了报表检查并独立验收，修改已发布。";
const serverKey = randomUUID(),
  events = [];
let owner, reviewer, production, artifacts, approval, commandEvent;
let produced = 0,
  inspected = 0,
  started = false,
  assignment = false,
  requestedReview = false;
const failures = [];
function decode(txt) {
  if (typeof txt !== "string") return txt;
  const start = txt.match(/(?:^|\n)Output:\r?\n/);
  if (start) txt = txt.slice(start.index + start[0].length);
  try {
    const v = JSON.parse(txt);
    if (Array.isArray(v) && v.length && v[0].type === "text")
      return decode(v[0].text);
    if (v?.content?.[0]?.text && !v.id) return decode(v.content[0].text);
    return v;
  } catch {
    return txt;
  }
}
function respond(body) {
  const names = body.tools?.map((t) => t.function?.name).filter(Boolean) ?? [];
  const has = (q) =>
    names.find(
      (n) => n === q || n.includes("_" + q + "_") || n.endsWith("__" + q),
    );
  const last = body.messages.at(-1);
  const lastText = Array.isArray(last.content)
    ? last.content.map((m) => m.text).join("")
    : last.content;
  const data = decode(lastText);
  const send = (action, args) => {
    const name = has(action);
    assert.ok(name, "missing " + action + ": " + names.slice(0, 8));
    events.push(action);
    return { name, args };
  };
  const say = (s) => {
    events.push("text");
    return s;
  };
  if (!names.length) {
    if (data?.review) {
      const quote = "由另一名成员独立验收";
      assert.ok(data.review.request.includes(quote));
      events.push("review constraint");
      return JSON.stringify({ source: "request", quote });
    }
    if (data?.draft) {
      events.push("verify");
      const effects =
        data.draft === deliveryReply
          ? ["assigned", "changed", "tested", "accepted", "delivered"]
          : data.draft === producerReply
            ? ["assigned"]
            : [];
      return JSON.stringify({
        effects,
        files: data.draft === deliveryReply ? task.writes : [],
      });
    }
    assert.fail(
      "unexpected no-tool call: " + Object.keys(data ?? {}).slice(0, 10),
    );
  }
  if (has("team_define_requirements")) {
    if (!started) {
      owner = data.current.members.items.find((m) => m.name === "执行成员")?.id;
      reviewer = data.current.members.items.find(
        (m) => m.name === "评审成员",
      )?.id;
      assert.ok(owner && reviewer && owner !== reviewer);
      const permissions = data.current.members.items.find(
        (m) => m.id === reviewer,
      ).execution;
      assert.match(permissions.producerCommandRestriction, /Pi/);
      assert.equal(permissions.isolatedReviewCommand, "team_review_command");
      started = true;
      return send("team_define_requirements", {
        content: task.prompt,
        affectedWorkIds: [],
        outcome: {
          specification: {
            valueGoal: "Add paused status in the report",
            invariants: [],
            criteria,
            nonGoals: [],
          },
        },
      });
    }
    if (!assignment) {
      assert.ok(data.id && !data.error, data.error ?? "missing requirement");
      assignment = true;
      return send("team_delegate", {
        title: "Report status",
        instructions: cases.report.prompt,
        memberId: owner,
        writePaths: task.writes,
        dependsOn: [],
        inputArtifactIds: [],
        verification: "independent",
        acceptanceCriteria: [
          { key: "columns", evidenceType: "review_judgment" },
          { key: "example", evidenceType: "native_check" },
        ],
      });
    }
    if (!production) {
      assert.ok(!data.error && data.id, data.error ?? "missing work");
      production = data.id;
      assert.deepEqual(
        data.acceptanceCriteria,
        criteria.map((v) => v.text),
      );
      return say(producerReply);
    }
    if (!requestedReview) {
      requestedReview = true;
      return send("team_review", {
        workId: production,
        reviewerMemberId: reviewer,
        instructions:
          "Check every changed file. Execute the report for empty and paused input and verify the results.",
      });
    }
    if (!artifacts) {
      assert.ok(
        !data.error && data.inputs?.length,
        data.error ?? "missing inputs",
      );
      artifacts = data.inputs;
      return say(reviewReply);
    }
    assert.ok(approval);
    return say(deliveryReply);
  }
  if (has("team_accept_work")) {
    const step = inspected++;
    if (!step) return send("team_read_artifacts", { artifactIds: artifacts });
    if (step === 1) {
      assert.ok(
        !data?.error && String(lastText).includes("paused"),
        "candidate not received",
      );
      const check =
        "import {report} from './report.mjs'; import assert from 'node:assert/strict'; assert.deepEqual(report([{id:8,state:'paused'}]),[['进行中',0],['完成',0],['暂停',1]]); assert.deepEqual(report([]),[['进行中',0],['完成',0],['暂停',0]]); console.log('report-verified')";
      return send("team_review_command", {
        argv: ["node", "--input-type=module", "-e", check],
      });
    }
    if (step === 2) {
      assert.match(String(lastText), /report-verified/);
      return send("team_review_evidence", {});
    }
    if (step === 3) {
      const receipt =
        Array.isArray(data) &&
        data.find(
          (s) =>
            s.type === "commandExecution" &&
            s.exitCode === 0 &&
            s.status === "completed",
        );
      assert.ok(receipt?.id, "no command event");
      commandEvent = receipt.id;
      return send("team_accept_work", {
        verdict: "accepted",
        criteria: [
          {
            criterion: "outcome:columns",
            passed: true,
            evidenceType: "review_judgment",
            evidenceEventIds: [],
            evidence:
              "Checked all three input versions and the exported labels.",
          },
          {
            criterion: "outcome:example",
            passed: true,
            evidenceType: "native_check",
            evidenceEventIds: [commandEvent],
            evidence: "The empty and paused examples matched in Node.",
          },
        ],
      });
    }
    assert.ok(
      data?.verdict === "accepted" && data?.workId === production,
      "missing accepted verdict",
    );
    approval = data.id;
    return say("The assigned review is complete.");
  }
  if (has("team_submit_result")) {
    const step = produced++,
      change = changes[Math.floor(step / 2)];
    if (step && data.error)
      throw Error("failed tool: " + String(data.error).slice(0, 170));
    if (step < changes.length * 2) {
      const [name, oldText, newText] = change;
      if (step % 2 === 0) return send("team_read_file", { path: name });
      assert.ok(
        data.sha256 && data.text?.includes(oldText),
        "missing text/hash " + name,
      );
      return send("team_edit_file", {
        path: name,
        expectedSha256: data.sha256,
        oldText,
        newText,
      });
    }
    if (step === changes.length * 2)
      return send("team_submit_result", {
        files: task.writes,
        summary:
          "The candidate now supports paused statuses. Independent command verification pending.",
        usedArtifactIds: [],
      });
    return say("Candidate submitted, awaiting independent review.");
  }
  assert.fail("unexpected tools: " + names.slice(0, 9));
}
const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, "Bearer " + serverKey);
    assert.equal(req.url, "/v1/chat/completions");
    let raw = "";
    for await (const b of req) raw += b;
    const body = JSON.parse(raw);
    assert.equal(body.model, fixture);
    sendChatCompletion(res, body, respond(body));
  } catch (e) {
    failures.push(String(e.message).slice(0, 250));
    if (!res.headersSent)
      res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Unexpected tool sequence" } }));
  }
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
process.env.TEAM_BENCH_LOCAL_PORT = String(provider.address().port);
process.env.TEAM_BENCH_LOCAL_KEY = serverKey;
console.log(id);
let run;
try {
  run = await product({
    root,
    id,
    base,
    folder,
    route: "team",
    producer: "codex",
    reviewer: "pi",
    connection: "local",
    task,
    model: fixture,
    placement: "request",
    effort: null,
    requests: 34,
    timeout: 155000,
  });
  const gradeResult = grade(folder, task, run.answer);
  const result = {
    fixture: true,
    id,
    build: build.sourceSha256,
    events,
    failures,
    grade: gradeResult,
    ...run,
  };
  writeFileSync(
    path.join(base, "fixture.json"),
    JSON.stringify(result, null, 2),
    { flag: "wx" },
  );
  console.log(
    JSON.stringify({
      success: run.ok,
      grade: gradeResult.passed,
      shape: run.shape,
      events,
      failures: failures.slice(0, 2),
      state: run.runState,
      acceptances: run.acceptances?.length,
      reason: run.reason,
    }),
  );
  assert.deepEqual(failures, []);
  assert.equal(run.ok, true);
  assert.ok(gradeResult.passed);
  assert.equal(run.answer, deliveryReply);
  assert.equal(run.answerVisibility, "pending_view");
  assert.equal(run.commandVerified, true);
  assert.notEqual(run.answerWorkId, run.initiatingWorkId);
  assert.ok(
    run.work.some(
      (w) =>
        w.id === production &&
        w.publication === "published" &&
        w.attempts.some(
          (a) => a.executor === "codex" && a.status === "completed",
        ),
    ),
  );
  assert.ok(
    run.work.some(
      (w) =>
        w.reviewOf === production &&
        w.attempts.some((a) => a.executor === "pi" && a.status === "completed"),
    ),
  );
  assert.ok(approval && commandEvent);
  assert.ok(
    run.acceptances.some(
      (a) =>
        a.workId === production &&
        a.verdict === "accepted" &&
        a.reviewerMemberId === reviewer &&
        a.checks.some((c) => c.events.includes(commandEvent)),
    ),
  );
  assert.ok(
    run.observations.some(
      (o) =>
        o.type === "host.claim_checked" &&
        o.data.delivered &&
        o.data.accepted === 1 &&
        o.data.verifiedCommands === 1 &&
        o.data.publishedFiles === 3 &&
        !o.data.missing.length,
    ),
  );
} finally {
  provider.closeAllConnections();
  await new Promise((r) => provider.close(r));
}
if (process.argv.includes("--browser")) {
  const { checkHostDelivery } = await import("../browser/host-delivery.mjs");
  await checkHostDelivery(root, id, run);
}
