import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TestD1 } from "./helpers/d1-test-adapter";
import {
  ADMIN_TOKEN,
  api,
  requestFromCall,
  TEST_EMAIL,
  useWorldsHarness,
} from "./helpers/worlds-harness";

describe("how much a new account can store (wazoo-api#248)", () => {
  const h = useWorldsHarness();
  let calls: { method: string; url: string; body: string }[];

  /** Records the calls to worlds-api; `reply` answers the ones about the limit. */
  function watch(reply?: () => Response) {
    const fallback = h.worldsApiMock.getMockImplementation() as typeof fetch;
    h.worldsApiMock.mockImplementation(async (input, init) => {
      const req = requestFromCall(input, init);
      const body = await req.clone().text();
      calls.push({ method: req.method, url: req.url, body });
      if (req.url.endsWith("/storage-limit")) {
        expect(req.headers.get("authorization")).toBe(
          `Bearer ${h.env.WORLDS_API_ADMIN_KEY}`,
        );
      }
      if (reply && req.url.endsWith("/storage-limit")) return reply();
      return fallback(req);
    });
  }
  async function create(token = h.sessionToken) {
    const res = await api(
      "/v1/worlds",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ displayName: "New", ownerEmail: TEST_EMAIL }),
      },
      h.env,
    );
    return res.status;
  }
  const about = (path: string) =>
    calls.filter((call) => call.url.endsWith(path)).map((call) => call.method);
  const created = () => about("/worlds").length;

  beforeEach(() => {
    const db = new DatabaseSync((h.env.DB as TestD1).path);
    db.exec("DELETE FROM worlds");
    db.close();
    calls = [];
    h.env.WORLD_LIMIT_SINCE = "2000-01-01T00:00:00Z";
  });

  it("sets the limit before it creates the world", async () => {
    watch();
    expect(await create()).toBe(201);
    expect(about("/storage-limit")).toEqual(["PUT"]);
    const put = calls.findIndex((call) => call.url.endsWith("/storage-limit"));
    // Only worlds-api can tell a limit that was cleared from one never set.
    expect(JSON.parse(calls[put]?.body ?? "")).toEqual({
      totalBytes: 75_000_000,
      keepTotal: true,
    });
    expect(put).toBeLessThan(
      calls.findIndex((call) => call.url.endsWith("/worlds")),
    );
  });

  it.each([90_000_000, null])(
    "accepts a chosen limit of %s",
    async (chosen) => {
      watch(() => Response.json({ totalBytes: chosen }));
      expect(await create()).toBe(201);
      expect(about("/storage-limit")).toEqual(["PUT"]);
    },
  );

  it.each([
    ["refuses", () => Response.json({ error: {} }, { status: 500 })],
    ["does not know the limit yet", () => Response.json({ worldBytes: null })],
    [
      "is offline",
      () => {
        throw new Error("offline");
      },
    ],
  ])("creates no world when worlds-api %s", async (_case, reply) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    watch(reply);
    expect(await create()).toBe(502);
    expect(created()).toBe(0);
    logged.mockRestore();
  });

  it("leaves earlier accounts and admin tokens as they are", async () => {
    watch();
    expect(await create(ADMIN_TOKEN)).toBe(201);
    h.env.WORLD_LIMIT_SINCE = "2100-01-01T00:00:00Z";
    expect(await create()).toBe(201);
    expect(created()).toBe(2);
    expect(about("/storage-limit")).toEqual([]);
  });
});
