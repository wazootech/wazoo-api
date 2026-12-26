import * as z from "zod/v4";
import { worldId } from "./schemas";

// Require a scheme and exclude characters forbidden in SPARQL IRI references.
// Accepts "urn:ethan" and "https://example.org/日本語".
// Rejects "example.org/person", "urn:", "urn:two words" and "urn:x>".
const ABSOLUTE_IRI_PATTERN =
  /^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>"{}|^`\\\p{Cc}]+$/u;

const iri = z.string().max(2048).regex(ABSOLUTE_IRI_PATTERN);
const term = z.union([z.string().max(8192), z.strictObject({ iri })]);
const quad = z.strictObject({
  worldId,
  subject: iri,
  predicate: iri,
  object: term,
  graph: iri.optional(),
});

const shape = quad
  .omit({ worldId: true, graph: true })
  .extend({ object: z.union([term, z.number().int().nonnegative()]) });
/** createInput describes a new world and optional SHACL statements. */
export const createInput = z.strictObject({
  name: z.string().trim().min(1).max(256),
  description: z.string().trim().min(1).max(2048).optional(),
  schema: z
    .array(shape)
    .min(1)
    .max(100)
    .optional()
    .describe(
      "SHACL triples. Use {iri} for references and integers for counts.",
    ),
});
/** updateInput replaces only an explicitly named old value. */
export const updateInput = quad.extend({ previousObject: term.optional() });
/** deleteInput identifies one exact quad. */
export const deleteInput = quad;
/** dropInput identifies a world to soft-delete. */
export const dropInput = z.strictObject({ worldId });
/** changeSchema validates the stored operation again on confirmation. */
export const changeSchema = z.discriminatedUnion("kind", [
  createInput.extend({ kind: z.literal("create") }),
  updateInput.extend({ kind: z.literal("update") }),
  deleteInput.extend({ kind: z.literal("delete") }),
  dropInput.extend({ kind: z.literal("drop") }),
]);
/** Change captures all arguments accepted at preparation. */
export type Change = z.output<typeof changeSchema>;

/** shapes serializes the exact schema shown at preview and imported at creation. */
export function shapes(input: z.output<typeof createInput>) {
  return (input.schema ?? []).map(({ subject, predicate, object }) => {
    const value =
      typeof object === "number"
        ? `"${object}"^^<http://www.w3.org/2001/XMLSchema#integer>`
        : typeof object === "string"
          ? JSON.stringify(object)
          : `<${object.iri}>`;
    return `<${subject}> <${predicate}> ${value} <https://wazoo.dev/ns/worlds#shapes> .`;
  });
}
