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
import { SIGNUP_COUNTRIES } from "../src/lib/signup-countries";
import { createTestD1 } from "./helpers/d1-test-adapter";

vi.mock("@workos-inc/node", () => ({
  WorkOS: class {
    userManagement = {
      authenticateWithMagicAuth: () => Promise.resolve({}),
    };
  },
}));

const ADMIN = "wzp_test-admin-token";
const EMAIL = "new@example.com";
const EXISTING = "existing@example.com";
const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

describe("a new account names an available country", () => {
  let dir: string;
  let dbPath: string;
  let env: Bindings;

  async function call(path: string, body?: object, token = ADMIN) {
    const res = await app.request(
      path,
      {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
      env,
      ctx,
    );
    const json = (await res.json()) as {
      token?: string;
      countries?: string[];
      user?: Record<string, unknown>;
      error?: { code: string };
    };
    return { status: res.status, body: json };
  }

  /** Every route that can create an account. */
  const signUps = {
    workos: (email: string, country?: string) =>
      call("/v1/auth/workos", { email, ageConfirmed: true, country }),
    verify: (email: string, country?: string) =>
      call("/v1/auth/verify", {
        email,
        code: "000000",
        ageConfirmed: true,
        country,
      }),
    admin: (email: string, country?: string) =>
      call(
        `/v1/users/me?email=${email}&ageConfirmed=true${country ? `&country=${country}` : ""}`,
      ),
  };

  function sql(statement: string) {
    const client = new DatabaseSync(dbPath);
    const rows = client.prepare(statement).all();
    client.close();
    return rows.map((row) => ({ ...row }));
  }
  const users = () => sql("SELECT email, country FROM users ORDER BY email");
  const before = [{ email: EXISTING, country: null }];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-country-"));
    dbPath = join(dir, "test.db");
    const client = new DatabaseSync(dbPath);
    // An existing database: the schema without the columns, then the migration.
    client.exec(
      readFileSync("schema.sql", "utf8").replace(
        /^ {2}country(_given_at)? TEXT,\n/gm,
        "",
      ),
    );
    client.exec(readFileSync("migrations/2026-12-22-user-country.sql", "utf8"));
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

  beforeEach(() => {
    const client = new DatabaseSync(dbPath);
    client.exec("DELETE FROM rate_limit_entries; DELETE FROM users;");
    client.exec(
      `INSERT INTO users (uid, email) VALUES ('existing-uid', '${EXISTING}')`,
    );
    client.close();
  });

  afterAll(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    } catch {
      // Best-effort temp cleanup.
    }
  });

  describe.each(Object.entries(signUps))("through %s", (_name, signUp) => {
    it.each([
      [undefined, "COUNTRY_REQUIRED"],
      ["DE", "COUNTRY_NOT_AVAILABLE"],
      ["re", "COUNTRY_NOT_AVAILABLE"],
      ["CU", "COUNTRY_NOT_AVAILABLE"],
      ["IR", "COUNTRY_NOT_AVAILABLE"],
      ["KP", "COUNTRY_NOT_AVAILABLE"],
      ["SY", "COUNTRY_NOT_AVAILABLE"],
      ["XX", "COUNTRY_NOT_AVAILABLE"],
      ["Canada", "COUNTRY_NOT_AVAILABLE"],
    ])("refuses %s with %s and writes nothing", async (country, code) => {
      const res = await signUp(EMAIL, country);
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe(code);
      expect(users()).toEqual(before);
      expect(sql("SELECT uid FROM platform_api_tokens")).toEqual([]);
    });

    it("stores the country of a new account and when it was given", async () => {
      expect((await signUp(EMAIL, "ca")).status).toBe(201);
      const [user] = sql(
        `SELECT country, country_given_at AS at FROM users WHERE email = '${EMAIL}'`,
      );
      expect(user?.country).toBe("CA");
      expect(Date.parse(String(user?.at))).not.toBeNaN();
    });

    it("audits the new account, and creates none without the audit row", async () => {
      const run = (statement: string) => {
        const client = new DatabaseSync(dbPath);
        client.exec(statement);
        client.close();
      };
      run(
        "DELETE FROM admin_audit_events; DELETE FROM platform_api_tokens; CREATE TRIGGER block_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;",
      );
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await signUp(EMAIL, "US").catch(() => ({ status: 500 }));
        expect(res.status).toBe(500);
        expect(users()).toEqual(before);
        expect(sql("SELECT uid FROM platform_api_tokens")).toEqual([]);
      } finally {
        quiet.mockRestore();
        run("DROP TRIGGER block_audit");
      }

      expect((await signUp(EMAIL, "US")).status).toBe(201);
      await signUp(EMAIL, "US"); // Signing in again creates nothing.
      const [{ uid }] = sql(`SELECT uid FROM users WHERE email = '${EMAIL}'`);
      expect(
        sql(
          "SELECT target_resource_name AS target FROM admin_audit_events WHERE action = 'users.create'",
        ),
      ).toEqual([{ target: `users/${String(uid)}` }]);
      run("DELETE FROM platform_api_tokens");
    });

    it("never asks an existing account", async () => {
      for (const country of [undefined, "DE"]) {
        expect((await signUp(EXISTING, country)).status).toBeLessThan(300);
      }
      expect(users()).toEqual(before);
    });
  });

  it("asks an admin-created account for the age confirmation too", async () => {
    const res = await call(`/v1/users/me?email=${EMAIL}&country=US`);
    expect(res.body.error?.code).toBe("AGE_GATE_REQUIRED");
    expect(users()).toEqual(before);
  });

  it("lists every country but the ones that are left out", async () => {
    const { body } = await call("/v1/auth/countries");
    expect(body.countries).toEqual(SIGNUP_COUNTRIES);
    expect(new Set(SIGNUP_COUNTRIES).size).toBe(249 - 27 - 3 - 7 - 4);
    expect(SIGNUP_COUNTRIES).toEqual(
      expect.arrayContaining(["US", "GB", "CH", "MX", "GL", "PF"]),
    );
    const leftOut = "AT FR GR IS LI NO AX GF GP MQ MF RE YT CU IR KP SY";
    for (const code of leftOut.split(" ")) {
      expect(body.countries).not.toContain(code);
    }
  });
});
