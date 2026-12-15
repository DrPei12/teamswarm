// Opt-in, isolated direct-authorization comparison. The owner keeps its
// rotating refresh token. Only an OS-protected, access-only lease is staged.
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  mkdirSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function catalogModel(models, requested) {
  const exact = models.find((item) => item.model === requested);
  if (exact) return exact;
  const normalized = (value) => value.toLowerCase().replaceAll("-", "");
  const matches = models.filter(
    (item) => normalized(item.model) === normalized(requested),
  );
  if (matches.length !== 1)
    throw Error("Choose one exact model ID from Continue with ChatGPT.");
  return matches[0];
}

export async function officialSelection(root, model, profile, effort) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(profile))
    throw Error("Choose an isolated TeamSwarm account profile by name.");
  const rework = path.join(root, ".local", "rework");
  const directory = path.join(rework, profile, "data");
  const file = path.join(directory, "chatgpt-accounts.json");
  assert(existsSync(file), "Connect ChatGPT in the selected isolated profile.");
  assert.equal(
    realpathSync.native(file),
    file,
    "Use the original account store of this isolated profile.",
  );
  const { ChatGPTAccounts } =
    await import("../../../apps/server/dist/runtime/models/model-auth.js");
  const client = new ChatGPTAccounts(directory);
  try {
    const accounts = client.list().filter((item) => item.connected);
    assert.equal(
      accounts.length,
      1,
      "Choose an isolated profile with exactly one connected ChatGPT account.",
    );
    const accountId = accounts[0].id;
    const selected = catalogModel(await client.models(accountId), model);
    const efforts = selected.reasoningEfforts.map(
      (item) => item.reasoningEffort,
    );
    if (effort && efforts.length && !efforts.includes(effort))
      throw Error(
        "Select a reasoning level listed by the connected account or use --effort default.",
      );
    return { accountId, model: selected.model, file };
  } finally {
    await client.close();
  }
}

export async function officialMeter({
  official,
  base,
  requests,
  timeout,
  report = "",
  resume = "",
}) {
  assert(!report || /^report-[a-f0-9]{8}$/.test(report));
  assert(!resume || (!report && /^resume-[a-f0-9]{8}$/.test(resume)));
  const { protect } =
    await import("../../../apps/server/dist/storage/product-credentials.js");
  const auth = JSON.parse(readFileSync(official.file, "utf8"));
  const selected = auth.accounts.find(
    (item) => item.id === official.accountId && !item.authorizationExpiredAt,
  );
  assert(selected?.tokens, "The selected ChatGPT connection changed.");
  const tokens = JSON.parse(await protect(selected.tokens, true));
  assert(
    tokens.scopes.includes("chatgpt.tokens.use.direct") && tokens.access,
    "Direct authorization required.",
  );
  assert(
    tokens.expires > Date.now() + timeout + 30000,
    "The current access token expires before the comparison can finish.",
  );
  const lease = await protect(
    JSON.stringify({
      access: tokens.access,
      expires: tokens.expires,
      scopes: tokens.scopes,
      refresh: "",
      identity: "",
    }),
  );
  const data = path.join(base, "data"),
    dest = path.join(data, "chatgpt-accounts.json");
  mkdirSync(data, { recursive: true });
  const owned = JSON.stringify({
    hostId: auth.hostId,
    accounts: [
      {
        id: selected.id,
        clientId: selected.clientId,
        generation: selected.generation,
        subject: "",
        email: "",
        tokens: lease,
      },
    ],
  });
  const log = path.join(base, report || resume, "requests.jsonl"),
    blocked = path.join(base, report || resume, "provider-blocked");
  const guard = new URL("./responses-meter.mjs", import.meta.url);
  assert(existsSync(fileURLToPath(guard)));
  const env = {
    NODE_OPTIONS: "--import=" + guard.href,
    TEAM_COMPARE_MODEL: official.model,
    TEAM_COMPARE_REPORT: report,
    TEAM_COMPARE_RESUME: resume,
    TEAM_COMPARE_CAP: String(requests),
    TEAM_COMPARE_UNTIL: String(Date.now() + timeout + 30000),
  };
  writeFileSync(dest, owned, { flag: "wx", mode: 0o600 });
  return {
    env,
    get log() {
      return existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [];
    },
    get blocked() {
      return existsSync(blocked) ? ["blocked"] : [];
    },
    async close() {
      if (!existsSync(dest)) return;
      if (readFileSync(dest, "utf8") !== owned)
        throw Error(
          "The isolated account record changed; no other account was removed.",
        );
      unlinkSync(dest);
    },
  };
}
