import type { Bindings } from "../../env";
import { worldsApiBase } from "../worlds-client";
import { ConnectError } from "./errors";
import {
  connectorProblem,
  type Prepared,
  type UpstreamConnection,
} from "./worlds-types";

/**
 * Pending counts the changes without an answer. worlds-api can still make them
 * later, so nothing else may change the connection for a while.
 */
export type Pending = { changes: number };

/** isGone says whether worlds-api has no such connection, or no longer. */
export const isGone = (error: unknown): boolean =>
  error instanceof ConnectError && error.code === "CLOUDFLARE_SIGN_IN_NEEDED";

/** worldsConnections calls worlds-api about one user's connections. */
export function worldsConnections(
  env: Bindings,
  userUid: string,
  pending: Pending = { changes: 0 },
  deadline?: AbortSignal,
) {
  async function call<T>(
    method: string,
    path: string,
    body?: object,
  ): Promise<T> {
    const base = `${worldsApiBase(env)}/admin/namespaces/${encodeURIComponent(userUid)}/connections`;
    let status = 0;
    let code: string;
    const limits = [AbortSignal.timeout(15_000)];
    if (deadline) limits.push(deadline);
    // A late activation is safe: it can only choose the Worker we just uploaded,
    // and confirm old Workers that are surely gone.
    const counts = method !== "GET" && !path.endsWith("/activate");
    try {
      deadline?.throwIfAborted();
      if (counts) pending.changes++;
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${env.WORLDS_API_ADMIN_KEY}`,
          ...(body && { "content-type": "application/json" }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.any(limits),
      });
      status = res.status;
      // From 520 on, Cloudflare answers in place of worlds-api.
      if (counts && status < 520) pending.changes--;
      const answer = (await res.json()) as T & { error?: { code?: string } };
      if (res.ok) return answer;
      code = answer.error?.code ?? "";
    } catch (error) {
      code = error instanceof Error ? error.name : "unknown";
    }
    const known = connectorProblem(code);
    if (known) throw new ConnectError(known);
    console.error("worlds-api connection call failed", {
      method,
      status,
      code,
    });
    throw new ConnectError("WORLDS_UNAVAILABLE");
  }
  const one = (id: string) => `/${encodeURIComponent(id)}`;

  return {
    list: () => call<{ connections: UpstreamConnection[] }>("GET", ""),
    prepare: (cloudflareAccountId: string, replaceKey: boolean) =>
      call<Prepared>("POST", "", { cloudflareAccountId, replaceKey }),
    activate: (id: string, address: string, deletedWorkers?: string[]) =>
      call<{ connection: UpstreamConnection }>("POST", `${one(id)}/activate`, {
        address,
        deletedWorkers,
      }),
    get: (id: string) =>
      call<{ connection: UpstreamConnection }>("GET", one(id)),
    startEmpty: (id: string, address: string, lostWorlds: number) =>
      call<{ removedWorldIds: string[] }>("POST", `${one(id)}/start-empty`, {
        address,
        lostWorlds,
      }),
    remove: (id: string) =>
      call<{ connection: UpstreamConnection }>("DELETE", one(id)),
  };
}

/** WorldsConnections is worlds-api, seen from one user. */
export type WorldsConnections = ReturnType<typeof worldsConnections>;
