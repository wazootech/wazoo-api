import type { ConnectErrorCode } from "./errors";

/** ConnectorCheck is what worlds-api found when it asked the user's Worker. */
export type ConnectorCheck =
  | { ok: true; databaseBytes?: number }
  | { ok: false; code: string; objects?: string[] };

/** UpstreamConnection is a connection in worlds-api, which keeps its keys. */
export type UpstreamConnection = {
  id: string;
  state: "prepared" | "active" | "blocked" | "disconnected";
  version?: string;
  latestVersion?: string;
  vectors?: boolean;
  /** The database in use now. A lost one gets a new ID when the user starts empty. */
  storageId?: string | null;
  /** Without the deleted ones. */
  worlds: number;
  /** Given up when the user started empty, until we confirm that our rows are gone. */
  removedWorldIds?: string[];
  /** Workers of replaced keys, until we confirm that they are deleted. */
  oldWorkers?: string[];
  check?: ConnectorCheck;
};

/** Prepared is what a setup creates and uploads. */
export type Prepared = {
  connection: UpstreamConnection;
  /** The name of the database and the index. It never changes. */
  name: string;
  /** The name of the Worker. Each key has its own. */
  workerName: string;
  keys: string;
  worker: {
    file: string;
    content: string;
    sha256: string;
    version: string;
    compatibilityDate: string;
  };
};

/** Uploaded is what a Worker says about itself once it is the one we uploaded. */
export type Uploaded = { version: string; vectors: boolean };

/** Our code for each worlds-api code that says something about the user's side. */
const CODES: Record<string, ConnectErrorCode> = {
  CONNECTION_EXISTS: "CLOUDFLARE_DISCONNECT_FIRST",
  WORLDS_IN_OTHER_ACCOUNT: "CLOUDFLARE_ACCOUNT_MISMATCH",
  DATABASE_LOST: "CLOUDFLARE_DATABASE_LOST",
  DATABASE_NOT_LOST: "CLOUDFLARE_DATABASE_NOT_LOST",
  LOST_WORLDS_CHANGED: "CLOUDFLARE_LOST_WORLDS_CHANGED",
  DATABASE_MISMATCH: "CLOUDFLARE_DATABASE_MISMATCH",
  CONNECTOR_REFUSED: "CLOUDFLARE_WORKER_REFUSED",
  CONNECTOR_UNSUPPORTED: "CLOUDFLARE_WORKER_OUTDATED",
  CONNECTOR_UNREACHABLE: "CLOUDFLARE_WORKER_UNREACHABLE",
  DATABASE_UNREACHABLE: "CLOUDFLARE_DATABASE_UNREACHABLE",
  DATABASE_CHANGED: "CLOUDFLARE_DATABASE_CHANGED",
  // Also the answer for an account that was deleted.
  CONNECTION_NOT_FOUND: "CLOUDFLARE_SIGN_IN_NEEDED",
  NAMESPACE_DELETED: "CLOUDFLARE_SIGN_IN_NEEDED",
  // Its key was replaced or erased meanwhile.
  INVALID_ADDRESS: "CLOUDFLARE_SIGN_IN_NEEDED",
  // Our own secret is missing there, so trying again does not help.
  CONNECTIONS_NOT_CONFIGURED: "CLOUDFLARE_NOT_AVAILABLE",
  DAILY_LIMIT: "CLOUDFLARE_DAILY_LIMIT",
  ROWS_READ_LIMIT: "CLOUDFLARE_ROWS_READ_LIMIT",
  ROWS_WRITTEN_LIMIT: "CLOUDFLARE_ROWS_WRITTEN_LIMIT",
  DATABASE_FULL: "CLOUDFLARE_DATABASE_FULL",
  STORAGE_FULL: "CLOUDFLARE_STORAGE_FULL",
};

/** connectorProblem translates a code from worlds-api. */
export function connectorProblem(code: string): ConnectErrorCode | undefined {
  return CODES[code];
}
