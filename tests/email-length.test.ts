import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";
import { MAX_EMAIL_LENGTH } from "../src/lib/email-address";
import { mailboxOf } from "../src/lib/email-rate-limit";
import { createTestD1 } from "./helpers/d1-test-adapter";

const { workosCall } = vi.hoisted(() => ({
  workosCall: vi.fn(() => Promise.resolve({})),
}));
vi.mock("@workos-inc/node", () => ({
  WorkOS: class {
    userManagement = {
      createMagicAuth: workosCall,
      authenticateWithMagicAuth: workosCall,
    };
  },
}));

const ADMIN = "wzp_test-admin-token";
const DOMAIN = "@example.com";
const emailOf = (length: number) => "a".repeat(length - DOMAIN.length) + DOMAIN;
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

describe("an email that is too long", () => {
  let dir: string;
  let dbPath: string;
  let env: Bindings;

  async function call(path: string, body?: object) {
    const res = await app.request(
      path,
      {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${ADMIN}`,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
      env,
      ctx,
    );
    return { status: res.status, body: await res.json() };
  }

  /** Every route that takes the email of a person who may have no account. */
  const routes = {
    login: (email: string) => call("/v1/auth/login", { email }),
    verify: (email: string) =>
      call("/v1/auth/verify", { email, code: "000000", ageConfirmed: true }),
    workos: (email: string) =>
      call("/v1/auth/workos", { email, ageConfirmed: true }),
    admin: (email: string) =>
      call(`/v1/users/me?email=${encodeURIComponent(email)}`),
  };

  const count = (table: string) => {
    const client = new DatabaseSync(dbPath);
    const row = client.prepare(`SELECT count(*) AS n FROM ${table}`).get();
    client.close();
    return row?.n;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-email-length-"));
    dbPath = join(dir, "test.db");
    const client = new DatabaseSync(dbPath);
    client.exec(readFileSync("schema.sql", "utf8"));
    client.close();
    env = {
      DB: createTestD1(dbPath),
      WORLDS_API_URL: "http://localhost:9999",
      WORLDS_API_ADMIN_KEY: "test",
      WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN,
      WAZOO_ENV: "test",
      WORKOS_API_KEY: "fake-workos-key",
      WORKOS_CLIENT_ID: "fake-client",
    };
  });

  afterAll(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    } catch {
      // Best-effort temp cleanup.
    }
  });

  it.each(Object.entries(routes))(
    "gets the same answer from %s as a missing one, and does nothing",
    async (_name, send) => {
      const missing = await send("");
      for (const length of [MAX_EMAIL_LENGTH + 1, 5_000]) {
        expect(await send(emailOf(length))).toEqual(missing);
      }
      expect(workosCall).not.toHaveBeenCalled();
      expect(count("users")).toBe(0);
      expect(count("rate_limit_entries")).toBe(0);
    },
  );

  it("starts one character after the longest valid email", async () => {
    await routes.login(emailOf(MAX_EMAIL_LENGTH));
    expect(workosCall).toHaveBeenCalledTimes(1);
  });
});

describe("mailboxOf", () => {
  it.each([
    ["me+tag@example.com", "me@example.com"],
    ["me+a+b@example.com", "me@example.com"],
    ["m.e@example.com", "m.e@example.com"],
    ["m.e+tag@gmail.com", "me@gmail.com"],
    ["m.e@googlemail.com", "me@gmail.com"],
    ["me@gmail.com.example.com", "me@gmail.com.example.com"],
    ["not an email", "not an email"],
  ])("counts %s as %s", (email, mailbox) => {
    expect(mailboxOf(email)).toBe(mailbox);
  });

  it("takes time in proportion to the length", () => {
    const start = performance.now();
    mailboxOf("+".repeat(1_000_000));
    mailboxOf(`${"+.".repeat(500_000)}@gmail.com`);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
