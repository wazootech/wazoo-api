import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import type { Bindings } from "../src/env";
import { api } from "./helpers/worlds-harness";
import {
  ATTACKER,
  calls,
  removeSeeds,
  seed,
  VICTIM,
  VICTIM_DELETION_TOKEN,
  VICTIM_TOKEN_NAME,
  VICTIM_WORLD,
  VICTIM_WORLD_KEY,
  victimRows,
  worldsApi,
  type Tenant,
} from "./helpers/tenant-harness";

// Sweeps every route the router serves. A caller from another tenant must not
// read or change the victim's data: a route that names a world must refuse it
// (403/404) before reaching worlds-api, and no route may answer with, write, or
// send worlds-api anything of the victim's. The owner must get through, so a
// route that refuses everyone cannot pass. Routes left out are listed below.

/** A route as the app's router registers it, in Hono path syntax. */
interface Operation {
  method: string;
  path: string;
}

/** A caller from another tenant, and the email it names in query and body. */
interface ForeignCaller {
  name: string;
  tenant: Tenant;
  namedEmail: string;
}

/** A non-2xx answer the owner is meant to get, with the reason it is right. */
interface OwnerExpectation {
  status: number;
  why: string;
}

const FOREIGN_CALLERS: ForeignCaller[] = [
  { name: "another user", tenant: ATTACKER, namedEmail: ATTACKER.email },
  {
    name: "another user naming the victim",
    tenant: ATTACKER,
    namedEmail: VICTIM.email,
  },
];

/**
 * Routes left out of the sweep, each with the reason. Every key must name a
 * route the router serves; the first test fails on a stale entry.
 */
const EXCLUDED: Record<string, string> = {
  "ALL /mcp": "MCP tools; tests/mcp-ownership.test.ts covers their scoping",
  "GET /health": "public liveness probe",
  "GET /ready": "public readiness probe, no tenant data",
  "GET /openapi.json": "public API document",
  "POST /v1/stripe/webhook": "Stripe-signed; tests/checkout-webhook.test.ts",
  "GET /v1/auth/countries": "public list of sign-up countries",
  "POST /v1/auth/login": "unauthenticated OTP start, no tenant addressed",
  "POST /v1/auth/verify": "unauthenticated OTP check, no tenant addressed",
  "POST /v1/auth/workos-session": "redirects to POST /v1/auth/workos",
};

/** Admin-only routes: also excluded, and no user token may use them. */
const ADMIN_ONLY: Record<string, string> = {
  "POST /v1/auth/workos": "mints console sessions for the console backend",
  "GET /v1/admin/audit-events": "operator audit log",
  "PUT /v1/admin/users/:userUid/plan": "operator plan override",
  "POST /v1/worlds/:worldId/usage": "the data plane records metered usage",
};

/** Owner answers that are refusals by design, not of the caller. */
const OWNER_EXPECTED: Record<string, OwnerExpectation> = {
  "POST /v1/worlds/:worldId/billing/openPortal": {
    status: 400,
    why: "beta-free worlds have no portal; checked after ownership",
  },
  "POST /v1/users/me/billing/checkout": {
    status: 503,
    why: "Stripe is not configured in tests",
  },
  "POST /v1/users/me/billing/portal": {
    status: 503,
    why: "Stripe is not configured in tests",
  },
};

const CLOUDFLARE = "/v1/users/me/cloudflare";
for (const route of [
  `GET ${CLOUDFLARE}`,
  `POST ${CLOUDFLARE}/sign-in`,
  `POST ${CLOUDFLARE}/finish`,
]) {
  OWNER_EXPECTED[route] = {
    status: 503,
    why: "the Cloudflare sign-in is not configured in tests",
  };
}

OWNER_EXPECTED[`POST ${CLOUDFLARE}/start-empty`] = {
  status: 409,
  why: "the owner has no lost database",
};

OWNER_EXPECTED[`POST ${CLOUDFLARE}/recheck`] = {
  status: 409,
  why: "the owner has no connection",
};

/** A body each route's schema accepts; $EMAIL is the email the caller names. */
const BODIES: Record<string, unknown> = {
  "POST /v1/worlds": { displayName: "Probe" },
  "PATCH /v1/worlds/:worldId": {
    updateMask: "displayName",
    world: { displayName: "renamed" },
  },
  "POST /v1/worlds/:worldId/auth/tokens": { name: "probe" },
  "POST /v1/auth/api-tokens": { name: "probe", email: "$EMAIL" },
  "POST /v1/auth/api-tokens/:tokenName": { email: "$EMAIL" },
  "PUT /v1/users/me/embedding-providers/:provider": {
    apiKey: "probe".repeat(4),
  },
  [`POST ${CLOUDFLARE}/sign-in`]: {},
  [`POST ${CLOUDFLARE}/finish`]: { state: "s", code: "c" },
  [`POST ${CLOUDFLARE}/start-empty`]: { lostWorlds: 0 },
  "DELETE /v1/users/me": { confirmationToken: VICTIM_DELETION_TOKEN },
  "POST /v1/worlds/:worldId/usage": { metric: "rows", quantity: 1 },
  "PUT /v1/admin/users/:userUid/plan": { plan: "pro" },
};

/** SQL that puts the victim's data in the state the owner's call needs. */
const SETUP: Record<string, string> = {
  "POST /v1/worlds/:worldId/undelete":
    "UPDATE worlds SET state = 'deleted', expire_time = '2999-01-01T00:00:00Z'",
};

const PARAMS: Record<string, string> = {
  ":worldId": VICTIM_WORLD,
  ":tokenUid": VICTIM_WORLD_KEY,
  ":tokenName": VICTIM_TOKEN_NAME,
  ":provider": "openai",
  ":userUid": VICTIM.uid,
};

const key = (op: Operation): string => `${op.method} ${op.path}`;

/** Every route the router serves, middleware aside, read from the router. */
function routerOperations(): Operation[] {
  const seen = new Map<string, Operation>();
  for (const { method, path } of app.routes) {
    if (path.endsWith("*")) continue;
    seen.set(`${method} ${path}`, { method, path });
  }
  return [...seen.values()];
}

const operations = routerOperations();
const swept = operations.filter(
  (op) => !(key(op) in EXCLUDED) && !(key(op) in ADMIN_ONLY),
);
/** A route that names a tenant's resource in its path, not just the caller. */
const addressesResource = (op: Operation): boolean =>
  op.path.includes(":worldId");

let env: Bindings;

async function call(op: Operation, tenant: Tenant, email: string) {
  let path = op.path;
  for (const [param, value] of Object.entries(PARAMS)) {
    path = path.replace(param, value);
  }
  const body = BODIES[key(op)];
  const query = `?email=${encodeURIComponent(email)}`;
  return api(
    `${path}${query}`,
    {
      method: op.method,
      headers: {
        authorization: `Bearer ${tenant.token}`,
        "content-type": "application/json",
      },
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body).replaceAll("$EMAIL", email) }),
    },
    env,
  );
}

const mentionsVictim = (text: string): boolean =>
  [VICTIM.uid, VICTIM.email, VICTIM_WORLD].some((id) => text.includes(id));

/** What a foreign caller's request did that it must not have. */
async function foreignViolations(
  op: Operation,
  caller: ForeignCaller,
): Promise<string[]> {
  const before = victimRows();
  calls.length = 0;
  const res = await call(op, caller.tenant, caller.namedEmail);
  const text = await res.text();
  const found: string[] = [];
  if (addressesResource(op)) {
    if (![403, 404].includes(res.status)) found.push(`got ${res.status}`);
    if (calls.length > 0) found.push("reached worlds-api");
  }
  if (calls.some((c) => mentionsVictim(c.url + c.body))) {
    found.push("sent the victim's identity to worlds-api");
  }
  if (mentionsVictim(text)) found.push("answered with the victim's data");
  if (victimRows() !== before) found.push("changed the victim's rows");
  return found.map((what) => `${key(op)}: ${caller.name} ${what}`);
}

beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn(worldsApi));
});

afterAll(() => {
  vi.unstubAllGlobals();
  removeSeeds();
});

describe("tenant route isolation", () => {
  it("names only real routes in its exclusion lists", () => {
    const served = new Set(operations.map(key));
    const named = [
      ...Object.keys(EXCLUDED),
      ...Object.keys(ADMIN_ONLY),
      ...Object.keys(OWNER_EXPECTED),
      ...Object.keys(BODIES),
      ...Object.keys(SETUP),
    ];
    expect(named.filter((name) => !served.has(name))).toEqual([]);
    expect(swept.filter(addressesResource).length).toBeGreaterThanOrEqual(13);
    expect(swept.length).toBeGreaterThanOrEqual(30);
  });

  it("refuses user tokens on admin-only routes", async () => {
    env = await seed();
    const failures: string[] = [];
    for (const op of operations.filter((o) => key(o) in ADMIN_ONLY)) {
      const res = await call(op, VICTIM, VICTIM.email);
      if (res.status !== 403) failures.push(`${key(op)}: got ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  // One test per route, so each gets its own timeout and failure report.
  for (const op of swept) {
    it(`keeps ${key(op)} to the caller's own data`, async () => {
      env = await seed();
      const setup = SETUP[key(op)];
      if (setup) await env.DB.exec(setup);
      const failures: string[] = [];
      for (const caller of FOREIGN_CALLERS) {
        failures.push(...(await foreignViolations(op, caller)));
      }
      const own = await call(op, VICTIM, VICTIM.email);
      const expected = OWNER_EXPECTED[key(op)]?.status;
      const ok = expected ? own.status === expected : own.ok;
      if (!ok) failures.push(`${key(op)}: the owner got ${own.status}`);
      expect(failures).toEqual([]);
    });
  }
});
