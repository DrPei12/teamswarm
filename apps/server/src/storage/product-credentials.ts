import { spawn } from "node:child_process";
import {
  readFileSync,
  existsSync,
  writeFileSync,
  renameSync,
  mkdirSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

function desktopProtect(value: string, decrypt: boolean): Promise<string> {
  if (!process.send || !process.connected || process.env.TEAMSWARM_DESKTOP_CREDENTIALS !== "1") {
    throw new Error("Open the desktop application to save keys in your system keyring, or configure an environment credential in advanced settings.");
  }
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const finish = (error?: Error, result?: string) => {
      clearTimeout(timer);
      process.off("message", listener);
      process.off("disconnect", disconnected);
      error ? reject(error) : resolve(result!);
    };
    const listener = (message: unknown) => {
      const reply = message as { type?: string; id?: string; value?: string; error?: string };
      if (reply?.type !== "credential-protect-result" || reply.id !== id) return;
      if (typeof reply.error === "string") finish(new Error(reply.error));
      else if (typeof reply.value === "string") finish(undefined, reply.value);
      else finish(new Error("Invalid credential-store response."));
    };
    const disconnected = () => finish(new Error("The desktop credential store disconnected."));
    const timer = setTimeout(() => finish(new Error("Unlock your system keyring and try again.")), 30000);
    process.on("message", listener);
    process.once("disconnect", disconnected);
    process.send!({ type: "credential-protect", id, operation: decrypt ? "decrypt" : "encrypt", value }, (error) => {
      if (error) finish(new Error("The desktop credential store is unavailable."));
    });
  });
}

function desktopBridgeActive(): boolean {
  return Boolean(
    process.send &&
      process.connected &&
      process.env.TEAMSWARM_DESKTOP_CREDENTIALS === "1",
  );
}

function unprotectWindowsDpapiBatch(
  entries: [string, string][],
): Promise<{ opened: Record<string, string>; unavailable: string[] }> {
  const opened: Record<string, string> = {};
  const unavailable: string[] = [];
  const valid: [string, string][] = [];
  for (const [reference, value] of entries) {
    if (!value || /[\r\n\t]/.test(value)) unavailable.push(reference);
    else valid.push([reference, value]);
  }
  if (!valid.length) return Promise.resolve({ opened, unavailable });
  const script =
    "$ErrorActionPreference='Stop'; [void][Reflection.Assembly]::LoadWithPartialName('System.Security'); " +
    "while (($line=[Console]::In.ReadLine()) -ne $null) { " +
    "if (-not $line) { continue }; $parts = $line -split \"`t\", 2; if ($parts.Length -ne 2) { continue }; " +
    "try { $bytes=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($parts[1]),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::Out.WriteLine(\"OK`t$($parts[0])`t$([Convert]::ToBase64String($bytes))\") } " +
    "catch { [Console]::Out.WriteLine(\"BAD`t$($parts[0])\") } }";
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!timedOut) {
        const lines = Buffer.concat(chunks)
          .toString("utf8")
          .split(/\r?\n/)
          .filter(Boolean);
        for (const line of lines) {
          const [status, reference, encoded] = line.split("\t");
          if (status === "OK" && reference && encoded !== undefined) {
            opened[reference] = Buffer.from(encoded, "base64").toString("utf8");
          }
        }
      }
      for (const [reference] of valid) {
        if (!(reference in opened)) unavailable.push(reference);
      }
      resolve({ opened, unavailable });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(true);
    }, 15000);
    child.stdout.on("data", (data) => chunks.push(data));
    child.stderr.resume();
    child.on("error", () => finish(true));
    child.on("close", (code) => finish(code !== 0));
    child.stdin.end(
      valid.map(([reference, value]) => `${reference}\t${value}`).join("\n"),
      "utf8",
    );
  });
}

export async function protect(value: string, decrypt = false): Promise<string> {
  if (decrypt && value.startsWith("electron-v1:")) return desktopProtect(value.slice(12), true);
  if (!decrypt && desktopBridgeActive()) {
    return "electron-v1:" + (await desktopProtect(value, false));
  }
  if (process.platform !== "win32") {
    if (decrypt) throw new Error("This credential belongs to another operating-system account. Configure the key again on this device.");
    return "electron-v1:" + await desktopProtect(value, false);
  }
  const setup =
    "[void][Reflection.Assembly]::LoadWithPartialName('System.Security'); $v=[Console]::In.ReadToEnd(); ";
  const script =
    setup +
    (decrypt
      ? "[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))"
      : "[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))");
  return new Promise((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop'; " + script,
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Credential storage timed out."));
    }, 10000);
    child.stdout.on("data", (data) => chunks.push(data));
    child.stderr.resume();
    child.on("error", () => {
      clearTimeout(timer);
      reject(new Error("Credential storage is unavailable."));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve(Buffer.concat(chunks).toString("utf8"))
        : reject(
            new Error(
              "The credential could not be opened by this Windows account.",
            ),
          );
    });
    child.stdin.end(value, "utf8");
  });
}
function readCredentialStore(target: string): Record<string, string> {
  if (!existsSync(target)) return {};
  const credentials: unknown = JSON.parse(readFileSync(target, "utf8"));
  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) {
    throw new Error("Credential store is invalid.");
  }
  for (const [reference, value] of Object.entries(credentials)) {
    if (!/^TEAMSWARM_KEY_[A-Z0-9_]{1,100}$/.test(reference) || typeof value !== "string") {
      throw new Error("Credential store is invalid.");
    }
  }
  return credentials as Record<string, string>;
}

export async function saveProductCredential(
  dataDir: string,
  reference: string,
  secret: string,
) {
  if (!/^TEAMSWARM_KEY_[A-Z0-9_]{1,100}$/.test(reference) || !secret || secret.length > 65536 || /[\r\n\0]/.test(secret)) {
    throw new Error("Invalid credential reference or value.");
  }
  const target = path.join(dataDir, "credentials.json");
  readCredentialStore(target);
  const encrypted = await protect(secret);
  // Read again after encryption so concurrent saves preserve completed writes.
  const current = readCredentialStore(target);
  mkdirSync(dataDir, { recursive: true });
  current[reference] = encrypted;
  const temporary = target + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(current), {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(temporary, target);
  process.env[reference] = secret;
}
export async function loadProductCredentials(dataDir: string) {
  const target = path.join(dataDir, "credentials.json");
  if (!existsSync(target)) return { loaded: [] as string[], unavailable: [] as string[] };
  const credentials = readCredentialStore(target);
  const opened: Record<string, string> = {};
  const unavailable: string[] = [];
  const legacyWindows: [string, string][] = [];
  // Validate the whole store before changing the process environment. Preserve
  // encrypted records when their OS account/keyring cannot currently open them.
  for (const [reference, value] of Object.entries(credentials)) {
    if (process.env[reference]) continue;
    if (process.platform === "win32" && !value.startsWith("electron-v1:")) {
      legacyWindows.push([reference, value]);
      continue;
    }
    try { opened[reference] = await protect(value, true); }
    catch { unavailable.push(reference); }
  }
  if (legacyWindows.length) {
    const batch = await unprotectWindowsDpapiBatch(legacyWindows);
    Object.assign(opened, batch.opened);
    unavailable.push(...batch.unavailable);
    if (desktopBridgeActive() && Object.keys(batch.opened).length) {
      const migrated: Record<string, string> = {};
      for (const [reference, plain] of Object.entries(batch.opened)) {
        try {
          migrated[reference] = "electron-v1:" + (await desktopProtect(plain, false));
        } catch {
          // Keep the legacy Windows DPAPI ciphertext untouched if safeStorage cannot encrypt yet.
        }
      }
      if (Object.keys(migrated).length) {
        try {
          const current = readCredentialStore(target);
          let changed = false;
          for (const [reference, encrypted] of Object.entries(migrated)) {
            const previousLegacy = legacyWindows.find(([itemRef]) => itemRef === reference)?.[1];
            if (previousLegacy && current[reference] === previousLegacy) {
              current[reference] = encrypted;
              changed = true;
            }
          }
          if (changed) {
            const temporary = target + "." + randomUUID() + ".tmp";
            writeFileSync(temporary, JSON.stringify(current), {
              flag: "wx",
              mode: 0o600,
            });
            renameSync(temporary, target);
          }
        } catch {
          // Non-fatal migration write failure: opened secrets remain in process memory.
        }
      }
    }
  }
  Object.assign(process.env, opened);
  return { loaded: Object.keys(opened), unavailable };
}
