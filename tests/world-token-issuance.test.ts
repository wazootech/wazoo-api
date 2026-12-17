import { beforeEach, describe, expect, it } from "vitest";
import {
  api,
  requestFromCall,
  state,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const ISSUED = "2026-12-11T12:00:00.000Z";

describe("World token issuance", () => {
  const h = useWorldsHarness();

  beforeEach(async () => {
    // Each case gets a World without exhausting the shared test user's quota.
    await h.env.DB.prepare("DELETE FROM worlds").run();
  });

  async function provisionWorld() {
    const response = await api(
      "/v1/worlds",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ displayName: "Scoped World" }),
      },
      h.env,
    );
    expect(response.status).toBe(201);
    return state.lastCreatedWorldId;
  }

  function createToken(
    worldId: string,
    body: Record<string, unknown>,
    platformToken = h.sessionToken,
  ) {
    return api(
      `/v1/worlds/${worldId}/auth/tokens`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${platformToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      h.env,
    );
  }

  function captureIssuance(expiry: number | "missing" | "invalid" = 0) {
    const grants: Record<string, unknown>[] = [];
    const revoked: string[] = [];
    h.worldsApiMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = requestFromCall(input, init);
        const path = new URL(req.url).pathname;
        if (path === "/api-keys" && req.method === "POST") {
          const grant = (await req.json()) as Record<string, unknown>;
          grants.push(grant);
          const seconds =
            (typeof grant.ttlSeconds === "number" ? grant.ttlSeconds : 0) +
            (typeof expiry === "number" ? expiry : 0);
          const expiresAt =
            expiry === "missing"
              ? undefined
              : new Date(Date.parse(ISSUED) + seconds * 1000).toISOString();
          return Response.json(
            {
              uid: "fixture-key",
              token: "wzw_test-key",
              createTime: expiry === "invalid" ? "invalid" : ISSUED,
              expiresAt,
            },
            { status: 201 },
          );
        }
        if (path.startsWith("/api-keys/") && req.method === "DELETE") {
          revoked.push(path);
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected data-plane request: ${req.method} ${path}`);
      },
    );
    return { grants, revoked };
  }

  it("forwards the read/write default for name-only requests and 30-day lifetime", async () => {
    const worldId = await provisionWorld();
    const { grants } = captureIssuance();
    const response = await createToken(worldId, { name: "Reporting" });
    expect(response.status).toBe(201);
    expect(grants).toEqual([
      {
        namespace: expect.any(String),
        worldId,
        name: "Reporting",
        scopes: ["data:read", "data:write"],
        ttlSeconds: 2_592_000,
      },
    ]);
    expect(await response.json()).toMatchObject({
      token: {
        expiresAt: "2027-01-10T12:00:00.000Z",
        scopes: ["data:read", "data:write"],
      },
    });
  });

  it("forwards an explicit grant and lifetime", async () => {
    const worldId = await provisionWorld();
    const { grants } = captureIssuance();
    const requested = { scopes: ["data:read"], ttlSeconds: 60 };
    const response = await createToken(worldId, requested);
    expect(response.status).toBe(201);
    expect(grants).toEqual([expect.objectContaining(requested)]);
    expect(await response.json()).toMatchObject({
      token: {
        expiresAt: "2026-12-11T12:01:00.000Z",
        scopes: requested.scopes,
      },
    });
  });

  it.each([
    { scopes: [] },
    { scopes: ["embeddings:admin"] },
    { ttlSeconds: 0 },
    { ttlSeconds: 60.5 },
    { ttlSeconds: 2_592_001 },
    { ttlSeconds: "60" },
  ])(
    "rejects an invalid policy request %j before calling Worlds API",
    async (body) => {
      const worldId = await provisionWorld();
      const { grants } = captureIssuance();
      expect((await createToken(worldId, body)).status).toBe(400);
      expect(grants).toEqual([]);
    },
  );

  it("rejects issuance for a suspended World", async () => {
    const worldId = await provisionWorld();
    const { grants } = captureIssuance();
    await h.env.DB.prepare(
      "UPDATE worlds SET state = 'suspended' WHERE world_id = ?",
    )
      .bind(worldId)
      .run();
    expect((await createToken(worldId, {})).status).toBe(409);
    expect(grants).toEqual([]);
  });

  it("requires platform read access to grant a World read scope", async () => {
    const worldId = await provisionWorld();
    const platform = await api(
      "/v1/auth/api-tokens",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          tokenName: "write-only",
          scope: "worlds.write",
        }),
      },
      h.env,
    );
    expect(platform.status).toBe(201);
    const { token } = (await platform.json()) as { token: string };
    const { grants } = captureIssuance();
    expect((await createToken(worldId, {}, token)).status).toBe(403);
    expect(grants).toEqual([]);
  });

  it.each([-1, 1])("accepts %i second of issuer clock skew", async (offset) => {
    const worldId = await provisionWorld();
    const { revoked } = captureIssuance(offset);
    const response = await createToken(worldId, { ttlSeconds: 60 });
    expect(response.status).toBe(201);
    expect(revoked).toEqual([]);
  });

  it.each(["missing", "invalid", -2, 2] as const)(
    "revokes a minted key when expiry cannot be confirmed (%s)",
    async (expiry) => {
      const worldId = await provisionWorld();
      const { revoked } = captureIssuance(expiry);
      const response = await createToken(worldId, { ttlSeconds: 60 });
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("wzw_test-key");
      expect(revoked).toEqual(["/api-keys/fixture-key"]);
    },
  );
});
