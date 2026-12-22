import { expect, it, vi } from "vitest";
import { serve } from "@hono/node-server";
import app from "../src/index";

vi.mock("@hono/node-server", () => ({ serve: vi.fn() }));
vi.mock("../src/index", () => ({ default: { fetch: vi.fn() } }));
vi.mock("fs", () => ({ existsSync: () => false }));

it("takes the Node rate-limit address from the socket", async () => {
  await import("../src/server");
  const handler = vi.mocked(serve).mock.calls[0][0].fetch;
  const req = new Request("http://localhost/v1/auth/login", {
    headers: {
      "cf-connecting-ip": "192.0.2.1",
      "x-forwarded-for": "192.0.2.2",
    },
  });
  await handler(req, {
    incoming: { socket: { remoteAddress: "192.0.2.3" } },
  } as Parameters<typeof handler>[1]);
  expect(app.fetch).toHaveBeenCalled();
  expect(req.headers.get("cf-connecting-ip")).toBe("192.0.2.3");
});
