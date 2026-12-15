// Exercises the installed browser against the compiled rework service.
// No provider connection, personal folder or existing team is used.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../apps/renderer/node_modules/playwright/index.mjs";
import { AxeBuilder } from "../../apps/renderer/node_modules/@axe-core/playwright/dist/index.mjs";
import { launch } from "../benchmark/shared/product.mjs";
import { verifyBuild } from "../../scripts/release/release-identity.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url)),
  profile = "interface-" + randomUUID().slice(0, 8);
const out = path.join(
  root,
  ".local",
  "luna-experience",
  "output",
  "playwright",
  profile,
);
mkdirSync(out, { recursive: true });
const source = verifyBuild(root).sourceSha256;
const service = await launch(root, profile);
const { origin, api, token } = service;
const errors = [],
  audit = {},
  measures = {};
const capture = async (page, label) => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(220);
  await page.screenshot({
    path: path.join(out, label + ".png"),
    animations: "disabled",
  });
};
const accessibility = async (page, label) => {
  await capture(page, label);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  audit[label] = results.violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    nodes: v.nodes.map((n) => ({ target: n.target, issue: n.failureSummary })),
  }));
};
// Inspect actual painted edges. A neutral border plus a coloured box shadow
// would still draw two outlines, even if the border token looked correct.
const checkRims = async (page, label, selectors) => {
  const surfaces = await page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const el = document.querySelector(selector);
        if (!el) throw Error("Missing surface " + selector);
        const style = getComputedStyle(el);
        return {
          selector,
          border: style.borderTopWidth,
          color: style.borderTopColor,
          shadow: style.boxShadow,
        };
      }),
    selectors,
  );
  for (const surface of surfaces) {
    const rings = [
      ...surface.shadow.matchAll(/(rgba?\([^)]+\)) 0px 0px 0px ([\d.]+)px/g),
    ].filter((m) => Number(m[2]) > 0);
    assert.equal(rings.length, 1, JSON.stringify(surface));
    assert.match(rings[0][1], /^rgba\(255, 255, 255, 0\.[0-9]+\)$/);
    assert(Number(rings[0][2]) <= 1);
    assert(
      surface.border === "0px" || surface.color === "rgba(0, 0, 0, 0)",
      JSON.stringify(surface),
    );
  }
  (measures.rims ??= {})[label] = surfaces;
};
let browser, page;
const newPage = async (preferences = {}, noGL = false) => {
  const ctx = await browser.newContext({
    viewport: { width: 1416, height: 866 },
    ...preferences,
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
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  p.on("response", (r) => {
    if (r.status() >= 400) errors.push([new URL(r.url()).pathname, r.status()]);
  });
  p.setDefaultTimeout(12000);
  await p.addInitScript((off) => {
    window.uiEvidence = {
      contexts: 0,
      ready: 0,
      lens: 0,
      frames: [],
      longTasks: [],
      copyCount: 0,
      maxCopyMs: 0,
    };
    const opticalSurfaces = new WeakSet();
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (off && type === "webgl2") return null;
      const r = original.call(this, type, ...args);
      if (type === "webgl2" && r) {
        window.uiEvidence.contexts++;
        opticalSurfaces.add(this);
      }
      return r;
    };
    const copy = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (!opticalSurfaces.has(args[0])) return copy.apply(this, args);
      const start = performance.now();
      const result = copy.apply(this, args);
      window.uiEvidence.copyCount++;
      window.uiEvidence.maxCopyMs = Math.max(
        window.uiEvidence.maxCopyMs,
        +(performance.now() - start).toFixed(2),
      );
      return result;
    };
    new MutationObserver((records) => {
      for (const record of records) {
        if (
          record.attributeName === "data-glass-moving" &&
          record.target.hasAttribute("data-glass-moving")
        )
          window.uiEvidence.lens++;
        if (
          record.attributeName === "data-glass-ready" &&
          record.target.hasAttribute("data-glass-ready")
        )
          window.uiEvidence.ready++;
      }
    }).observe(document, {
      attributes: true,
      subtree: true,
      attributeFilter: ["data-glass-moving", "data-glass-ready"],
    });
    document.addEventListener(
      "input",
      (event) => {
        if (!event.target.matches(".composer textarea")) return;
        const start = performance.now();
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            window.uiEvidence.frames.push(
              +(performance.now() - start).toFixed(1),
            ),
          ),
        );
      },
      true,
    );
    if (PerformanceObserver.supportedEntryTypes.includes("longtask"))
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          window.uiEvidence.longTasks.push(Math.round(entry.duration));
      }).observe({ type: "longtask", buffered: true });
  }, noGL);
  return p;
};
try {
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.TEAMSWARM_BROWSER_CHANNEL ??
      (process.platform === "win32" ? "msedge" : undefined),
  });
  page = await newPage();
  await page.goto(origin);
  await page.locator(".startup-content .primary-button").waitFor();
  await accessibility(page, "startup");
  await page.locator(".startup-content .primary-button").click();
  const input = page.locator(".composer textarea");
  const overview = page.locator(".overview-toggle");
  await input.waitFor();
  const originalChat = new URL(page.url()).hash;
  assert.match(originalChat, /^#\/team\/[^/]+\/chat\//);
  await input.fill("An unsent thought");
  await page.goto(origin);
  await page.reload();
  await input.waitFor();
  assert.equal(new URL(page.url()).hash, originalChat);
  assert.equal(await input.inputValue(), "An unsent thought");
  assert.equal((await api("/product")).chats.length, 1);
  assert.equal(
    await page.getByRole("button", { name: "Your teams" }).count(),
    0,
  );
  await input.fill("");
  await accessibility(page, "chat");
  await overview.click();
  const panel = page.getByTestId("host-workspace-overview");
  await panel.waitFor();
  assert.equal(await panel.getByText("Changes", { exact: true }).count(), 0);
  await overview.click();
  const folder = path.join(
    root,
    ".local",
    "rework",
    profile,
    "projects",
    "paper",
  );
  mkdirSync(folder, { recursive: true });
  const team = await api("/product/teams", {
    name: "Atlas Studio",
    workspace: folder,
    clientRequestId: randomUUID(),
  });
  const main = origin + "/#/team/" + team.id + "/chat/" + team.mainChatId;
  await page.goto(main);
  await page.reload();
  const tabs = page
    .getByRole("tablist", { name: "Workspace views" })
    .getByRole("tab");
  await tabs.nth(0).waitFor();
  await accessibility(page, "project");
  const surfaces = [
    ".work-area .surface",
    ".sidebar-action.new-conversation",
    ".sidebar-action:not(.new-conversation)",
    ".composer-surface",
    ".starter-action",
  ];
  await checkRims(page, "light", surfaces);
  await input.focus();
  await capture(page, "light-focus");
  await checkRims(page, "light-focus", [".composer-surface"]);
  await input.pressSequentially("Take care of my draft", { delay: 35 });
  await input.selectText();
  await page.locator(".starter-action").first().click();
  assert.ok((await input.inputValue()).startsWith("Take care of my draft"));
  const draft = await input.inputValue();
  const a = await tabs.nth(0).boundingBox(),
    b = await tabs.nth(1).boundingBox();
  const drag = async (outside) => {
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 9 });
    if (outside) await page.mouse.move(b.x + b.width / 2, b.y + b.height + 45);
    await page.mouse.up();
  };
  await drag(true);
  assert.equal(await tabs.nth(0).getAttribute("aria-selected"), "true");
  await drag(false);
  await page.locator(".host-node").waitFor();
  await accessibility(page, "team");
  await checkRims(page, "team", [".host-node .graph-symbol", ".canvas-tools"]);
  await tabs.nth(1).focus();
  await page.keyboard.press("ArrowRight");
  await page.locator(".project-history").waitFor();
  await accessibility(page, "history");
  await checkRims(page, "history", [
    ".project-history .graph-card.point.current",
  ]);
  await tabs.nth(0).click();
  await input.waitFor();
  assert.equal(await input.inputValue(), draft);
  await page.waitForTimeout(500);
  Object.assign(measures, await page.evaluate(() => window.uiEvidence));
  if (measures.contexts) {
    assert.ok(measures.ready > 0, "no visible optical layer");
    assert.ok(measures.lens > 0, "no travelling lens rendered");
  }
  await page.setViewportSize({ width: 960, height: 720 });
  await overview.click();
  await panel.waitFor();
  assert.equal(await page.locator(".overview-popover").count(), 1);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.ok(await overview.evaluate((b) => b === document.activeElement));
  await page.setViewportSize({ width: 1366, height: 820 });
  await page.locator(".application-menu-trigger").click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const dlg = page.getByRole("dialog").last();
  await dlg.waitFor();
  await accessibility(page, "settings");
  const search = dlg.getByLabel("Search settings", { exact: true });
  await search.fill("no-matching-setting");
  await dlg
    .getByRole("status")
    .filter({ hasText: /no results/i })
    .first()
    .waitFor();
  await search.fill("appearance");
  await search.press("Enter");
  await dlg.locator(".appearance-pane").waitFor();
  await search.fill("");
  await dlg.getByRole("button", { name: "Wide", exact: true }).click();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--reading-width")
        .trim() === "960px",
  );
  await accessibility(page, "appearance");
  await checkRims(page, "settings", [
    ".workspace-settings",
    ".appearance-card",
  ]);
  const selectedSwatch = dlg.locator(
    '.appearance-swatches[data-palette="dark"] button[aria-pressed="true"]',
  );
  assert.equal(
    await selectedSwatch
      .locator("i svg")
      .evaluate((el) => getComputedStyle(el).color),
    "rgb(255, 255, 255)",
  );
  await dlg.getByRole("button", { name: "Reduced", exact: true }).click();
  await page.locator('html[data-motion="reduced"]').waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () =>
      !document.querySelector(
        "[data-glass-ready],[data-glass-moving],[data-glass-host] canvas",
      ),
  );
  await page.reload();
  await input.waitFor();
  assert.equal(await input.inputValue(), draft);
  assert.equal(
    await page.locator("html").getAttribute("data-motion"),
    "reduced",
  );
  await input.press("Control+k");
  await accessibility(page, "search");
  await checkRims(page, "search", [".search-dialog"]);
  await page.keyboard.press("Escape");
  await api(
    "/product/preferences",
    { theme: "dark", language: "zh-CN" },
    "PATCH",
  );
  await page.reload();
  await input.waitFor();
  await accessibility(page, "dark");
  await checkRims(page, "dark", surfaces);
  await input.focus();
  await capture(page, "dark-focus");
  await checkRims(page, "dark-focus", [".composer-surface"]);
  for (const width of [760, 430, 360]) {
    await page.setViewportSize({ width, height: 810 });
    await page.locator(".navigation-toggle").click();
    await page.locator(".sidebar.is-open").waitFor();
    await page.locator(".drawer-dismiss").waitFor();
    if (width === 430) await accessibility(page, "phone-nav");
    await page.keyboard.press("Escape");
    await page.locator(".sidebar.is-open").waitFor({ state: "hidden" });
    assert.ok(
      await page
        .locator(".navigation-toggle")
        .evaluate((b) => b === document.activeElement),
    );
    await overview.click();
    await panel.waitFor();
    const rect = await panel.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= width + 1);
    await page.keyboard.press("Escape");
    const bounds = await page.locator(".composer").evaluate((el) => ({
      client: el.clientWidth,
      scroll: el.scrollWidth,
      right: el.getBoundingClientRect().right,
    }));
    assert.ok(
      bounds.scroll <= bounds.client + 1 && bounds.right <= width + 1,
      JSON.stringify(bounds),
    );
  }
  await accessibility(page, "phone");
  // The narrow header keeps the current conversation identifiable and
  // transfers the other actions to the existing conversation menu.
  const title = page.locator(".chat-switch");
  assert.ok(
    (await title.boundingBox()).width >= 78,
    "The active chat name is squeezed out of the header",
  );
  for (const [open, close] of [
    ["侧边聊天", "隐藏侧边聊天"],
    ["打开文件侧栏", "收起文件侧栏"],
    ["运行资源", "关闭运行资源"],
  ]) {
    await page
      .locator(".topbar-actions")
      .getByRole("button", { name: "对话选项" })
      .click();
    await page.getByRole("menuitem", { name: open, exact: true }).click();
    const dismiss = page
      .getByRole("button", { name: close, exact: true })
      .first();
    await dismiss.waitFor();
    await dismiss.click();
    await dismiss.waitFor({ state: "hidden" });
    assert.equal(await input.inputValue(), draft);
  }
  await page.context().close();
  page = await newPage({ reducedMotion: "reduce" });
  await page.goto(main);
  await page.locator(".composer textarea").waitFor();
  await capture(page, "system-motion");
  assert.equal(await page.locator("[data-glass-host] canvas").count(), 0);
  await page.emulateMedia({ forcedColors: "active" });
  await capture(page, "contrast");
  const contrastBorder = await page
    .locator(".composer-surface")
    .evaluate((e) => getComputedStyle(e).borderTopWidth);
  assert(parseFloat(contrastBorder) >= 1);
  assert.equal(await page.locator(".workspace-backdrop").isVisible(), false);
  await page.context().close();
  page = await newPage({}, true);
  await page.goto(main);
  await page.locator(".composer textarea").waitFor();
  await page.getByRole("tablist").getByRole("tab").first().waitFor();
  await drag(false);
  await page.locator(".host-node").waitFor();
  await capture(page, "fallback");
  assert.equal(await page.locator("[data-glass-ready]").count(), 0);
  assert.deepEqual(errors, []);
  const failures = Object.entries(audit).filter(([, items]) => items.length);
  assert.deepEqual(
    failures.map(([label, items]) => [label, items.map((v) => v.rule)]),
    [],
  );
} catch (e) {
  if (page && !page.isClosed()) await capture(page, "failure").catch(() => {});
  throw e;
} finally {
  writeFileSync(
    path.join(out, "evidence.json"),
    JSON.stringify({ profile, source, errors, audit, measures }, null, 2),
  );
  console.log(
    JSON.stringify({
      profile,
      errors,
      checked: Object.keys(audit),
      contexts: measures.contexts,
      lens: measures.lens,
    }),
  );
  try {
    await browser?.close();
  } finally {
    await service.close();
  }
}
