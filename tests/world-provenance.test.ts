import { describe, expect, it } from "vitest";
import {
  api,
  requestFromCall,
  useWorldsHarness,
} from "./helpers/worlds-harness";

describe("provenance on a new world", () => {
  const h = useWorldsHarness();

  /** Creates a world and returns what worlds-api was asked to create. */
  async function create(settings: object) {
    const headers = {
      authorization: `Bearer ${h.sessionToken}`,
      "content-type": "application/json",
    };
    const body = JSON.stringify({ displayName: "New", ...settings });
    const res = await api(
      "/v1/worlds",
      { method: "POST", headers, body },
      h.env,
    );
    const asked = h.worldsApiMock.mock.calls
      .map(([input, init]) => requestFromCall(input, init))
      .find((req) => req.method === "POST" && req.url.endsWith("/worlds"));
    return { status: res.status, asked: await asked?.json() };
  }

  it.each([
    [{}, {}],
    [{ provenance: false }, { provenance: false }],
    [{ provenance: true }, { provenance: true }],
  ])("with %j asks worlds-api for %j", async (settings, passed) => {
    expect(await create(settings)).toEqual({
      status: 201,
      asked: { displayName: "New", ...passed },
    });
  });

  it("must be a boolean", async () => {
    const refused = await create({ provenance: "no" });
    expect(refused).toEqual({ status: 400, asked: undefined });
  });
});
