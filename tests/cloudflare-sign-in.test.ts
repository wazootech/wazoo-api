import { describe, expect, it } from "vitest";
import { withCloudflareAccess } from "../src/lib/cloudflare/access";
import { chooseAccount } from "../src/lib/cloudflare/accounts";
import { oauthConfig } from "../src/lib/cloudflare/oauth";
import { takeSignIn } from "../src/lib/cloudflare/sign-ins";
import { sha256Hex } from "../src/lib/crypto";
import { ACCOUNT_A, ACCOUNT_B, reply } from "./helpers/cloudflare-fake";
import { CLOUDFLARE, useCloudflareHarness } from "./helpers/cloudflare-harness";

describe("Cloudflare sign-in", () => {
  const h = useCloudflareHarness((req, url) => {
    const grant = h.signIn.grant(req);
    if (!grant) return reply({ success: false, errors: [{ code: 1 }] }, 403);
    expect(url.pathname).toBe("/client/v4/accounts");
    const { accounts } = grant;
    return reply({
      success: true,
      result: accounts,
      result_info: { total_count: accounts.length },
    });
  });

  const caller = async (session = h.user) => {
    const [row] = h.rows<{ uid: string }>(
      `SELECT uid FROM platform_api_tokens WHERE token_hash = '${await sha256Hex(session.token)}'`,
    );
    return { userUid: session.uid, tokenId: row!.uid };
  };
  const config = async () => (await oauthConfig(h.env, h.user.uid))!;
  const report = { mayRemain: false };
  /** What /finish does with the callback, up to choosing the account. */
  const finish = async (
    back: { state: string; code: string },
    earlier: string | null = null,
    session = h.user,
  ) => {
    const signIn = await takeSignIn(h.env, await caller(session), back.state);
    return withCloudflareAccess(
      await config(),
      { code: back.code, codeVerifier: signIn.codeVerifier },
      report,
      ({ api }) => chooseAccount(api, signIn.accountId, earlier),
    );
  };

  it("sends the user to Cloudflare without asking for lasting access", async () => {
    const url = new URL(await h.start());
    const query = Object.fromEntries(url.searchParams);
    expect(url.origin + url.pathname).toBe(
      "https://dash.cloudflare.com/oauth2/auth",
    );
    expect(query).toMatchObject({
      response_type: "code",
      redirect_uri: "https://console.wazoo.dev/cloudflare/callback",
      scope: "d1.write workers-scripts.admin vectorize.write",
      code_challenge_method: "S256",
    });
    expect(query.state!.length).toBeGreaterThanOrEqual(43);
    expect(h.traces()).not.toContain(query.state);
  });

  it("gives the account, then revokes the access and leaves no trace of it", async () => {
    const back = h.signIn.approve(await h.start());
    expect(await finish(back)).toEqual(ACCOUNT_A);
    expect(h.signIn.issued).toHaveLength(1);
    expect(h.signIn.live.size).toBe(0);
    expect(h.traces()).not.toContain(h.signIn.issued[0]);
    expect(h.traces()).not.toContain(back.code);
  });

  it("refuses a forged, reused, replaced, expired or foreign return", async () => {
    const invalid = { code: "CLOUDFLARE_SIGN_IN_INVALID" };
    const first = h.signIn.approve(await h.start());
    await expect(finish({ ...first, state: "forged" })).rejects.toMatchObject(
      invalid,
    );
    const other = await h.session("other@example.com");
    await expect(finish(first, null, other)).rejects.toMatchObject(invalid);
    const again = { token: "", uid: h.user.uid };
    again.token = (await h.session("owner@example.com")).token;
    await expect(finish(first, null, again)).rejects.toMatchObject(invalid);
    // None of those used it up.
    expect(await finish(first)).toEqual(ACCOUNT_A);
    await expect(finish(first)).rejects.toMatchObject(invalid);

    const replaced = h.signIn.approve(await h.start());
    const expired = h.signIn.approve(await h.start());
    await expect(finish(replaced)).rejects.toMatchObject(invalid);
    h.run("UPDATE cloudflare_sign_ins SET expire_time = '2026-01-01'");
    await expect(finish(expired)).rejects.toMatchObject(invalid);
    expect(h.signIn.issued).toHaveLength(1);
  });

  it("refuses a code that belongs to another sign-in", async () => {
    const stolen = h.signIn.approve(await h.start());
    const own = h.signIn.approve(await h.start());
    await expect(
      finish({ state: own.state, code: stolen.code }),
    ).rejects.toMatchObject({ code: "CLOUDFLARE_SIGN_IN_FAILED" });
  });

  it("needs D1 and Workers, and revokes the access without them", async () => {
    for (const scopes of [
      "d1.write",
      "workers-scripts.admin vectorize.write",
      "d1.write workers-scripts.edit",
    ]) {
      const back = h.signIn.approve(await h.start(), { scopes });
      await expect(finish(back)).rejects.toMatchObject({
        code: "CLOUDFLARE_PERMISSION_MISSING",
      });
    }
    expect(h.signIn.issued).toHaveLength(3);
    expect(h.signIn.live.size).toBe(0);
  });

  it("knows whether the search index was allowed", async () => {
    const allowed = async (scopes: string, hideScope = false) => {
      h.signIn.hideScope = hideScope;
      const back = h.signIn.approve(await h.start(), { scopes });
      const { codeVerifier } = await takeSignIn(
        h.env,
        await caller(),
        back.state,
      );
      return withCloudflareAccess(
        await config(),
        { code: back.code, codeVerifier },
        report,
        async ({ mayCreateIndex }) => mayCreateIndex,
      );
    };
    expect(await allowed("d1.write workers-scripts.admin")).toBe(false);
    expect(
      await allowed("vectorize.write d1.write workers-scripts.admin"),
    ).toBe(true);
    expect(await allowed("d1.write", true)).toBe(true);
  });

  it("revokes the access when the work fails, and tries that again", async () => {
    const back = h.signIn.approve(await h.start());
    const { codeVerifier } = await takeSignIn(
      h.env,
      await caller(),
      back.state,
    );
    h.signIn.revokeFailures = 2;
    await expect(
      withCloudflareAccess(
        await config(),
        { code: back.code, codeVerifier },
        report,
        async () => {
          throw new Error("setup failed");
        },
      ),
    ).rejects.toThrow("setup failed");
    expect(h.signIn.live.size).toBe(0);
  });

  it("never guesses between several accounts", async () => {
    const accounts = [ACCOUNT_A, ACCOUNT_B];
    const approve = async (body = {}, granted = accounts) =>
      h.signIn.approve(await h.start(body), { accounts: granted });
    const choice = { code: "CLOUDFLARE_ACCOUNT_CHOICE_NEEDED", accounts };

    await expect(finish(await approve())).rejects.toMatchObject(choice);
    expect(await finish(await approve({ accountId: ACCOUNT_B.id }))).toEqual(
      ACCOUNT_B,
    );
    expect(await finish(await approve(), ACCOUNT_B.id)).toEqual(ACCOUNT_B);
    await expect(
      finish(await approve({ accountId: ACCOUNT_B.id }, [ACCOUNT_A])),
    ).rejects.toMatchObject({ ...choice, accounts: [ACCOUNT_A] });
    await expect(finish(await approve({}, []))).rejects.toMatchObject({
      code: "CLOUDFLARE_NO_ACCOUNT",
    });
    expect(h.signIn.live.size).toBe(0);
  });

  it("says when an access may still be open, without showing it", async () => {
    const open = async () => {
      report.mayRemain = false;
      const back = h.signIn.approve(await h.start());
      await finish(back).catch(() => {});
      return report.mayRemain;
    };
    expect(await open()).toBe(false);
    h.signIn.loseAnswer = "cut";
    expect(await open()).toBe(true);
    h.signIn.loseAnswer = "error";
    expect(await open()).toBe(true);
    h.signIn.loseAnswer = null;
    h.signIn.revokeFailures = 3;
    expect(await open()).toBe(true);
    h.signIn.revokeFailures = 0;
    // A refused code gave no access.
    report.mayRemain = false;
    const { state } = h.signIn.approve(await h.start());
    await expect(finish({ state, code: "unknown" })).rejects.toThrow();
    expect(report.mayRemain).toBe(false);
    expect(h.logged.join()).toContain("may still be open");
    for (const token of h.signIn.issued) {
      expect(h.traces()).not.toContain(token);
    }
  });

  it("is refused until it is turned on and the migration has run", async () => {
    const off = {
      status: 503,
      body: { error: { code: "CLOUDFLARE_NOT_AVAILABLE" } },
    };
    const start = () => h.call("POST", `${CLOUDFLARE}/sign-in`, {});
    h.env.CLOUDFLARE_CONNECT_ENABLED = undefined;
    expect(await start()).toMatchObject(off);
    expect(h.rows("SELECT * FROM cloudflare_sign_ins")).toEqual([]);
    h.env.CLOUDFLARE_CONNECT_ENABLED = "true";
    h.run("DROP TABLE cloudflare_sign_ins");
    expect(await start()).toMatchObject(off);
  });

  it("is off without our client, and limited per user", async () => {
    const start = () => h.call("POST", `${CLOUDFLARE}/sign-in`, {});
    for (let i = 0; i < 20; i++) await h.start();
    expect(await start()).toMatchObject({
      status: 429,
      body: { error: { code: "RESOURCE_EXHAUSTED" } },
    });
    h.env.CLOUDFLARE_OAUTH_CLIENT_SECRET = undefined;
    expect(await start()).toMatchObject({
      status: 503,
      body: { error: { code: "CLOUDFLARE_NOT_AVAILABLE" } },
    });
  });
});
