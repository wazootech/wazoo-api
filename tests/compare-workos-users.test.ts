import { execFile } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

const KEY = "sk_test_fake_workos";
const LONG_AGO = "2026-01-01T00:00:00.000Z";
const LATER = "2999-01-01T00:00:00.000Z";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "compare-workos-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));

const user = (id: string, email: string, last_sign_in_at?: string) => ({
  id,
  email,
  created_at: LONG_AGO,
  last_sign_in_at,
});

const exported = (emails: unknown[], success = true) => [
  { success, results: emails.map((email) => ({ email })) },
];

/** Runs the script with a fake WorkOS that serves two users at a time. */
async function compare(accountsJson: unknown, users: unknown[], status = 200) {
  const accounts = join(dir, "accounts.json");
  const output = join(dir, "candidates.json");
  writeFileSync(accounts, JSON.stringify(accountsJson));
  const fake = join(dir, "fake.mjs");
  writeFileSync(
    fake,
    `const users = ${JSON.stringify(users)};
    globalThis.fetch = async (url, { method = "GET", headers }) => {
      if (method !== "GET" || headers.Authorization !== "Bearer ${KEY}")
        throw new Error("unexpected request");
      const start = Number(new URL(url).searchParams.get("after") ?? 0);
      const end = start + 2;
      const after = end < users.length ? String(end) : null;
      return Response.json(
        users.length ? { data: users.slice(start, end), list_metadata: { after } } : {},
        { status: ${status} },
      );
    };`,
  );
  const { PATH = "", SystemRoot = "" } = process.env;
  const args = ["scripts/compare-workos-users.mjs", accounts, output];
  const run = await promisify(execFile)(
    process.execPath,
    ["--import", pathToFileURL(fake).href, ...args],
    { env: { PATH, SystemRoot, WORKOS_API_KEY: KEY } },
  ).then(
    ({ stdout, stderr }) => ({ failed: false, text: stdout + stderr }),
    (error: { stderr: string }) => ({ failed: true, text: error.stderr }),
  );
  return {
    ...run,
    file: existsSync(output) ? readFileSync(output, "utf8") : null,
  };
}

const ada = exported(["ada@example.com"]);
const users = [
  user("user_1", "ada@example.com"),
  user("user_2", "gone@example.com", LONG_AGO),
  user("user_3", "new@example.com", LATER),
  { ...user("user_4", "newer@example.com"), created_at: LATER },
];

it("lists users without an account, and names nobody", async () => {
  const { failed, text, file } = await compare(
    exported([" Ada@Example.com"]),
    users,
  );
  expect(failed).toBe(false);
  expect(JSON.parse(file ?? "")).toEqual([
    { id: "user_2", createdAt: LONG_AGO, lastSignInAt: LONG_AGO },
  ]);
  expect(text).toContain("1 accounts, 4 WorkOS users");
  expect(text).toContain("2 were active since the export");
  expect(text + file).not.toContain("@");
  expect(text).not.toContain("user_");
});

it("warns when most users have no account, and only then", async () => {
  const warning = "most WorkOS users have no account";
  expect((await compare(ada, users)).text).toContain(warning);
  rmSync(join(dir, "candidates.json"));
  expect((await compare(ada, users.slice(0, 2))).text).not.toContain(warning);
});

it("does not replace an earlier list", async () => {
  await compare(ada, users);
  const again = await compare(ada, users);
  expect(again.failed).toBe(true);
  expect(again.text).toContain("EEXIST");
});

it.each<[string, unknown, object[], number, string]>([
  ["an empty export", exported([]), users, 200, "no list of emails"],
  [
    "a failed export",
    exported(["ada@example.com"], false),
    users,
    200,
    "emails",
  ],
  ["another file", {}, users, 200, "TypeError"],
  [
    "an account without an email",
    exported(["ada@example.com", null]),
    users,
    200,
    "no list of emails",
  ],
  ["another environment", exported(["x@a.test"]), users, 200, "environment"],
  ["a failed page", ada, users, 403, "WorkOS answered 403"],
  ["a page without users", ada, [], 200, "unexpected answer"],
])("lists nobody with %s", async (_, accounts, all, status, message) => {
  const { failed, text, file } = await compare(accounts, all, status);
  expect(failed).toBe(true);
  expect(text).toContain(message);
  expect(file).toBeNull();
});
