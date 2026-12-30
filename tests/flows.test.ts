import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import app from "../src/index";

// The definition of done: every route belongs to a user flow, and every flow
// has a test that runs with no person. What still needs one is written down.
// This checks that the tests exist. Whether they cover the flow is for review.
type Flow = {
  flow: string;
  routes: string[];
  /** Test files here that run on every pull request. */
  tests: string[];
  /** Specs in wazoo-console's journeys that also cover it. Not checked here. */
  journeys?: string[];
  /** What no pull request check can verify, and why. */
  needsPerson?: string;
};

const flows: Flow[] = JSON.parse(
  readFileSync(join(process.cwd(), "tests/flows.json"), "utf8"),
);
// From the router, so that a route left out of the API document counts too.
const served = app.routes
  .filter(({ path }) => !path.endsWith("*"))
  .map(({ method, path }) => `${method} ${path.replace(/:(\w+)/g, "{$1}")}`);
const routes = [...new Set(served)].sort();

describe("every user flow is verified without a person", () => {
  it("puts each route of the API in exactly one flow", () => {
    expect(flows.flatMap((flow) => flow.routes).sort()).toEqual(routes);
  });

  it("gives each flow a test that exists", () => {
    for (const { flow, tests } of flows) {
      expect(tests.length, flow).toBeGreaterThan(0);
      for (const test of tests) expect(existsSync(test), test).toBe(true);
    }
  });
});
