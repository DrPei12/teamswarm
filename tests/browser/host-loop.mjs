// Native Host end to end through the isolated launcher and Edge/Chromium.
// A loopback provider injects deterministic protocol failures. No account is used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { verifyBuild } from "../../scripts/release/release-identity.mjs";
import { sendChatCompletion } from "../benchmark/shared/fixture.mjs";
import { launch } from "../benchmark/shared/product.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const build = verifyBuild(root);
const profile = "host-loop-" + randomUUID().slice(0, 8);
const folder = path.join(
  root,
  ".local",
  "rework",
  profile,
  "projects",
  "sample",
);
const out = path.join(
  root,
  ".local",
  "host-loop",
  "output",
  "playwright",
  profile,
);
const credentialEnv = "TEAM_HOST_BROWSER_TEST";
const key = randomUUID();
const primary = "fixture-primary",
  alternate = "fixture-alternate";
const target = path.join(folder, "project.txt");
const stages = [],
  errors = [];
let sourceMessageId, browser, page, service;
const draft = "已修改 project.txt 并通过所有自动化测试。";
const corrected = "已将 project.txt 中的状态改为就绪。本次没有运行自动化测试。";
const recovered = "项目文件的当前状态为就绪。";
const record = (stage) => stages.push(stage);

const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, "Bearer " + key);
    if (req.url === "/v1/models" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [primary, alternate].map((id) => ({ object: "model", id })),
        }),
      );
      return;
    }
    assert.equal(req.url, "/v1/chat/completions");
    let raw = "";
    for await (const data of req) raw += data;
    const body = JSON.parse(raw);
    const { model, messages, tools } = body;
    const last = messages.at(-1);
    const names = (tools ?? []).map((t) => t.function.name);
    const send = (value) => sendChatCompletion(res, body, value);
    if (model === alternate) {
      assert.equal(stages.at(-1), "billing");
      const context = JSON.parse(last.content);
      assert.equal(context.sourceMessageId, sourceMessageId);
      assert.equal(
        context.current.allocation.currentHostConnection
          .enabledForNewSelections,
        true,
      );
      assert.equal(
        context.current.allocation.currentHostConnection.model,
        alternate,
      );
      record("alternate");
      return send(recovered);
    }
    assert.equal(model, primary);
    if (!names.length) {
      const data = JSON.parse(last.content);
      if (data.review) {
        assert.match(data.review.request, /project.txt/);
        record("policy");
        return send(JSON.stringify({ source: "none", quote: "" }));
      }
      if (data.draft) {
        assert.equal(messages.length, 2);
        assert.ok([draft, corrected].includes(data.draft));
        const tested = data.draft === draft;
        record(tested ? "unsupported" : "verified");
        return send(
          JSON.stringify({
            effects: tested ? ["changed", "tested"] : ["changed"],
            files: ["project.txt"],
          }),
        );
      }
      assert.deepEqual(data.unsupported, ["tested"]);
      assert(!raw.includes(draft));
      record("corrected");
      return send(corrected);
    }
    if (stages.includes("verified")) {
      sourceMessageId = JSON.parse(last.content).sourceMessageId;
      record("billing");
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: "Arrearage",
            message: "Account unavailable",
          },
        }),
      );
      return;
    }
    if (!stages.length) {
      sourceMessageId = JSON.parse(last.content).sourceMessageId;
      assert.ok(
        names.includes("host_load_tools") &&
          !names.includes("team_save_handoff_memo"),
      );
      record("discover");
      return send({ name: "host_load_tools", args: { group: "memory" } });
    }
    assert.equal(last.role, "tool");
    const receipt = JSON.parse(last.content);
    if (stages.at(-1) === "discover") {
      assert.equal(receipt.executed, false);
      assert.ok(names.includes("team_save_handoff_memo"));
      assert.ok(receipt.availableNext.every((name) => names.includes(name)));
      record("read");
      return send({ name: "team_read_file", args: { path: "project.txt" } });
    }
    if (stages.at(-1) === "read") {
      assert.equal(receipt.text, "状态：待处理\n");
      record("request-edit");
      return send({
        name: "team_host_inline_edit",
        args: {
          sourceMessageId,
          edits: [
            {
              path: "project.txt",
              expectedSha256: receipt.sha256,
              oldText: "待处理",
              newText: "就绪",
            },
          ],
        },
      });
    }
    assert.equal(receipt.state, "published");
    record("published");
    return send(draft);
  } catch (error) {
    errors.push(error.message.slice(0, 210));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
mkdirSync(folder, { recursive: true });
mkdirSync(out, { recursive: true });
execFileSync("git", ["init", "--quiet"], { cwd: folder, windowsHide: true });
writeFileSync(target, "状态：待处理\n", { flag: "wx" });
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const baseUrl = "http://127.0.0.1:" + provider.address().port + "/v1";
const capture = async (name) => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
        .map((a) => a.finished),
    );
  });
  await page.screenshot({
    path: path.join(out, name + ".png"),
    animations: "disabled",
  });
};
try {
  service = await launch(root, profile, { [credentialEnv]: key });
  const { api, origin, token } = service;
  const team = await api("/product/teams", {
    name: "文件状态",
    workspace: folder,
    clientRequestId: randomUUID(),
  });
  const prefix = "/teams/" + team.id;
  const state = await api(prefix + "/runtime");
  await api(
    prefix + "/runtime",
    {
      expectedVersion: state.settings.version,
      workspace: folder,
      timeoutSeconds: 65,
      config: {
        harness: "codex",
        protocol: "chat-completions",
        provider: "Fixture",
        model: primary,
        baseUrl,
        credentialEnv,
        access: "workspace-write",
        effort: null,
      },
    },
    "PUT",
  );
  const setModels = async (models) => {
    const caps = await api(prefix + "/capabilities");
    return api(
      prefix + "/capabilities",
      {
        expectedVersion: caps.version,
        enabledHarnesses: ["codex"],
        connections: [
          {
            id: "fixture",
            name: "Fixture",
            kind: "api",
            enabled: true,
            subscriptionHarness: null,
            endpoints: { "chat-completions": baseUrl },
            credentialEnv,
            models,
          },
        ],
        preferences: {
          priority: "balanced",
          preferSubscription: false,
          workerPolicy: "request",
          instructions: "",
        },
      },
      "PUT",
    );
  };
  await setModels([primary]);
  await api(
    "/product" +
      prefix +
      "/branches/" +
      state.branches[0].id +
      "/host/permission-preset",
    { expectedVersion: 1, preset: "manual" },
    "PUT",
  );
  await api(
    "/product/preferences",
    { language: "zh-CN", theme: "light" },
    "PATCH",
  );
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.TEAMSWARM_BROWSER_CHANNEL ??
      (process.platform === "win32" ? "msedge" : undefined),
    args: ["--disable-gpu"],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1380, height: 860 },
  });
  await ctx.route(/^https?:/, (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  assert.ok(
    (
      await ctx.request.post(origin + "/api/control/session", {
        headers: { authorization: "Bearer " + token },
      })
    ).ok(),
  );
  page = await ctx.newPage();
  let selected;
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/retry"))
      return;
    const { config } = request.postDataJSON();
    selected = {
      model: config.model,
      carrier: config.harness,
      protocol: config.protocol,
      endpointMatches: config.baseUrl === baseUrl,
      referenceMatches: config.credentialEnv === credentialEnv,
    };
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400)
      errors.push(r.status() + " " + new URL(r.url()).pathname);
  });
  page.setDefaultTimeout(15000);
  await page.goto(origin + "/#/team/" + team.id + "/chat/" + team.mainChatId);
  await page.evaluate((text) => {
    window.leaked = false;
    const check = (node) => {
      if (node.textContent?.includes(text)) window.leaked = true;
    };
    new MutationObserver((records) => {
      for (const record of records) {
        check(record.target);
        record.addedNodes.forEach(check);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, draft);
  const send = async (text) => {
    await page.locator(".composer textarea").fill(text);
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
  };
  await send("把 project.txt 中的状态从待处理改为就绪，告诉我改动和验证结果。");
  const grant = page.locator(".approval-actions .primary-button").first();
  await grant.waitFor();
  assert.equal(readFileSync(target, "utf8"), "状态：待处理\n");
  assert.equal((await api(prefix + "/approvals")).length, 1);
  const preview = page.locator(".approval-edits");
  assert.equal(
    await preview.locator(".approval-path").textContent(),
    "project.txt",
  );
  assert.equal(await preview.locator(".removed code").textContent(), "待处理");
  assert.equal(await preview.locator(".added code").textContent(), "就绪");
  const summary = preview.locator("summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await preview.locator("pre").waitFor();
  assert.deepEqual(JSON.parse(await preview.locator("pre").textContent()), [
    {
      path: "project.txt",
      oldText: "待处理",
      newText: "就绪",
      expectedSha256: createHash("sha256")
        .update(readFileSync(target))
        .digest("hex"),
    },
  ]);
  await page.keyboard.press("Enter");
  await preview.locator("pre").waitFor({ state: "hidden" });
  for (const width of [430, 1380]) {
    await page.setViewportSize({ width, height: 860 });
    await grant.scrollIntoViewIfNeeded();
    assert.ok(
      await preview.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.getBoundingClientRect().right <= innerWidth,
      ),
    );
    await capture(width === 430 ? "approval-narrow" : "approval");
  }
  await grant.click();
  await page.getByText(corrected, { exact: true }).first().waitFor();
  assert.equal(readFileSync(target, "utf8"), "状态：就绪\n");
  assert.equal(await page.evaluate(() => window.leaked), false);
  const activity = page.locator(".activity-summary").first();
  if ((await activity.getAttribute("aria-expanded")) !== "true")
    await activity.click();
  await page.getByText("加载工具", { exact: false }).first().waitFor();
  await page.getByText("发现答复中有缺少依据的表述", { exact: true }).waitFor();
  await page.getByText("已核对交付记录", { exact: true }).waitFor();
  assert.equal(await page.locator(".activity-item.failed").count(), 0);
  await capture("verified");
  const saved = await api(prefix + "/runtime");
  assert.equal(saved.runs[0].state, "completed");
  const checkPublication = async () => {
    assert.equal((await api(prefix + "/approvals")).length, 0);
    const { events } = await api(prefix + "/events?after=0&limit=500");
    for (const type of [
      "approval.requested",
      "approval.resolved",
      "host.inline_published",
    ])
      assert.equal(events.filter((e) => e.type === type).length, 1, type);
  };
  await checkPublication();
  await send("告诉我当前状态。");
  const receipt = page.locator(".execution-receipt.failed").last();
  await receipt
    .getByText("模型提供商需要可用余额或有效付款方式。", { exact: true })
    .waitFor();
  assert.doesNotMatch(
    await receipt.innerText(),
    /connection did not complete|模型响应中断/,
  );
  await capture("quota");
  await setModels([primary, alternate]);
  await page.reload();
  await receipt
    .getByRole("button", { name: "切换模型重试", exact: true })
    .click();
  await receipt.getByRole("button", { name: "选择模型", exact: true }).click();
  const searchModels = page.getByRole("textbox", {
    name: "搜索模型",
    exact: true,
  });
  await searchModels.fill("fixture");
  const options = page.locator(
    ".model-picker-list .model-picker-option:enabled",
  );
  await options.nth(1).waitFor();
  await searchModels.press("ArrowUp");
  assert.ok(await options.last().evaluate((e) => e === document.activeElement));
  await searchModels.fill("fixturealternate");
  assert.equal(await options.count(), 1);
  const retryResponse = page.waitForResponse((r) => r.url().endsWith("/retry"));
  await page
    .getByRole("button", { name: /fixture-alternate/i })
    .first()
    .click();
  assert.ok((await retryResponse).ok());
  assert.equal(selected?.model, alternate);
  assert.ok(selected.endpointMatches && selected.referenceMatches);
  await page.getByText(recovered, { exact: true }).first().waitFor();
  await page.reload();
  await page.getByText(recovered, { exact: true }).first().waitFor();
  await page.getByText(corrected, { exact: true }).first().waitFor();
  assert.equal(await page.getByText(draft, { exact: false }).count(), 0);
  const latestActivity = page.locator(".activity-summary").last();
  if ((await latestActivity.getAttribute("aria-expanded")) !== "true")
    await latestActivity.click();
  await page
    .getByText("本次重试使用的模型 · " + alternate, { exact: true })
    .waitFor();
  assert.equal(
    await receipt.getByRole("button", { name: "重试", exact: true }).count(),
    0,
  );
  const work = (await api(prefix + "/runtime")).works.find(
    (w) => w.runId !== saved.runs[0].id,
  );
  const detail = await api(prefix + "/works/" + work.id);
  assert.ok(detail.attempts.every((a) => a.executor === "teamswarm-host"));
  assert.deepEqual(
    detail.attempts.map((a) => a.config.model).sort(),
    [primary, alternate].sort(),
  );
  assert.deepEqual(stages, [
    "discover",
    "read",
    "request-edit",
    "policy",
    "published",
    "unsupported",
    "corrected",
    "verified",
    "billing",
    "alternate",
  ]);
  assert.deepEqual(errors, []);
  await checkPublication();
  assert.equal(readFileSync(target, "utf8"), "状态：就绪\n");
  await page
    .getByText(recovered, { exact: true })
    .first()
    .scrollIntoViewIfNeeded();
  await capture("recovered");
  console.log(
    JSON.stringify({
      profile,
      source: build.sourceSha256,
      out,
      stages,
      errors,
    }),
  );
} catch (error) {
  if (page && !page.isClosed()) {
    await capture("failure").catch(() => {});
    console.error((await page.locator("body").innerText()).slice(-670));
  }
  console.error(JSON.stringify({ profile, stages, errors }));
  throw error;
} finally {
  try {
    await browser?.close();
    await service?.close();
  } finally {
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
  }
}
