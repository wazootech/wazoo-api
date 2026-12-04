import { DatabaseSync } from "node:sqlite";
import { beforeAll, expect } from "vitest";
import type { TestD1 } from "./d1-test-adapter";
import {
  ADMIN_TOKEN,
  api,
  requestFromCall,
  useWorldsHarness,
} from "./worlds-harness";

export const WORLD_ID = "w_00000000000000000000000017";
export const FOREIGN_WORLD_ID = "w_00000000000000000000000018";

type Counts = {
  requests: number;
  sparqlRuns: number;
  quadsImported: number;
  quadsExported: number;
};
export type Day = Counts & { day: string };

/** worlds-api's usage reply for these days. */
export function usageReply(days: Day[]) {
  const sum = (name: keyof Counts) =>
    days.reduce((total, day) => total + day[name], 0);
  return {
    total: {
      requests: sum("requests"),
      sparqlRuns: sum("sparqlRuns"),
      quadsImported: sum("quadsImported"),
      quadsExported: sum("quadsExported"),
    },
    days,
  };
}

/** Ways in which worlds-api can fail, with text that must not reach the caller. */
export const FAILURES: Array<[string, () => Promise<Response>]> = [
  [
    "a 500",
    async () =>
      Response.json(
        { error: { code: "INTERNAL", message: "upstream-detail" } },
        { status: 500 },
      ),
  ],
  [
    "a 404",
    async () =>
      Response.json(
        { error: { code: "NOT_FOUND", message: "upstream-detail" } },
        { status: 404 },
      ),
  ],
  ["a 503 without a body", async () => new Response(null, { status: 503 })],
  [
    "a 200 that isn't JSON",
    async () =>
      new Response("<p>upstream-detail</p>", {
        headers: { "content-type": "application/json" },
      }),
  ],
  [
    "a 200 with HTML",
    async () =>
      new Response("<p>upstream-detail</p>", {
        headers: { "content-type": "text/html" },
      }),
  ],
  ["an empty 200", async () => new Response("")],
  ["a 204", async () => new Response(null, { status: 204 })],
  ["a 200 without days", async () => Response.json({ total: {} })],
  [
    "a count that isn't a number",
    async () =>
      Response.json({
        ...usageReply([]),
        total: { ...usageReply([]).total, requests: "12" },
      }),
  ],
  [
    "no connection",
    async () => {
      throw new TypeError("upstream-detail http://localhost:9999");
    },
  ],
];

/** The worlds harness with a world of the user and one of somebody else. */
export function useUsageHarness() {
  const harness = useWorldsHarness();

  const run = (sql: string, ...args: string[]) => {
    const client = new DatabaseSync((harness.env.DB as TestD1).path);
    try {
      return client.prepare(sql).all(...args);
    } finally {
      client.close();
    }
  };

  const get = (path: string, token = harness.sessionToken) =>
    api(path, { headers: { authorization: `Bearer ${token}` } }, harness.env);

  beforeAll(async () => {
    const me = await get("/v1/users/me");
    const { user } = (await me.json()) as { user: { uid: string } };
    run("INSERT INTO users (uid, email) VALUES ('other', 'other@example.com')");
    for (const [id, owner] of [
      [WORLD_ID, user.uid],
      [FOREIGN_WORLD_ID, "other"],
    ]) {
      run(
        "INSERT INTO worlds (world_id, user_uid, display_name) VALUES (?, ?, 'W')",
        id,
        owner,
      );
    }
  });

  return {
    get env() {
      return harness.env;
    },
    get,
    run,
    adminToken: ADMIN_TOKEN,
    answer(reply: (request: Request) => Promise<Response>) {
      harness.worldsApiMock.mockImplementation(
        (input: RequestInfo | URL, init?: RequestInit) =>
          reply(requestFromCall(input, init)),
      );
    },
    /** The calls that reached worlds-api, as Request objects. */
    upstream: () =>
      harness.worldsApiMock.mock.calls.map(([input, init]) =>
        requestFromCall(input as RequestInfo, init as RequestInit),
      ),
    async expectUnavailable(res: Response) {
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({
        error: {
          code: "USAGE_UNAVAILABLE",
          message: "Usage can't be read right now. Try again in a minute.",
        },
      });
    },
  };
}
