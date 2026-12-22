import { expect, it } from "vitest";
import { useMcpTools } from "./helpers/mcp-tools";
import { state } from "./helpers/worlds-harness";

const { h, call, prepare, confirm } = useMcpTools();
const reads = [
  ["wazoo_search_worlds", { query: "notes" }],
  ["wazoo_sparql_query", { query: "ASK {}" }],
  ["wazoo_get_provenance", { subject: "urn:a" }],
] as const;

it.each(["suspended", "deleted", "unowned"])(
  "refuses every read tool on a world that is %s before minting a key",
  async (kind) => {
    const { token } = await prepare("wazoo_create_world", { name: "Guard" });
    expect((await confirm(token)).result.isError).toBeFalsy();
    const worldId = state.lastCreatedWorldId;
    if (kind === "unowned") {
      await h.env.DB.prepare(
        "INSERT INTO users(uid,email) VALUES('other','other@example.com')",
      ).run();
    }
    await h.env.DB.prepare(
      kind === "unowned"
        ? "UPDATE worlds SET user_uid='other' WHERE world_id=?"
        : `UPDATE worlds SET state='${kind}' WHERE world_id=?`,
    )
      .bind(worldId)
      .run();
    h.worldsApiMock.mockClear();
    for (const [name, args] of reads) {
      const { result } = await call(name, { worldId, ...args });
      expect(result.isError, name).toBe(true);
      expect(result.content[0].text).toBe("World not found");
    }
    expect(h.worldsApiMock).not.toHaveBeenCalled();
  },
);
