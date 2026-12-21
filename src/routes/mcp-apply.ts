import { importWorld } from "@wazootech/worlds-client";
import { worldsAdminClient } from "../lib/worlds-client";
import { worldsApiToolError } from "../lib/mcp-result";
import type { Context } from "hono";
import * as z from "zod/v4";
import type { AppEnv } from "../env";
import { db } from "../lib/db";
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
  const result = preview.parse(await callWorld(deps, id, "mcp", { change }));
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
  const id = z.object({ world: z.object({ id: worldId }) }).parse(result)
    .world.id;
  if (input.description)
    await db(deps.env)
      .prepare(
        "INSERT INTO mcp_world_descriptions(world_id,description) VALUES(?,?)",
      )
      .bind(id, input.description)
      .run();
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
  if (!revision || updated !== row.update_time)
    throw new Error("World changed. Prepare a new preview.");
  const result = await callWorld(
    deps,
    id,
    "mcp",
    { change, revision },
    "data:write",
  );
  if (change.kind === "drop") {
    const { deletedAt, expireAt } = z
      .object({ deletedAt: z.string(), expireAt: z.string() })
      .parse(result);
    await db(deps.env)
      .prepare(
        "UPDATE worlds SET state='deleted', purge_status='pending',delete_time=?,expire_time=?,update_time=? WHERE user_uid=? AND world_id=?",
      )
      .bind(deletedAt, expireAt, deletedAt, deps.userUid, id)
      .run();
  }
  await markApplied(deps, hash, id);
  return result;
}
