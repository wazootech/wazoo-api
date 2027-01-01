export const WORKOS_KEY = "sk_test_fake_workos";

const headers = { "content-type": "application/json" };

/** page is what WorkOS answers when asked for users. */
export const page = (users: unknown[], after: string | null = null) => ({
  object: "list",
  data: users,
  list_metadata: { before: null, after },
});

export const user = (id: string, email: string) => ({
  object: "user",
  id,
  email,
  email_verified: true,
});

/** FakeWorkos holds users in memory, and answers the calls deletion makes. */
export class FakeWorkos {
  users = new Map<string, string>();
  /** Every call, such as "GET a@b.test" or "DELETE user_1". */
  calls: string[] = [];
  /** Answers instead of the fake. Return nothing to let the fake answer. */
  before: (req: Request) => Promise<Response | void> | Response | void =
    () => {};

  /** answer returns nothing when the request is not for WorkOS. */
  async answer(req: Request): Promise<Response | undefined> {
    const url = new URL(req.url);
    if (url.origin !== "https://api.workos.com") return undefined;
    const id = url.pathname.replace("/user_management/users", "").slice(1);
    const email = url.searchParams.get("email");
    this.calls.push(`${req.method} ${id || email}`);
    if (req.headers.get("authorization") !== `Bearer ${WORKOS_KEY}`)
      return new Response("{}", { status: 401, headers });
    const instead = await this.before(req);
    if (instead) return instead;
    if (req.method === "DELETE") {
      const status = this.users.delete(id) ? 200 : 404;
      return new Response(null, { status });
    }
    // Like WorkOS, which lists everyone without a filter.
    const found = [...this.users].filter(([, of]) => !email || of === email);
    return Response.json(page(found.map(([key, of]) => user(key, of))));
  }
}
