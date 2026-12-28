import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/index";
import type { Bindings } from "../src/env";
import { createTestD1, type TestD1 } from "./helpers/d1-test-adapter";
import { FakeWorkos, page, user, WORKOS_KEY } from "./helpers/workos-fake";

const ADMIN_TOKEN = "wzp_test-admin-token";
const EMAIL = "ada+wazoo@example.com";
const ID = "user_01ADA";

type Session = { token: string; uid: string };

let dir: string;
let env: Bindings & { DB: TestD1 };
let database: DatabaseSync;
let workos: FakeWorkos;
let worldsStatus: number;
/** Every step that deletes something, in order. */
let steps: string[];
let logged: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wazoo-api-deletion-workos-"));
  const path = join(dir, "test.db");
  database = new DatabaseSync(path);
  database.exec(readFileSync(join(process.cwd(), "schema.sql"), "utf8"));
  env = {
    DB: createTestD1(path),
    WORLDS_API_URL: "http://localhost:9999",
    WORLDS_API_ADMIN_KEY: "test",
    WAZOO_PLATFORM_ADMIN_TOKEN: ADMIN_TOKEN,
    WAZOO_ENV: "test",
    STRIPE_SECRET_KEY: "sk_test_fake_stripe",
    WORKOS_API_KEY: WORKOS_KEY,
  };
  workos = new FakeWorkos();
  workos.users.set(ID, EMAIL).set("user_01BOB", "bob@example.com");
  worldsStatus = 200;
  steps = [];
  logged = [];
  for (const method of ["log", "warn", "error"] as const)
    vi.spyOn(console, method).mockImplementation((...args) => {
      logged.push(args.map(String).join(" "));
    });
  vi.stubGlobal("fetch", async (input: Request | string, init: RequestInit) => {
    const req = new Request(input, init);
    const answer = await workos.answer(req);
    if (req.method !== "GET") steps.push(new URL(req.url).hostname);
    return (
      answer ?? Response.json({ deletedWorlds: 0 }, { status: worldsStatus })
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  database.close();
  env.DB.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const call = (method: string, path: string, token: string, body?: object) =>
  Promise.resolve(
    app.request(
      path,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
      env,
      { waitUntil: () => {}, passThroughOnException: () => {} } as never,
    ),
  );

/** What the console does when someone comes back from WorkOS. */
async function signIn(email = EMAIL): Promise<Session> {
  const res = await call("POST", "/v1/auth/workos", ADMIN_TOKEN, {
    email,
    displayName: "Ada",
    ageConfirmed: true,
    country: "US",
  });
  expect(res.status).toBe(201);
  const { token } = (await res.json()) as { token: string };
  const me = await call("GET", "/v1/users/me", token);
  return {
    token,
    uid: ((await me.json()) as { user: { uid: string } }).user.uid,
  };
}

/** Both steps of a deletion, as the console does them. */
async function deleteAccount({ token }: Session): Promise<Response> {
  const started = await call("POST", "/v1/users/me/deletion", token);
  expect(started.status).toBe(201);
  const { confirmationToken } = (await started.json()) as {
    confirmationToken: string;
  };
  return call("DELETE", "/v1/users/me", token, { confirmationToken });
}

const account = (uid: string) =>
  database.prepare("SELECT state FROM users WHERE uid = ?").get(uid);

const subscribe = (uid: string) =>
  database
    .prepare("UPDATE users SET stripe_subscription_id = 'sub_1' WHERE uid = ?")
    .run(uid);

/** Checks the refusal, and that neither it nor the logs name the person. */
async function expectRefused(res: Response, reason: string) {
  expect(res.status).toBe(502);
  const text = await res.text();
  expect(JSON.parse(text)).toMatchObject({
    error: { code: "SIGN_IN_DELETE_FAILED" },
  });
  const log = logged.join("\n");
  expect(log).toContain(reason);
  for (const secret of [EMAIL, encodeURIComponent(EMAIL), "user_", WORKOS_KEY])
    expect(text + log).not.toContain(secret);
  return text;
}

describe("deleting an account deletes the WorkOS user", () => {
  it("deletes only that user, after billing and the worlds", async () => {
    const ada = await signIn();
    subscribe(ada.uid);
    expect((await deleteAccount(ada)).status).toBe(204);
    expect(workos.calls).toEqual([`GET ${EMAIL}`, `DELETE ${ID}`]);
    expect([...workos.users.keys()]).toEqual(["user_01BOB"]);
    expect(steps).toEqual(["api.stripe.com", "localhost", "api.workos.com"]);
    expect(logged).toEqual([]);
    expect(account(ada.uid)).toBeUndefined();
  });

  it("compares the email the way WorkOS stores it", async () => {
    const ada = await signIn();
    database
      .prepare("UPDATE users SET email = ? WHERE uid = ?")
      .run(" Ada+Wazoo@Example.com ", ada.uid);
    expect((await deleteAccount(ada)).status).toBe(204);
    expect(workos.users.has(ID)).toBe(false);
  });

  it("finishes when WorkOS has no such user", async () => {
    workos.users.delete(ID);
    const ada = await signIn();
    expect((await deleteAccount(ada)).status).toBe(204);
    expect(workos.calls).toEqual([`GET ${EMAIL}`]);
    expect(logged).toEqual([expect.stringMatching(/^[^@]*no user[^@]*$/)]);
    expect(account(ada.uid)).toBeUndefined();
  });

  it("finishes when the user goes away after the lookup", async () => {
    const ada = await signIn();
    workos.before = (req) => {
      if (req.method === "DELETE") workos.users.delete(ID);
    };
    expect((await deleteAccount(ada)).status).toBe(204);
    expect(account(ada.uid)).toBeUndefined();
  });
});

const unclear: [string, () => Response, string][] = [
  [
    "two users with this email",
    () => Response.json(page([user(ID, EMAIL), user("user_2", EMAIL)])),
    "more than one user",
  ],
  [
    "someone else",
    () => Response.json(page([user("user_01BOB", "bob@example.com")])),
    "a user with another email",
  ],
  ["an error", () => Response.json({}, { status: 500 }), "status 500"],
  [
    "a dropped connection",
    () => {
      throw new TypeError(`failed: ?email=${EMAIL}`);
    },
    "no usable answer",
  ],
];

describe("an unclear lookup deletes nothing", () => {
  it.each(unclear)("WorkOS answers with %s", async (_, answer, reason) => {
    const session = await signIn();
    subscribe(session.uid);
    workos.before = answer;
    const text = await expectRefused(await deleteAccount(session), reason);
    expect(text).toContain("this attempt deleted nothing");
    expect(steps).toEqual([]);
    expect(account(session.uid)).toEqual({ state: "active" });

    workos.before = () => {};
    expect((await deleteAccount(session)).status).toBe(204);
    expect([...workos.users.keys()]).toEqual(["user_01BOB"]);
  });

  it("refuses without a key", async () => {
    const session = await signIn();
    env.WORKOS_API_KEY = undefined;
    await expectRefused(await deleteAccount(session), "not configured");
    expect(workos.calls).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("refuses an account with an empty email, before asking WorkOS", async () => {
    const session = await signIn();
    database.prepare("UPDATE users SET email = ' '").run();
    await expectRefused(await deleteAccount(session), "no email");
    expect(workos.calls).toEqual([]);
  });
});

describe("a deletion that failed partway can be retried", () => {
  it.each([500, 429, 403, 302])("WorkOS answers %i", async (status) => {
    const session = await signIn();
    workos.before = (req) =>
      req.method === "DELETE"
        ? new Response(null, {
            status,
            headers: { location: "https://a.test" },
          })
        : undefined;
    const text = await expectRefused(
      await deleteAccount(session),
      `status ${status}`,
    );
    expect(text).toContain("your account still exists");
    expect(account(session.uid)).toEqual({ state: "deleting" });

    workos.before = () => {};
    expect((await deleteAccount(session)).status).toBe(204);
    expect(account(session.uid)).toBeUndefined();
    expect(workos.users.has(ID)).toBe(false);
  });

  it("the reply to the delete got lost", async () => {
    const session = await signIn();
    workos.before = (req) => {
      if (req.method !== "DELETE") return;
      workos.users.delete(ID);
      throw new TypeError("connection lost");
    };
    await expectRefused(await deleteAccount(session), "no usable answer");
    expect(account(session.uid)).toEqual({ state: "deleting" });
    expect((await deleteAccount(session)).status).toBe(204);
    expect(account(session.uid)).toBeUndefined();
  });

  it("the Worlds API failed, so the WorkOS user stays until the retry", async () => {
    const session = await signIn();
    worldsStatus = 503;
    expect((await deleteAccount(session)).status).toBe(502);
    expect(workos.users.has(ID)).toBe(true);
    worldsStatus = 200;
    expect((await deleteAccount(session)).status).toBe(204);
    expect(workos.users.has(ID)).toBe(false);
  });

  it.each(["GET", "DELETE"])("%s never answers", async (method) => {
    const session = await signIn();
    const limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("time limit")), 50);
      return controller.signal;
    });
    workos.before = (req) =>
      req.method === method
        ? new Promise((_, reject) =>
            req.signal.addEventListener("abort", () =>
              reject(req.signal.reason),
            ),
          )
        : undefined;
    await expectRefused(await deleteAccount(session), "no usable answer");
    expect(new Set(limits)).toEqual(new Set([10_000]));
    expect(account(session.uid)).toBeDefined();
  });
});

describe("signing in again", () => {
  it("lets the person finish when they signed in halfway", async () => {
    const first = await signIn();
    database.exec(
      "CREATE TRIGGER stop BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'stop'); END",
    );
    expect((await deleteAccount(first)).status).toBe(500);
    expect(workos.users.has(ID)).toBe(false);
    database.exec("DROP TRIGGER stop");

    workos.users.set("user_02ADA", EMAIL); // WorkOS makes a new user.
    const again = await signIn();
    expect(again.uid).toBe(first.uid);
    expect((await deleteAccount(again)).status).toBe(204);
    expect([...workos.users.keys()]).toEqual(["user_01BOB"]);
    expect(account(first.uid)).toBeUndefined();
  });

  it("starts an empty account after the deletion", async () => {
    const old = await signIn();
    database
      .prepare(
        "INSERT INTO worlds (world_id, user_uid, display_name, state) VALUES ('w_00000000000000000000000030', ?, 'Old', 'active')",
      )
      .run(old.uid);
    expect((await deleteAccount(old)).status).toBe(204);
    expect((await call("GET", "/v1/users/me", old.token)).status).toBe(401);

    workos.users.set("user_02ADA", EMAIL);
    const fresh = await signIn();
    expect(fresh.uid).not.toBe(old.uid);
    const count = database.prepare("SELECT COUNT(*) AS n FROM worlds").get();
    expect(count).toEqual({ n: 0 });
    expect(account(fresh.uid)).toEqual({ state: "active" });
  });

  it("keeps the WorkOS user of a new account from a slow, second request", async () => {
    const old = await signIn();
    // While this request waits for the Worlds API, another one finishes the
    // deletion, and the person signs up again.
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: Request, init: RequestInit) => {
      if (new Request(input, init).url.startsWith("http://localhost:9999"))
        database.prepare("DELETE FROM users WHERE uid = ?").run(old.uid);
      return plain(input, init);
    });
    expect((await deleteAccount(old)).status).toBe(204);
    expect(workos.calls).toEqual([`GET ${EMAIL}`]);
    expect(workos.users.has(ID)).toBe(true);
  });
});
