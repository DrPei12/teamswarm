import type { DatabaseSync } from "node:sqlite";
import type { ExecutionConfig, ModelRequestReceipt } from "../core/types.js";
import type { ConnectionHealth, ModelAccess } from "@team/contracts/allocation";
import { createHash } from "node:crypto";

export type ProviderFault = NonNullable<ModelRequestReceipt["fault"]>;
export const sourceFingerprint = (c: ExecutionConfig) => c.chatgptAccountId ? `chatgpt:${c.chatgptAccountId}` : !c.baseUrl ? `native:${c.harness}` :
  `api:${createHash("sha256").update(JSON.stringify([c.baseUrl.replace(/\/+$/, ""), c.credentialEnv])).digest("hex")}`;

export class ConnectionHealthStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec("CREATE TABLE IF NOT EXISTS runtime_connection_health (source TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))");
  }
  private read(key: string): ConnectionHealth | undefined {
    const row = this.db.prepare("SELECT data FROM runtime_connection_health WHERE source=?").get(key);
    return row ? JSON.parse(String(row.data)) : undefined;
  }
  observe(config: ExecutionConfig, fault?: ProviderFault, now = Date.now()) {
    const key = sourceFingerprint(config);
    const status = fault === "provider_access" ? "auth_expired"
      : fault === "provider_rate_limit" ? "rate_limited"
      : fault ? "degraded"
      : "healthy";
    const cooldownMs = status === "auth_expired"
      ? (config.chatgptAccountId ? null : 300000)
      : status === "rate_limited" ? 60000
      : fault ? 30000 : null;
    const value: ConnectionHealth = { status, reason: fault ?? "", updatedAt: new Date(now).toISOString(),
      cooldownUntil: cooldownMs === null ? null : new Date(now + cooldownMs).toISOString() };
    this.db.prepare("INSERT INTO runtime_connection_health VALUES (?,?) ON CONFLICT(source) DO UPDATE SET data=excluded.data")
      .run(key, JSON.stringify(value));
  }
  clearConnection(c: ModelAccess) {
    const keys = c.kind === "subscription"
      ? [c.chatgptAccountId ? `chatgpt:${c.chatgptAccountId}` : `native:${c.subscriptionHarness}`]
      : Object.values(c.endpoints).map(baseUrl =>
          `api:${createHash("sha256").update(JSON.stringify([baseUrl.replace(/\/+$/, ""), c.credentialEnv])).digest("hex")}`);
    for (const key of keys)
      this.db.prepare("DELETE FROM runtime_connection_health WHERE source=?").run(key);
  }
  config(config: ExecutionConfig) { return this.read(sourceFingerprint(config)); }
  connection(c: ModelAccess): ConnectionHealth | undefined {
    if (c.kind === "subscription") return this.read(c.chatgptAccountId ? `chatgpt:${c.chatgptAccountId}` : `native:${c.subscriptionHarness}`);
    const health = Object.values(c.endpoints).flatMap(baseUrl => {
      const key = `api:${createHash("sha256").update(JSON.stringify([baseUrl.replace(/\/+$/, ""), c.credentialEnv])).digest("hex")}`;
      return this.read(key) ?? [];
    });
    return health.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }
}

export const cooling = (health?: ConnectionHealth, now = Date.now()) => Boolean(health?.cooldownUntil && Date.parse(health.cooldownUntil) > now);
export const unavailableHealth = (health?: ConnectionHealth, now = Date.now()) => Boolean(
  health && (health.status === "auth_expired" && (!health.cooldownUntil || Date.parse(health.cooldownUntil) > now) || cooling(health, now)),
);
