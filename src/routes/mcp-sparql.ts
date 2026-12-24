import { worldId as worldIdSchema } from "../lib/schemas";
import * as z from "zod/v4";

/**
 * SPARQL_QUERY_DESCRIPTION is what agents read about wazoo_sparql_query. It is
 * the reading half of the rules for agents in
 * https://docs.wazoo.dev/worlds/fast-queries, so change both together.
 */
export const SPARQL_QUERY_DESCRIPTION = `Run a SPARQL SELECT or ASK query on a world's RDF graph.
Each triple pattern is read on its own, using only the constants written in it. To keep queries fast:
- Always name the predicate. Give each pattern a constant subject or object when you can.
- Unknown IRI? Use wazoo_search_worlds first. Unknown schema? Ask once: SELECT DISTINCT ?type WHERE { ?s a ?type }.
- Write known values in the pattern, not in FILTER, VALUES or BIND. Keep FILTER for numbers and dates. For several known subjects, use UNION.
- Follow links from a constant with a path: <task> ex:assignee/schema:name ?name. Never give a path a variable at both ends.
- LIMIT, COUNT, ORDER BY, DISTINCT and FILTER do not reduce what is read.
- Name the graph. GRAPH ?g reads the whole world. Outside GRAPH, only the default graph is read.
- In EXISTS and NOT EXISTS, use one pattern, with a constant if you can. For several missing properties, use one MINUS for each.
- After QUERY_TIMEOUT or QUERY_TOO_LARGE, add a constant or split the query. Do not resend it.`;

/** sparqlQueryInput is the world and the query that wazoo_sparql_query runs. */
export const sparqlQueryInput = z.object({
  worldId: worldIdSchema.describe("World ID to query"),
  query: z.string().describe("SPARQL query string"),
});
