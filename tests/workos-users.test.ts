import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bindings } from "../src/env";
import { deleteWorkosUser, findWorkosUser } from "../src/lib/workos-users";
import { findSignInRecord } from "../src/routes/users/sign-in-record";
import { FakeWorkos, page, user, WORKOS_KEY } from "./helpers/workos-fake";

const EMAIL = "ada+wazoo@example.com";
const ID = "user_01ADA";
const env = { WORKOS_API_KEY: WORKOS_KEY } as Bindings;
let workos: FakeWorkos;

beforeEach(() => {
  workos = new FakeWorkos();
  workos.users.set(ID, EMAIL).set("user_01BOB", "bob@example.com");
  vi.stubGlobal("fetch", (input: string, init: RequestInit) =>
    workos.answer(new Request(input, init)),
  );
});
afterEach(() => vi.unstubAllGlobals());

const ada = user(ID, EMAIL);
const unclear: [string, () => Response, string][] = [
  [
    "several users",
    () => Response.json(page([ada, user("user_2", EMAIL)])),
    "more than one user",
  ],
  [
    "one user of more",
    () => Response.json(page([ada], ID)),
    "more than one user",
  ],
  [
    "none, but more pages",
    () => Response.json(page([], ID)),
    "more than one user",
  ],
  [
    "another person",
    () => Response.json(page([user("user_01BOB", "bob@example.com")])),
    "a user with another email",
  ],
  [
    "a longer email",
    () => Response.json(page([user(ID, `x${EMAIL}`)])),
    "a user with another email",
  ],
  [
    "a user without an email",
    () => Response.json(page([{ object: "user", id: ID }])),
    "unexpected answer",
  ],
  [
    "an ID with a path in it",
    () => Response.json(page([user("user_1/../user_01BOB", EMAIL)])),
    "unexpected answer",
  ],
  [
    "an ID with something before it",
    () => Response.json(page([user("../user_1", EMAIL)])),
    "unexpected answer",
  ],
  [
    "something that is not a user",
    () => Response.json(page([{ ...ada, object: "directory_user" }])),
    "unexpected answer",
  ],
  [
    "something that is not a list",
    () => Response.json({ ...page([ada]), object: "user" }),
    "unexpected answer",
  ],
  [
    "a list without its pages",
    () => Response.json({ object: "list", data: [] }),
    "unexpected answer",
  ],
  ["nothing it promised", () => Response.json({}), "unexpected answer"],
  ["a web page", () => new Response("<html>"), "no usable answer"],
  ["an error", () => Response.json({}, { status: 500 }), "status 500"],
  [
    "a refusal of the key",
    () => Response.json({}, { status: 403 }),
    "status 403",
  ],
  [
    "not found, for the whole list",
    () => Response.json(page([]), { status: 404 }),
    "status 404",
  ],
  ["another 2xx", () => Response.json(page([]), { status: 202 }), "status 202"],
  [
    "a dropped connection",
    () => {
      throw new TypeError(`failed: ?email=${EMAIL}`);
    },
    "no usable answer",
  ],
];

describe("findWorkosUser", () => {
  it("finds the one user with this email", async () => {
    expect(await findWorkosUser(env, EMAIL)).toEqual({ ok: true, id: ID });
  });

  it("says when there is none", async () => {
    const found = await findWorkosUser(env, "nobody@example.com");
    expect(found).toEqual({ ok: true, id: null });
  });

  it.each(unclear)("refuses %s", async (_, answer, reason) => {
    workos.before = answer;
    expect(await findWorkosUser(env, EMAIL)).toEqual({ ok: false, reason });
  });

  it("does not ask with an empty email, which would list everyone", async () => {
    expect(await findWorkosUser(env, "  ")).toMatchObject({ ok: false });
    expect(workos.calls).toEqual([]);
  });
});

describe("deleteWorkosUser", () => {
  it.each([200, 202, 204, 404])("takes %i as deleted", async (status) => {
    workos.before = () => new Response(null, { status });
    expect(await deleteWorkosUser(env, ID)).toEqual({ ok: true });
  });

  it.each([302, 400, 401, 403, 429, 500])("refuses %i", async (status) => {
    workos.before = () => new Response(null, { status });
    const reason = `status ${status}`;
    expect(await deleteWorkosUser(env, ID)).toEqual({ ok: false, reason });
  });

  it("does not follow a redirect", async () => {
    let redirect: string | undefined;
    workos.before = (req) => void (redirect = req.redirect);
    await deleteWorkosUser(env, ID);
    expect(redirect).toBe("manual");
  });
});

it("asks WorkOS nothing when another request already deleted the account", async () => {
  const first = async () => null;
  const DB = { prepare: () => ({ bind: () => ({ first }) }) };
  const found = await findSignInRecord(
    { env: { ...env, DB } } as never,
    "gone",
  );
  expect(found).toEqual({ id: null });
  expect(workos.calls).toEqual([]);
});
