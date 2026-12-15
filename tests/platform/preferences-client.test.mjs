import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as harnessCatalog from "@team/contracts/harness-catalog";
import * as modelEffort from "@team/contracts/model-effort";

const source = (name) => readFileSync(new URL("../../apps/renderer/src/" + name + ".ts", import.meta.url), "utf8");
function load(text, globals, dependencies) {
  const exports = {};
  const { outputText } = ts.transpileModule(text, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });
  new Function(...Object.keys(globals), "require", "exports", outputText)(
    ...Object.values(globals),
    (name) => {
      if (name === "@team/contracts/harness-catalog") return harnessCatalog;
      if (name === "@team/contracts/model-effort") return modelEffort;
      assert.ok(name in dependencies, `Unexpected import: ${name}`);
      return dependencies[name];
    },
    exports,
  );
  return exports;
}
const outbox = load(source("state/preferences-outbox"), {}, {});
const permissions = load(source("features/execution/permissions"), {}, {});
const modelCatalog = load(
  source("features/models/modelCatalog"),
  {},
  { "../execution/permissions": permissions },
);
const hostModelCatalog = load(
  source("features/models/hostModelCatalog"),
  {},
  {
    "./modelCatalog": modelCatalog,
    "../execution/permissions": permissions,
  },
);
const modelCatalogCache = load(source("features/models/modelCatalogCache"), {}, {});
const service = source("services/service");
function scenario() {
  const values = new Map();
  const storage = {
    get length() {
      return values.size;
    },
    key: (i) => [...values.keys()][i] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const server = {
    version: 1,
    name: "Draft project",
    theme: "light",
    language: "en",
    teams: [],
    chats: [{ id: "chat", messages: [] }],
    members: [],
    deliveries: [],
    skills: [],
    plugins: [],
    drafts: { chat: { text: "saved text", files: [] } },
    service: { revision: 0 },
  };
  let locked = Promise.resolve();
  const locks = {
    request(_name, callback) {
      const next = locked.then(callback);
      locked = next.catch(() => {});
      return next;
    },
  };
  const requests = [];
  function tab() {
    let delayed;
    const response = (body) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => structuredClone(body),
    });
    const fetch = async (url, options = {}) => {
      if (url === "/api/product") {
        const snapshot = structuredClone(server);
        if (delayed) {
          const gate = delayed;
          delayed = undefined;
          gate.arrive();
          await gate.wait;
        }
        return response(snapshot);
      }
      if (url === "/api/product/messages") {
        const request = JSON.parse(options.body);
        requests.push(request);
        if (server.offline) throw new TypeError("Lost response");
        return response({ ok: true });
      }
      assert.equal(url, "/api/product/preferences");
      const patch = JSON.parse(options.body);
      Object.assign(server.drafts, patch.drafts);
      server.service.revision++;
      return response({ revision: server.service.revision });
    };
    const { product } = load(
      service,
      {
        window: {},
        localStorage: storage,
        navigator: { locks },
        fetch,
        AbortSignal,
        location: { hash: "", pathname: "/", search: "" },
        document: { visibilityState: "hidden" },
        history: { replaceState() {} },
        setInterval: () => 1,
        setTimeout: () => 1,
        clearTimeout() {},
      },
      {
        "../state/preferences-outbox": outbox,
        "../features/models/modelCatalog": modelCatalog,
        "../features/models/hostModelCatalog": hostModelCatalog,
        "../features/models/modelCatalogCache": modelCatalogCache,
        "../features/execution/permissions": permissions,
        react: { useSyncExternalStore() {} },
      },
    );
    return {
      product,
      pauseRead() {
        let arrive, release;
        const arrived = new Promise((resolve) => {
          arrive = resolve;
        });
        const wait = new Promise((resolve) => {
          release = resolve;
        });
        delayed = { arrive, wait };
        return { arrived, release };
      },
      edit(text) {
        assert.equal(
          product.update((old) => ({
            ...old,
            drafts: { ...old.drafts, chat: { text, files: [] } },
          })),
          true,
        );
      },
      text: () => product.getSnapshot().workspace.drafts.chat.text,
    };
  }
  return { server, tab, storage, requests };
}

test("a delayed refresh preserves a draft acknowledged by another tab", async () => {
  const { server, tab } = scenario();
  const sender = tab(),
    editor = tab();
  await sender.product.start();
  await editor.product.start();
  editor.edit("edited text");
  const held = editor.pauseRead();
  const refresh = editor.product.refresh();
  await held.arrived;
  await sender.product.flush();
  assert.equal(server.drafts.chat.text, "edited text");
  held.release();
  await refresh;
  assert.equal(editor.text(), "edited text");
  editor.edit(editor.text() + "!");
  await editor.product.flush();
  assert.equal(server.drafts.chat.text, "edited text!");
});

test("a delayed initial snapshot preserves drafts acknowledged while opening a tab", async () => {
  const { tab } = scenario();
  const sender = tab(),
    opening = tab();
  await sender.product.start();
  sender.edit("edited before opening");
  const held = opening.pauseRead();
  const start = opening.product.start();
  await held.arrived;
  await sender.product.flush();
  held.release();
  await start;
  assert.equal(opening.text(), "edited before opening");
});

test("retrying an unacknowledged Host message after another chat retains the original request and draft identity", async () => {
  const { server, tab, storage, requests } = scenario();
  const original = server.drafts.chat;
  storage.setItem(
    "teamswarm.messages.pending",
    JSON.stringify({
      signature: JSON.stringify({
        teamId: "test",
        chatId: "chat",
        draft: original,
      }),
      clientRequestId: "original",
      conversationRequestId: "existing",
      conversationId: "chat",
    }),
  );
  const { product } = tab();
  await product.start();
  server.offline = true;
  await assert.rejects(
    product.send("test", "chat", { files: [], text: original.text }),
  );
  assert.equal(requests[0].clientRequestId, "original");
  server.offline = false;
  await product.send("test", "other", { text: "separate chat", files: [] });
  assert.notEqual(requests[1].clientRequestId, "original");
  const reopened = tab().product;
  await reopened.start();
  await reopened.send("test", "chat", original);
  assert.equal(requests[2].clientRequestId, "original");
  assert.equal(storage.getItem("teamswarm.messages.pending"), null);
  assert.equal(reopened.getSnapshot().workspace.drafts.chat, undefined);
  await reopened.send("test", "chat", original);
  assert.notEqual(requests[3].clientRequestId, "original");
});

test("an intentional change of Host mode or task revision has a different message identity", async () => {
  const { server, tab, requests } = scenario();
  const { product } = tab();
  await product.start();
  const draft = { text: "check this", files: [] };
  server.offline = true;
  for (const [hostOnly, expectedRevision] of [
    [false, 1],
    [true, 1],
    [true, 2],
    [true, 2],
  ]) {
    await assert.rejects(
      product.send(
        "test",
        "chat",
        { ...draft, hostOnly },
        { workId: "work", expectedRevision },
      ),
    );
  }
  const ids = requests.map((r) => r.clientRequestId);
  assert.equal(new Set(ids).size, 3);
  assert.equal(ids[2], ids[3]);
});
