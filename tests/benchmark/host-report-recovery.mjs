// Exercise the user-facing retry on a failed comparison checkpoint. The
// provider guard refuses tools: this can finish a report, not replay the job.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { verifyBuild } from "../../scripts/release/release-identity.mjs";
import {
  officialSelection,
  officialMeter,
} from "./shared/chatgpt.mjs";
import { launch } from "./shared/product.mjs";
import { metering } from "./shared/meter.mjs";
import { grade, cases } from "./shared/cases.mjs";
const { values } = parseArgs({
  options: {
    live: { type: "boolean" },
    profile: { type: "string" },
    "account-profile": { type: "string", default: "default" },
  },
});
const id = values.profile,
  root = fileURLToPath(new URL("../../", import.meta.url));
assert(
  values.live && /^compare-[a-z0-9-]{2,48}-[0-9a-f]{8}$/.test(id),
  "Use --live --profile <failed comparison ID>",
);
const build = verifyBuild(root),
  base = path.join(root, ".local", "rework", id);
assert.equal(realpathSync.native(base), base);
const previous = JSON.parse(
  readFileSync(path.join(base, "result.json"), "utf8"),
);
assert(
  previous.id === id &&
    previous.connection === "chatgpt" &&
    previous.runState === "failed" &&
    previous.terminalAttempts &&
    previous.shape &&
    (!previous.requireCommand || previous.commandVerified) &&
    !previous.passed &&
    Object.hasOwn(cases, previous.name),
  "Expected a stopped, assigned ChatGPT comparison",
);
const db = new DatabaseSync(path.join(base, "data", "team.sqlite"), {
  readOnly: true,
});
let work, attempt;
try {
  const works = db
    .prepare(
      "select data from runtime_works where json_extract(data,'$.runId')=? order by rowid",
    )
    .all(previous.runId)
    .map((r) => JSON.parse(r.data));
  work = works.findLast((w) => w.kind === "host-followup");
  assert(
    work?.status === "failed" &&
      !works.some((w) =>
        [
          "running",
          "queued",
          "stopping",
          "waiting",
          "recovery_required",
        ].includes(w.status),
      ),
  );
  attempt = JSON.parse(
    db
      .prepare("select data from runtime_attempts where team_id=? and id=?")
      .get(work.teamId, work.attemptId).data,
  );
  assert(
    attempt.status === "failed" &&
      attempt.executor === "teamswarm-host" &&
      attempt.config.chatgptAccountId,
  );
  assert(
    db
      .prepare(
        "select 1 from runtime_events where attempt_id=? and type='host.claim_check_failed' and json_extract(data,'$.purpose')='claims'",
      )
      .get(attempt.id),
    "No failed final verification",
  );
} finally {
  db.close();
}
const folder = path.join(base, "projects", "sample"),
  task = cases[previous.name];
assert.equal(realpathSync.native(folder), folder);
const before = grade(folder, task);
assert(
  before.passed && previous.outcome.passed,
  "Recovery requires a passing candidate",
);
assert.deepEqual(before.hashes, previous.outcome.hashes);
const official = await officialSelection(
  root,
  attempt.config.model,
  values["account-profile"],
  attempt.config.effort,
);
assert(
  official.accountId === attempt.config.chatgptAccountId,
  "Choose the original connected account.",
);
const report = "report-" + randomUUID().slice(0, 8),
  out = path.join(base, report);
mkdirSync(out);
const meter = await officialMeter({
  official,
  base,
  report,
  requests: 4,
  timeout: 105000,
});
let app;
const result = {
  profile: id,
  report,
  sourceSha256: build.sourceSha256,
  runId: work.runId,
  workId: work.id,
  previousAttempt: attempt.id,
  passed: false,
};
try {
  app = await launch(root, id, meter.env);
  const prefix = "/teams/" + work.teamId;
  const state = await app.api(prefix + "/runtime");
  assert.equal(state.runs.find((r) => r.id === work.runId)?.state, "failed");
  const snapshot = (s) =>
    s.works
      .filter((w) => w.id !== work.id)
      .map((w) => [w.id, w.attemptId, w.status, w.artifactIds])
      .sort((a, b) => a[0].localeCompare(b[0]));
  await app.api(prefix + "/works/" + work.id + "/retry", {
    expectedRevision: work.revision,
  });
  const end = Date.now() + 105000;
  let current, after;
  do {
    after = await app.api(prefix + "/runtime");
    current = after.works.find((w) => w.id === work.id);
    if (!["running", "queued", "stopping"].includes(current.status)) break;
    await delay(300);
  } while (Date.now() < end);
  result.attempt = current.attemptId;
  result.status = current.status;
  result.run = after.runs.find((r) => r.id === work.runId)?.state;
  result.otherWorkUnchanged =
    JSON.stringify(snapshot(state)) === JSON.stringify(snapshot(after));
  result.verdictUnchanged =
    JSON.stringify(state.acceptances) === JSON.stringify(after.acceptances);
  const page = await app.api("/product");
  const delivery = page.deliveries.find(
    (d) => d.hostDelivery?.attemptId === current.attemptId,
  );
  result.answerVisibility = delivery?.hostDelivery?.status;
  result.answer = current.result;
  const e = await app.api(prefix + "/works/" + work.id);
  result.attempts = e.attempts.length;
  const metrics = metering(meter.log);
  Object.assign(result, metrics);
  result.checks = grade(folder, task);
  assert.equal(current.status, "submitted", current.error ?? undefined);
  assert.notEqual(current.attemptId, attempt.id);
  assert.equal(result.run, "completed");
  assert.equal(result.answerVisibility, "pending");
  assert.ok(
    metrics.successful >= 2 &&
      metrics.reportedModel.includes(attempt.config.model) &&
      meter.log.every((r) => r.tools === 0),
  );
  assert.ok(result.otherWorkUnchanged && result.verdictUnchanged);
  assert.deepEqual(result.checks, before);
  result.passed = true;
} finally {
  try {
    await app?.close();
  } finally {
    await meter.close();
    writeFileSync(
      path.join(out, "result.json"),
      JSON.stringify(result, null, 2),
      { flag: "wx" },
    );
  }
  console.log(
    JSON.stringify({
      id,
      report,
      passed: result.passed,
      work: result.status,
      run: result.run,
      observed: result.reportedModel,
      requests: result.requested,
      files: result.checks?.passed,
      otherWorkUnchanged: result.otherWorkUnchanged,
    }),
  );
}
