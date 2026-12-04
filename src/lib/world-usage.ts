import { z } from "@hono/zod-openapi";
import { getNamespaceUsage, getWorldUsage } from "@wazootech/worlds-client";
import type { Context } from "hono";
import type { AppEnv, Bindings } from "../env";
import { respond } from "./http";
import { keptDays, type UsageDays } from "./usage-window";
import { worldsAdminClient, worldsApiErrorDetail } from "./worlds-client";

const TIMEOUT_MS = 5000;

const count = z.number().int().nonnegative();
const CountsSchema = z.object({
  requests: count,
  sparqlRuns: count,
  quadsImported: count,
  quadsExported: count,
});
const UsageSchema = z.object({
  total: CountsSchema,
  days: z.array(CountsSchema.extend({ day: z.string() })),
});
type Usage = z.infer<typeof UsageSchema>;

export type MetricTotal = { metric: string; quantity: number };

/** The platform API's name for each count. */
const METRICS = {
  REQUESTS: "requests",
  SPARQL_RUNS: "sparqlRuns",
  QUADS_IMPORTED: "quadsImported",
  QUADS_EXPORTED: "quadsExported",
} as const;

function metrics(counts: z.infer<typeof CountsSchema>): MetricTotal[] {
  return Object.entries(METRICS).map(([metric, name]) => ({
    metric,
    quantity: counts[name],
  }));
}

/** The answer when worlds-api can't say how much was used. */
export function usageUnavailable(c: Context<AppEnv>) {
  return respond(
    c,
    {
      error: {
        code: "USAGE_UNAVAILABLE",
        message: "Usage can't be read right now. Try again in a minute.",
      },
    },
    502,
  );
}

/**
 * Runs a usage call to worlds-api. Returns null when it fails in any way: no
 * answer in time, an error status, or a reply that isn't usage. The log gets
 * no error text, because that can hold the request's headers.
 */
async function readUsage(
  call: (signal: AbortSignal) => Promise<{
    data?: unknown;
    error?: unknown;
    response?: Response;
  }>,
): Promise<Usage | null> {
  try {
    const result = await call(AbortSignal.timeout(TIMEOUT_MS));
    if (result.error) {
      console.warn("usage read failed", {
        status: result.response?.status,
        code: worldsApiErrorDetail(result).code,
        error: result.error instanceof Error ? result.error.name : undefined,
      });
      return null;
    }
    return UsageSchema.parse(result.data);
  } catch (error) {
    console.warn("usage read failed", {
      error: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
}

/**
 * What worlds-api counted for a world on these days: all four counts,
 * or none when no day has usage. Null when worlds-api can't say. The
 * caller checks first that the user owns the world: the admin key may read any.
 */
export async function readWorldTotals(
  env: Bindings,
  worldId: string,
  days: UsageDays,
): Promise<MetricTotal[] | null> {
  const usage = await readUsage((signal) =>
    getWorldUsage({
      client: worldsAdminClient(env),
      path: { worldId },
      query: days,
      signal,
    }),
  );
  if (!usage) return null;
  return usage.days.length ? metrics(usage.total) : [];
}

/**
 * What worlds-api counted for a user's worlds together, deleted ones included
 * until they are purged: one row per day and count, oldest day first, without
 * zeros. Null when worlds-api can't say.
 */
export async function readUserDailyCounts(
  env: Bindings,
  userUid: string,
): Promise<Array<MetricTotal & { day: string }> | null> {
  const usage = await readUsage((signal) =>
    getNamespaceUsage({
      client: worldsAdminClient(env),
      path: { namespace: userUid },
      query: keptDays(),
      signal,
    }),
  );
  if (!usage) return null;
  return usage.days.flatMap(({ day, ...counts }) =>
    metrics(counts)
      .filter(({ quantity }) => quantity > 0)
      .map((total) => ({ ...total, day })),
  );
}

/**
 * Adds what worlds-api counted to the totals of the recorded events, sorted by
 * metric. A recorded metric with the name of a count is left out.
 */
export function mergeTotals(
  recorded: MetricTotal[],
  counted: MetricTotal[],
): MetricTotal[] {
  return [
    ...recorded.filter(({ metric }) => !(metric in METRICS)),
    ...counted,
  ].sort((a, b) => (a.metric < b.metric ? -1 : 1));
}
