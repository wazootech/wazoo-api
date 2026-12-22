import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";
import { createTestD1 } from "./helpers/d1-test-adapter";

const { sendCode, redeem } = vi.hoisted(() => ({
  sendCode: vi.fn((_: { email: string }) => Promise.resolve({})),
  redeem: vi.fn(() => Promise.resolve({})),
}));
vi.mock("@workos-inc/node", () => ({
  WorkOS: class {
    userManagement = {
      createMagicAuth: sendCode,
      authenticateWithMagicAuth: redeem,
    };
  },
}));

const EMAIL = "someone@example.com";
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

describe("email sign-up is open and limited per email", () => {
  let dir: string;
  let dbPath: string;
  let env: Bindings;
  let nextIp = 0;

  /** Posts from a fresh IP each time, so only the email limit can apply. */
  async function post(path: string, body: Record<string, unknown>) {
    const res = await app.request(
      path,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": `198.51.100.${nextIp++}`,
        },
        body: JSON.stringify(body),
      },
      env,
      ctx,
    );
    const json = (await res.json()) as {
      ok?: boolean;
      token?: string;
      error?: { code: string };
    };
    return { status: res.status, body: json };
  }
  const login = (email: string) => post("/v1/auth/login", { email });
  const verify = (email: string, ageConfirmed?: boolean) =>
    post("/v1/auth/verify", {
      email,
      code: "000000",
      ageConfirmed,
      country: "US",
    });

  function rows(sql: string) {
    const client = new DatabaseSync(dbPath);
    const found = client.prepare(sql).all();
    client.close();
    return found;
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-email-signup-"));
    dbPath = join(dir, "test.db");
    const client = new DatabaseSync(dbPath);
    client.exec(readFileSync(join(process.cwd(), "schema.sql"), "utf8"));
    client.close();
    env = {
      DB: createTestD1(dbPath),
      WORLDS_API_URL: "http://localhost:9999",
      WORLDS_API_ADMIN_KEY: "test",
      WAZOO_ENV: "test",
      WORKOS_API_KEY: "fake-workos-key",
      WORKOS_CLIENT_ID: "fake-client",
    };
  });

  beforeEach(() => {
    const client = new DatabaseSync(dbPath);
    client.exec("DELETE FROM rate_limit_entries; DELETE FROM users;");
    client.close();
    nextIp = 0;
    sendCode.mockClear();
    redeem.mockReset();
    redeem.mockResolvedValue({});
  });

  afterAll(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    } catch {
      // Best-effort temp cleanup.
    }
  });

  it("sends a code to any email and opens an account for it", async () => {
    expect((await login(EMAIL)).body).toEqual({ ok: true });
    expect(sendCode).toHaveBeenCalledWith({ email: EMAIL });
    const res = await verify(EMAIL, true);
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^wzp_/);
  });

  it("answers the same, without waiting, whether or not WorkOS sends", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const send of [
      () => new Promise<object>(() => {}),
      () => Promise.reject(new Error("no such user")),
    ]) {
      sendCode.mockImplementationOnce(send);
      expect(await login(EMAIL)).toEqual({ status: 200, body: { ok: true } });
    }
    quiet.mockRestore();
  });

  it.each([undefined, false])(
    "creates no account when ageConfirmed is %s",
    async (ageConfirmed) => {
      const res = await verify(EMAIL, ageConfirmed);
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe("AGE_GATE_REQUIRED");
      expect(rows("SELECT uid FROM users")).toEqual([]);
      expect(rows("SELECT uid FROM platform_api_tokens")).toEqual([]);
    },
  );

  it("records the age confirmation with the account", async () => {
    await verify(EMAIL, true);
    const [user] = rows("SELECT age_confirmed_at FROM users");
    expect(user?.age_confirmed_at).toBeTruthy();
  });

  it("sends one mailbox five codes an hour, from any IP or +tag", async () => {
    for (let i = 0; i < 8; i++) {
      const res = await login(i % 2 ? EMAIL : `Someone+${i}@example.com`);
      expect(res).toEqual({ status: 200, body: { ok: true } });
    }
    expect(sendCode).toHaveBeenCalledTimes(5);
    await login("other@example.com");
    expect(sendCode).toHaveBeenCalledTimes(6);
  });

  it("counts the spellings of one Gmail address as one mailbox", async () => {
    for (const name of ["ada.b", "a.dab", "adab", "ad.ab+x", "a.d.a.b"]) {
      await login(`${name}@gmail.com`);
    }
    await login("adab@googlemail.com");
    expect(sendCode).toHaveBeenCalledTimes(5);
  });

  it("stops guesses against one email after ten an hour", async () => {
    redeem.mockRejectedValue(new Error("invalid code"));
    for (let i = 0; i < 10; i++) {
      expect((await verify(EMAIL)).body.error?.code).toBe("INVALID_CODE");
    }
    redeem.mockResolvedValue({});
    const blocked = await verify(EMAIL, true);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error?.code).toBe("RATE_LIMITED");
    expect(redeem).toHaveBeenCalledTimes(10);
    expect((await verify("other@example.com", true)).status).toBe(201);
  });

  it("stores no email address with the limits", async () => {
    await login(EMAIL);
    await verify(EMAIL, true);
    const keys = rows("SELECT key FROM rate_limit_entries");
    expect(keys).toHaveLength(4);
    expect(JSON.stringify(keys)).not.toContain("someone");
  });
});
