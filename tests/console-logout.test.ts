import { expect, it } from "vitest";
import {
  ADMIN_TOKEN,
  TEST_EMAIL,
  api,
  useWorldsHarness,
} from "./helpers/worlds-harness";

const h = useWorldsHarness();

it("revokes only the presenting console session", async () => {
  const second = await api(
    "/v1/auth/workos",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${ADMIN_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: TEST_EMAIL,
        ageConfirmed: true,
        country: "US",
      }),
    },
    h.env,
  );
  expect(second.status).toBe(201);
  const { token } = (await second.json()) as { token: string };
  const check = (value: string) =>
    api(
      "/v1/users/me",
      { headers: { authorization: `Bearer ${value}` } },
      h.env,
    );
  const logout = () =>
    api(
      "/v1/auth/logout",
      {
        method: "POST",
        headers: { authorization: `Bearer ${h.sessionToken}` },
      },
      h.env,
    );
  expect((await check(h.sessionToken)).status).toBe(200);
  expect((await logout()).status).toBe(204);
  expect((await check(h.sessionToken)).status).toBe(401);
  expect((await logout()).status).toBe(401);
  expect((await check(token)).status).toBe(200);
});
