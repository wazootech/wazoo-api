import { CloudflareApiError, type CloudflareApi } from "./api";
import { ConnectError } from "./errors";

/** Cloudflare's code for a metadata index that already exists. */
const METADATA_INDEX_EXISTS = 40004;

/**
 * FILTERED_PROPERTIES are what every search by meaning filters on: the world,
 * and the embedding model (`modelVectorizeIndex` in worlds-cloudflare). Without
 * a metadata index on each, Vectorize finds nothing and reports no error.
 */
const FILTERED_PROPERTIES = ["world_id", "model_key"];

/** Place is where a connection's resources go. */
export type Place = {
  api: CloudflareApi;
  accountId: string;
  /** The name of the index, and how each database's name starts. */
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
  // Vectors written before these exist are never found.
  const { result } = await api<{
    metadataIndexes?: { propertyName: string }[];
  }>("GET", `${path}/${name}/metadata_index/list`);
  const listed = result.metadataIndexes?.map((one) => one.propertyName) ?? [];
  for (const property of FILTERED_PROPERTIES) {
    if (listed.includes(property)) continue;
    await createMetadataIndex(api, `${path}/${name}`, property);
  }
}

/** createMetadataIndex lets a search filter on a property. */
async function createMetadataIndex(
  api: CloudflareApi,
  indexPath: string,
  propertyName: string,
): Promise<void> {
  try {
    await api("POST", `${indexPath}/metadata_index/create`, {
      propertyName,
      indexType: "string",
    });
  } catch (error) {
    // The list can miss one that was created minutes ago.
    const exists =
      error instanceof CloudflareApiError &&
      error.codes.includes(METADATA_INDEX_EXISTS);
    if (!exists) throw error;
    console.warn("Cloudflare did not list a metadata index that exists");
  }
}
