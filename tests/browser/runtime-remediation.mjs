import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { createApp } from "../../apps/server/dist/app.js";

const root = mkdtempSync(path.join(tmpdir(), "teamswarm-remediation-ui-"));
const project = path.join(root, "project");
const dataDir = path.join(root, "data");
mkdirSync(project);
mkdirSync(dataDir);
const chatgptAccountId = randomUUID();
writeFileSync(
  path.join(dataDir, "chatgpt-accounts.json"),
  JSON.stringify({
    hostId: "fixture-host",
    accounts: [
      {
        id: chatgptAccountId,
        email: "dual-source@example.invalid",
        clientId: "fixture",
        subject: "fixture",
        tokens: JSON.stringify({
          access: "fixture-token",
          refresh: "fixture-refresh",
          identity: "fixture-id",
          expires: Date.now() + 3600_000,
          scopes: [],
        }),
      },
    ],
  }),
);
const config = {
  harness: "codex",
  model: "fixture",
  access: "read-only",
  provider: null,
  baseUrl: null,
  credentialEnv: null,
  effort: null,
};
const credential = "TEAMSWARM_REMEDIATION_BROWSER_KEY";
process.env[credential] = "synthetic-only";
let executions = 0;
let runtimeRef = null;
let teamIdRef = "";
let batchRemoveIds = [];
const harness = {
  id: "codex",
  capabilities: { dispatchTracking: true },
  inspect: async () => ({
    installed: true,
    available: true,
    authenticated: true,
    models: [
      { model: "fixture", name: "Fixture" },
      { model: "alternate-fixture", name: "Alternate fixture" },
    ],
  }),
  async execute(request) {
    request.onSession(randomUUID());
    request.onTurn(randomUUID());
    request.onDispatch?.();
    const parsed = JSON.parse(request.input);
    const { work } = parsed;
    const isWorker =
      !!runtimeRef &&
      !!teamIdRef &&
      runtimeRef.store.get("members", teamIdRef, work.memberId).kind !== "host";
    if (
      (request.input.includes("Encounter a second failure") &&
        request.config.model !== "alternate-fixture") ||
      ((work.instructions?.includes("Encounter a transient failure") ||
        request.input.includes("Encounter a transient failure")) &&
        executions++ === 0)
    ) {
      request.onEvent({
        type: "transcript.item",
        data: {
          id: "fixture-command",
          kind: "command",
          text: "fixture check",
          status: "completed",
        },
      });
      for (const data of [
        { id: "empty", kind: "reasoning", text: "  ", status: "completed" },
        {
          id: "known-tool",
          kind: "tool",
          toolName: "Read",
          text: JSON.stringify({ path: "nested/state.txt" }),
          status: "completed",
        },
        ...(batchRemoveIds.length
          ? [
              {
                id: "batch-remove-tool",
                kind: "tool",
                toolName: "team_remove_member",
                text: JSON.stringify({ memberIds: batchRemoveIds }),
                status: "completed",
              },
            ]
          : []),
      ])
        request.onEvent({ type: "transcript.item", data });
      request.onEvent({
        type: "model.request",
        data: {
          id: "fixture-fault",
          source: "model_gateway",
          status: "rejected",
          fault: "provider_network",
          httpStatus: 502,
        },
      });
      return {
        status: "failed",
        text: "",
        error: "Model provider connection failed.",
      };
    }
    if (isWorker && runtimeRef && teamIdRef) {
      const attemptId = runtimeRef.store.get("works", teamIdRef, work.id).attemptId;
      await runtimeRef.tool(
        teamIdRef,
        work.id,
        attemptId,
        "team_submit_result",
        {
          summary:
            request.config.model === "alternate-fixture"
              ? "Worker alternate model confirmed"
              : "Worker retry confirmed",
          files: [],
          usedArtifactIds: [],
        },
        randomUUID(),
      );
      return {
        status: "completed",
        text:
          request.config.model === "alternate-fixture"
            ? "Worker alternate model confirmed"
            : "Worker retry confirmed",
      };
    }
    return {
      status: "completed",
      text:
        request.config.model === "alternate-fixture"
          ? "Alternate model confirmed"
          : "Retry confirmed in the original conversation",
    };
  },
  async close() {},
  async interrupt() {},
  async reconcile() {
    return { status: "unknown", text: "" };
  },
};
const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const service = createApp({
  apiPort: port,
  dataDir,
  webDistDir: path.resolve("apps/renderer/dist"),
  harnesses: [harness],
});
runtimeRef = service.runtime;
server.on("request", service.app);
const origin = `http://127.0.0.1:${port}`;
const call = async (route, method = "GET", body) => {
  const response = await fetch(origin + "/api" + route, {
    method,
    headers: {
      Authorization: `Bearer ${service.controlToken}`,
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  assert(response.ok, await response.clone().text());
  return response.json();
};
let browser, page;
try {
  const team = await call("/product/teams", "POST", {
    name: "Runtime remediation UI",
    workspace: project,
    clientRequestId: randomUUID(),
  });
  teamIdRef = team.id;
  const { store } = service.runtime;
  store.configure(
    team.id,
    { workspace: project, config, timeoutSeconds: 15 },
    store.settings(team.id).version,
  );
  const initial = service.runtime.catalog.capabilities.readGlobal();
  const connections = [
    {
      id: "obsolete-api",
      name: "Obsolete API",
      kind: "api",
      enabled: false,
      subscriptionHarness: null,
      endpoints: { responses: "http://127.0.0.1:1/v1" },
      credentialEnv: credential,
      models: ["fixture"],
    },
    {
      id: "editor-delete-api",
      name: "Editor Delete API",
      kind: "api",
      enabled: false,
      subscriptionHarness: null,
      endpoints: { responses: "http://127.0.0.1:3/v1" },
      credentialEnv: credential,
      models: ["fixture"],
    },
    {
      id: "direct",
      name: "Direct testing",
      kind: "api",
      enabled: true,
      subscriptionHarness: null,
      endpoints: { responses: "http://127.0.0.1:2/v1" },
      credentialEnv: credential,
      models: ["gpt-remediation"],
    },
    {
      id: "chatgpt-oauth",
      name: "ChatGPT",
      kind: "subscription",
      enabled: true,
      subscriptionHarness: null,
      chatgptAccountId,
      endpoints: {},
      credentialEnv: null,
      models: ["gpt-5.4"],
    },
    {
      id: "native",
      name: "ChatGPT",
      kind: "subscription",
      enabled: true,
      subscriptionHarness: "codex",
      endpoints: {},
      credentialEnv: null,
      models: ["fixture", "alternate-fixture"],
    },
  ];
  await call("/global/capabilities", "PUT", {
    expectedVersion: initial.version,
    enabledHarnesses: ["codex"],
    connections,
    preferences: initial.preferences,
  });
  const branch = service.runtime.history.forConversation(
    team.id,
    team.mainChatId,
  ).id;
  const idle = store.createMember(
    team.id,
    "Idle reviewer",
    "Test reviews",
    config,
    branch,
  );
  const busyLater = store.createMember(
    team.id,
    "Busy mid-cleanup",
    "Will become busy before cleanup confirms",
    config,
    branch,
  );
  const workerMember = store.createMember(
    team.id,
    "Receipt worker",
    "Verify member inline receipt actions",
    config,
    branch,
  );
  batchRemoveIds = [idle.id, busyLater.id];
  const auth = { Authorization: `Bearer ${service.controlToken}` };
  const message = service.store.recordMessage(
    team.id,
    team.mainChatId,
    "Encounter a transient failure",
    randomUUID(),
  ).message;
  const failed = service.runtime.enqueue(team.id, team.mainChatId, message.id);
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.TEAMSWARM_BROWSER_CHANNEL ||
      (process.platform === "win32" ? "msedge" : undefined),
    args: ["--disable-background-networking"],
  });
  const context = await browser.newContext({
    viewport: { width: 1320, height: 900 },
  });
  await context.route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  assert(
    (await context.request.post(origin + "/api/control/session", { headers: auth })).ok(),
  );
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const route = `${origin}/#/team/${team.id}/chat/${team.mainChatId}`;
  await page.goto(route);

  // 1. Host receipt Retry + Activity labels (including batch team_remove_member).
  const receipt = page.locator(".execution-receipt.failed");
  await receipt.getByRole("button", { name: "Retry", exact: true }).waitFor();
  await receipt
    .getByRole("button", { name: "Switch model and retry", exact: true })
    .waitFor();
  await page.getByRole("button", { name: /Work activity/ }).first().click();
  await page.getByText("Read file state.txt", { exact: true }).waitFor();
  await page
    .getByText("Retire member Idle reviewer、Busy mid-cleanup", { exact: true })
    .waitFor();
  assert.equal(await page.getByText("Thinking", { exact: true }).count(), 0);
  assert.equal(await page.getByText("Tool", { exact: true }).count(), 0);
  await receipt.getByRole("button", { name: "Retry", exact: true }).click();
  await page
    .getByText("Retry confirmed in the original conversation", { exact: true })
    .waitFor();
  assert.equal(store.get("works", team.id, failed.id).status, "submitted");

  // 2. Host Switch model and retry.
  const second = service.store.recordMessage(
    team.id,
    team.mainChatId,
    "Encounter a second failure",
    randomUUID(),
  ).message;
  const toSwitch = service.runtime.enqueue(team.id, team.mainChatId, second.id);
  await page.reload();
  const switchReceipt = page
    .locator(".execution-receipt.failed")
    .filter({
      has: page.getByRole("button", {
        name: "Switch model and retry",
        exact: true,
      }),
    });
  await switchReceipt
    .getByRole("button", { name: "Switch model and retry", exact: true })
    .click();
  await switchReceipt
    .getByRole("button", { name: "Choose model", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Search models", exact: true })
    .fill("alternate-fixture");
  await page.getByRole("button", { name: /Alternate fixture.*CLI/ }).click();
  await page.getByText("Alternate model confirmed", { exact: true }).waitFor();
  assert.equal(
    store.get("attempts", team.id, store.get("works", team.id, toSwitch.id).attemptId)
      .config.model,
    "alternate-fixture",
  );

  // 3. Cross-page older recovery_required blocker: Mark as interrupted + Continue execution.
  const hidden = service.store.recordMessage(
    team.id,
    team.mainChatId,
    "Recoverable receipt",
    randomUUID(),
  ).message;
  const blocked = store.enqueueHost(team.id, team.mainChatId, hidden.id, false, false);
  blocked.kind = "host-followup";
  store.save("works", blocked);
  const a = store.start(blocked, config);
  a.dispatch = { state: "prepared" };
  store.save("attempts", a);
  store.setStatus(blocked, "recovery_required", "Service stopped before execution was reconciled.");
  for (let i = 0; i < 51; i++)
    service.store.recordMessage(
      team.id,
      team.mainChatId,
      `Later fixture message ${i}`,
      randomUUID(),
    );
  await page.reload();
  const recovering = page.locator(".execution-receipt.recovery_required");
  await recovering
    .getByText("Previous session closed before this task finished. Continue running or mark it interrupted.")
    .waitFor();
  await recovering
    .getByRole("button", { name: "Continue execution", exact: true })
    .waitFor();
  await recovering
    .getByRole("button", { name: "Mark as interrupted", exact: true })
    .click();
  await recovering.waitFor({ state: "hidden" });
  assert.equal(store.get("works", team.id, blocked.id).status, "interrupted");

  const latest = service.store.recordMessage(
    team.id,
    team.mainChatId,
    "Recover and continue directly",
    randomUUID(),
  ).message;
  const retryRecovery = store.enqueueHost(
    team.id,
    team.mainChatId,
    latest.id,
    false,
    false,
  );
  const savedAttempt = store.start(retryRecovery, config);
  store.setStatus(retryRecovery, "recovery_required", "This turn did not dispatch.");
  await page.reload();
  await recovering
    .getByRole("button", { name: "Continue execution", exact: true })
    .click();
  await recovering.waitFor({ state: "hidden" });
  await page.waitForFunction(async (id) => {
    const state = await fetch("/api/product").then((response) => response.json());
    return Object.values(state.executions ?? {}).some((execution) =>
      execution.works.some((work) => work.id === id && work.status === "submitted"),
    );
  }, retryRecovery.id);
  assert.notEqual(
    store.get("works", team.id, retryRecovery.id).attemptId,
    savedAttempt.id,
  );

  // 4. Member conversation inline ExecutionReceipt: Retry, Switch model and retry (non-infra failure!), and Recover and continue.
  const memberRun = store.get("runs", team.id, retryRecovery.runId);
  const memberWorkRetry = store.createWork(
    memberRun,
    workerMember.id,
    "Member retry work",
    "Retry this worker task",
    [],
    [],
    [],
  );
  const mAttempt1 = store.start(memberWorkRetry, config);
  mAttempt1.status = "failed";
  mAttempt1.finishedAt = new Date().toISOString();
  store.save("attempts", mAttempt1);
  store.setStatus(memberWorkRetry, "failed", "Synthetic non-infra worker failure.");
  await page.goto(
    `${origin}/#/team/${team.id}/collaboration/member/${workerMember.id}/message/assignment:${memberWorkRetry.id}/work/${memberWorkRetry.id}`,
  );
  const memberReceipt = page.locator(".execution-receipt.failed");
  await memberReceipt.getByRole("button", { name: "Retry", exact: true }).waitFor();
  // Even without infrastructureFault, Switch model and retry must be available!
  await memberReceipt
    .getByRole("button", { name: "Switch model and retry", exact: true })
    .waitFor();
  await memberReceipt.getByRole("button", { name: "Retry", exact: true }).click();
  await page.waitForFunction(async (id) => {
    const state = await fetch("/api/product").then((response) => response.json());
    return Object.values(state.executions ?? {}).some((execution) =>
      execution.works.some((work) => work.id === id && work.status === "submitted"),
    );
  }, memberWorkRetry.id);

  const memberWorkSwitch = store.createWork(
    memberRun,
    workerMember.id,
    "Member switch model work",
    "Switch worker model",
    [],
    [],
    [],
  );
  const mAttempt2 = store.start(memberWorkSwitch, config);
  mAttempt2.status = "failed";
  mAttempt2.finishedAt = new Date().toISOString();
  store.save("attempts", mAttempt2);
  store.event(
    team.id,
    "work.infra_blocked",
    { cause: "provider_network" },
    memberWorkSwitch,
    mAttempt2.id,
  );
  store.setStatus(memberWorkSwitch, "failed", "Worker provider dropped.");
  await page.goto(
    `${origin}/#/team/${team.id}/collaboration/member/${workerMember.id}/message/assignment:${memberWorkSwitch.id}/work/${memberWorkSwitch.id}`,
  );
  await memberReceipt
    .getByText("Model provider connection failed.", { exact: true })
    .waitFor();
  await memberReceipt
    .getByRole("button", { name: "Switch model and retry", exact: true })
    .click();
  await memberReceipt
    .getByRole("button", { name: "Choose model", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Search models", exact: true })
    .fill("alternate-fixture");
  await page.getByRole("button", { name: /Alternate fixture/ }).click();
  await page.waitForFunction(async (id) => {
    const state = await fetch("/api/product").then((response) => response.json());
    return Object.values(state.executions ?? {}).some((execution) =>
      execution.works.some((work) => work.id === id && work.status === "submitted"),
    );
  }, memberWorkSwitch.id);
  assert.equal(
    store.get(
      "attempts",
      team.id,
      store.get("works", team.id, memberWorkSwitch.id).attemptId,
    ).config.model,
    "alternate-fixture",
  );

  const memberWorkRecover = store.createWork(
    memberRun,
    workerMember.id,
    "Member recover work",
    "Recover worker turn",
    [],
    [],
    [],
  );
  const mAttempt3 = store.start(memberWorkRecover, config);
  mAttempt3.dispatch = { state: "prepared" };
  store.save("attempts", mAttempt3);
  store.setStatus(memberWorkRecover, "recovery_required", "Worker interrupted before dispatch.");
  await page.goto(
    `${origin}/#/team/${team.id}/collaboration/member/${workerMember.id}/message/assignment:${memberWorkRecover.id}/work/${memberWorkRecover.id}`,
  );
  const memberRecoverReceipt = page.locator(".execution-receipt.recovery_required");
  await memberRecoverReceipt
    .getByRole("button", { name: "Continue execution", exact: true })
    .click();
  await page.waitForFunction(async (id) => {
    const state = await fetch("/api/product").then((response) => response.json());
    return Object.values(state.executions ?? {}).some((execution) =>
      execution.works.some((work) => work.id === id && work.status === "submitted"),
    );
  }, memberWorkRecover.id);

  // 5. Dual-source ChatGPT visibility + immediate deletion from BOTH card and ConnectionEditor (NO second Save click!).
  await page.goto(route);
  const settings = async () => {
    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
    await dialog
      .getByRole("tab", { name: "Models and connections", exact: true })
      .first()
      .click();
    return dialog;
  };
  const dialog = await settings();
  // Both ChatGPT connections must render with distinct source titles (never two ambiguous "ChatGPT" cards).
  await dialog.getByRole("heading", { name: "ChatGPT account", exact: true }).waitFor();
  await dialog.getByRole("heading", { name: "Codex local sign-in", exact: true }).waitFor();

  // Delete from card: Cancel first, then confirm -> persists immediately WITHOUT clicking "Save settings".
  const card = dialog.locator(".cap-connection").filter({ hasText: "Obsolete API" });
  await card.getByRole("button", { name: "Delete connection", exact: true }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Delete connection",
    exact: true,
  });
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await card.getByRole("button", { name: "Delete connection", exact: true }).click();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByText("Connection deleted.", { exact: true }).waitFor();
  assert.equal(await dialog.getByText("Obsolete API", { exact: true }).count(), 0);
  // Reload immediately without clicking Save settings!
  await page.reload();
  const reopened = await settings();
  await reopened.getByText("Direct testing", { exact: true }).waitFor();
  assert.equal(await reopened.getByText("Obsolete API", { exact: true }).count(), 0);

  // Delete from inside ConnectionEditor -> persists immediately WITHOUT clicking "Save settings".
  const editorCard = reopened
    .locator(".cap-connection")
    .filter({ hasText: "Editor Delete API" });
  await editorCard.getByRole("button", { name: "Edit", exact: true }).click();
  await reopened
    .getByRole("button", { name: "Delete connection", exact: true })
    .click();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await reopened.getByText("Connection deleted.", { exact: true }).waitFor();
  assert.equal(
    await reopened.getByText("Editor Delete API", { exact: true }).count(),
    0,
  );
  await page.reload();
  const afterEditorDelete = await settings();
  assert.equal(
    await afterEditorDelete.getByText("Editor Delete API", { exact: true }).count(),
    0,
  );
  assert.equal(
    await afterEditorDelete.getByText("Team configuration", { exact: true }).count(),
    0,
    "Global Settings must not duplicate per-team configuration",
  );
  await page.keyboard.press("Escape");

  // 5b. Team capabilities sidebar modal + unified global model pool + instant Switch auto-custom.
  await page.getByRole("button", { name: "Team capabilities", exact: true }).click();
  const teamDialog = page.getByRole("dialog", {
    name: /^Team capabilities for /,
  });
  await teamDialog.getByRole("tab", { name: "Host models and runtime", exact: true }).waitFor();
  await teamDialog.getByRole("tab", { name: "Models and connections", exact: true }).click();
  await teamDialog.getByRole("radio", { name: "Follow global defaults", exact: true }).waitFor();
  assert.equal(
    await teamDialog.getByRole("radio", { name: "Follow global defaults", exact: true }).getAttribute("aria-checked"),
    "true",
  );
  // Toggling any Switch in Team settings while following global defaults switches to custom & persists immediately.
  const directCard = teamDialog.locator(".cap-connection").filter({ hasText: "Direct testing" });
  await directCard.getByRole("switch").click();
  await teamDialog.getByText("Saved", { exact: true }).waitFor();
  assert.equal(
    await teamDialog.getByRole("radio", { name: "Custom for this team", exact: true }).getAttribute("aria-checked"),
    "true",
  );
  await page.reload();
  await page.getByRole("button", { name: "Team capabilities", exact: true }).click();
  await teamDialog.getByRole("tab", { name: "Models and connections", exact: true }).click();
  assert.equal(
    await teamDialog.getByRole("radio", { name: "Custom for this team", exact: true }).getAttribute("aria-checked"),
    "true",
  );
  // Restore global defaults via SegmentedControl, then add & delete a connection directly from Team Settings and verify global sync.
  await teamDialog.getByRole("radio", { name: "Follow global defaults", exact: true }).click();
  await teamDialog.getByText("Saved", { exact: true }).waitFor();
  await teamDialog.getByRole("button", { name: "Add connection", exact: true }).click();
  await teamDialog.getByLabel("Connection name", { exact: true }).fill("Shared Pool API");
  await teamDialog.getByLabel("API address", { exact: true }).fill("https://api.shared-pool.invalid/v1");
  await teamDialog.getByLabel("API Key", { exact: true }).fill("test-shared-pool-key");
  await teamDialog.locator(".model-picker-trigger").click();
  await page.getByRole("button", { name: "Enter model ID…", exact: true }).click();
  await page.getByLabel("Model ID", { exact: true }).fill("gpt-shared-pool");
  await page.getByRole("button", { name: "Use model", exact: true }).click();
  await teamDialog.locator("footer.cap-footer").getByRole("button", { name: "Add connection", exact: true }).click();
  await teamDialog.getByText("Saved to global model pool", { exact: true }).waitFor();
  await page.keyboard.press("Escape");

  const globalCheck = await settings();
  await globalCheck.locator(".cap-connection").filter({ hasText: "Shared Pool API" }).waitFor();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Team capabilities", exact: true }).click();
  await teamDialog.getByRole("tab", { name: "Models and connections", exact: true }).click();
  const sharedTeamCard = teamDialog.locator(".cap-connection").filter({ hasText: "Shared Pool API" });
  await sharedTeamCard.getByRole("button", { name: "Delete connection", exact: true }).click();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await confirmation.waitFor({ state: "detached" });
  await teamDialog.getByText("Connection deleted.", { exact: true }).waitFor();
  await page.keyboard.press("Escape");

  const globalAfterDelete = await settings();
  assert.equal(await globalAfterDelete.locator(".cap-connection").filter({ hasText: "Shared Pool API" }).count(), 0);
  await page.keyboard.press("Escape");

  // 6. Host ModelPicker displays Native Host (sorted first) + Codex CLI labels distinctly.
  await page.getByRole("button", { name: "Choose model", exact: true }).click();
  await page
    .locator(".model-picker-popover")
    .getByRole("button", { name: /^OpenAI Native Host \d+$/ })
    .click();
  await page.getByRole("button", { name: /gpt-remediation.*Native Host/ }).waitFor();
  await page.keyboard.press("Escape");

  // 7. TeamCanvas "Clean up idle members" concurrent busy-member skip path.
  await page.goto(`${origin}/#/team/${team.id}/collaboration`);
  await page.getByRole("button", { name: "Clean up idle members", exact: true }).click();
  const cleanup = page.getByRole("dialog", {
    name: "Clean up idle members",
    exact: true,
  });
  await cleanup.getByText("Idle reviewer", { exact: true }).waitFor();
  await cleanup.getByText("Busy mid-cleanup", { exact: true }).waitFor();
  // Make "Busy mid-cleanup" active right before confirming cleanup!
  const liveWork = store.createWork(
    memberRun,
    busyLater.id,
    "Concurrent active work",
    "Keep member busy",
    [],
    [],
    [],
  );
  store.start(liveWork, config);
  await cleanup.getByRole("button", { name: "Delete", exact: true }).click();
  const cleanupStatus = page
    .getByRole("status")
    .filter({ hasText: "Busy mid-cleanup" });
  await cleanupStatus.waitFor();
  const statusText = await cleanupStatus.innerText();
  assert(statusText.includes("Removed 1 members"), statusText);
  assert(
    statusText.includes(
      `Busy mid-cleanup: Work ${liveWork.id} (running) still owns this member`,
    ),
    statusText,
  );
  assert(store.get("members", team.id, idle.id).removedAt);
  assert(!store.get("members", team.id, busyLater.id).removedAt);

  // 8. Verify Chinese localization labels, sans-serif default conversation font, and MessageEditor card in UI ("zh-CN").
  await call("/product/preferences", "PATCH", { language: "zh-CN" });
  await page.reload();
  await page.goto(route);
  await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
  const zhFont = await page.evaluate(() => {
    return {
      lang: document.documentElement.lang,
      conversationFont: getComputedStyle(document.documentElement).getPropertyValue("--base-font-conversation"),
    };
  });
  assert.equal(zhFont.lang, "zh-CN");
  assert(!zhFont.conversationFont.includes("Source Serif"), `Expected zh-CN default sans font, got: ${zhFont.conversationFont}`);
  await page.getByRole("button", { name: "选择模型", exact: true }).click();
  await page
    .locator(".model-picker-popover")
    .getByRole("button", { name: /OpenAI.*Native Host 直连/ })
    .click();
  await page.getByRole("button", { name: /gpt-remediation.*Native Host 直连/ }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".message-user").first().hover();
  await page.getByRole("button", { name: "编辑消息" }).first().click();
  await page.locator(".host-message-edit button.primary-button").waitFor();
  await page.locator(".host-message-edit button.text-button").click();

  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      retry: true,
      switchModelRetry: true,
      olderReconciliation: true,
      recoverAndContinue: true,
      memberReceiptRetry: true,
      memberReceiptSwitchModel: true,
      memberReceiptRecover: true,
      toolLabel: true,
      batchRemoveToolLabel: true,
      hiddenReasoning: true,
      dualChatGPTSourceLabels: true,
      immediateCardDeletionAfterReload: true,
      immediateEditorDeletionAfterReload: true,
      nativeHostLabel: true,
      zhCNLabels: true,
      idleCleanupConcurrentBusySkip: true,
    }),
  );
} catch (error) {
  if (page) console.error((await page.locator("body").innerText()).slice(-5000));
  throw error;
} finally {
  await browser?.close();
  const closed = once(server, "close");
  server.closeAllConnections();
  server.close();
  await closed;
  await service.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
}
