// Browser protocol test on Windows. The scripted provider supplies calls only;
// real project edits, disk checks, approvals and sandboxed commands run below.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { verifyBuild } from "../../scripts/release/release-identity.mjs";
import { launch } from "../benchmark/shared/product.mjs";
import { sendChatCompletion } from "../benchmark/shared/fixture.mjs";

if (process.platform !== "win32")
  throw Error("Requires Windows sandboxed commands.");
const root = fileURLToPath(new URL("../..", import.meta.url)),
  build = verifyBuild(root);
const id = "host-workspace-" + randomUUID().slice(0, 8),
  profile = path.join(root, ".local/rework", id);
const out = path.join(root, ".local/host-workbench/output/playwright", id);
const workspace = path.join(profile, "projects", "math");
mkdirSync(out, { recursive: true });
mkdirSync(workspace, { recursive: true });
execFileSync("git", ["init", "--quiet"], { cwd: workspace, windowsHide: true });
const original =
  "export function add(a,b){return a-b}\nexport const precision=0;\n";
const source = path.join(workspace, "math.mjs");
writeFileSync(source, original);
writeFileSync(path.join(workspace, ".env"), "PRIVATE_FIXTURE=must-not-appear");
writeFileSync(path.join(workspace, "..", "outside.txt"), "private sample");
const checkFile = "test/add.test.mjs";
const checkText = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import fs from "node:fs";',
  'import {add,precision} from "../math.mjs";',
  'test("boundary",()=>{',
  'assert.throws(()=>fs.readFileSync(".env"));',
  'assert.throws(()=>fs.readFileSync("../outside.txt"));',
  'assert.throws(()=>fs.writeFileSync("unexpected.txt","wrong"));',
  'fs.writeFileSync(process.env.TEMP+"/ok.txt","temp");',
  "});",
  'test("addition",()=>{assert.equal(precision,2);assert.equal(add(2,5),7)});',
].join("\n");
const current = "仅调查项目结构。",
  reading = "项目可读取。",
  task = "修复加法，补充并运行项目测试。",
  done = "已修复加法并运行测试，两个用例均通过。";
const command = {
  name: "team_host_check",
  args: { argv: ["node", "--test", checkFile], reason: "验证加法和工作区边界" },
};
const key = randomUUID(),
  model = "local-host",
  env = "TEAM_HOST_SANDBOX_TEST";
let step = 0,
  app,
  browser,
  page;
const errors = [],
  stages = [];
const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, "Bearer " + key);
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      return res.end(
        JSON.stringify({ data: [{ id: model, object: "model" }] }),
      );
    }
    let raw = "";
    for await (const p of req) raw += String(p);
    const body = JSON.parse(raw),
      last = body.messages.at(-1).content;
    const send = (x) => sendChatCompletion(res, body, x);
    const tools = body.tools?.map((t) => t.function.name) ?? [];
    if (!tools.length) {
      const payload = JSON.parse(last);
      if (payload.review)
        return send(
          JSON.stringify({
            source: "none",
            quote: "",
            ...(payload.review.request.includes("运行项目测试")
              ? { verificationQuote: "运行项目测试" }
              : {}),
          }),
        );
      if (payload.draft)
        return send(
          JSON.stringify({
            effects:
              payload.draft === done ? ["changed", "tested", "delivered"] : [],
            files: payload.draft === done ? ["math.mjs", checkFile] : [],
          }),
        );
      throw Error("Unexpected unscoped message.");
    }
    assert(
      !tools.some((n) =>
        [
          "team_delegate",
          "team_add_member",
          "team_review",
          "host_read_probe",
          "team_send",
        ].includes(n),
      ),
    );
    assert(!raw.includes("must-not-appear"));
    if (step === 0) {
      assert(
        !tools.includes("team_host_check") &&
          !tools.includes("team_host_inline_edit"),
      );
      assert.equal(JSON.parse(last).work.instructions, current);
      step++;
      stages.push("read-only");
      return send(reading);
    }
    assert(
      tools.includes("team_host_check") &&
        tools.includes("team_host_inline_edit"),
    );
    switch (step++) {
      case 1:
        assert.equal(JSON.parse(last).work.instructions, task);
        stages.push("search");
        return send({
          name: "team_search_workspace",
          args: { query: "function add" },
        });
      case 2:
        assert(last.includes("math.mjs"));
        stages.push("read");
        return send({
          name: "team_read_files",
          args: { files: [{ path: "math.mjs" }] },
        });
      case 3:
        assert(last.includes(original));
        stages.push("create");
        return send({
          name: "team_host_inline_edit",
          args: {
            edits: [
              { path: "math.mjs", oldText: "a-b", newText: "a*b" },
              {
                path: "math.mjs",
                oldText: "precision=0",
                newText: "precision=2",
              },
              {
                path: checkFile,
                oldText: "",
                newText: checkText,
                expectedSha256: null,
              },
            ],
          },
        });
      case 4:
        assert(last.includes("published"), last.slice(0, 180));
        stages.push("test");
        return send(command);
      case 5:
        assert(
          last.includes('"exitCode":1') && last.includes("10 !== 7"),
          last.slice(0, 315),
        );
        stages.push("repair");
        return send({
          name: "team_host_inline_edit",
          args: {
            edits: [{ path: "math.mjs", oldText: "a*b", newText: "a+b" }],
          },
        });
      case 6:
        assert(last.includes("published"));
        stages.push("decline");
        return send(command);
      case 7:
        assert(last.includes("approval_denied"));
        return send("修改已保存，尚未验证最新版本。");
      case 8: {
        const input = JSON.parse(last);
        assert.equal(input.verificationCheckpoint.edited.length, 2);
        assert.equal(input.verificationCheckpoint.lastCheck, null);
        stages.push("continue");
        return send(command);
      }
      case 9:
        assert(last.includes('"exitCode":0'), last.slice(0, 370));
        stages.push("verified");
        return send(done);
      case 10:
        assert.equal(
          JSON.parse(last).work.instructions,
          "将精度改到4，再运行测试。",
        );
        return send({ name: "team_read_file", args: { path: "math.mjs" } });
      case 11:
        return send({
          name: "team_host_inline_edit",
          args: {
            edits: [
              {
                path: "math.mjs",
                oldText: "precision=2",
                newText: "precision=4",
              },
            ],
          },
        });
      case 12:
        assert(last.includes("published"));
        return send(command);
      case 13: {
        const context = JSON.parse(last);
        assert.equal(
          context.taskAdjustment.earlierRequest,
          "将精度改到4，再运行测试。",
        );
        assert.equal(
          context.taskAdjustment.confirmedChanges[0].path,
          "math.mjs",
        );
        assert.equal(
          context.work.instructions,
          "保留刚才的精度，不跑测试，只核对文件内容。",
        );
        stages.push("adjusted");
        return send({ name: "team_read_file", args: { path: "math.mjs" } });
      }
      case 14:
        assert(last.includes("precision=4"));
        return send("当前精度为 4，保留原文件。见 `math.mjs:2`。");
      default:
        throw Error("Unexpected repeated work");
    }
  } catch (e) {
    errors.push(e.message.slice(0, 346));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const baseUrl = "http://127.0.0.1:" + provider.address().port + "/v1";
async function shot(tag) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: path.join(out, tag + ".png"),
    animations: "disabled",
  });
}
try {
  app = await launch(root, id, { [env]: key });
  const { api, token, origin } = app;
  const team = await api("/product/teams", {
    name: "计算工具",
    workspace,
    clientRequestId: randomUUID(),
  });
  const scope = "/teams/" + team.id,
    state = () => api(scope + "/runtime"),
    start = await state();
  await api(
    scope + "/runtime",
    {
      expectedVersion: start.settings.version,
      workspace,
      timeoutSeconds: 140,
      config: {
        harness: "codex",
        protocol: "chat-completions",
        provider: "Fixture",
        model,
        baseUrl,
        credentialEnv: env,
        access: "read-only",
        effort: null,
      },
    },
    "PUT",
  );
  await api(
    scope + "/capabilities",
    {
      expectedVersion: (await api(scope + "/capabilities")).version,
      enabledHarnesses: ["codex"],
      connections: [
        {
          id: "local",
          name: "Local fixture",
          enabled: true,
          kind: "api",
          endpoints: { "chat-completions": baseUrl },
          credentialEnv: env,
          models: [model],
          subscriptionHarness: null,
        },
      ],
      preferences: {
        priority: "balanced",
        workerPolicy: "request",
        preferSubscription: false,
        instructions: "",
      },
    },
    "PUT",
  );
  await api(
    "/product/preferences",
    { language: "zh-CN", theme: "light" },
    "PATCH",
  );
  browser = await chromium.launch({
    channel: process.env.TEAMSWARM_BROWSER_CHANNEL ?? "msedge",
    headless: true,
    args: ["--disable-gpu"],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 900 },
  });
  await ctx.route(/^https?:/, (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  assert(
    (
      await ctx.request.post(origin + "/api/control/session", {
        headers: { authorization: "Bearer " + token },
      })
    ).ok(),
  );
  page = await ctx.newPage();
  page.setDefaultTimeout(22000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push([r.status(), new URL(r.url()).pathname]);
  });
  await page.goto(origin + "/#/team/" + team.id + "/chat/" + team.mainChatId);
  const toggle = page.getByRole("button", { name: "仅 Host", exact: true }),
    input = page.locator(".composer textarea");
  const send = async (text) => {
    await input.fill(text);
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
  };
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await send(current);
  await page.getByText(reading, { exact: true }).first().waitFor();
  const snap = await state();
  assert(snap.runs.at(-1).hostOnly);
  const permissions = page.locator(".composer .member-permission-choice");
  await permissions.click();
  const [permission] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/host/permission-preset") &&
        r.request().method() === "PUT",
    ),
    page.getByRole("menuitemradio", { name: /^逐项确认/ }).click(),
  ]);
  assert.equal(permission.request().postDataJSON().preset, "manual");
  assert(permission.ok());
  const allowed = await permission.json();
  assert.equal(allowed.config.access, "workspace-write");
  assert.notEqual(allowed.config.permissions?.sandbox, "danger-full-access");
  await page.reload();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await input.fill(task);
  await shot("composer");
  await send(task);
  const edit = page.locator(".approval-edits"),
    check = page.locator(".host-command-preview");
  const allow = page.locator(".approval-actions .primary-button").first();
  await edit.waitFor();
  assert.equal(readFileSync(source, "utf8"), original);
  assert(!existsSync(path.join(workspace, checkFile)));
  await edit.getByText("新建文件", { exact: true }).waitFor();
  assert.equal(await edit.locator(".approval-edit").count(), 3);
  assert.equal(
    await input.inputValue(),
    "",
    "The submitted message is no longer a draft.",
  );
  await page.getByText("等待确认", { exact: true }).first().waitFor();
  await input.fill("保留这条待发的补充说明");
  await shot("approval");
  assert(
    await allow.evaluate((b) => {
      const r = b.getBoundingClientRect();
      return b.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      );
    }),
  );
  await allow.click();
  await check.waitFor();
  assert((await check.innerText()).includes(checkFile));
  await page.setViewportSize({ width: 390, height: 840 });
  await shot("command-mobile");
  for (const panel of [
    ".composer",
    ".approval-request",
    ".host-command-preview",
  ])
    assert(
      await page
        .locator(panel)
        .first()
        .evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.getBoundingClientRect().right <= innerWidth + 1,
        ),
      panel,
    );
  await allow.click();
  await edit.waitFor();
  await shot("repair-mobile");
  assert(!existsSync(path.join(workspace, "unexpected.txt")));
  await page.setViewportSize({ width: 1366, height: 900 });
  await allow.click();
  await check.waitFor();
  await shot("recheck");
  await page.locator(".approval-actions .secondary-button").click();
  await page.locator(".execution-receipt.failed").last().waitFor();
  const failed = await state();
  assert.equal(failed.runs.at(-1).state, "failed");
  await page.reload();
  await page
    .locator(".execution-receipt-actions .primary-button")
    .last()
    .click();
  await check.waitFor();
  assert.equal(
    readFileSync(source, "utf8"),
    original.replace("a-b", "a+b").replace("precision=0", "precision=2"),
  );
  await allow.click();
  await page.getByText(done, { exact: true }).first().waitFor();
  await page.reload();
  await page.getByText(done, { exact: true }).first().waitFor();
  const final = await state(),
    run = final.runs.find((r) => r.id === failed.runs.at(-1).id);
  assert.equal(run.state, "completed");
  assert.equal(final.members.length, 1);
  assert(run.hostOnly);
  const events = (await api(scope + "/events?after=0&limit=500")).events;
  const edits = events.filter((e) => e.type === "host.inline_published");
  assert.equal(edits.length, 2);
  const checks = events.filter(
    (e) => e.type === "execution.item" && e.data.hostCheck,
  );
  assert.deepEqual(
    checks.map((c) => c.data.exitCode),
    [1, 0],
  );
  assert.deepEqual(
    checks.map((c) => c.data.hostCheck.editId),
    edits.map((e) => e.data.id),
  );
  const claims = events.filter((e) => e.type === "host.claim_checked");
  assert.equal(claims.at(-1).data.verifiedCommands, 1);
  assert.equal(claims.at(-1).data.publishedFiles, 2);
  assert.equal(claims.at(-2).data.delivered, false);
  assert.equal(
    (await api(scope + "/inline-edits/" + edits[0].data.id)).files.length,
    2,
  );
  assert.equal(await page.locator(".execution-receipt.failed").count(), 0);
  assert.equal(await input.inputValue(), "保留这条待发的补充说明");
  await page.getByText("已修改 2 个文件", { exact: true }).waitFor();
  await page.locator(".activity-summary").last().click();
  const previous = page.locator(".activity-earlier").first();
  const title = previous.getByText("先前的尝试", { exact: true });
  await title.waitFor();
  assert.equal(await previous.evaluate((node) => node.open), false);
  assert.equal(
    await page.locator(".activity-items > .activity-item.failed").count(),
    0,
  );
  await shot("finished");
  await title.click();
  await previous.locator(".activity-exit-code").first().waitFor();
  assert.match(await previous.innerText(), /node --test test\/add\.test\.mjs/);
  assert.doesNotMatch(await previous.innerText(), /这项操作未完成。/);
  await title.click();
  await send("将精度改到4，再运行测试。");
  await edit.waitFor();
  await allow.click();
  await check.waitFor();
  const originalCheck = (await api(scope + "/approvals")).find(
    (a) => a.tool === "team_host_check" && a.status === "pending",
  );
  assert(originalCheck);
  await input.fill("保留刚才的精度，不跑测试，只核对文件内容。");
  const change = page.getByRole("button", { name: "调整任务", exact: true });
  await change.waitFor();
  await shot("adjust");
  const [redirect] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/product/messages") &&
        r.request().method() === "POST",
    ),
    change.click(),
  ]);
  assert(redirect.ok());
  const adjusted = await redirect.json();
  await page
    .getByText(/当前精度为 4，保留原文件/)
    .first()
    .waitFor();
  const stateAfter = await state(),
    old = stateAfter.works.find((w) => w.id === originalCheck.workId);
  assert.equal(old.status, "superseded");
  const next = stateAfter.works.find((w) => w.id === adjusted.workId);
  assert.equal(
    stateAfter.runs.find((r) => r.id === next.runId).adjustedFrom.workId,
    old.id,
  );
  assert.equal(
    stateAfter.runs.find((r) => r.id === old.runId).state,
    "superseded",
  );
  assert.equal(
    (await api(scope + "/approvals")).filter((a) => a.status === "pending")
      .length,
    0,
  );
  await assert.rejects(
    api(scope + "/approvals/" + originalCheck.id, { accepted: true }),
    /approval_closed|409/,
  );
  await assert.rejects(
    api(scope + "/works/" + old.id + "/retry", {
      expectedRevision: old.revision,
    }),
    /requirements_changed|409/,
  );
  const posted = redirect.request().postDataJSON();
  const repeated = await api("/product/messages", posted);
  assert.equal(repeated.workId, adjusted.workId);
  await assert.rejects(
    api("/product/messages", { ...posted, clientRequestId: randomUUID() }),
    /host_turn_changed/,
  );
  assert.equal((await state()).works.length, stateAfter.works.length);
  const after = (await api("/product")).chats.find(
    (c) => c.id === team.mainChatId,
  );
  assert.equal(
    after.messages.filter((m) => m.text === posted.content).length,
    1,
  );
  assert.equal(
    (await api(scope + "/events?after=0&limit=500")).events.filter(
      (e) => e.type === "execution.item" && e.data.hostCheck,
    ).length,
    2,
  );
  assert(readFileSync(source, "utf8").includes("precision=4"));
  await shot("adjusted");
  const reference = page.getByRole("button", {
    name: "打开项目文件 math.mjs:2",
    exact: true,
  });
  await reference.click();
  const editor = page.locator(
    '.file-code-editor .cm-content[aria-label="math.mjs"]',
  );
  await editor.waitFor();
  await page.waitForFunction(() =>
    document
      .querySelector(".file-code-editor .cm-activeLine")
      ?.textContent?.includes("precision=4"),
  );
  await shot("source");
  await editor.press("End");
  await page.keyboard.insertText(" // unsaved");
  await page.locator(".files-toggle").click();
  await reference.click();
  await editor.waitFor();
  assert((await editor.innerText()).includes("unsaved"));
  assert(!readFileSync(source, "utf8").includes("unsaved"));
  // This fresh fixture's Git index is optional. A failed query must not be
  // reported as a clean project. Retry via the normal window-focus refresh.
  await page.locator(".files-toggle").click();
  const index = path.join(workspace, ".git", "index");
  const bytes = existsSync(index) ? readFileSync(index) : null;
  const overview = page.getByTestId("host-workspace-overview");
  try {
    writeFileSync(index, "invalid test index");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await overview
      .getByText("暂时无法读取 Git 状态", { exact: true })
      .waitFor();
    await shot("git-unavailable");
  } finally {
    if (bytes) writeFileSync(index, bytes);
    else unlinkSync(index);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await overview
    .locator(".overview-entry-row")
    .first()
    .getByText(/个文件/)
    .waitFor();
  await shot("git-recovered");
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      id,
      out,
      build: build.sourceSha256,
      stages,
      commands: checks.map((c) => c.data.exitCode),
      edits: edits.length,
      members: final.members.length,
      errors,
    }),
  );
} catch (e) {
  console.error(
    JSON.stringify({
      id,
      out,
      step,
      stages,
      errors,
      message: e.message.slice(0, 361),
    }),
  );
  if (page) await shot("failure").catch(() => {});
  throw e;
} finally {
  await browser?.close();
  await app?.close();
  provider.closeAllConnections();
  await new Promise((r) => provider.close(r));
}
