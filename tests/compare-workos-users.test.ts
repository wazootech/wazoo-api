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

/** Runs the script with a fake WorkOS that serves two users at a time. */
async function compare(emails: unknown[], users: object[], status = 200) {
  const accounts = join(dir, "accounts.json");
  const output = join(dir, "candidates.json");
  writeFileSync(
    accounts,
    JSON.stringify([
      { success: true, results: emails.map((email) => ({ email })) },
    ]),
  );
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
        { data: users.slice(start, end), list_metadata: { after } },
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
    ({ stdout }) => ({ failed: false, text: stdout }),
    (error: { stderr: string }) => ({ failed: true, text: error.stderr }),
  );
  return {
    ...run,
    file: existsSync(output) ? readFileSync(output, "utf8") : null,
  };
}

const users = [
  user("user_1", "ada@example.com"),
  user("user_2", "gone@example.com", LONG_AGO),
  user("user_3", "new@example.com", LATER),
];

it("lists users without an account, and names nobody", async () => {
  const { failed, text, file } = await compare([" Ada@Example.com"], users);
  expect(failed).toBe(false);
  expect(JSON.parse(file ?? "")).toEqual([
    { id: "user_2", createdAt: LONG_AGO, lastSignInAt: LONG_AGO },
  ]);
  expect(text).toContain("1 accounts, 3 WorkOS users");
  expect(text).toContain("1 were active since the export");
  expect(text + file).not.toContain("@");
  expect(text).not.toContain("user_");
});

it("does not replace an earlier list", async () => {
  await compare(["ada@example.com"], users);
  const again = await compare(["ada@example.com"], users);
  expect(again.failed).toBe(true);
  expect(again.text).toContain("EEXIST");
});

it.each<[string, unknown[], object[], number, string]>([
  ["no accounts", [], users, 200, "has no list of emails"],
  ["an account without an email", [null], users, 200, "no list of emails"],
  ["another environment", ["x@example.com"], users, 200, "another environment"],
  ["a failed page", ["ada@example.com"], users, 403, "WorkOS answered 403"],
])("lists nobody with %s", async (_, emails, all, status, message) => {
  const { failed, text, file } = await compare(emails, all, status);
  expect(failed).toBe(true);
  expect(text).toContain(message);
  expect(file).toBeNull();
});
