import { z } from "zod";
import type { Bindings } from "../env";

/** How long one WorkOS call may take, including reading its answer. */
export const WORKOS_TIME_LIMIT_MS = 10_000;

/** One page of `GET /user_management/users`, as far as we rely on it. */
const UserPageSchema = z.object({
  object: z.literal("list"),
  data: z.array(
    z.object({
      object: z.literal("user"),
      id: z.string().regex(/^user_[A-Za-z0-9]+$/),
      email: z.string(),
    }),
  ),
  // Set when there are more pages.
  list_metadata: z.object({ after: z.string().nullish() }),
});

/** Why a call failed. It is logged, so it never holds an email, ID or key. */
export type WorkosFailure = { ok: false; reason: string };

/**
 * Calls WorkOS without its SDK: the SDK drops an empty filter, retries for
 * minutes, and puts no time limit on reading the answer. Never throws.
 */
async function callWorkos<T>(
  env: Bindings,
  method: "GET" | "DELETE",
  path: string,
  read: (res: Response) => Promise<T>,
): Promise<T | WorkosFailure> {
  if (!env.WORKOS_API_KEY) return { ok: false, reason: "not configured" };
  try {
    const res = await fetch(`https://api.workos.com/user_management${path}`, {
      method,
      headers: { Authorization: `Bearer ${env.WORKOS_API_KEY}` },
      redirect: "manual",
      signal: AbortSignal.timeout(WORKOS_TIME_LIMIT_MS),
    });
    return await read(res);
  } catch {
    // The error could name the URL, which holds the email.
    return { ok: false, reason: "no usable answer" };
  }
}

/**
 * findWorkosUser returns the ID of the one WorkOS user with this email, or null
 * when WorkOS has none. Any other answer is a failure, because the ID is used to
 * delete the user for good.
 *
 * WorkOS trims and lowercases emails before it stores them, and says to do the
 * same before comparing:
 * https://workos.com/docs/authkit/users-organizations#email-normalization
 */
export async function findWorkosUser(
  env: Bindings,
  accountEmail: string,
): Promise<{ ok: true; id: string | null } | WorkosFailure> {
  const email = accountEmail.trim().toLowerCase();
  // WorkOS would ignore an empty filter and list everyone.
  if (!email) return { ok: false, reason: "the account has no email" };

  const query = new URLSearchParams({ email });
  return callWorkos(env, "GET", `/users?${query}`, async (res) => {
    if (res.status !== 200)
      return { ok: false, reason: `status ${res.status}` };
    const page = UserPageSchema.safeParse(await res.json());
    if (!page.success) return { ok: false, reason: "unexpected answer" };
    const { data, list_metadata } = page.data;
    if (data.length > 1 || list_metadata.after)
      return { ok: false, reason: "more than one user" };
    if (data.length === 0) return { ok: true, id: null };
    if (data[0].email !== email)
      return { ok: false, reason: "a user with another email" };
    return { ok: true, id: data[0].id };
  });
}

/** deleteWorkosUser deletes a user for good. One that is already gone counts. */
export async function deleteWorkosUser(
  env: Bindings,
  id: string,
): Promise<{ ok: true } | WorkosFailure> {
  return callWorkos(env, "DELETE", `/users/${id}`, async (res) =>
    res.ok || res.status === 404
      ? { ok: true }
      : { ok: false, reason: `status ${res.status}` },
  );
}
