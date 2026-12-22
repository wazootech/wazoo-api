import { Resend } from "resend";
import type { Bindings } from "../env";
import { db } from "./db";
import { rateLimit } from "./ratelimit";
import { worldsApiBase } from "./worlds-client";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Shares of the database's limit to warn at, highest first, and how often. */
const LEVELS = [
  { percent: 50, everyMs: DAY_MS },
  { percent: 10, everyMs: 7 * DAY_MS },
];

/** Reads the size of the database that all worlds share, as a share of its limit. */
async function percentUsed(env: Bindings): Promise<number> {
  const res = await fetch(`${worldsApiBase(env)}/admin/database-size`, {
    headers: { authorization: `Bearer ${env.WORLDS_API_ADMIN_KEY}` },
  });
  if (!res.ok) throw new Error(`database size: worlds-api sent ${res.status}`);
  const { bytes, maxBytes } = (await res.json()) as Record<string, number>;
  const percent = (100 * Number(bytes)) / Number(maxBytes);
  if (!Number.isFinite(percent)) throw new Error("database size: no numbers");
  return percent;
}

/** Failed checks in a row before someone is told: one that passes ends the row. */
const FAILURES = 3;
const FAILED = "database-size-check:failed";
/** Longer than the hour between checks, so that each failure finds the last. */
const FAILED_MS = 7 * DAY_MS;

const forget = (env: Bindings, key: string) =>
  db(env)
    .prepare("DELETE FROM rate_limit_entries WHERE key = ?")
    .bind(key)
    .run();

/** Sends an email at most once per `everyMs`, and again when sending it failed. */
async function emailOnce(
  env: Bindings,
  key: string,
  everyMs: number,
  mail: { subject: string; text: string },
): Promise<void> {
  if (await rateLimit(env, key, 1, everyMs)) return;
  try {
    // Resend returns most failures instead of throwing them.
    const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
      from: env.OTP_FROM_ADDRESS ?? "Wazoo <noreply@mail.wazoo.dev>",
      to: env.ALERT_EMAIL!,
      ...mail,
    });
    if (error) throw new Error(`database size: email failed, ${error.name}`);
  } catch (error) {
    await forget(env, key);
    throw error;
  }
}

/** Emails when the checks keep failing: until they work, no one hears of a full database. */
async function alertOnFailures(env: Bindings, error: unknown): Promise<void> {
  if (!(await rateLimit(env, FAILED, FAILURES - 1, FAILED_MS))) return;
  const reason = error instanceof Error ? error.message : "unknown error";
  await emailOnce(env, "database-size-alert:failed", DAY_MS, {
    subject: "The Worlds database size check keeps failing",
    text: `The hourly check of the D1 database that all worlds share failed ${FAILURES} times or more in a row. Until it works, nobody is told when the database fills up.\n\nThe last error: ${reason}\n\nLook at the logs of the wazoo-api and worlds-api Workers.`,
  });
}

/**
 * alertOnDatabaseSize emails ALERT_EMAIL when the database that all worlds
 * share passes a level, and again while it stays there. When it can't read the
 * size several times in a row, it emails that instead. It throws when it can't
 * read the size or send, so the cron run shows as failed and the next one
 * tries again.
 */
export async function alertOnDatabaseSize(env: Bindings): Promise<void> {
  if (!env.ALERT_EMAIL) return;
  let percent: number;
  try {
    percent = await percentUsed(env);
  } catch (error) {
    await alertOnFailures(env, error);
    throw error;
  }
  await forget(env, FAILED);
  const level = LEVELS.find((l) => percent >= l.percent);
  if (!level) return;
  await emailOnce(env, `database-size-alert:${level.percent}`, level.everyMs, {
    subject: `Worlds database is over ${level.percent}% full`,
    text: `The D1 database that all worlds share is ${percent.toFixed(1)}% full. Cloudflare can't raise its limit, and writes fail for everyone once it is reached.\n\nLook for the namespaces that store the most, and plan how to split the database.`,
  });
}
