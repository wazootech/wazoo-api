import { importWorld } from "@wazootech/worlds-client";
import { worldsAdminClient } from "../lib/worlds-client";
import { worldsApiToolError } from "../lib/mcp-result";
import type { Context } from "hono";
import * as z from "zod/v4";
import type { AppEnv } from "../env";
import { quotaStatus } from "../lib/quota";
import { isAdmin } from "../lib/http";
import { applyDrop, reconcileDrop, saveDescription } from "./mcp-lifecycle";
import { worldId } from "../lib/schemas";
import { callWorld } from "../lib/mcp-call";
import { changeSchema, shapes, type Change } from "../lib/mcp-change";
import {
  savePreview,
  claimPreview,
  markApplied,
  type WriteDeps,
} from "../lib/mcp-tokens";
import { worldForUser } from "./worlds/shared";
import { provisionWorld } from "./worlds/create";

type Ctx = Context<AppEnv>;
const preview = z
  .object({
    revision: z.string().min(1),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    violations: z.array(z.unknown()),
  })
  .passthrough();
async function owned(c: Ctx, deps: WriteDeps, id: string) {
  const row = await worldForUser(c, deps.userUid, id);
  if (row?.state !== "active") throw new Error("World not found");
  return row;
}

/** prepare previews the change with no data-plane write authority. */
export async function prepare(c: Ctx, deps: WriteDeps, input: Change) {
  if (input.kind === "create") {
    if (
      !isAdmin(c) &&
      (await quotaStatus(c, deps.userUid)).state === "THROTTLED"
    )
      throw new Error("User has reached the alpha World limit");
    const added = shapes(input);
    if (JSON.stringify(input).length > 48000)
      throw new Error("Schema too large");
    return {
      change: input,
      added,
      removed: [],
      violations: [],
      ...(await savePreview(deps, null, { input })),
    };
  }
  const { worldId: id, ...change } = input;
  const row = await owned(c, deps, id);
  let response: unknown;
  try {
    response = await callWorld(deps, id, "mcp", { change });
  } catch (error) {
    const deletion =
      change.kind === "drop" &&
      (await reconcileDrop(deps, id, row.update_time));
    if (!deletion) throw error;
    return {
      worldId: id,
      name: row.display_name,
      ...deletion,
      message: "This world was already deleted. No confirmation is needed.",
    };
  }
  const result = preview.parse(response);
  const { revision, ...delta } = result;
  const details = { worldId: id, name: row.display_name, change, ...delta };
  if (result.violations.length) return { ...details, blocked: true };
  return {
    ...details,
    ...(await savePreview(deps, id, {
      input,
      revision,
      updated: row.update_time,
    })),
  };
}

async function create(
  c: Ctx,
  deps: WriteDeps,
  input: Extract<Change, { kind: "create" }>,
) {
  const res: Response = await provisionWorld(
    c,
    { displayName: input.name, region: "auto" },
    async (id, provisioningToken) => {
      // The platform row does not exist until provisioning succeeds.
      const data = shapes(input);
      if (!data.length) return;
      const response = await importWorld({
        client: worldsAdminClient(deps.env),
        auth: provisioningToken,
        path: { worldId: id },
        body: {
          data: data.join("\n"),
          contentType: "application/n-quads",
          source: "mcp",
        },
      });
      if (response.error)
        throw worldsApiToolError(response, "Schema import failed");
    },
  );
  const result = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(result));
  const { world } = z
    .object({ world: z.object({ id: worldId }).passthrough() })
    .parse(result);
  const id = world.id;
  if (
    input.description &&
    !(await saveDescription(deps, id, input.description))
  ) {
    return {
      id,
      result: {
        world,
        warning: "World created, but its description could not be saved.",
      },
    };
  }
  return { id, result };
}

/** confirm accepts only the opaque token and never repeats an attempted write. */
export async function confirm(c: Ctx, deps: WriteDeps, token: string) {
  const { payload, hash } = await claimPreview(deps, token);
  const { input, revision, updated } = z
    .object({
      input: changeSchema,
      revision: z.string().optional(),
      updated: z.string().optional(),
    })
    .parse(payload);
  if (input.kind === "create") {
    const { id, result } = await create(c, deps, input);
    await markApplied(deps, hash, id);
    return result;
  }
  const { worldId: id, ...change } = input;
  const row = await owned(c, deps, id);
  if (!revision || !updated || updated !== row.update_time)
    throw new Error("World changed. Prepare a new preview.");
  const result =
    change.kind === "drop"
      ? await applyDrop(deps, id, revision, row.update_time)
      : await callWorld(deps, id, "mcp", { change, revision }, "data:write");
  await markApplied(deps, hash, id);
  return result;
}
