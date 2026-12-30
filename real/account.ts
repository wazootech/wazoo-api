/** Send makes one request to the platform API. */
export type Send = (path: string, init: RequestInit) => Promise<Response>;

/** ReadCode waits for the sign-in code emailed to an address. */
export type ReadCode = (email: string) => Promise<string>;

/** expectJson returns the body of an answer, or throws with its status. */
export async function expectJson<T>(res: Response, status: number): Promise<T> {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}`);
  }
  return (await res.json()) as T;
}

/** request builds a JSON request, signed in when a token is given. */
export function request(
  method: string,
  body?: unknown,
  token?: string,
): RequestInit {
  return {
    method,
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  };
}

/** signUp makes a new account the way a person does, and returns its token. */
export async function signUp(
  send: Send,
  readCode: ReadCode,
  email: string,
): Promise<string> {
  await expectJson(
    await send("/v1/auth/login", request("POST", { email })),
    200,
  );
  const code = await readCode(email);
  const verified = await send(
    "/v1/auth/verify",
    request("POST", { email, code, ageConfirmed: true, country: "US" }),
  );
  return (await expectJson<{ token: string }>(verified, 201)).token;
}

/** deleteAccount deletes the signed-in account in its two steps. */
export async function deleteAccount(send: Send, token: string): Promise<void> {
  const started = await send(
    "/v1/users/me/deletion",
    request("POST", undefined, token),
  );
  const { confirmationToken } = await expectJson<{ confirmationToken: string }>(
    started,
    201,
  );
  const done = await send(
    "/v1/users/me",
    request("DELETE", { confirmationToken }, token),
  );
  if (!done.ok) throw new Error(`deletion answered ${done.status}`);
}

/**
 * ensureDeleted deletes the account unless it is already gone, which its token
 * being refused shows. It tries again when a provider does not answer.
 */
export async function ensureDeleted(
  send: Send,
  token: string,
  pauseMs = 5_000,
): Promise<void> {
  let failure: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((done) => setTimeout(done, pauseMs));
    try {
      const me = await send("/v1/users/me", request("GET", undefined, token));
      if (me.status === 401) return;
      await deleteAccount(send, token);
      return;
    } catch (error) {
      failure = error;
    }
  }
  throw new Error("the test account was not deleted", { cause: failure });
}
