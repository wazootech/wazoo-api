import { afterEach, beforeEach, expect, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../../src/index";
import type { Bindings } from "../../src/env";
import type { CloudflareConnection } from "../../src/routes/cloudflare/schemas";
import { CLIENT, FakeSignIn } from "./cloudflare-fake";
import { createTestD1, type TestD1 } from "./d1-test-adapter";

const ADMIN_TOKEN = "wzp_test-admin-token";
export const CLOUDFLARE = "/v1/users/me/cloudflare";
export const WORLDS = "http://localhost:9999";

export type Session = { token: string; uid: string };
/** Any answer; a test reads only the fields that its request returns. */
export type Answer = {
  status: number;
  body: {
    error: { code: string; message: string; accessNotice?: string };
    connection: CloudflareConnection;
    cloudflareConnection: CloudflareConnection | null;
    confirmationToken: string;
    url: string;
    token: string;
    user: { uid: string };
  };
};

/** A fresh database, user session and fake Cloudflare for every test. */
export function useCloudflareHarness(
  other: (req: Request, url: URL) => Promise<Response> | Response,
) {
  const h = {
    env: {} as Bindings & { DB: TestD1 },
    signIn: new FakeSignIn(),
    user: {} as Session,
    /** What the Worker was asked to finish after the answer. */
    waiting: [] as Promise<unknown>[],
    logged: [] as string[],

    async call(
      method: string,
      path: string,
      body?: unknown,
      token: string = h.user.token,
    ): Promise<Answer> {
      const res = await app.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        h.env,
        {
          waitUntil: (promise: Promise<unknown>) => h.waiting.push(promise),
          passThroughOnException: () => {},
        } as unknown as ExecutionContext,
      );
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },

    async session(email: string): Promise<Session> {
      const minted = await h.call(
        "POST",
        "/v1/auth/workos",
        { email, displayName: "T", ageConfirmed: true, country: "US" },
        ADMIN_TOKEN,
      );
      expect(minted.status).toBe(201);
      const { token } = minted.body;
      const me = await h.call("GET", "/v1/users/me", undefined, token);
      return { token, uid: me.body.user.uid };
    },

    /** Starts a sign-in and returns Cloudflare's page. */
    async start(
      body: object = {},
      token: string = h.user.token,
    ): Promise<string> {
      const res = await h.call("POST", `${CLOUDFLARE}/sign-in`, body, token);
      expect(res).toMatchObject({ status: 200 });
      return res.body.url;
    },

    rows<T>(sql: string): T[] {
      const client = new DatabaseSync(h.env.DB.path);
      try {
        return client.prepare(sql).all() as T[];
      } finally {
        client.close();
      }
    },

    run(sql: string): void {
      const client = new DatabaseSync(h.env.DB.path);
      client.exec(sql);
      client.close();
    },

    /** Everything we stored and logged, as text. */
    traces(): string {
      const tables = h.rows<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      );
      const stored = tables.map(({ name }) => h.rows(`SELECT * FROM ${name}`));
      return JSON.stringify([stored, h.logged]);
    },
  };

  let dir = "";
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "wazoo-api-cloudflare-"));
    const path = join(dir, "test.db");
    const client = new DatabaseSync(path);
    client.exec(readFileSync(join(process.cwd(), "schema.sql"), "utf8"));
    client.close();
    h.env = {
      DB: createTestD1(path),
      WORLDS_API_URL: WORLDS,
      WORLDS_API_ADMIN_KEY: "test",
      WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN_TOKEN,
      WAZOO_ENV: "test",
      CONSOLE_URL: "https://console.wazoo.dev",
      CLOUDFLARE_CONNECT_ENABLED: "true",
      CLOUDFLARE_OAUTH_CLIENT_ID: CLIENT.id,
      CLOUDFLARE_OAUTH_CLIENT_SECRET: CLIENT.secret,
    };
    h.signIn = new FakeSignIn();
    h.waiting = [];
    h.logged = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => {
        h.logged.push(JSON.stringify(args));
      });
    }
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      return url.hostname === "dash.cloudflare.com"
        ? h.signIn.handle(req, url.pathname)
        : other(req, url);
    });
    h.user = await h.session("owner@example.com");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    h.env.DB.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  return h;
}
