import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { createApp } from "../../apps/server/dist/app.js";
import { NativeHarness } from "../../apps/server/dist/runtime/harness/native.js";
import { CodexHarness } from "../../apps/server/dist/runtime/harness/codex.js";

const oldKey = process.env.ADR005_UI_TEST_KEY;
process.env.ADR005_UI_TEST_KEY = "synthetic-ui-test-key";
const root = fileURLToPath(new URL("../../", import.meta.url));
const data = mkdtempSync(path.join(tmpdir(), "teamswarm-adr004-005-ui-"));
const server = createServer().listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const service = createApp({
  dataDir: data,
  apiPort: server.address().port,
  manualResourceConfiguration: true,
  harnesses: [
    new CodexHarness(),
    new NativeHarness("claude-code"),
    new NativeHarness("opencode"),
  ],
  webDistDir: path.join(root, "apps/renderer/dist"),
});
server.on("request", service.app);

let browser;
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, body, method) => {
    const response = await fetch(origin + "/api" + route, {
      method: method ?? (body ? "POST" : "GET"),
      headers: {
        Authorization: `Bearer ${service.controlToken}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.ok(response.ok, `${route}: ${await response.clone().text()}`);
    return response.json();
  };

  const team = await call("/product/teams", {
    name: "ADR-004/005 UI QA",
    clientRequestId: crypto.randomUUID(),
  });
  const chat = await call("/product/conversations", {
    teamId: team.id,
    title: "UI verification",
    clientRequestId: crypto.randomUUID(),
  });

  // Seed one shared API connection so Advanced options role pickers and Model roles UI have real models
  const caps = await call("/global/capabilities");
  await call(
    "/global/capabilities",
    {
      expectedVersion: caps.version,
      enabledHarnesses: ["codex", "claude-code", "opencode"],
      connections: [
        {
          id: "conn-anthropic",
          name: "Anthropic Lab",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "anthropic-messages": "https://api.anthropic.com" },
          credentialEnv: "ADR005_UI_TEST_KEY",
          models: ["claude-sonnet-4-6", "claude-haiku-4-5"],
        },
        {
          id: "conn-deepseek",
          name: "DeepSeek Direct",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "chat-completions": "https://api.deepseek.com" },
          credentialEnv: "ADR005_UI_TEST_KEY",
          models: ["deepseek-chat"],
        },
      ],
      preferences: caps.preferences,
    },
    "PUT",
  );

  browser = await chromium.launch({
    headless: true,
    channel: process.env.TEAMSWARM_BROWSER_CHANNEL || undefined,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
      : {}),
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 960 },
  });
  await context.request.post(origin + "/api/control/session", {
    headers: { Authorization: `Bearer ${service.controlToken}` },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`${origin}/#/team/${team.id}/chat/${chat.id}`);

  // 1. Open Global Settings -> Harness tab: verify observed capability badges & workbench note persistence
  await page.getByRole("button", { name: "Application menu" }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const settingsDialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await settingsDialog.getByRole("tab", { name: "Harness" }).first().click();
  const codexRow = settingsDialog.locator(".cap-harness").filter({ hasText: "Codex" }).first();
  await codexRow.locator(".cap-manage").click();
  await codexRow.getByLabel("Workbench note").fill("Prefer for backend multi-agent work");
  await settingsDialog.getByRole("button", { name: "Save settings" }).click();
  await settingsDialog.getByText("Saved", { exact: true }).waitFor({ timeout: 5000 });

  // 2. Models and connections tab: verify Model roles disclosure & persistence
  await settingsDialog.getByRole("tab", { name: "Models and connections" }).first().click();
  const anthropicCard = settingsDialog
    .locator(".cap-connection")
    .filter({ hasText: "Anthropic Lab" })
    .first();
  await anthropicCard.getByRole("button", { name: "Model roles" }).click();
  await anthropicCard
    .getByLabel("Role hint for claude-sonnet-4-6")
    .fill("Lead implementation");
  await anthropicCard
    .locator(".cap-model-profile-row")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByLabel("Ignore built-in prior")
    .check();
  if (process.env.TEAMSWARM_UI_SCREENSHOT) {
    await page.screenshot({
      path: process.env.TEAMSWARM_UI_SCREENSHOT.replace(/\.png$/, "-capabilities.png"),
    });
  }
  await settingsDialog.getByRole("button", { name: "Save settings" }).click();
  await settingsDialog.getByText("Saved", { exact: true }).waitFor({ timeout: 5000 });

  const savedCaps = await call("/global/capabilities");
  assert.equal(savedCaps.harnessUserNotes?.codex, "Prefer for backend multi-agent work");
  assert.equal(
    savedCaps.modelProfiles?.["conn-anthropic::claude-sonnet-4-6"]?.roleHint,
    "Lead implementation",
  );
  assert.equal(
    savedCaps.modelProfiles?.["conn-anthropic::claude-sonnet-4-6"]?.disableSeedPrior,
    true,
  );
  await page.keyboard.press("Escape");

  // 3. Open Resource Form: verify dynamic Anthropic Effort dropdown + Advanced options (roleModels + nativeMode lock/unlock)
  await page.getByRole("button", { name: "Execution permissions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Advanced settings →", exact: true }).click();
  await page.getByRole("tab", { name: "Resources and allocation", exact: true }).click();
  await page.getByRole("button", { name: "Add resource", exact: true }).click();
  const form = page.locator(".resource-form");
  await form.getByLabel("Name", { exact: true }).fill("Claude Full Worker");
  await form.getByRole("combobox", { name: /^Harness/ }).click();
  await page.getByRole("option", { name: "Claude Code", exact: true }).click();
  await form.getByRole("button", { name: "API connection", exact: true }).click();
  await form.getByRole("combobox", { name: /^Protocol/ }).click();
  await page.getByRole("option", { name: "Anthropic Messages", exact: true }).click();
  await form.locator(".model-picker-trigger").click();
  await page.getByRole("button", { name: "Enter model ID…", exact: true }).click();
  await page.getByLabel("Model ID", { exact: true }).fill("claude-sonnet-4-6");
  await page.getByRole("button", { name: "Use model", exact: true }).click();
  await form.getByLabel("API endpoint", { exact: true }).fill("https://api.anthropic.com");
  await form.getByLabel("Credential reference", { exact: true }).fill("ADR005_UI_TEST_KEY");

  // Dynamic Effort dropdown should now be populated for Anthropic claude-sonnet-4-6
  const effortTrigger = form.getByRole("combobox", { name: /^Effort/ });
  assert.equal(await effortTrigger.count(), 1, "Expected dynamic Effort combobox for Claude API model");
  await effortTrigger.click();
  await page.getByRole("option", { name: "High", exact: true }).click();

  // Expand Advanced options: locked to Standard while access is read-only
  await form.getByRole("button", { name: "Advanced options", exact: true }).click();
  const modeCombo = form.getByRole("combobox", { name: /^Native capability mode/ });
  assert.equal(await modeCombo.isDisabled(), true, "Read-only resource must lock nativeMode to standard");

  // Switch Execution permissions to Full access -> nativeMode unlocks to Full
  await form.getByRole("button", { name: "Execution permissions", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /Full access/i }).click();
  assert.equal(await modeCombo.isDisabled(), false, "Writable isolated worker must unlock nativeMode");

  // Pick cross-connection Subagent model & Utility model
  await form.getByRole("combobox", { name: /^Subagent model/ }).click();
  await page.getByRole("option", { name: "Anthropic Lab · claude-haiku-4-5" }).click();
  await form.getByRole("combobox", { name: /^Utility model/ }).click();
  await page.getByRole("option", { name: "DeepSeek Direct · deepseek-chat" }).click();

  if (process.env.TEAMSWARM_UI_SCREENSHOT) {
    await form.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.TEAMSWARM_UI_SCREENSHOT });
  }

  await form.getByRole("button", { name: "Save", exact: true }).click();
  await form.waitFor({ state: "hidden", timeout: 10000 });

  const listed = await call(`/teams/${team.id}/resources`);
  const created = listed.resources.find((r) => r.name === "Claude Full Worker");
  assert.ok(created, "Expected created resource");
  assert.equal(created.config.effort, "high");
  assert.equal(created.config.nativeMode, "full");
  assert.equal(created.config.roleModels?.subagent?.model, "claude-haiku-4-5");
  assert.equal(created.config.roleModels?.utility?.model, "deepseek-chat");

  assert.deepEqual(errors, []);
  console.log("PASS: ADR-004 & ADR-005 UI v2 controls, persistence, dynamic effort, roleModels and nativeMode");
} finally {
  await browser?.close();
  await service.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(data, { recursive: true, force: true });
  if (oldKey === undefined) delete process.env.ADR005_UI_TEST_KEY;
  else process.env.ADR005_UI_TEST_KEY = oldKey;
}
