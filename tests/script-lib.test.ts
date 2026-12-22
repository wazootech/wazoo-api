import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs ops script without type declarations
import { normalizeBaseUrl, required, target } from "../scripts/lib/env.mjs";
// @ts-expect-error plain .mjs ops script without type declarations
import { createMockFetch, MOCK_ADMIN_TOKEN } from "../scripts/lib/mock.mjs";
// @ts-expect-error plain .mjs ops script without type declarations
import { isWorldId, randomWorldId } from "../scripts/lib/world-id.mjs";

afterEach(() => vi.unstubAllEnvs());

describe("env helpers", () => {
  it("returns a set value and reports a missing one by name only", () => {
    vi.stubEnv("SCRIPT_LIB_TEST", "value");
    expect(required("SCRIPT_LIB_TEST")).toBe("value");
    vi.stubEnv("SCRIPT_LIB_TEST", "");
    const message = "Missing required environment variable: SCRIPT_LIB_TEST";
    expect(() => required("SCRIPT_LIB_TEST")).toThrow(message);
    const onMissing = vi.fn();
    required("SCRIPT_LIB_TEST", onMissing);
    expect(onMissing).toHaveBeenCalledWith(message);
  });

  it.each([
    ["http://localhost:8787", "http://localhost:8787/"],
    ["http://localhost:8787/v1", "http://localhost:8787/"],
    ["http://localhost:8787/v1/", "http://localhost:8787/"],
    ["http://localhost:8787/api/", "http://localhost:8787/api/"],
  ])("normalizes %s", (value, expected) => {
    expect(normalizeBaseUrl(value)).toBe(expected);
  });

  it("allows only the expected HTTPS host", () => {
    expect(target("X", undefined, "api.test")).toBe("https://api.test");
    expect(target("X", "https://api.test/path", "api.test")).toBe(
      "https://api.test",
    );
    for (const url of ["http://api.test", "https://api.test.evil.test"])
      expect(() => target("X", url, "api.test")).toThrow("X must be https://");
  });
});

describe("world IDs", () => {
  it("accepts only canonical IDs", () => {
    expect(isWorldId(randomWorldId())).toBe(true);
    const id = `w_${"0".repeat(26)}`;
    expect(isWorldId(id)).toBe(true);
    for (const bad of [
      undefined,
      id.slice(1),
      `${id}0`,
      id.replace("_0", "_8"),
    ])
      expect(isWorldId(bad)).toBe(false);
  });
});

describe("mock fetch", () => {
  const headers = { authorization: `Bearer ${MOCK_ADMIN_TOKEN}` };

  it("refuses missing and wrong tokens", async () => {
    const fetch = createMockFetch();
    const url = "https://api.test/v1/worlds";
    expect((await fetch(url)).status).toBe(401);
    const wrong = { headers: { authorization: "Bearer real" } };
    expect((await fetch(url, wrong)).status).toBe(401);
    expect((await fetch(url, { headers })).status).toBe(200);
  });

  it("throws on a route it does not know instead of inventing a reply", async () => {
    const fetch = createMockFetch();
    await expect(
      fetch("https://api.test/v1/unknown", { headers }),
    ).rejects.toThrow("Mock has no route for GET /v1/unknown");
  });
});
