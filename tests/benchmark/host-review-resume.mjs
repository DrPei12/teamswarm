// Opt-in continuation of a paused synthetic comparison. Reuses the candidate
// through the product's Continue button. Never normalizes the original score.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { verifyBuild } from "../../scripts/release/release-identity.mjs";
import { cases, grade, digest } from "./shared/cases.mjs";
import {
  officialMeter,
  officialSelection,
} from "./shared/chatgpt.mjs";
import { launch, reviewProof } from "./shared/product.mjs";
import { metering } from "./shared/meter.mjs";

const { values } = parseArgs({
  options: {
    live: { type: "boolean" },
    profile: { type: "string" },
    "account-profile": { type: "string", default: "default" },
    requests: { type: "string", default: "24" },
    seconds: { type: "string", default: "300" },
  },
});
const id = values.profile,
  requests = Number(values.requests),
  timeout = Number(values.seconds) * 1000;
assert(
  values.live &&
    /^compare-(?:[a-z0-9]{1,12}-)?team-(?:fix|report)-[a-f0-9]{8}$/.test(id) &&
    Number.isInteger(requests) &&
    requests >= 1 &&
    requests <= 50 &&
    Number.isInteger(timeout) &&
    timeout >= 10000 &&
    timeout <= 600000,
  "Use --live --profile <paused team comparison> [--requests 24] [--seconds 300]",
);
const root = fileURLToPath(new URL("../../", import.meta.url)),
  build = verifyBuild(root);
const base = path.join(root, ".local", "rework", id),
  folder = path.join(base, "projects", "sample");
for (const dir of [base, folder, path.join(base, "data")])
  assert.equal(realpathSync.native(dir), dir);
const original = readFileSync(path.join(base, "result.json"));
const prev = JSON.parse(original);
assert(
  prev.id === id &&
    prev.connection === "chatgpt" &&
    prev.route === "team" &&
    prev.requireCommand &&
    prev.runState === "paused" &&
    prev.terminalAttempts &&
    !prev.passed &&
    Object.hasOwn(cases, prev.name),
);
const task = cases[prev.name];
assert.equal(
  prev.inputSha256,
  digest(JSON.stringify({ files: task.files, prompt: prev.prompt })),
);
assert.deepEqual(grade(folder, task).hashes, prev.outcome.hashes);
const db = new DatabaseSync(path.join(base, "data", "team.sqlite"), {
  readOnly: true,
});
const rows = (table) =>
  db
    .prepare("SELECT data FROM runtime_" + table + " ORDER BY rowid")
    .all()
    .map((r) => JSON.parse(r.data));
const active = new Set([
  "queued",
  "running",
  "stopping",
  "waiting",
  "recovery_required",
  "yielded",
]);
function snapshot() {
  const works = rows("works").filter((w) => w.runId === prev.runId),
    attempts = rows("attempts");
  const run = rows("runs").find((r) => r.id === prev.runId);
  const producers = works.filter(
    (w) => w.verification && !w.reviewOf && w.kind !== "collaboration",
  );
  assert.equal(producers.length, 1, "Expected a single production assignment");
  const producer = producers[0];
  const attempt = attempts.find((t) => t.id === producer.attemptId);
  const target = {
    workId: producer.id,
    attemptId: producer.attemptId,
    artifacts: producer.artifactIds,
    attempts: attempts.filter((t) => t.workId === producer.id).map((t) => t.id),
  };
  return { works, run, producer, attempt, target };
}
const before = snapshot();
const { run, producer, attempt, target } = before;
assert(
  run.state === "paused" &&
    !run.pausedWorkIds?.length &&
    !before.works.some((w) => active.has(w.status) || w.reviewOf),
);
assert(
  producer.status === "submitted" &&
    producer.workspaceMode === "isolated" &&
    producer.publicationMode !== "integration" &&
    producer.verification === "independent" &&
    producer.acceptanceEvidence.some(
      (c) => c.evidenceType === "native_check",
    ) &&
    attempt.status === "completed" &&
    attempt.config.model === prev.selectedModel &&
    attempt.config.chatgptAccountId,
);
const versions = rows("artifacts").filter(
  (a) => target.artifacts.includes(a.id) && a.path !== "@result",
);
assert(
  versions.length &&
    versions.every(
      (v) =>
        v.workId === producer.id &&
        v.attemptId === producer.attemptId &&
        task.writes.includes(v.path),
    ),
);
const official = await officialSelection(
  root,
  prev.selectedModel,
  values["account-profile"],
  prev.effort,
);
assert.equal(official.accountId, attempt.config.chatgptAccountId);
const resume = "resume-" + randomUUID().slice(0, 8),
  out = path.join(base, resume);
mkdirSync(out);
const meter = await officialMeter({
  official,
  base,
  requests,
  timeout,
  resume,
});
const result = {
  id,
  resume,
  build: build.sourceSha256,
  original: digest(original),
  runId: run.id,
  target,
  requests,
  timeout,
  passed: false,
  resumed: 0,
  errors: [],
};
const start = performance.now();
let app, browser;
try {
  app = await launch(root, id, meter.env);
  const { api, token, origin } = app;
  const prefix = "/teams/" + run.teamId;
  const state = () => api(prefix + "/runtime");
  assert.equal(
    (await state()).runs.find((r) => r.id === run.id)?.state,
    "paused",
  );
  browser = await chromium.launch({
    headless: true,
    channel: process.env.TEAMSWARM_BROWSER_CHANNEL || undefined,
  });
  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 870 },
  });
  await ctx.route(/^https?:/, (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  assert(
    (
      await ctx.request.post(origin + "/api/control/session", {
        headers: { Authorization: "Bearer " + token },
      })
    ).ok(),
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(18000);
  const endpoint = prefix + "/runs/" + run.id + "/resume";
  page.on("pageerror", (e) => result.errors.push(e.name));
  page.on("response", (r) => {
    const p = new URL(r.url()).pathname;
    if (p === "/api" + endpoint && r.request().method() === "POST")
      result.resumed++;
    if (r.status() >= 400) result.errors.push([r.status(), p]);
  });
  await page.goto(
    origin + "/#/team/" + run.teamId + "/chat/" + run.conversationId,
  );
  const control = page
    .locator(".execution-actions")
    .getByRole("button", { name: /^(Continue|继续)$/ });
  await control.waitFor();
  await page.screenshot({
    path: path.join(out, "paused.png"),
    animations: "disabled",
  });
  assert.deepEqual(snapshot().target, target);
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api" + endpoint) && r.request().method() === "POST",
    ),
    control.click(),
  ]);
  assert(response.ok());
  console.log("Resumed", resume);
  let done = false;
  while (performance.now() - start < timeout) {
    const current = snapshot();
    const working = current.works.some((w) => active.has(w.status));
    if (current.run.state !== "active" && !working) {
      done = true;
      break;
    }
    if (meter.blocked.length && !working) break;
    if ((await api(prefix + "/approvals")).some((a) => a.status === "pending"))
      break;
    await delay(600);
  }
  if (!done && snapshot().run.state === "active")
    await api(prefix + "/runs/" + run.id + "/pause", {});
  const latest = snapshot();
  result.run = latest.run.state;
  result.publication = latest.producer.publication?.state;
  assert.deepEqual(latest.target, target);
  result.producerUnchanged = true;
  const attempts = rows("attempts");
  const records = latest.works.map((work) => ({
    work,
    attempts: attempts.filter((a) => a.workId === work.id),
  }));
  const events = db
    .prepare(
      "select id,type,work_id as workId,attempt_id as attemptId,data from runtime_events where type='execution.item' and json_extract(data,'$.type')='commandExecution'",
    )
    .all()
    .map(({ data, ...e }) => {
      const {
        status: commandStatus,
        exitCode,
        nativeOutcome,
      } = JSON.parse(data);
      return { ...e, commandStatus, exitCode, nativeOutcome };
    });
  Object.assign(result, reviewProof(records, rows("acceptances"), events));
  result.outcome = grade(folder, task);
  result.identical = versions.every(
    (v) => v.sha256 === result.outcome.hashes[v.path],
  );
  const view = await api("/product");
  const final = latest.works.findLast(
    (w) => w.kind === "host-followup" && w.status === "submitted" && w.result,
  );
  result.answerWorkId = final?.id;
  result.answerVisibility =
    final &&
    view.chats
      .find((c) => c.id === run.conversationId)
      ?.messages.some(
        (m) =>
          m.receiptId === "runtime:" + final.attemptId &&
          m.text === final.result,
      )
      ? "in_chat"
      : final &&
          view.deliveries.some(
            (d) =>
              d.hostDelivery?.workId === final.id &&
              d.hostDelivery.attemptId === final.attemptId &&
              d.hostDelivery.status === "pending" &&
              !d.hostDelivery.stale &&
              !d.hostDelivery.superseded,
          )
        ? "pending_view"
        : "unavailable";
  assert.equal(result.resumed, 1);
  assert.equal(latest.run.state, "completed");
  assert.equal(result.publication, "published");
  assert(
    result.reviewed &&
      result.commandVerified &&
      result.identical &&
      result.outcome.passed,
  );
  assert(!before.works.some((w) => w.id === final?.id));
  assert.notEqual(result.answerVisibility, "unavailable");
  assert.deepEqual(result.errors, []);
  assert.equal(
    digest(readFileSync(path.join(base, "result.json"))),
    result.original,
  );
  const observed = metering(meter.log);
  assert(
    observed.successful > 0 &&
      observed.reportedModel.includes(prev.selectedModel) &&
      !meter.blocked.length,
  );
  await page.screenshot({
    path: path.join(out, "reviewed.png"),
    animations: "disabled",
  });
  result.passed = true;
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await app?.close();
    } finally {
      db.close();
      await meter.close();
      result.leaseRemoved = !existsSync(
        path.join(base, "data", "chatgpt-accounts.json"),
      );
      result.durationMs = Math.round(performance.now() - start);
      result.wire = metering(meter.log);
      writeFileSync(
        path.join(out, "result.json"),
        JSON.stringify(result, null, 2),
        { flag: "wx" },
      );
      console.log(
        JSON.stringify({
          resume,
          run: result.run,
          requests: result.wire.requested,
          accepted: result.reviewed,
          verified: result.commandVerified,
          sameProducer: result.producerUnchanged,
          sameFiles: result.identical,
          visible: result.answerVisibility,
          passed: result.passed,
        }),
      );
    }
  }
}
