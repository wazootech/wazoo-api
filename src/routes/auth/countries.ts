import { createRoute, type OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { SignupCountriesSchema } from "../../lib/schemas";
import { SIGNUP_COUNTRIES } from "../../lib/signup-countries";

const countriesRoute = createRoute({
  method: "get",
  path: "/v1/auth/countries",
  tags: ["Auth"],
  operationId: "listSignupCountries",
  summary: "List sign-up countries",
  description:
    "Lists the countries a new account can be opened from. Existing accounts can sign in from anywhere.",
  "x-mint": { metadata: { title: "List sign-up countries" } },
  security: [],
  responses: {
    200: {
      description: "Country codes",
      content: { "application/json": { schema: SignupCountriesSchema } },
    },
  },
});

/** Serves the list the sign-up check uses, so clients cannot drift from it. */
export function registerCountries(app: OpenAPIHono<AppEnv>) {
  app.openapi(countriesRoute, (c) =>
    c.json({ countries: [...SIGNUP_COUNTRIES] }, 200),
  );
}
