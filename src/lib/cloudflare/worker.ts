import { sha256Hex } from "../crypto";
import { CloudflareApiError } from "./api";
import { ConnectError } from "./errors";
import { ifFound, type Place } from "./resources";
import type { Prepared } from "./worlds-types";

/** Cloudflare's code for an account without a workers.dev name. */
const NO_SUBDOMAIN = 10007;

/** workerAddress is where the Worker will answer. The user names their account, not we. */
export async function workerAddress({
  api,
  accountId,
  workerName,
}: Place): Promise<string> {
  try {
    const { result } = await api<{ subdomain?: string } | null>(
      "GET",
      `/accounts/${accountId}/workers/subdomain`,
    );
    if (result?.subdomain) {
      return `https://${workerName}.${result.subdomain}.workers.dev`;
    }
  } catch (error) {
    const missing =
      error instanceof CloudflareApiError &&
      (error.status === 404 || error.codes.includes(NO_SUBDOMAIN));
    if (!missing) throw error;
  }
  throw new ConnectError("CLOUDFLARE_SUBDOMAIN_MISSING");
}

const scriptPath = ({ accountId, workerName }: Place) =>
  `/accounts/${accountId}/workers/scripts/${workerName}`;

/** Whether there is a Worker with this name, and whether it is ours. */
async function findWorker(place: Place): Promise<"none" | "ours" | "theirs"> {
  const settings = await ifFound(
    place.api<{ tags?: string[] | null }>(
      "GET",
      `${scriptPath(place)}/settings`,
    ),
  );
  if (!settings) return "none";
  return settings.tags?.includes(place.connectionId) ? "ours" : "theirs";
}

/** requireOwnWorker refuses when the name belongs to a Worker that isn't ours. */
export async function requireOwnWorker(place: Place): Promise<void> {
  if ((await findWorker(place)) === "theirs") {
    throw new ConnectError("CLOUDFLARE_NAME_TAKEN");
  }
}

/** OldWorkers says what became of the Workers of replaced keys. */
export type OldWorkers = {
  /** Named by worlds-api, and surely no longer in the account. */
  gone: string[];
  /** Which of our Workers are still there, with the one in use. */
  left: string[];
};

/**
 * removeOldWorkers deletes the Workers that still accept a replaced key. It never
 * deletes the Worker in use, one that worlds-api didn't name, or one that isn't
 * ours.
 */
export async function removeOldWorkers(
  place: Place,
  named: string[],
  known: string[],
): Promise<OldWorkers> {
  const gone: string[] = [];
  const left: string[] = [];
  for (const workerName of new Set([...known, ...named])) {
    if (workerName === place.workerName) {
      left.push(workerName);
      continue;
    }
    const one = { ...place, workerName };
    try {
      let found = await findWorker(one);
      if (found === "ours" && named.includes(workerName)) {
        await ifFound(place.api("DELETE", scriptPath(one)));
        found = "none";
      }
      if (found === "none") {
        if (named.includes(workerName)) gone.push(workerName);
        continue;
      }
    } catch (error) {
      console.error("could not delete an old Worker", {
        message: error instanceof Error ? error.message : "unknown",
      });
    }
    if (known.includes(workerName)) left.push(workerName);
  }
  return { gone, left };
}

/** uploadWorker creates or updates our Worker and turns its address on. */
export async function uploadWorker(
  place: Place,
  { worker, keys }: Pick<Prepared, "worker" | "keys">,
  databaseId: string,
  hasIndex: boolean,
): Promise<void> {
  if ((await sha256Hex(worker.content)) !== worker.sha256) {
    throw new Error("The connector's file doesn't match its checksum");
  }
  const metadata = {
    main_module: worker.file,
    compatibility_date: worker.compatibilityDate,
    bindings: [
      { type: "d1", name: "DB", id: databaseId },
      { type: "plain_text", name: "KEYS", text: keys },
      ...(hasIndex
        ? [{ type: "vectorize", name: "VECTORS", index_name: place.name }]
        : []),
    ],
    tags: ["wazoo", place.connectionId],
    logpush: false,
    observability: { enabled: false },
  };
  const form = new FormData();
  form.set(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
  );
  form.set(
    worker.file,
    new Blob([worker.content], { type: "application/javascript+module" }),
    worker.file,
  );
  await place.api("PUT", scriptPath(place), form);
  await place.api("POST", `${scriptPath(place)}/subdomain`, {
    enabled: true,
    previews_enabled: false,
  });
}
