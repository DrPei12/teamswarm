import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { launch } from "../benchmark/shared/product.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const profile = "view-test-" + randomUUID().slice(0, 8);
const folder = path.join(
  root,
  ".local",
  "rework",
  profile,
  "projects",
  "paper",
);
const out = path.join(
  root,
  ".local",
  "harness-study",
  "output",
  "playwright",
  profile,
);
mkdirSync(folder, { recursive: true });
mkdirSync(out, { recursive: true });
const service = await launch(root, profile);
const { api, origin, token } = service;
const errors = [];
let browser;
try {
  const team = await api("/product/teams", {
    name: "A long-running workspace for an international collaboration across time zones",
    workspace: folder,
    clientRequestId: randomUUID(),
  });
  const branch = await api(
    "/product/conversations/" + team.mainChatId + "/fork",
    {
      teamId: team.id,
      title: "Keep my place",
      clientRequestId: randomUUID(),
      kind: "branch",
    },
  );
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.TEAMSWARM_BROWSER_CHANNEL ??
      (process.platform === "win32" ? "msedge" : undefined),
  });
  const ctx = await browser.newContext({
    viewport: { width: 1420, height: 860 },
  });
  await ctx.route(/^https?:/, (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  assert.ok(
    (
      await ctx.request.post(origin + "/api/control/session", {
        headers: { authorization: "Bearer " + token },
      })
    ).ok(),
  );
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400)
      errors.push(r.status() + " " + new URL(r.url()).pathname);
  });
  page.setDefaultTimeout(8000);
  const chat = origin + "/#/team/" + team.id + "/chat/" + branch.id;
  const switcher = page.locator(".topbar-view-switcher");
  const tabs = switcher.getByRole("tab");
  const capture = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: path.join(out, name + ".png"),
      animations: "disabled",
    });
  };
  const bounds = async () => {
    const failures = await page.locator("header.topbar").evaluate((bar) => {
      const rect = bar.getBoundingClientRect();
      const buttons = [...bar.querySelectorAll("button")].filter(
        (b) => b.offsetWidth > 0,
      );
      const collisions = [];
      for (const [i, b] of buttons.entries()) {
        const a = b.getBoundingClientRect();
        if (
          a.x < rect.x - 1 ||
          a.right > rect.right + 1 ||
          a.y < rect.y - 1 ||
          a.bottom > rect.bottom + 1
        )
          collisions.push("outside: " + b.className);
        for (const other of buttons.slice(i + 1)) {
          const c = other.getBoundingClientRect();
          if (
            Math.min(a.right, c.right) - Math.max(a.left, c.left) > 1 &&
            Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 1
          )
            collisions.push([b.className, other.className]);
        }
      }
      return collisions;
    });
    assert.deepEqual(
      failures,
      [],
      "Overlapping header controls at " +
        page.viewportSize().width +
        "px: " +
        JSON.stringify(failures),
    );
  };
  console.log("Screenshots", out);
  await page.goto(chat);
  await switcher.waitFor();
  await page
    .locator(".composer-surface textarea")
    .fill("Keep this branch draft");
  await tabs.nth(2).click();
  await page.locator(".canvas-heading").waitFor();
  await page.setViewportSize({ width: 1080, height: 800 });
  await capture("long-history");
  await bounds();
  await tabs.first().click();
  await page.waitForURL(chat);
  await page.waitForFunction(
    () =>
      document.querySelector(".composer-surface textarea")?.value ===
      "Keep this branch draft",
  );
  await page.setViewportSize({ width: 1420, height: 900 });
  await tabs.first().focus();
  for (const [key, index] of [
    ["ArrowRight", 1],
    ["End", 2],
    ["ArrowRight", 0],
    ["ArrowLeft", 2],
    ["Home", 0],
  ]) {
    await page.keyboard.press(key);
    await page.waitForFunction((i) => {
      const selected = document.querySelector(
        ".topbar-view-switcher [aria-selected=true]",
      );
      return (
        document.querySelectorAll(".topbar-view-switcher button")[i] ===
          selected && document.activeElement === selected
      );
    }, index);
    assert.equal(await switcher.locator("button[tabindex='0']").count(), 1);
    await bounds();
  }
  await api(
    "/product/preferences",
    { language: "zh-CN", theme: "dark" },
    "PATCH",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await switcher.waitFor();
  await page.locator("html[data-theme=dark]").waitFor();
  for (const width of [1440, 1120, 1040, 940, 800, 640, 430]) {
    await page.setViewportSize({ width, height: 820 });
    await bounds();
    if (await switcher.isVisible()) {
      await tabs.nth(1).click();
      await page.locator(".canvas-tools").waitFor();
      await bounds();
      if (width === 1440 || width === 940)
        await capture("collaboration-" + width);
      await tabs.nth(2).click();
      await bounds();
      await tabs.first().click();
      await page.waitForURL(chat);
    }
    if (width === 430) await capture("narrow");
  }
  // The narrow layout reaches canvases from navigation even when tabs are hidden.
  for (const width of [360, 430, 759]) {
    await page.setViewportSize({ width, height: 780 });
    for (const mode of ["collaboration", "history"]) {
      await page.goto(origin + "/#/team/" + team.id + "/" + mode);
      const canvas = page.locator(
        mode === "history" ? ".project-history" : ".collaboration-view",
      );
      await canvas.locator(".canvas-heading").waitFor();
      await bounds();
      const clipped = await canvas
        .locator(".canvas-stage")
        .evaluate((stage) => {
          const rect = stage.getBoundingClientRect();
          return Array.from(
            stage.querySelectorAll(
              ".canvas-heading button,.canvas-tools button",
            ),
          )
            .filter((b) => {
              const r = b.getBoundingClientRect();
              return (
                b.offsetWidth > 0 &&
                (r.left < rect.left - 1 || r.right > rect.right + 1)
              );
            })
            .map((b) => b.getAttribute("aria-label") || b.className);
        });
      assert.deepEqual(
        clipped,
        [],
        "Clipped canvas controls at " + width + "px",
      );
      if (width === 360) {
        await capture(mode + "-narrow");
        if (mode === "history") {
          const button = page.getByRole("button", { name: "筛选历史画布" });
          assert.equal((await button.textContent()).trim(), "筛选");
          await button.click();
          await page.locator(".history-filter-popover").waitFor();
          await page.keyboard.press("Escape");
          await page
            .locator(".history-filter-popover")
            .waitFor({ state: "hidden" });
          await page.waitForFunction(() =>
            document.activeElement?.classList.contains(
              "history-filter-trigger",
            ),
          );
        }
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    "Workspace navigation, draft continuity, keyboard, themes and bounds passed",
  );
} finally {
  await browser?.close();
  await service.close();
}
