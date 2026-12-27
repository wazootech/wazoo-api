import { worldId as worldIdSchema } from "../lib/schemas";
import * as z from "zod/v4";

/**
 * SPARQL_QUERY_DESCRIPTION is what agents read about wazoo_sparql_query.
 * https://docs.wazoo.dev/worlds/fast-queries shows the same text, so change
 * both together. The UNION advice works around
 * https://github.com/wazootech/sparql-engine/issues/411: remove it once fixed.
 * NOT EXISTS reads the whole world until worlds-api runs a release with
 * https://github.com/wazootech/sparql-engine/pull/420.
 */
export const SPARQL_QUERY_DESCRIPTION = `Run a SPARQL SELECT or ASK query on a world's RDF graph.
Each triple pattern is read on its own, using only the constants written in it. To keep queries fast and right:
- Give each pattern a constant subject or object when you can. If the subject is a variable, name the predicate.
- Unknown IRI? Use wazoo_search_worlds first. Unknown predicates? Read one item: SELECT ?p ?o WHERE { <item> ?p ?o }.
- Write known values in the pattern, not in FILTER, VALUES or BIND. For 2 or 3 known subjects, use one UNION branch each and name the subject in it: { <item> schema:name ?name BIND(<item> AS ?s) }. For more, use VALUES. Keep FILTER for numbers, dates and text that may have a language tag: FILTER(STR(?name) = "Paris").
- Use a path only from a constant with up to about 10 links: <task> ex:assignee/schema:name ?name. Otherwise write one pattern for each step.
- Do not send a path with a variable at both ends. It starts at every item in the world and can time out, also with + or *. In place of ?a ex:reportsTo+ ?b, send ?a ex:reportsTo ?b and follow the links yourself.
- For missing facts, use MINUS with a shared variable: ?task a ex:Task MINUS { ?task ex:due ?due }. Keep patterns that belong together in one MINUS. NOT EXISTS reads the whole world.
- Only the default graph is searched unless you write GRAPH <name>. GRAPH ?g reads the whole world: use it once, to find the graph.
- LIMIT and COUNT do not reduce what is read. At most 1,000 rows come back. If there are more, a second text after the JSON says so. If you see 1,000 rows or a shortened result without it, treat the answer as possibly incomplete. When rows are missing, narrow the query, or page with LIMIT, OFFSET and an ORDER BY that gives each row its own place, such as all selected variables.
- After QUERY_TIMEOUT or QUERY_TOO_LARGE, add a constant or split the query. Do not resend it.`;

/**
 * SPARQL_TRUNCATED_NOTICE follows the JSON when worlds-api left out results. It
 * is a text of its own, so that the first text stays the JSON clients parse.
 */
export const SPARQL_TRUNCATED_NOTICE =
  "INCOMPLETE: this query has more rows than the ones returned. Do not treat them as the whole answer. Narrow the query, or read every row in pages: use LIMIT 1000, OFFSET 0 and an ORDER BY that gives each row its own place, such as all selected variables. Raise OFFSET by 1000 until a page has fewer than 1,000 rows. If your query has its own ORDER BY, keep it first and add the other variables after it. Start at your own OFFSET, and stop once you have as many rows as your own LIMIT.";

/** sparqlQueryInput is the world and the query that wazoo_sparql_query runs. */
export const sparqlQueryInput = z.object({
  worldId: worldIdSchema.describe("World ID to query"),
  query: z.string().describe("SPARQL query string"),
});
