import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  deleteAccount,
  ensureDeleted,
  request,
  signUp,
  type Send,
} from "../real/account";
import app from "../src/index";
import type { Bindings } from "../src/env";
import { createTestD1 } from "./helpers/d1-test-adapter";
import { FakeWorkos, WORKOS_KEY } from "./helpers/workos-fake";

vi.mock("@workos-inc/node", () => ({
  WorkOS: class {
    userManagement = {
      createMagicAuth: async () => ({}),
      authenticateWithMagicAuth: async () => ({}),
    };
  },
}));

const dir = mkdtempSync(join(tmpdir(), "wazoo-api-real-flow-"));
const client = new DatabaseSync(join(dir, "test.db"));
client.exec(readFileSync(join(process.cwd(), "schema.sql"), "utf8"));
client.close();
const env: Bindings = {
  DB: createTestD1(join(dir, "test.db")),
  WORLDS_API_URL: "http://localhost:9999",
  WORLDS_API_ADMIN_KEY: "test",
  WAZOO_ENV: "test",
  WORKOS_API_KEY: WORKOS_KEY,
  WORKOS_CLIENT_ID: "fake-client",
};
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;
// Deletion calls WorkOS without its SDK.
const workos = new FakeWorkos();
vi.stubGlobal("fetch", async (input: Request | string, init: RequestInit) => {
  const req = new Request(input, init);
  // Anything else is worlds-api, deleting a namespace of no worlds.
  return (await workos.answer(req)) ?? Response.json({ deleted: 0 });
});
const send: Send = async (path, init) => app.request(path, init, env, ctx);

describe("the real-provider account flow, against the app", () => {
  afterAll(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    } catch {
      // Windows can hold the file open a moment longer.
    }
  });

  it("signs up, reads the account and deletes it", async () => {
    workos.users.set("user_local1", "e2e-local@example.com");
    const readCode = async () => "123456";
    const token = await signUp(send, readCode, "e2e-local@example.com");
    const me = () => send("/v1/users/me", request("GET", undefined, token));
    expect((await me()).status).toBe(200);
    await deleteAccount(send, token);
    expect((await me()).status).toBe(401);
  });

  it("cleans up after a failure, trying again when WorkOS does not answer", async () => {
    workos.users.set("user_local2", "e2e-left@example.com");
    const token = await signUp(
      send,
      async () => "123456",
      "e2e-left@example.com",
    );
    let failures = 1;
    workos.before = () =>
      failures-- > 0 ? new Response("{}", { status: 500 }) : undefined;
    await ensureDeleted(send, token, 0);
    expect(workos.users.size).toBe(0);
    const me = await send("/v1/users/me", request("GET", undefined, token));
    expect(me.status).toBe(401);
    // Already gone, so there is nothing to do.
    await ensureDeleted(send, token, 0);
  });

  it("says so when the account could not be deleted", async () => {
    const down: Send = async () => new Response("{}", { status: 503 });
    await expect(ensureDeleted(down, "wzp_x", 0)).rejects.toThrow(
      "was not deleted",
    );
  });
});
