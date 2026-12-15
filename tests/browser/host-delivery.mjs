// Consumes only the fresh isolated project from host-review-protocol.mjs.
import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { launch } from "../benchmark/shared/product.mjs";

export async function checkHostDelivery(root, profile, run) {
  assert.match(profile, /^review-protocol-[a-f0-9]{8}$/);
  assert.ok(
    run.ok &&
      run.shape &&
      run.answer &&
      run.answerWorkId !== run.initiatingWorkId,
  );
  const out = path.resolve(
    root,
    ".local",
    "host-loop",
    "output",
    "playwright",
    profile,
  );
  const app = await launch(root, profile);
  let browser;
  const errors = [],
    views = [];
  try {
    const before = await app.api("/product");
    const result = before.deliveries.find(
      (d) => d.hostDelivery?.workId === run.answerWorkId,
    );
    assert.equal(result.hostDelivery.status, "pending");
    assert.ok(!result.hostDelivery.stale && !result.hostDelivery.superseded);
    assert.ok(
      before.updates.some(
        (d) => d.chatId === result.chatId && d.hostDelivery.superseded,
      ),
    );
    const replies = (state) =>
      state.chats
        .find((c) => c.id === result.chatId)
        .messages.filter((m) => m.text === run.answer);
    assert.equal(replies(before).length, 0);
    await app.api(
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
      viewport: { width: 1180, height: 820 },
    });
    await ctx.route(/^https?:/, (r) =>
      new URL(r.request().url()).origin === app.origin
        ? r.continue()
        : r.abort(),
    );
    assert.ok(
      (
        await ctx.request.post(app.origin + "/api/control/session", {
          headers: { authorization: "Bearer " + app.token },
        })
      ).ok(),
    );
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400)
        errors.push([r.status(), new URL(r.url()).pathname]);
      if (r.url().endsWith("/view") && r.url().includes("/deliveries/"))
        views.push(new URL(r.url()).pathname);
    });
    page.setDefaultTimeout(9000);
    await page.goto(
      app.origin + "/#/team/" + result.teamId + "/chat/" + result.chatId,
    );
    const composer = page.locator(".composer textarea");
    await composer.fill("保留这段未发送的草稿");
    const show = page.getByRole("button", { name: /查看成果/ });
    await show.waitFor();
    assert.equal(await show.count(), 1);
    assert.match(await show.innerText(), /parse\.mjs/);
    assert.equal(await page.getByText(run.answer, { exact: true }).count(), 0);
    assert.deepEqual(views, []);
    await page.screenshot({
      path: path.join(out, "pending.png"),
      animations: "disabled",
    });
    await show.focus();
    await page.keyboard.press("Enter");
    await page.getByText(run.answer, { exact: true }).waitFor();
    await show.waitFor({ state: "hidden" });
    assert.equal(await composer.inputValue(), "保留这段未发送的草稿");
    assert.deepEqual(views, [
      "/api/product/teams/" +
        result.teamId +
        "/deliveries/" +
        result.id +
        "/view",
    ]);
    await page.reload();
    await page.getByText(run.answer, { exact: true }).waitFor();
    assert.equal(await show.count(), 0);
    assert.equal(
      await page.locator(".conversation-updates-trigger").count(),
      0,
    );
    const after = await app.api("/product");
    const delivered = after.deliveries.find((d) => d.id === result.id);
    assert.equal(delivered.hostDelivery.status, "delivered");
    assert.equal(replies(after).length, 1);
    assert.equal(replies(after)[0].id, delivered.messageId);
    assert.equal(
      replies(after)[0].receiptId,
      "runtime:" + result.hostDelivery.attemptId,
    );
    assert.equal(
      after.updates.filter((d) => d.hostDelivery?.status === "delivered")
        .length,
      0,
    );
    assert.deepEqual(errors, []);
    await page.screenshot({
      path: path.join(out, "released.png"),
      animations: "disabled",
    });
    await page.getByRole("tab", { name: "历史", exact: true }).click();
    const history = page.locator(".project-history");
    await history.waitFor();
    await history
      .getByText("评审成员：已提交验收意见", { exact: true })
      .first()
      .waitFor();
    assert.equal(
      await history
        .getByText("评审成员：已提交，等待验收", { exact: true })
        .count(),
      0,
    );
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        profile,
        views: views.length,
        replies: replies(after).length,
        reloaded: true,
        errors,
      }),
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      await app.close();
    }
  }
}
