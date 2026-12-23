import { createHash, randomBytes } from "node:crypto";
import { SCOPES } from "../../src/lib/cloudflare/oauth";

export const CLIENT = { id: "test-client", secret: "test/secret+value" };
export const ALL_SCOPES = Object.values(SCOPES).join(" ");
export const ACCOUNT_A = { id: "a".repeat(32), name: "Account A" };
export const ACCOUNT_B = { id: "b".repeat(32), name: "Account B" };

export type Account = { id: string; name: string };
type Grant = { challenge: string; scopes: string; accounts: Account[] };

export const reply = (body: unknown, status = 200) =>
  Response.json(body, { status });

/** A fake of Cloudflare's sign-in: codes work once, with the right verifier. */
export class FakeSignIn {
  readonly codes = new Map<string, Grant>();
  /** Every token given out, and those that still work. */
  readonly issued: string[] = [];
  readonly live = new Map<string, Grant>();
  /** Leaves `scope` out of the answer, as the standard allows. */
  hideScope = false;
  revokeFailures = 0;
  /** Gives out a token, but its answer never arrives whole. */
  loseAnswer: "cut" | "error" | null = null;

  /** The user approves on Cloudflare's page. Returns what the callback gets. */
  approve(
    page: string,
    { scopes = ALL_SCOPES, accounts = [ACCOUNT_A] as Account[] } = {},
  ) {
    const query = new URL(page).searchParams;
    const code = randomBytes(12).toString("hex");
    this.codes.set(code, {
      challenge: query.get("code_challenge")!,
      scopes,
      accounts,
    });
    return { state: query.get("state")!, code };
  }

  async handle(req: Request, path: string): Promise<Response> {
    const basic = `Basic ${btoa(`${CLIENT.id}:${encodeURIComponent(CLIENT.secret)}`)}`;
    if (req.headers.get("authorization") !== basic) {
      return reply({ error: "invalid_client" }, 401);
    }
    const form = new URLSearchParams(await req.text());
    if (path === "/oauth2/revoke") {
      if (this.revokeFailures > 0) {
        this.revokeFailures--;
        return reply({ error: "server_error" }, 503);
      }
      this.live.delete(form.get("token")!);
      return new Response(null, { status: 200 });
    }
    const grant = this.codes.get(form.get("code") ?? "");
    this.codes.delete(form.get("code") ?? "");
    const challenge = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (grant?.challenge !== challenge) {
      return reply({ error: "invalid_grant" }, 400);
    }
    const token = `cf-token-${randomBytes(12).toString("hex")}`;
    this.issued.push(token);
    this.live.set(token, grant);
    if (this.loseAnswer === "cut")
      return new Response(`{"access_token":"${token}`);
    if (this.loseAnswer === "error") return reply({ error: token }, 502);
    return reply({
      access_token: token,
      token_type: "bearer",
      ...(this.hideScope ? {} : { scope: grant.scopes }),
    });
  }

  /** The grant of a request's token, if it still works. */
  grant(req: Request): Grant | undefined {
    const token = req.headers.get("authorization")?.replace("Bearer ", "");
    return this.live.get(token ?? "");
  }
}
