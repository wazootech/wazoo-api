import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The definition of done: every route belongs to a user flow, and every flow
// has a test that runs with no person. What still needs one is written down.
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

const read = (path: string) =>
  JSON.parse(readFileSync(join(process.cwd(), path), "utf8"));
const flows: Flow[] = read("tests/flows.json");
const METHODS = ["get", "put", "post", "patch", "delete"];
const routes = Object.entries<object>(read("openapi/openapi.json").paths)
  .flatMap(([path, operations]) =>
    Object.keys(operations)
      .filter((method) => METHODS.includes(method))
      .map((method) => `${method.toUpperCase()} ${path}`),
  )
  .sort();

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
