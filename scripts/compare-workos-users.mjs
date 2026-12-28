#!/usr/bin/env node

/**
 * Lists WorkOS users that have no Wazoo account, for a person to check.
 * Read-only: it sends GET requests to WorkOS and deletes nothing.
 *
 * A listed user is only a candidate. It can be:
 *   - a deleted account from before account deletion covered WorkOS;
 *   - someone who signed in at WorkOS but never finished signing up, or finished
 *     after the export;
 *   - someone with an account, whose email was changed at WorkOS.
 *
 * Before deleting anyone, compare the email that the dashboard shows with a fresh
 * list of our accounts. That does not find someone whose email was changed at
 * WorkOS, so ask everyone with a recent `lastSignInAt` first. When unsure, delete
 * nobody.
 *
 *   1. Export our emails. The file holds personal data: delete it afterwards.
 *      npx wrangler d1 execute wazoo-api --remote --json \
 *        --command "SELECT email FROM users" > accounts.json
 *   2. node scripts/compare-workos-users.mjs accounts.json candidates.json
 *
 * It prints counts only. The new file `candidates.json` holds WorkOS IDs and
 * dates, without emails. Look each ID up in the WorkOS dashboard.
 *
 * Env:
 *   WORKOS_API_KEY   the key of wazoo-api
 *
 * Someone who was active at WorkOS after the export is not listed, because they
 * can have signed up since. The time of the export is the file's modification
 * time, so don't edit or copy the file.
 */

import { readFile, stat, writeFile } from "node:fs/promises";
import { required } from "./lib/env.mjs";

const [accountsFile, candidatesFile] = process.argv.slice(2);
if (!accountsFile || !candidatesFile) {
  console.error(
    "Usage: compare-workos-users.mjs <accounts.json> <output.json>",
  );
  process.exit(1);
}

const normalize = (email) => email.trim().toLowerCase();

/** Reads what `wrangler d1 execute --json` printed. */
async function readAccounts() {
  const [result] = JSON.parse(await readFile(accountsFile, "utf8"));
  const emails =
    result?.success === true && result.results?.map((r) => r.email);
  if (!emails?.length || emails.some((email) => typeof email !== "string"))
    throw new Error("The accounts file has no list of emails");
  return new Set(emails.map(normalize));
}

/** Lists every user of the environment that the key belongs to. */
async function listWorkosUsers(key) {
  const users = [];
  let after;
  do {
    const query = new URLSearchParams({
      limit: "100",
      ...(after && { after }),
    });
    const res = await fetch(
      `https://api.workos.com/user_management/users?${query}`,
      {
        headers: { Authorization: `Bearer ${key}` },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (res.status !== 200) throw new Error(`WorkOS answered ${res.status}`);
    const page = await res.json();
    if (!Array.isArray(page.data) || !page.list_metadata)
      throw new Error("WorkOS gave an unexpected answer");
    users.push(...page.data);
    after = page.list_metadata.after;
  } while (after);
  return users;
}

const key = required("WORKOS_API_KEY");
const accounts = await readAccounts();
const exportedAt = (await stat(accountsFile)).mtimeMs;
const users = await listWorkosUsers(key);

const without = users.filter((user) => !accounts.has(normalize(user.email)));
const matched = users.length - without.length;
console.log(`${accounts.size} accounts, ${users.length} WorkOS users`);
console.log(`${matched} WorkOS users have an account`);
if (matched === 0)
  throw new Error(
    "No WorkOS user has an account. The key is probably for another environment.",
  );

if (without.length > matched)
  console.warn(
    "Warning: most WorkOS users have no account. Check that the export is the whole production database.",
  );

const candidates = without
  .filter(
    (user) =>
      !(Date.parse(user.last_sign_in_at ?? user.created_at) >= exportedAt),
  )
  .map((user) => ({
    id: user.id,
    createdAt: user.created_at,
    lastSignInAt: user.last_sign_in_at ?? null,
  }));
console.log(
  `${without.length - candidates.length} were active since the export`,
);

// "wx" refuses to replace a file.
await writeFile(candidatesFile, `${JSON.stringify(candidates, null, 2)}\n`, {
  flag: "wx",
  mode: 0o600,
});
console.log(`${candidates.length} candidates to check`);
