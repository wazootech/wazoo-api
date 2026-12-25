import type { Bindings } from "../env";

/** HourlyJob limits its own work and time, and does nothing when nothing is due. */
export type HourlyJob = (env: Bindings) => Promise<void>;

/**
 * runHourlyJobs runs the jobs side by side, so that none delays or stops
 * another. It fails at the end if one failed, so that the run shows as failed.
 */
export async function runHourlyJobs(
  env: Bindings,
  jobs: HourlyJob[],
): Promise<void> {
  const results = await Promise.allSettled(jobs.map((job) => job(env)));
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Hourly jobs failed");
}
