import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveProductCredential, loadProductCredentials } from "../../src/storage/product-credentials.js";

test("credential validation rejects invalid references and multiline values before writing", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-key-validation-"));
  try {
    await assert.rejects(saveProductCredential(root, "PATH", "test-only-key"), /Invalid credential/);
    await assert.rejects(saveProductCredential(root, "TEAMSWARM_KEY_TEST", "line1\nline2"), /Invalid credential/);
    assert.equal(existsSync(path.join(root, "credentials.json")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Windows credential persistence encrypts bytes and restores the key", { skip: process.platform !== "win32" }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-key-roundtrip-"));
  const reference = "TEAMSWARM_KEY_PUBLIC_TEST";
  const secret = "test-only-credential-for-dpapi-roundtrip";
  const previous = process.env[reference];
  try {
    await saveProductCredential(root, reference, secret);
    assert.equal(readFileSync(path.join(root, "credentials.json"), "utf8").includes(secret), false);
    delete process.env[reference];
    await loadProductCredentials(root);
    assert.equal(process.env[reference], secret);
  } finally {
    previous === undefined ? delete process.env[reference] : process.env[reference] = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("headless POSIX service refuses to save unencrypted keys", { skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-headless-key-"));
  try {
    await assert.rejects(saveProductCredential(root, "TEAMSWARM_KEY_TEST", "public-test-fixture"), /desktop application/);
    assert.equal(existsSync(path.join(root, "credentials.json")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("unavailable saved keys preserve bytes, allow recovery, and respect environment overrides", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-key-recovery-"));
  const reference = "TEAMSWARM_KEY_RECOVERY_OVERRIDE";
  const missing = "TEAMSWARM_KEY_RECOVERY_MISSING";
  const previous = process.env[reference];
  const bytes = JSON.stringify({ [reference]: "electron-v1:AAAA", [missing]: "electron-v1:AAAA" });
  try {
    writeFileSync(path.join(root, "credentials.json"), bytes);
    process.env[reference] = "synthetic-environment-override";
    const result = await loadProductCredentials(root);
    assert.deepEqual(result.unavailable, [missing]);
    assert.equal(process.env[reference], "synthetic-environment-override");
    assert.equal(process.env[missing], undefined);
    assert.equal(readFileSync(path.join(root, "credentials.json"), "utf8"), bytes);
  } finally {
    previous === undefined ? delete process.env[reference] : process.env[reference] = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("invalid credential store roots cannot load or discard a saved key", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-key-structure-"));
  const reference = "TEAMSWARM_KEY_STRUCTURE_TEST";
  const previous = process.env[reference];
  try {
    delete process.env[reference];
    for (const bytes of ["[]", "null", "true", "42", '"text"', '{"PATH":"value"}', '{"TEAMSWARM_KEY_TEST":42}']) {
      writeFileSync(path.join(root, "credentials.json"), bytes);
      await assert.rejects(loadProductCredentials(root), /Credential store is invalid/);
      await assert.rejects(saveProductCredential(root, reference, "synthetic-key"), /Credential store is invalid/);
      assert.equal(readFileSync(path.join(root, "credentials.json"), "utf8"), bytes);
      assert.equal(process.env[reference], undefined);
    }
  } finally {
    previous === undefined ? delete process.env[reference] : process.env[reference] = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("Windows desktop Electron bridge encrypts with electron-v1 and migrates legacy DPAPI keys", { skip: process.platform !== "win32" }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teamswarm-electron-channel-"));
  const legacyRef = "TEAMSWARM_KEY_LEGACY_MIGRATE";
  const brokenRef = "TEAMSWARM_KEY_LEGACY_BROKEN";
  const desktopRef = "TEAMSWARM_KEY_DESKTOP_IPC";
  const prevLegacy = process.env[legacyRef];
  const prevBroken = process.env[brokenRef];
  const prevDesktop = process.env[desktopRef];
  const prevFlag = process.env.TEAMSWARM_DESKTOP_CREDENTIALS;
  const origSend = process.send;
  const origConnected = Object.getOwnPropertyDescriptor(process, "connected");
  try {
    await saveProductCredential(root, legacyRef, "legacy-dpapi-secret");
    const seeded = JSON.parse(readFileSync(path.join(root, "credentials.json"), "utf8"));
    assert.equal(seeded[legacyRef].startsWith("electron-v1:"), false);
    seeded[brokenRef] = "not-valid-dpapi";
    writeFileSync(path.join(root, "credentials.json"), JSON.stringify(seeded));
    delete process.env[legacyRef];
    delete process.env[brokenRef];
    delete process.env[desktopRef];

    Object.defineProperty(process, "connected", { value: true, configurable: true });
    process.env.TEAMSWARM_DESKTOP_CREDENTIALS = "1";
    (process as unknown as { send: (msg: unknown) => boolean }).send = (msg: unknown) => {
      const m = msg as { type: string; id: string; operation: "encrypt" | "decrypt"; value: string };
      if (m.type !== "credential-protect") return true;
      queueMicrotask(() => {
        const result = m.operation === "encrypt"
          ? Buffer.from(m.value, "utf8").toString("base64")
          : Buffer.from(m.value, "base64").toString("utf8");
        process.emit("message" as never, { type: "credential-protect-result", id: m.id, ok: true, value: result } as never);
      });
      return true;
    };

    const loaded = await loadProductCredentials(root);
    assert.deepEqual(loaded.loaded, [legacyRef]);
    assert.deepEqual(loaded.unavailable, [brokenRef]);
    assert.equal(process.env[legacyRef], "legacy-dpapi-secret");

    await saveProductCredential(root, desktopRef, "fresh-ipc-secret");
    const after = JSON.parse(readFileSync(path.join(root, "credentials.json"), "utf8"));
    assert.equal(after[legacyRef].startsWith("electron-v1:"), true, "legacy key migrated to Electron channel");
    assert.equal(after[desktopRef].startsWith("electron-v1:"), true, "new key saved via Electron channel");
    assert.equal(after[brokenRef], "not-valid-dpapi", "unreadable legacy entry preserved untouched");

    delete process.env[legacyRef];
    delete process.env[desktopRef];
    const reloaded = await loadProductCredentials(root);
    assert.equal(reloaded.loaded.includes(legacyRef), true);
    assert.equal(reloaded.loaded.includes(desktopRef), true);
    assert.equal(process.env[legacyRef], "legacy-dpapi-secret");
    assert.equal(process.env[desktopRef], "fresh-ipc-secret");
  } finally {
    if (origSend) (process as unknown as { send: typeof origSend }).send = origSend;
    else delete (process as unknown as { send?: unknown }).send;
    if (origConnected) Object.defineProperty(process, "connected", origConnected);
    else delete (process as unknown as { connected?: unknown }).connected;
    prevFlag === undefined ? delete process.env.TEAMSWARM_DESKTOP_CREDENTIALS : process.env.TEAMSWARM_DESKTOP_CREDENTIALS = prevFlag;
    prevLegacy === undefined ? delete process.env[legacyRef] : process.env[legacyRef] = prevLegacy;
    prevBroken === undefined ? delete process.env[brokenRef] : process.env[brokenRef] = prevBroken;
    prevDesktop === undefined ? delete process.env[desktopRef] : process.env[desktopRef] = prevDesktop;
    rmSync(root, { recursive: true, force: true });
  }
});
