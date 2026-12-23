import { CloudflareApiError } from "./api";
import { ConnectError } from "./errors";
import type { Place } from "./resources";
import type { Database } from "./store";

/** How many databases that we don't know may be asked for their ID. */
const MAX_ASKED = 10;
/** The most that Cloudflare allows. */
const PER_PAGE = 10_000;

/** Listed is a database as Cloudflare lists it. */
export type Listed = { uuid: string; name: string };
type Answer = { results?: { id?: unknown }[] };

/** pathOf is where an account's databases are in Cloudflare's API. */
export const pathOf = ({ accountId }: Place) =>
  `/accounts/${accountId}/d1/database`;

/** storageOf asks a database for the random ID that worlds-api wrote into it. */
export async function storageOf(place: Place, id: string): Promise<unknown> {
  const ask = async (sql: string) => {
    const path = `${pathOf(place)}/${id}/query`;
    const { result } = await place.api<Answer[]>("POST", path, { sql });
    return result[0]?.results?.[0]?.id;
  };
  try {
    // Looks for the table first, so that any error is a real one.
    const table = await ask(
      "SELECT name AS id FROM sqlite_master WHERE type = 'table' AND name = 'wazoo_connection'",
    );
    return table ? await ask("SELECT id FROM wazoo_connection") : undefined;
  } catch (error) {
    if (error instanceof CloudflareApiError && error.limitReached) {
      throw new ConnectError("CLOUDFLARE_ROWS_READ_LIMIT");
    }
    throw error;
  }
}

/** listAll lists every database in the account. The user can have renamed ours. */
export async function listAll(place: Place): Promise<Database[]> {
  const all: Database[] = [];
  for (let page = 1; ; page++) {
    const { result, total } = await place.api<Listed[]>(
      "GET",
      `${pathOf(place)}?page=${page}&per_page=${PER_PAGE}`,
    );
    all.push(...result.map(({ uuid: id, name }) => ({ id, name })));
    if (result.length === 0 || all.length >= total) return all;
  }
}

/**
 * findHolder finds the database that holds the storage ID. One that we know always wins: a
 * copy has the same ID, but maybe not the newest facts. Among others, it never
 * guesses.
 */
export async function findHolder(
  place: Place,
  known: Database[],
  others: Database[],
): Promise<Database | undefined> {
  const holds = async ({ id }: Database) =>
    (await storageOf(place, id)) === place.storageId;
  for (const one of known) if (await holds(one)) return one;
  if (others.length > MAX_ASKED) {
    throw new ConnectError("CLOUDFLARE_TOO_MANY_DATABASES");
  }
  const answers = await Promise.all(others.map(holds));
  const holders = others.filter((_, index) => answers[index]);
  if (holders.length > 1) {
    const names = holders.map(({ name }) => name);
    throw new ConnectError("CLOUDFLARE_DATABASE_UNCLEAR", undefined, names);
  }
  return holders[0];
}
