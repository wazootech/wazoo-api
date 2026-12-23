import { now } from "../db";
import { CloudflareApiError } from "./api";
import { ConnectError } from "./errors";
import type { Place } from "./resources";
import { databaseIn, type Database, type ResourcesRow } from "./store";

/** What we record about the databases of a connection. */
type Progress = Pick<
  ResourcesRow,
  | "database_id"
  | "database_name"
  | "lost_database"
  | "unused_databases"
  | "database_look_time"
>;

/** Chosen is the database to use. */
export type Chosen = {
  id: string;
  /** It surely has the connection's worlds, because it holds their storage ID. */
  holdsStorage: boolean;
  /** The user restored it, and until now we used a newer one. */
  restored: boolean;
};

/** The most that Cloudflare allows. */
const PER_PAGE = 10_000;

type Listed = { uuid: string; name: string };
type Answer = { results?: { id?: unknown }[] };

const pathOf = ({ accountId }: Place) => `/accounts/${accountId}/d1/database`;

/** Asks a database for the random ID that worlds-api wrote into it. */
async function storageOf(place: Place, id: string): Promise<unknown> {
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

/** Lists every database in the account. The user can have renamed ours. */
async function listAll(place: Place): Promise<Database[]> {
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
 * ensureDatabase returns the connection's database, and creates one when there is
 * none. The storage ID decides, not the name: a user can restore a deleted one
 * under any name, also after we made a new one. Each has a name of its own, so
 * that the new one is never in the way.
 */
export async function ensureDatabase(
  place: Place,
  progress: Progress,
  save: (values: Progress) => Promise<void>,
): Promise<Chosen> {
  const { storageId } = place;
  const used = databaseIn(progress);
  const lost = JSON.parse(progress.lost_database ?? "null") as Database | null;
  const unused = JSON.parse(progress.unused_databases) as Database[];
  // Its name is random and saved before we ask for it. So this one is ours, even
  // if the answer with its ID got lost.
  const asked = used ? null : progress.database_name;
  const all = await listAll(place);
  const isThere = (one: Database | null) =>
    all.find(({ id, name }) => (one ? id === one.id : name === asked));
  const current = isThere(used);
  const left = unused.filter(isThere);

  // The start of the name only says which ones to ask.
  const others = all.filter(
    ({ id, name }) =>
      (id === lost?.id || name.startsWith(place.name)) &&
      id !== current?.id &&
      !left.some((one) => one.id === id),
  );
  let holder: Database | undefined;
  if (storageId && others.length > 0) {
    for (const one of [...(current ? [current] : []), ...others]) {
      if ((await storageOf(place, one.id)) !== storageId) continue;
      holder = one;
      break;
    }
  }

  const chosen = holder ?? current;
  const record = (one: { id: string | null; name: string }, more: object) =>
    save({
      database_id: one.id,
      database_name: one.name,
      lost_database: progress.lost_database,
      unused_databases: JSON.stringify(left),
      database_look_time: now(),
      ...more,
    });
  if (chosen) {
    const restored = chosen !== current;
    // Made after the loss, so it never had a world.
    if (restored && lost && current) left.push(current);
    await record(chosen, {
      lost_database: holder ? null : progress.lost_database,
      unused_databases: JSON.stringify(left),
    });
    return { id: chosen.id, holdsStorage: !!holder, restored };
  }
  const name = asked ?? `${place.name}-${crypto.randomUUID().slice(0, 8)}`;
  const before = lost ?? used;
  const lost_database = before && JSON.stringify(before);
  await record({ id: null, name }, { lost_database });
  const { result } = await place.api<Listed>("POST", pathOf(place), { name });
  await record({ id: result.uuid, name }, { lost_database });
  return { id: result.uuid, holdsStorage: false, restored: false };
}
