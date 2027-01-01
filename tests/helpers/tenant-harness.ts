import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bindings } from "../../src/env";
import { sha256Hex } from "../../src/lib/crypto";
import { SESSION_DEFAULT_SCOPES } from "../../src/lib/scopes";
import { createTestD1, type TestD1 } from "./d1-test-adapter";
import { usageReply } from "./usage-harness";
import { FakeWorkos, WORKOS_KEY } from "./workos-fake";
import { requestFromCall } from "./worlds-harness";

// Fixtures for tests/tenant-route-isolation.test.ts: two users in one fresh
// database, a world and data the first owns, and a stand-in worlds-api.

/** A user the test seeds: their platform token and the email they own. */
export interface Tenant {
  uid: string;
  email: string;
  token: string;
}

/** An outgoing data-plane call the app made while serving one request. */
export interface OutgoingCall {
  url: string;
  body: string;
}

const ADMIN_TOKEN = "wzp_isolation-admin";
const WORLDS_BASE = "http://localhost:9999";
export const VICTIM: Tenant = {
  uid: "usr_victim",
  email: "victim@example.com",
  token: "wzp_victim-session",
};
export const ATTACKER: Tenant = {
  uid: "usr_attacker",
  email: "attacker@example.com",
  token: "wzp_attacker-session",
};
export const VICTIM_WORLD = "w_00000000000000000000000077";
export const VICTIM_WORLD_KEY = "key-victim";
export const VICTIM_TOKEN_NAME = "victim-ci-token";
export const VICTIM_DELETION_TOKEN = "wzdel_victim-confirmation";

const dirs: string[] = [];
const databases: TestD1[] = [];
let minted = 0;
/** Data-plane calls since the last reset; the test empties it per request. */
export const calls: OutgoingCall[] = [];
let dbPath = "";

/** A fresh database with both tenants, and the bindings that serve it. */
export async function seed(): Promise<Bindings> {
  const dir = mkdtempSync(join(tmpdir(), "wazoo-api-isolation-"));
  dirs.push(dir);
  dbPath = join(dir, "test.db");
  const db = new DatabaseSync(dbPath);
  db.exec(readFileSync(join(process.cwd(), "schema.sql"), "utf8"));
  const tokenRow = db.prepare(
    "INSERT INTO platform_api_tokens (uid, user_uid, name, token_hash, scope) VALUES (?, ?, ?, ?, ?)",
  );
  for (const tenant of [VICTIM, ATTACKER]) {
    db.prepare(
      "INSERT INTO users (uid, email, age_confirmed_at) VALUES (?, ?, '2026-01-01')",
    ).run(tenant.uid, tenant.email);
    tokenRow.run(
      `tok_${tenant.uid}`,
      tenant.uid,
      "session",
      await sha256Hex(tenant.token),
      SESSION_DEFAULT_SCOPES,
    );
  }
  tokenRow.run(
    "tok_victim_named",
    VICTIM.uid,
    VICTIM_TOKEN_NAME,
    await sha256Hex("wzp_victim-named"),
    SESSION_DEFAULT_SCOPES,
  );
  db.prepare(
    "INSERT INTO worlds (world_id, user_uid, display_name, stripe_subscription_id) VALUES (?, ?, 'Victim', 'sub_victim')",
  ).run(VICTIM_WORLD, VICTIM.uid);
  db.prepare(
    "INSERT INTO usage_events (uid, user_uid, world_id, metric, quantity) VALUES ('ue_victim', ?, ?, 'rows', 5)",
  ).run(VICTIM.uid, VICTIM_WORLD);
  db.prepare(
    "INSERT INTO world_limits (world_id, metric, limit_quantity) VALUES (?, 'rows', 100)",
  ).run(VICTIM_WORLD);
  db.prepare(
    "INSERT INTO deletion_requests (uid, user_uid, token_hash, expires_at) VALUES ('del_victim', ?, ?, '2999-01-01T00:00:00Z')",
  ).run(VICTIM.uid, await sha256Hex(VICTIM_DELETION_TOKEN));
  db.close();
  const database = createTestD1(dbPath);
  databases.push(database);
  return {
    DB: database,
    WORLDS_API_URL: WORLDS_BASE,
    WORLDS_API_ADMIN_KEY: "test",
    WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN_TOKEN,
    WAZOO_ENV: "test",
    WORKOS_API_KEY: WORKOS_KEY,
    WORLD_LIMIT_SINCE: "2100-01-01T00:00:00Z",
  };
}

/** Every row the victim owns, so any change by a foreign call shows up. */
export function victimRows(): string {
  const db = new DatabaseSync(dbPath);
  const rows = [
    ["SELECT * FROM users WHERE uid = ?", VICTIM.uid],
    ["SELECT * FROM worlds WHERE user_uid = ?", VICTIM.uid],
    [
      "SELECT uid, name, token_hash, scope, expires_at FROM platform_api_tokens WHERE user_uid = ?",
      VICTIM.uid,
    ],
    ["SELECT * FROM usage_events WHERE user_uid = ?", VICTIM.uid],
    ["SELECT * FROM world_limits WHERE world_id = ?", VICTIM_WORLD],
    ["SELECT * FROM deletion_requests WHERE user_uid = ?", VICTIM.uid],
  ].map(([sql, arg]) => db.prepare(sql).all(arg));
  db.close();
  return JSON.stringify(rows);
}

/** A stand-in worlds-api that knows one world token, in the victim's namespace. */
export async function worldsApi(input: RequestInfo | URL, init?: RequestInit) {
  const req = requestFromCall(input, init);
  calls.push({ url: req.url, body: await req.clone().text() });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const workosAnswer = await new FakeWorkos().answer(req);
  if (workosAnswer) return workosAnswer;
  const url = new URL(req.url);
  if (url.pathname === "/api-keys" && req.method === "POST") {
    const { ttlSeconds } = (await req.json()) as { ttlSeconds: number };
    const createTime = new Date().toISOString();
    return json(
      {
        uid: "key-new",
        token: "wzw_probe",
        createTime,
        expiresAt: new Date(
          Date.parse(createTime) + ttlSeconds * 1000,
        ).toISOString(),
      },
      201,
    );
  }
  if (url.pathname === "/api-keys" && req.method === "GET") {
    const mine = url.searchParams.get("namespace") === VICTIM.uid;
    const keys = [
      { uid: VICTIM_WORLD_KEY, namespace: VICTIM.uid, worldId: VICTIM_WORLD },
    ];
    return json({ keys: mine ? keys : [] });
  }
  if (url.pathname === "/worlds" && req.method === "POST") {
    const id = `w_${String(++minted).padStart(26, "0")}`;
    return json({ id, displayName: "Probe" }, 201);
  }
  if (url.pathname.endsWith("/usage")) return json(usageReply([]));
  if (url.pathname.endsWith("/write-budget")) return json({ dailyRows: 1 });
  if (req.method === "DELETE") return new Response(null, { status: 204 });
  return json({ uid: "key-new", token: "wzw_probe", data: [] });
}

/** Closes every seeded database and deletes its folder. */
export function removeSeeds(): void {
  for (const database of databases) database.close();
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}
