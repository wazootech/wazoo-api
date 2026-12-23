import { describe, expect, it } from "vitest";
import { ADMIN_TOKEN, useCheckoutHarness } from "./helpers/checkout-harness";
import { TOKEN_DEFAULT_SCOPES } from "../src/lib/scopes";
import { sha256Hex } from "../src/lib/crypto";

const PATH = "/v1/users/me/cloudflare";
type Change = [method: string, path: string, body?: object];
const CHANGES: Change[] = [
  ["POST", `${PATH}/sign-in`, {}],
  ["POST", `${PATH}/finish`, { state: "s", code: "c" }],
  ["POST", `${PATH}/recheck`],
  ["POST", `${PATH}/start-empty`, { lostWorlds: 0 }],
  ["DELETE", PATH],
];

describe("who may change a Cloudflare connection", () => {
  const h = useCheckoutHarness();
  const call = (token: string, [method, path, body]: Change) =>
    h.api(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: body && JSON.stringify(body),
    });

  it.each(CHANGES)(
    "%s %s refuses an API token with the default scopes",
    async (...change) => {
      const token = `wzp_api-${change[0]}-${change[1]}`;
      h.run(
        "INSERT INTO platform_api_tokens (uid, user_uid, name, token_hash, scope) VALUES (?, ?, 'console-session-1', ?, ?)",
        token,
        h.userUid,
        await sha256Hex(token),
        TOKEN_DEFAULT_SCOPES,
      );
      const res = await call(token, change);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        error: { code: "CLOUDFLARE_SESSION_REQUIRED" },
      });
    },
  );

  it.each(CHANGES)("%s %s refuses an admin token", async (...change) => {
    expect((await call(ADMIN_TOKEN, change)).status).toBe(401);
  });

  it("lets a console session through", async () => {
    expect((await h.asUser(PATH, "DELETE")).status).toBe(200);
    expect((await h.asUser(PATH, "GET")).status).toBe(503);
  });
});
