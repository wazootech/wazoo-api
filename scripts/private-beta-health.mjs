#!/usr/bin/env node

// Full alpha flow against a running API and data plane.
// Usage: node scripts/private-beta-health.mjs [--dry-run]
import "./lib/dry-run.mjs"; // First: the modules below read env when loaded.
import {
  apiRequest,
  email,
  fail,
  state,
  worldNames,
  worldsRequest,
} from "./private-beta-health/client.mjs";
import {
  exportChunks,
  exportQuads,
  importChunks,
  importQuads,
  searchWorld,
  sparqlAsk,
  sparqlSelect,
} from "./private-beta-health/data.mjs";
import {
  createWorld,
  createWorldToken,
  deleteWorld,
  ensureUser,
  revokeWorldToken,
  undeleteWorld,
} from "./private-beta-health/worlds.mjs";

try {
  await step("platform health", () => apiRequest("/health", { auth: false }));
  await step("platform readiness", () => apiRequest("/ready", { auth: false }));
  await step("worlds health", () => worldsRequest("/health", { auth: false }));
  await step("worlds readiness", () =>
    worldsRequest("/ready", { auth: false }),
  );

  await step("ensure test user", ensureUser);
  await step("create first world", () => createWorld(worldNames[0]));
  await step("create second world", () => createWorld(worldNames[1]));
  await step("list worlds", () =>
    apiRequest(`/v1/worlds?email=${encodeURIComponent(email)}`),
  );
  await step("get world", () =>
    apiRequest(
      `/v1/worlds/${state.worldId}?email=${encodeURIComponent(email)}`,
    ),
  );
  await step("create world token", createWorldToken);
  await step("import chunks", importChunks);
  await step("import quads", importQuads);
  await step("search world", searchWorld);
  await step("export chunks", exportChunks);
  await step("export quads", exportQuads);
  await step("sparql select", sparqlSelect);
  await step("sparql ask", sparqlAsk);
  await step("record usage", () =>
    apiRequest(`/v1/worlds/${state.worldId}/usage`, {
      method: "POST",
      body: {
        email,
        metric: "health.requests",
        quantity: 1,
        unit: "request",
      },
    }),
  );
  await step("read usage", () =>
    apiRequest(
      `/v1/worlds/${state.worldId}/usage?email=${encodeURIComponent(email)}`,
    ),
  );
  await step("read limits", () =>
    apiRequest(
      `/v1/worlds/${state.worldId}/limits?email=${encodeURIComponent(email)}`,
    ),
  );
  await step("read billing", () =>
    apiRequest(
      `/v1/worlds/${state.worldId}/billing?email=${encodeURIComponent(email)}`,
    ),
  );
  await step("revoke world token", revokeWorldToken);
  await step("soft-delete first world", () =>
    deleteWorld(state.worldByName[worldNames[0]]),
  );
  await step("undelete first world", () =>
    undeleteWorld(state.worldByName[worldNames[0]]),
  );
  await step("final soft-delete first world", () =>
    deleteWorld(state.worldByName[worldNames[0]]),
  );
  await step("final soft-delete second world", () =>
    deleteWorld(state.worldByName[worldNames[1]]),
  );

  console.log(
    `\nPrivate beta health test passed for user ${email} and worlds ${worldNames.join(", ")}`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

async function step(name, action) {
  process.stdout.write(`- ${name}... `);
  const response = await action();
  console.log(response?.status ?? "ok");
  return response;
}
