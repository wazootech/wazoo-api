import { worldId as worldIdSchema } from "../lib/schemas";
import * as z from "zod/v4";

/** provenanceInput follows the Worlds API provenance request and adds the target world. */
export const provenanceInput = z.object({
  worldId: worldIdSchema.describe("World ID"),
  subject: z.string().min(1).describe("Subject IRI"),
  predicate: z
    .string()
    .min(1)
    .optional()
    .describe("Restrict to this predicate IRI"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum records (default 20)"),
});
