import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { meter, metering } from "./meter.mjs";

export const routeInstructions = {
  host: "请由 Host 本人处理，不创建成员、不派工。",
  worker: "本次由已有的执行成员单独承担修改和自检。不要增加成员或另派评审。",
  team: "请组织已有成员分工，修改完成后由另一名成员独立验收。不要添加成员。",
  auto: "",
};
const active = new Set(["queued", "running", "waiting", "stopping", "yielded"]);
const safeEnv =
  /^(PATH|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PATHEXT|PROGRAMDATA|PROGRAMFILES(\(X86\))?|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|WINDIR|OS|LANG|HOMEDRIVE|HOMEPATH|NUMBER_OF_PROCESSORS|PSMODULEPATH|TEAM_CODEX_BIN|TEAM_PI_BIN|TEAM_NATIVE_TOOLS_DIR)$/i;
export async function launch(root, id, overrides = {}) {
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((r) => reservation.close(r));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => safeEnv.test(k)),
  );
  const child = spawn(
    process.execPath,
    ["scripts/dev/start-rework.mjs", "--no-open"],
    {
      cwd: root,
      env: {
        ...env,
        TEAMSWARM_REWORK_PROFILE: id,
        TEAMSWARM_REWORK_PORT: String(port),
        ...overrides,
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      windowsHide: true,
    },
  );
  child.stderr.resume();
  const closed = once(child, "close");
  const close = async () => {
    if (child.connected) child.send({ type: "shutdown" });
    const [code, signal] = await closed;
    if (code !== 0)
      throw Object.assign(
        Error("Isolated launcher exited with " + (signal ?? code)),
        {
          exitCode: code,
          signal,
        },
      );
  };
  try {
    const info = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("No launcher response")),
        30000,
      );
      child.once("error", reject);
      child.once("exit", () => {
        clearTimeout(timer);
        reject(Error("Launcher exited"));
      });
      child.on("message", (m) => {
        if (m?.type === "ready" && m.port === port) {
          clearTimeout(timer);
          resolve(m);
        }
      });
    });
    const origin = "http://127.0.0.1:" + port;
    async function api(endpoint, data, method = data ? "POST" : "GET") {
      const res = await fetch(origin + "/api" + endpoint, {
        method,
        signal: AbortSignal.timeout(12000),
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + info.token,
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      const value = await res.json();
      if (!res.ok)
        throw Error(
          [
            method,
            endpoint,
            res.status,
            value.error?.code ?? value.code ?? "",
            value.error?.message ?? value.message ?? "",
          ]
            .join(" ")
            .slice(0, 400),
        );
      return value;
    }
    return { api, close, origin, token: info.token };
  } catch (e) {
    await close();
    throw e;
  }
}

// Derive the evidence independently from the product's final answer. The
// accepted candidate, review inputs and completed read-only attempt must agree.
export function reviewProof(records, acceptances, operations) {
  const exactVersions = (a, b) =>
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    new Set(a).size === a.length &&
    new Set(b).size === b.length &&
    a.every((id) => b.includes(id));
  const commandEvents = new Map(
    operations
      .filter(
        (e) =>
          e.type === "execution.item" &&
          e.commandStatus === "completed" &&
          (e.exitCode === 0 ||
            (e.exitCode == null && e.nativeOutcome === "succeeded")) &&
          !["failed", "cancelled", "unknown"].includes(e.nativeOutcome),
      )
      .map((e) => [e.id, e]),
  );
  let reviewed = false;
  for (const a of acceptances) {
    if (a.verdict !== "accepted") continue;
    const producer = records.find(({ work }) => work.id === a.workId)?.work;
    if (
      !producer ||
      producer.status !== "accepted" ||
      producer.memberId === a.reviewerMemberId ||
      producer.requirementId !== a.requirementId ||
      !exactVersions(producer.artifactIds, a.artifactIds)
    )
      continue;
    const review = records.find(
      ({ work }) =>
        work.reviewOf === producer.id &&
        work.memberId === a.reviewerMemberId &&
        work.attemptId === a.reviewerAttemptId,
    );
    if (
      !review ||
      review.work.status !== "submitted" ||
      !exactVersions(review.work.inputs, a.artifactIds) ||
      !review.attempts.some(
        (t) =>
          t.id === a.reviewerAttemptId &&
          t.workId === review.work.id &&
          t.memberId === a.reviewerMemberId &&
          t.config.access === "read-only" &&
          t.status === "completed",
      )
    )
      continue;
    reviewed = true;
    if (
      producer.workspaceMode !== "isolated" ||
      producer.publication?.state !== "published" ||
      !producer.artifactIds.length
    )
      continue;
    const verified = a.criteria.some(
      (c) =>
        c.evidenceType === "native_check" &&
        c.passed &&
        c.evidenceEventIds.some((id) => {
          const event = commandEvents.get(id);
          return (
            event?.workId === review.work.id &&
            event.attemptId === a.reviewerAttemptId
          );
        }),
    );
    if (verified) return { reviewed, commandVerified: true };
  }
  return { reviewed, commandVerified: false };
}

export async function product({
  root,
  base,
  id,
  folder,
  route,
  task,
  producer,
  reviewer = "codex",
  driver,
  confirmCommand,
  official,
  connection = "dashscope",
  placement,
  model = "qwen-plus",
  effort,
  timeout,
  requests,
}) {
  const codexHome = path.join(base, "accounts", "codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(
    path.join(codexHome, "config.toml"),
    'web_search = "disabled"\n',
    { flag: "wx" },
  );
  const upstream =
    connection === "chatgpt"
      ? await (
          await import("./chatgpt.mjs")
        ).officialMeter({ official, base, timeout, requests })
      : await meter({
          connection,
          model,
          requests,
          file: path.join(base, "requests.jsonl"),
        });
  const credentialEnv = "TEAM_BENCH_KEY";
  let app, result;
  try {
    app = await launch(
      root,
      id,
      official ? upstream.env : { [credentialEnv]: upstream.token },
    );
    const { api } = app;
    const team = await api("/product/teams", {
      name: "Sample",
      workspace: folder,
      clientRequestId: randomUUID(),
    });
    const scope = "/teams/" + team.id;
    const config = (harness, access) => ({
      harness,
      model,
      ...(official
        ? { protocol: "responses", chatgptAccountId: official.accountId }
        : {
            baseUrl: upstream.baseUrl,
            credentialEnv,
            protocol: "chat-completions",
          }),
      access,
      effort,
      provider: connection,
    });
    const current = await api(scope + "/runtime");
    const access = task.writes.length ? "workspace-write" : "read-only";
    await api(
      scope + "/runtime",
      {
        expectedVersion: current.settings.version,
        workspace: folder,
        config: config("codex", access),
        timeoutSeconds: Math.ceil(timeout / 1000),
        allowIsolatedWorkspaces: true,
      },
      "PUT",
    );
    const caps = await api(scope + "/capabilities");
    await api(
      scope + "/capabilities",
      {
        expectedVersion: caps.version,
        enabledHarnesses: ["codex", "pi"],
        connections: [
          {
            id: "bench",
            name: "Comparison",
            enabled: true,
            subscriptionHarness: null,
            ...(official
              ? {
                  kind: "subscription",
                  chatgptAccountId: official.accountId,
                  endpoints: {},
                  credentialEnv: null,
                }
              : {
                  kind: "api",
                  endpoints: { "chat-completions": upstream.baseUrl },
                  credentialEnv,
                }),
            models: [model],
          },
        ],
        preferences: {
          priority: "balanced",
          preferSubscription: !!official,
          workerPolicy: "request",
          instructions:
            placement === "preference" ? routeInstructions[route] : "",
        },
      },
      "PUT",
    );
    // The branch permission is separate from the runtime's model config.
    // Manual gives the Host a bounded edit preview, never native write access.
    if (task.writes.length && (route === "host" || route === "auto")) {
      const branch = current.branches[0];
      const host = current.members.find((m) => m.kind === "host");
      await api(
        "/product" +
          scope +
          "/branches/" +
          branch.id +
          "/host/permission-preset",
        {
          expectedVersion: host.hostSelections?.[branch.id]?.revision ?? 1,
          preset: "manual",
        },
        "PUT",
      );
    }
    if (route === "team" || route === "worker") {
      await api(scope + "/members", {
        clientRequestId: randomUUID(),
        name: "执行成员",
        responsibility: "负责项目实现，检查修改结果。",
        config: {
          ...config(producer, access),
          permissions:
            producer === "pi"
              ? { harness: "pi", tools: [] }
              : {
                  harness: "codex",
                  sandbox: "read-only",
                  approvalPolicy: "on-request",
                },
        },
      });
      if (route === "team")
        await api(scope + "/members", {
          clientRequestId: randomUUID(),
          name: "评审成员",
          responsibility: "独立检查成果与需求的一致性。",
          config: {
            ...config(reviewer, "read-only"),
            permissions:
              reviewer === "pi"
                ? { harness: "pi", tools: [] }
                : {
                    harness: "codex",
                    sandbox: "read-only",
                    approvalPolicy: "on-request",
                  },
          },
        });
    }
    const start = performance.now();
    const sent = driver
      ? await driver.send(app, team, task)
      : await api("/product/messages", {
          content: task.prompt,
          ...(task.hostOnly ? { hostOnly: true } : {}),
          teamId: team.id,
          conversationId: team.mainChatId,
          clientRequestId: randomUUID(),
        });
    let state, run, reason;
    const approvals = [],
      observations = [],
      operations = [];
    let after = 0,
      firstActivityMs;
    async function observe() {
      state = await api(scope + "/runtime");
      run = state.runs.find((r) => r.sourceMessageId === sent.message.id);
      if (!run) throw Error("Missing run for initiating message");
      for (;;) {
        const { events } = await api(
          scope + "/events?after=" + after + "&limit=500",
        );
        for (const e of events) {
          after = Math.max(after, e.sequence);
          if (
            [
              "host.tools_exposed",
              "host.tool_no_progress",
              "host.tool_protocol_repair",
              "host.publication_resumed",
              "host.claim_usage",
              "host.claim_checked",
              "host.claim_check_failed",
              "host.review_constraint",
              "work.infra_blocked",
              "run.integration_required",
            ].includes(e.type)
          ) {
            observations.push({
              type: e.type,
              attemptId: e.attemptId,
              data: e.data,
            });
          }
          if (e.type === "transcript.item" || e.type === "execution.item")
            firstActivityMs ??= Math.round(performance.now() - start);
          if (
            e.type === "transcript.delta" ||
            (e.type === "transcript.item" && e.data.kind !== "tool")
          )
            continue;
          const tool = e.data?.tool ?? e.data?.name ?? e.data?.toolName;
          operations.push({
            id: e.id,
            type: e.type,
            workId: e.workId,
            attemptId: e.attemptId,
            ...(e.type === "execution.item" &&
            e.data?.type === "commandExecution"
              ? {
                  commandStatus: e.data.status,
                  exitCode: e.data.exitCode,
                  nativeOutcome: e.data.nativeOutcome,
                }
              : {}),
            ...(typeof tool === "string" && /^[\w.-]{1,100}$/.test(tool)
              ? { tool }
              : {}),
            at: e.createdAt,
          });
        }
        if (events.length < 500) break;
      }
    }
    while (performance.now() - start < timeout) {
      await observe();
      if (
        run.state !== "active" &&
        !state.works.some((w) => active.has(w.status))
      )
        break;
      for (const a of await api(scope + "/approvals")) {
        if (a.status !== "pending") continue;
        let allowed =
          a.workId === sent.workId &&
          ((a.tool === "team_host_inline_edit" &&
            JSON.parse(a.details).every((e) => task.writes.includes(e.path))) ||
            (task.hostOnly &&
              task.check &&
              a.tool === "team_host_check" &&
              (() => {
                const { command, cwd } = JSON.parse(a.details);
                return (
                  path.resolve(cwd) === path.resolve(folder) &&
                  Array.isArray(command) &&
                  command[0] === process.execPath &&
                  JSON.stringify(command.slice(1)) ===
                    JSON.stringify(task.check.slice(1))
                );
              })()));
        if (
          !allowed &&
          confirmCommand &&
          task.hostOnly &&
          a.workId === sent.workId &&
          a.tool === "team_host_check"
        )
          allowed = await confirmCommand(a);
        approvals.push({ tool: a.tool, allowed });
        if (!allowed) {
          reason = "manual_intervention";
          break;
        }
        if (driver) await driver.approve(a);
        else await api(scope + "/approvals/" + a.id, { accepted: true });
      }
      if (reason) break;
      if (state.works.some((w) => w.status === "recovery_required")) {
        reason = "recovery_required";
        break;
      }
      if (
        !state.works.some((w) => active.has(w.status)) &&
        state.works.every((w) => w.status === "failed")
      ) {
        reason = "execution_failed";
        break;
      }
      await delay(400);
    }
    if (!run) throw Error("The run failed to start");
    if (run.state === "active") {
      reason ??= "timeout";
      await api(scope + "/runs/" + run.id + "/pause", {});
      // Pause is a request. Observe the final attempt state rather than reporting
      // a stopping attempt as interrupted before its executor has actually ended.
      const drainStart = performance.now();
      do {
        await observe();
        if (
          !state.works.some((w) => ["running", "stopping"].includes(w.status))
        )
          break;
        await delay(200);
      } while (performance.now() - drainStart < 15000);
    }
    const elapsed = Math.round(performance.now() - start);
    const records = await Promise.all(
      state.works.map((w) => api(scope + "/works/" + w.id)),
    );
    const work = records.map(({ work: w, attempts }) => ({
      id: w.id,
      memberId: w.memberId,
      kind: w.reviewOf ? "review" : (w.kind ?? "task"),
      verification: w.verification,
      reviewOf: w.reviewOf ?? undefined,
      status: w.status,
      publication: w.publication?.state,
      publicationMode: w.publicationMode,
      artifacts: w.artifactIds.length,
      hostInlineEdits: attempts[0]?.hostInlineEdits,
      attempts: attempts.map((a) => ({
        id: a.id,
        executor: a.executor ?? a.config.harness,
        status: a.status,
        model: a.config.model,
      })),
    }));
    const hostId = state.members.find((m) => m.kind === "host").id;
    const contributors = work.filter((w) => w.memberId !== hostId);
    const count = new Set(contributors.map((w) => w.memberId)).size;
    const { reviewed, commandVerified } = reviewProof(
      records.filter(
        ({ work }) => work.runId === run.id && work.memberId !== hostId,
      ),
      state.acceptances,
      operations,
    );
    const shape =
      route === "auto" ||
      (route === "host" && count === 0) ||
      (route === "worker" &&
        count === 1 &&
        contributors.some(
          (w) => w.status === "self_checked" && w.verification === "self-check",
        ) &&
        !contributors.some((w) => w.kind === "review")) ||
      (route === "team" && count >= 2 && reviewed);
    const observed = metering(upstream.log);
    if (upstream.blocked.length) reason = "comparison_budget";
    if (upstream.log.some((r) => r.code === "Arrearage"))
      reason = "provider_quota";
    // The initiating Host may only acknowledge dispatch. Match the last
    // submitted Host reply of this run in event order, never a Worker result.
    const replies = new Map(
      state.works
        .filter(
          (w) =>
            w.runId === run.id &&
            w.memberId === hostId &&
            w.status === "submitted" &&
            w.result,
        )
        .map((w) => [w.id, w]),
    );
    const lastSubmission = operations.findLast(
      (e) =>
        e.type === "work.submitted" &&
        replies.get(e.workId)?.attemptId === e.attemptId &&
        replies.has(e.workId),
    );
    const lastReply = replies.get(lastSubmission?.workId ?? sent.workId);
    const answer = lastReply?.result ?? "";
    const view = await api("/product");
    const sourceChat = view.chats.find((c) => c.id === team.mainChatId);
    const visible =
      lastReply &&
      sourceChat?.messages.some(
        (m) =>
          m.receiptId === "runtime:" + lastReply.attemptId && m.text === answer,
      );
    const pending =
      lastReply &&
      [...view.deliveries, ...(view.updates ?? [])].some(
        (d) =>
          d.chatId === team.mainChatId &&
          d.hostDelivery?.workId === lastReply.id &&
          d.hostDelivery.attemptId === lastReply.attemptId &&
          d.hostDelivery.status === "pending" &&
          !d.hostDelivery.superseded &&
          !d.hostDelivery.stale,
      );
    const answerVisibility = visible
      ? "in_chat"
      : pending
        ? "pending_view"
        : "unavailable";
    const ok =
      shape &&
      (!task.requireCommand || commandVerified) &&
      answerVisibility !== "unavailable" &&
      run.state === "completed" &&
      !reason &&
      observed.successful > 0 &&
      observed.reportedModel.includes(model);
    if (!ok)
      reason ??=
        run.state !== "completed"
          ? run.state
          : !shape
            ? "route_not_exercised"
            : task.requireCommand && !commandVerified
              ? "missing_review_command"
              : answerVisibility === "unavailable"
                ? "missing_answer"
                : "missing_model_receipt";
    result = {
      ok,
      answer,
      reason,
      requestedModel: model,
      answerWorkId: lastReply?.id,
      answerVisibility,
      initiatingWorkId: sent.workId,
      runId: run.id,
      runState: run.state,
      durationMs: elapsed,
      firstActivityMs,
      approvals,
      observations,
      work,
      contributors: count,
      terminalAttempts: !state.works.some((w) =>
        ["running", "stopping", "recovery_required"].includes(w.status),
      ),
      acceptances: state.acceptances.map((a) => ({
        workId: a.workId,
        reviewerMemberId: a.reviewerMemberId,
        reviewerAttemptId: a.reviewerAttemptId,
        verdict: a.verdict,
        artifactIds: a.artifactIds,
        checks: a.criteria.map((v) => ({
          evidenceType: v.evidenceType,
          passed: v.passed,
          events: v.evidenceEventIds,
        })),
      })),
      shape,
      commandVerified,
      operations,
      ...observed,
    };
    await driver?.finish(result, sourceChat, lastReply);
  } finally {
    try {
      try {
        await driver?.close();
      } finally {
        await app?.close();
      }
    } catch (error) {
      if (!result) throw error;
      // Preserve the observed run and any provider error, while failing this
      // sample if the launcher itself did not shut down cleanly.
      result.ok = false;
      result.reason ??= "launcher_exit";
      result.launcherExit = {
        code: error.exitCode ?? null,
        signal: error.signal ?? null,
      };
    } finally {
      await upstream.close();
    }
  }
  return result;
}
