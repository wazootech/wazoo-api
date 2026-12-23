import { CloudflareApiError, type CloudflareApi } from "./api";
import { ConnectError } from "./errors";
import type { ResourcesRow } from "./store";

/** Clocks can differ this much when we ask whether a database is ours. */
const CLOCK_SKEW_MS = 60_000;

/** Place is where a connection's resources go. */
export type Place = {
  api: CloudflareApi;
  accountId: string;
  /** The name of the database and the index. */
  name: string;
  workerName: string;
  connectionId: string;
  /** The random ID that worlds-api wrote into the connection's database. */
  storageId?: string | null;
};

/** ifFound returns null when Cloudflare says that there is no such thing. */
export async function ifFound<T>(
  call: Promise<{ result: T }>,
): Promise<T | null> {
  try {
    return (await call).result;
  } catch (error) {
    if (
      error instanceof CloudflareApiError &&
      (error.status === 404 || error.status === 410)
    ) {
      return null;
    }
    throw error;
  }
}

type DatabaseProgress = Pick<
  ResourcesRow,
  "database_id" | "database_request_time"
>;

/**
 * holdsStorage says whether a database has the ID of the connection's storage.
 * So the user restored the one they deleted, after we had made a new one.
 */
async function holdsStorage(
  { api, storageId }: Place,
  path: string,
): Promise<boolean> {
  if (!storageId) return false;
  const sql = "SELECT id FROM wazoo_connection";
  type Answer = { results?: { id?: unknown }[] };
  try {
    const { result } = await api<Answer[]>("POST", `${path}/query`, { sql });
    return result[0]?.results?.[0]?.id === storageId;
  } catch (error) {
    // Most often it has no such table. Then it isn't ours.
    if (error instanceof CloudflareApiError) return false;
    throw error;
  }
}

/**
 * ensureDatabase returns our database's ID, and creates it when there is none.
 * One that has our name but isn't ours is never used.
 */
export async function ensureDatabase(
  place: Place,
  progress: DatabaseProgress,
  save: (values: DatabaseProgress) => Promise<void>,
): Promise<string> {
  const { api, accountId, name } = place;
  const path = `/accounts/${accountId}/d1/database`;
  type Database = { uuid: string; name: string; created_at: string };
  const { result } = await api<Database[]>(
    "GET",
    `${path}?name=${encodeURIComponent(name)}&per_page=100`,
  );
  const found = result.find((database) => database.name === name);
  if (found && found.uuid === progress.database_id) return found.uuid;

  // Before asking for a new one we save the time and forget the earlier ID. So
  // an ID that differs, or an older database, was made by someone else.
  const asked = progress.database_request_time;
  if (found) {
    const ours =
      !progress.database_id &&
      asked !== null &&
      Date.parse(found.created_at) >= Date.parse(asked) - CLOCK_SKEW_MS;
    if (!ours && !(await holdsStorage(place, `${path}/${found.uuid}`)))
      throw new ConnectError("CLOUDFLARE_NAME_TAKEN");
    await save({ database_id: found.uuid, database_request_time: asked });
    return found.uuid;
  }
  const requestTime = new Date().toISOString();
  await save({ database_id: null, database_request_time: requestTime });
  const { result: made } = await api<Database>("POST", path, { name });
  await save({ database_id: made.uuid, database_request_time: requestTime });
  return made.uuid;
}

/**
 * ensureIndex creates our search index when there is none. It calls `beforeUse`
 * once the name is known to be free or ours.
 */
export async function ensureIndex(
  place: Place,
  beforeUse: () => Promise<void>,
): Promise<void> {
  const { api, accountId, name, connectionId } = place;
  const path = `/accounts/${accountId}/vectorize/v2/indexes`;
  const description = `Wazoo ${connectionId}`;
  const found = await ifFound(
    api<{ description?: string }>("GET", `${path}/${name}`),
  );
  if (found && found.description !== description) {
    throw new ConnectError("CLOUDFLARE_NAME_TAKEN");
  }
  await beforeUse();
  if (!found) {
    const config = { dimensions: 1536, metric: "cosine" };
    await api("POST", path, { name, description, config });
  }
  // Without this one first, vectors can't be found by world.
  const { result } = await api<{
    metadataIndexes?: { propertyName: string }[];
  }>("GET", `${path}/${name}/metadata_index/list`);
  if (result.metadataIndexes?.some((i) => i.propertyName === "world_id"))
    return;
  await api("POST", `${path}/${name}/metadata_index/create`, {
    propertyName: "world_id",
    indexType: "string",
  });
}
