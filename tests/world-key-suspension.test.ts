import { beforeEach, describe, expect, it } from "vitest";
import { runSearchWorlds } from "../src/lib/mcp-worlds";
import {
  api,
  requestFromCall,
  state,
  useWorldsHarness,
} from "./helpers/worlds-harness";

describe("World key suspension", () => {
  const h = useWorldsHarness();
  let worldId: string;
  let namespace: string;

  function request(path: string, method: string, body: unknown) {
    return api(
      path,
      {
        method,
        headers: {
          authorization: `Bearer ${h.sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      h.env,
    );
  }
  function suspend() {
    return request(`/v1/worlds/${worldId}`, "PATCH", {
      updateMask: "state",
      world: { state: "SUSPENDED" },
    });
  }
  function resume() {
    return request(`/v1/worlds/${worldId}`, "PATCH", {
      updateMask: "state",
      world: { state: "ACTIVE" },
    });
  }
  /** confirmed is worlds-api's answer to a suspend or resume that worked. */
  function confirmed() {
    return Response.json({ world: { id: worldId } });
  }
  async function localState() {
    const row = await h.env.DB.prepare(
      "SELECT state FROM worlds WHERE world_id = ?",
    )
      .bind(worldId)
      .first<{ state: string }>();
    return row!.state;
  }
  function mint() {
    return request(`/v1/worlds/${worldId}/auth/tokens`, "POST", {
      name: "Test",
    });
  }
  beforeEach(async () => {
    await h.env.DB.prepare("DELETE FROM worlds").run();
    expect(
      (await request("/v1/worlds", "POST", { displayName: "Suspend me" }))
        .status,
    ).toBe(201);
    worldId = state.lastCreatedWorldId;
    const row = await h.env.DB.prepare(
      "SELECT user_uid FROM worlds WHERE world_id = ?",
    )
      .bind(worldId)
      .first<{ user_uid: string }>();
    namespace = row!.user_uid;
    h.worldsApiMock.mockClear();
  });

  it("awaits revocation of only the owner's World keys, including already revoked keys", async () => {
    const finished: string[] = [];
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      const url = new URL(req.url);
      if (url.pathname.endsWith("/suspend")) return confirmed();
      if (req.method === "GET") {
        expect(url.searchParams.get("namespace")).toBe(namespace);
        return Response.json({
          keys: [
            { namespace, worldId, uid: "first" },
            { namespace, worldId, uid: "second" },
            { namespace, uid: "namespace" },
            { namespace, worldId: null, uid: "namespace-null" },
            { namespace, worldId: "another", uid: "other" },
            { namespace: "foreign", worldId, uid: "foreign" },
          ],
        });
      }
      expect(req.method).toBe("DELETE");
      await new Promise((resolve) => setTimeout(resolve, 10));
      finished.push(url.pathname);
      return new Response(null, {
        status: url.pathname.endsWith("second") ? 404 : 204,
      });
    });
    const result = await suspend();
    expect(result.status).toBe(200);
    expect(finished.sort()).toEqual(["/api-keys/first", "/api-keys/second"]);
    expect((await mint()).status).toBe(409);
    await expect(
      runSearchWorlds(
        { env: h.env, userUid: namespace, waitUntil: () => {} },
        { worldId, query: "test" },
      ),
    ).rejects.toThrow("World not found");
    expect(h.worldsApiMock).toHaveBeenCalledTimes(4);
  });

  it("keeps issuance blocked when inventory fails and permits a retry", async () => {
    h.worldsApiMock
      .mockResolvedValueOnce(confirmed())
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(confirmed())
      .mockResolvedValueOnce(Response.json({ keys: [] }));
    expect((await suspend()).status).toBe(502);
    expect((await mint()).status).toBe(409);
    expect((await suspend()).status).toBe(200);
    expect(h.worldsApiMock).toHaveBeenCalledTimes(4);
  });

  it("rejects incomplete inventory before revoking any keys", async () => {
    h.worldsApiMock.mockResolvedValueOnce(confirmed()).mockResolvedValueOnce(
      Response.json({
        keys: [
          { namespace, worldId, uid: "valid" },
          { namespace, worldId },
        ],
      }),
    );
    expect((await suspend()).status).toBe(502);
    expect(h.worldsApiMock).toHaveBeenCalledTimes(2);
  });

  it("finishes other revocations after a failure and retries remaining keys", async () => {
    const key = { namespace, worldId, uid: "retry" };
    h.worldsApiMock
      .mockResolvedValueOnce(confirmed())
      .mockResolvedValueOnce(
        Response.json({ keys: [key, { ...key, uid: "ok" }] }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(confirmed())
      .mockResolvedValueOnce(Response.json({ keys: [key] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await suspend()).status).toBe(502);
    expect(h.worldsApiMock).toHaveBeenCalledTimes(4);
    expect((await suspend()).status).toBe(200);
    expect(h.worldsApiMock).toHaveBeenCalledTimes(7);
  });

  it("revokes an in-flight grant that missed the suspension inventory", async () => {
    const deleted: string[] = [];
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      if (req.url.endsWith("/suspend")) return confirmed();
      if (req.method === "POST") {
        expect((await suspend()).status).toBe(200);
        return Response.json(
          { uid: "late", token: "never-returned" },
          { status: 201 },
        );
      }
      if (req.method === "GET") return Response.json({ keys: [] });
      deleted.push(new URL(req.url).pathname);
      return new Response(null, { status: 204 });
    });
    const result = await mint();
    expect(result.status).toBe(409);
    expect(await result.text()).not.toContain("never-returned");
    expect(deleted).toEqual(["/api-keys/late"]);
  });

  it("suspends and resumes the world in worlds-api", async () => {
    const calls: string[] = [];
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      calls.push(`${req.method} ${new URL(req.url).pathname}`);
      return req.method === "GET" ? Response.json({ keys: [] }) : confirmed();
    });
    expect((await suspend()).status).toBe(200);
    expect(await localState()).toBe("suspended");
    expect((await resume()).status).toBe(200);
    expect(await localState()).toBe("active");
    expect(calls).toEqual([
      `POST /worlds/${worldId}/suspend`,
      "GET /api-keys",
      `POST /worlds/${worldId}/resume`,
    ]);
  });

  it("changes nothing when worlds-api does not confirm", async () => {
    h.worldsApiMock.mockImplementation(
      async () => new Response(null, { status: 503 }),
    );
    expect((await suspend()).status).toBe(502);
    expect(await localState()).toBe("active");
    expect(h.worldsApiMock).toHaveBeenCalledTimes(1);

    await h.env.DB.prepare(
      "UPDATE worlds SET state = 'suspended' WHERE world_id = ?",
    )
      .bind(worldId)
      .run();
    expect((await resume()).status).toBe(502);
    expect(await localState()).toBe("suspended");
  });

  it("does not revoke when state is outside the update mask", async () => {
    const result = await request(`/v1/worlds/${worldId}`, "PATCH", {
      updateMask: "region",
      world: { region: "auto", state: "SUSPENDED" },
    });
    expect(result.status).toBe(200);
    expect(h.worldsApiMock).not.toHaveBeenCalled();
  });
});
