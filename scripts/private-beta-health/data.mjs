/** Data-plane steps: import, search, export and SPARQL on the first world. */
import { assert, runId, state, worldsRequest } from "./client.mjs";

export async function importChunks() {
  const response = await worldsRequest(`/worlds/${state.worldId}/import`, {
    method: "POST",
    body: {
      contentType: "text/plain",
      data: `health:alpha\tWazoo health alpha ${runId}\nhealth:beta\tWazoo health beta ${runId}`,
    },
  });
  assert(response.body.imported.chunks === 2, "Chunk import count mismatch");
  return response;
}

export async function importQuads() {
  const response = await worldsRequest(`/worlds/${state.worldId}/import`, {
    method: "POST",
    body: {
      contentType: "application/json",
      data: JSON.stringify([
        {
          subject: `urn:wazoo:health:${runId}:alpha`,
          predicate: "https://schema.org/name",
          object: `Alpha ${runId}`,
        },
        {
          subject: `urn:wazoo:health:${runId}:alpha`,
          predicate: "https://schema.org/knows",
          object: `urn:wazoo:health:${runId}:beta`,
        },
      ]),
    },
  });
  assert(response.body.imported.quads === 2, "Quad import count mismatch");
  return response;
}

export async function searchWorld() {
  const response = await worldsRequest(`/worlds/${state.worldId}/search`, {
    method: "POST",
    body: { query: `alpha ${runId}`, limit: 5 },
  });
  assert(response.body.results.length > 0, "Search returned no results");
  return response;
}

export async function exportChunks() {
  const response = await worldsRequest(
    `/worlds/${state.worldId}/export?format=text/plain`,
  );
  assert(
    String(response.body).includes(`Wazoo health alpha ${runId}`),
    "Chunk export missing alpha text",
  );
  return response;
}

export async function exportQuads() {
  const response = await worldsRequest(
    `/worlds/${state.worldId}/export?format=application/json`,
  );
  assert(
    response.body.quads.some(
      (quad) => quad.subject === `urn:wazoo:health:${runId}:alpha`,
    ),
    "Quad export missing alpha subject",
  );
  return response;
}

export async function sparqlSelect() {
  const response = await worldsRequest(`/worlds/${state.worldId}/sparql`, {
    method: "POST",
    body: {
      query: `SELECT ?name WHERE { <urn:wazoo:health:${runId}:alpha> <https://schema.org/name> ?name } LIMIT 5`,
    },
  });
  assert(
    response.body.results.bindings.some(
      (binding) => binding.name?.value === `Alpha ${runId}`,
    ),
    "SPARQL SELECT missing expected binding",
  );
  return response;
}

export async function sparqlAsk() {
  const response = await worldsRequest(`/worlds/${state.worldId}/sparql`, {
    method: "POST",
    body: {
      query: `ASK WHERE { <urn:wazoo:health:${runId}:alpha> <https://schema.org/knows> <urn:wazoo:health:${runId}:beta> }`,
    },
  });
  assert(response.body.boolean === true, "SPARQL ASK was not true");
  return response;
}
