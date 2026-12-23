import type { Context } from "hono";
import type { AppEnv, Bindings } from "../env";
import { db, first } from "./db";

/** The most worlds any account can have, wherever they are stored. */
export const MAX_WORLDS = 10;
/** What a new account can have when the setting is missing or invalid. */
export const DEFAULT_NEW_ACCOUNT_WORLDS = 1;
/** Accounts created before this keep MAX_WORLDS, unless the setting says otherwise. */
export const DEFAULT_WORLD_LIMIT_SINCE = "2026-12-24T00:00:00.000Z";

/** WorldLimit is what a new account can have, and from when an account is new. */
export interface WorldLimit {
  newAccountWorlds: number;
  /** In the format of `users.create_time`, so that the two compare as text. */
  since: string;
}

/**
 * worldLimit reads the settings. Each one that is invalid falls back to the
 * value above, so a mistake neither opens our storage to new accounts nor takes
 * worlds from the ones that keep MAX_WORLDS.
 */
export function worldLimit(env: Bindings): WorldLimit {
  const { NEW_ACCOUNT_MAX_WORLDS, WORLD_LIMIT_SINCE } = env;
  const worlds = Number(NEW_ACCOUNT_MAX_WORLDS);
  const since = new Date(WORLD_LIMIT_SINCE ?? DEFAULT_WORLD_LIMIT_SINCE);
  const validWorlds =
    Number.isInteger(worlds) && worlds >= 1 && worlds <= MAX_WORLDS;
  const validSince = !Number.isNaN(since.getTime());
  if ((NEW_ACCOUNT_MAX_WORLDS !== undefined && !validWorlds) || !validSince) {
    console.error(
      "[world limit] NEW_ACCOUNT_MAX_WORLDS or WORLD_LIMIT_SINCE is invalid; using the default",
    );
  }
  return {
    newAccountWorlds: validWorlds ? worlds : DEFAULT_NEW_ACCOUNT_WORLDS,
    since: validSince ? since.toISOString() : DEFAULT_WORLD_LIMIT_SINCE,
  };
}

/** isNewAccount is true for an account from after the start of the lower limits. */
export async function isNewAccount(
  env: Bindings,
  userUid: string,
): Promise<boolean> {
  const user = await first<{ create_time: string }>(
    db(env)
      .prepare("SELECT create_time FROM users WHERE uid = ?")
      .bind(userUid),
  );
  return !user || user.create_time >= worldLimit(env).since;
}

/**
 * maxWorldsOf is how many worlds an account can have. It is the only place
 * that decides this. It is about worlds on our storage: worlds in a user's own
 * Cloudflare account count only toward MAX_WORLDS (wazoo-api#247).
 */
export async function maxWorldsOf(
  c: Context<AppEnv>,
  userUid: string,
): Promise<number> {
  return (await isNewAccount(c.env, userUid))
    ? worldLimit(c.env).newAccountWorlds
    : MAX_WORLDS;
}
