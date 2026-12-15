// UI driver for opt-in direct model comparisons. No request interception
// changes model replies or the application's selection/approval protocol.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "../../../apps/renderer/node_modules/playwright/index.mjs";

export function soloBrowser(base) {
  let browser,
    page,
    attempts = 0;
  const out = path.join(base, "output", "playwright"),
    errors = [];
  mkdirSync(out, { recursive: true });
  async function shot(tag) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: path.join(out, tag + ".png"),
      animations: "disabled",
    });
  }
  return {
    async send({ origin, token, api }, team, task) {
      await api(
        "/product/preferences",
        { language: "zh-CN", theme: "light" },
        "PATCH",
      );
      browser = await chromium.launch({
        headless: true,
        channel: process.env.TEAMSWARM_BROWSER_CHANNEL || undefined,
        args: ["--disable-gpu"],
      });
      const ctx = await browser.newContext({
        viewport: { width: 1360, height: 920 },
      });
      await ctx.route(/^https?:/, (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      assert(
        (
          await ctx.request.post(origin + "/api/control/session", {
            headers: { Authorization: "Bearer " + token },
          })
        ).ok(),
      );
      page = await ctx.newPage();
      page.setDefaultTimeout(18000);
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("response", (r) => {
        if (r.status() >= 400)
          errors.push([r.status(), new URL(r.url()).pathname]);
      });
      await page.goto(
        origin + "/#/team/" + team.id + "/chat/" + team.mainChatId,
      );
      const toggle = page.getByRole("button", { name: "仅 Host", exact: true });
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-pressed"), "true");
      await page.locator(".composer textarea").fill(task.prompt);
      await shot("request");
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith("/api/product/messages"),
        ),
        page.getByRole("button", { name: "发送消息", exact: true }).click(),
      ]);
      assert(response.ok());
      assert.equal(response.request().postDataJSON().hostOnly, true);
      return response.json();
    },
    async approve(approval) {
      const tag = approval.tool === "team_host_check" ? "command" : "edits";
      await page
        .locator(
          tag === "command" ? ".host-command-preview" : ".approval-edits",
        )
        .waitFor();
      const grant = page.locator(".approval-actions .primary-button");
      await grant.waitFor();
      assert.equal(await grant.count(), 1);
      await shot(++attempts + "-" + tag);
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url().endsWith("/approvals/" + approval.id) &&
            r.request().method() === "POST",
        ),
        grant.click(),
      ]);
      assert(response.ok());
      await grant.waitFor({ state: "hidden", timeout: 2500 }).catch(() => {});
    },
    async finish(result, chat, reply) {
      if (result.ok) {
        const item = chat.messages.find(
          (m) => m.receiptId === "runtime:" + reply.attemptId,
        );
        const card = page.locator('[id="message-' + item.id + '"]');
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        await shot("completed");
        await page.reload();
        await card.waitFor();
        assert.equal(await card.count(), 1);
        assert.equal(await page.locator(".composer textarea").inputValue(), "");
        assert.equal(
          await page.locator(".solo-host-switch").getAttribute("aria-pressed"),
          "true",
        );
        await card.locator(".activity-summary").click();
        await shot("receipts");
        const links = card.locator(".host-project-files button");
        if (await links.count()) {
          const first = links.first();
          await first.click();
          await page
            .locator(".file-workspace .file-tab.selected")
            .first()
            .waitFor();
          await shot("source");
        }
      } else await shot("interrupted");
      result.browser = { approvals: attempts, errors };
      assert.deepEqual(errors, []);
    },
    async close() {
      await browser?.close();
    },
  };
}
