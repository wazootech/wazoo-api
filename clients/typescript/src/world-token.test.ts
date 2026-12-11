import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  CreateWorldTokenResponses,
  ListWorldTokensResponses,
  WorldToken,
} from "./index.ts";

// Type-level contract: only the create response carries the one-time secret.
type Created = CreateWorldTokenResponses[201]["token"];
type Listed = ListWorldTokensResponses[200]["tokens"][number];
type Assert<T extends true> = T;
type CreatedHasSecret = Assert<Created["token"] extends string ? true : false>;
type ListedHasNoSecret = Assert<"token" extends keyof Listed ? false : true>;
type ListedIsWorldToken = Assert<Listed extends WorldToken ? true : false>;

test("create-world-token response includes a one-time secret and an expiry", () => {
  const created: Created = {
    uid: "u",
    name: "n",
    token: "wzw_example",
    expiresAt: "2027-01-10T12:00:00.000Z",
  };
  const _checks: [CreatedHasSecret, ListedHasNoSecret, ListedIsWorldToken] = [
    true,
    true,
    true,
  ];
  assert.equal(created.token, "wzw_example");
  assert.equal(created.expiresAt, "2027-01-10T12:00:00.000Z");
});
