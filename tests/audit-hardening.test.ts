import { expect, it } from "vitest";
import { sha256Hex } from "../src/lib/crypto";
import { ADMIN_TOKEN, api, useWorldsHarness } from "./helpers/worlds-harness";

const h = useWorldsHarness();
const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

it("rejects a different admin credential regardless of its length", async () => {
  for (const token of [ADMIN_TOKEN + "x", ADMIN_TOKEN.slice(0, -1) + "x"]) {
    expect(
      (await api("/v1/auth/api-tokens", { headers: headers(token) }, h.env))
        .status,
    ).toBe(401);
  }
});

it("requires an admin for unowned token lists and audits admin deletion", async () => {
  const token = "wzp_unowned_test";
  await h.env.DB.prepare(
    "INSERT INTO platform_api_tokens(uid,name,token_hash,scope) VALUES ('test','unowned',?,'users.read')",
  )
    .bind(await sha256Hex(token))
    .run();
  const list = "/v1/auth/api-tokens";
  expect((await api(list, { headers: headers(token) }, h.env)).status).toBe(
    403,
  );
  expect(
    (await api(list, { headers: headers(ADMIN_TOKEN) }, h.env)).status,
  ).toBe(200);
  expect(
    (
      await api(
        list + "/unowned",
        { method: "DELETE", headers: headers(ADMIN_TOKEN) },
        h.env,
      )
    ).status,
  ).toBe(200);
  expect(
    await h.env.DB.prepare(
      "SELECT actor_token_uid FROM admin_audit_events WHERE action='tokens.deleteByName' AND target_resource_name='platformTokens/unowned'",
    ).first(),
  ).toEqual({ actor_token_uid: "env_admin" });
});

it("records each session mint and only audits user creation once", async () => {
  const path =
    "/v1/users/me?email=another@example.com&ageConfirmed=true&country=US";
  for (const status of [201, 200])
    expect(
      (await api(path, { headers: headers(ADMIN_TOKEN) }, h.env)).status,
    ).toBe(status);
  // The harness signed in one new person, and this test created another.
  for (const [action, n] of [
    ["auth.workosSession", 1],
    ["users.create", 2],
  ]) {
    expect(
      await h.env.DB.prepare(
        "SELECT COUNT(*) AS n FROM admin_audit_events WHERE action=? AND actor_token_uid='env_admin'",
      )
        .bind(action)
        .first(),
    ).toEqual({ n });
  }
});

it("rolls back admin writes when audit inserts fail", async () => {
  const db = h.env.DB;
  const user = await db
    .prepare("SELECT uid FROM users WHERE plan='free' LIMIT 1")
    .first<{ uid: string }>();
  await db.exec(
    "CREATE TRIGGER block_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;",
  );
  try {
    const res = await api(
      "/v1/admin/users/" + user!.uid + "/plan",
      {
        method: "PUT",
        headers: headers(ADMIN_TOKEN),
        body: JSON.stringify({ plan: "pro" }),
      },
      h.env,
    );
    expect(res.status).toBe(500);
    expect(
      await db
        .prepare("SELECT plan FROM users WHERE uid=?")
        .bind(user!.uid)
        .first(),
    ).toEqual({ plan: "free" });
    expect(h.worldsApiMock).not.toHaveBeenCalled();
    expect(
      (
        await api(
          "/v1/users/me?email=blocked@example.com&ageConfirmed=true&country=US",
          { headers: headers(ADMIN_TOKEN) },
          h.env,
        )
      ).status,
    ).toBe(500);
    expect(
      await db
        .prepare("SELECT uid FROM users WHERE email='blocked@example.com'")
        .first(),
    ).toBeNull();
  } finally {
    await db.exec("DROP TRIGGER block_audit");
  }
});

it("keeps credential metadata out of users.read", async () => {
  const token = "wzp_test_read_only";
  await h.env.DB.prepare(
    "INSERT INTO platform_api_tokens(uid,user_uid,name,token_hash,scope) SELECT 'readonly',uid,'readonly',?,'users.read' FROM users LIMIT 1",
  )
    .bind(await sha256Hex(token))
    .run();
  for (const suffix of ["", "/openai"]) {
    const res = await api(
      "/v1/users/me/embedding-providers" + suffix,
      { headers: headers(token) },
      h.env,
    );
    expect(res.status).toBe(403);
  }
  expect(h.worldsApiMock).not.toHaveBeenCalled();
});

it.each(["login", "verify"])(
  "ignores forwarded addresses for %s throttling",
  async (route) => {
    for (const ip of ["192.0.2.1", "192.0.2.2"]) {
      await api(
        "/v1/auth/" + route,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": ip,
          },
          body: JSON.stringify({ email: "test@example.com", code: "123456" }),
        },
        h.env,
      );
    }
    expect(
      await h.env.DB.prepare("SELECT count FROM rate_limit_entries WHERE key=?")
        .bind(route + ":ip:unknown")
        .first(),
    ).toEqual({ count: 2 });
  },
);
