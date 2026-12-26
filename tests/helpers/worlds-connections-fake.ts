import { createHash } from "node:crypto";
import type { FakeCloudflareApi } from "./cloudflare-api-fake";
import { reply } from "./cloudflare-fake";

type Connection = {
  id: string;
  state: "prepared" | "active" | "blocked" | "disconnected";
  account: string;
  name: string;
  /** The newest key is last. The name of a Worker belongs to its key. */
  keys: { key: string; workerName: string }[];
  address?: string;
  /** Whether a database ever had this connection's ID in it. */
  used?: boolean;
  /** Whether the ID is a new one, which no database has yet. */
  unclaimed?: boolean;
  /** Names the database in use. Another one after starting empty. */
  storageId?: string;
  worlds: string[];
  /** Given up, until that is confirmed. */
  removed: string[];
  /** Workers of replaced keys, until their deletion is confirmed. */
  replaced: string[];
  /** What the Worker said at the last activation. */
  version?: string;
  vectors?: boolean;
};

const no = (status: number, code: string) =>
  reply({ error: { code, message: code } }, status);

/**
 * A fake of worlds-api's setup API (docs/connector-setup-api.md in worlds-api).
 * It looks into the fake Cloudflare instead of asking a real Worker.
 */
export class FakeWorldsConnections {
  connections: Connection[] = [];
  latestVersion = "0.1.0";
  /** How many activations still find that the address is dead. */
  unreachable = 0;
  /** How many activations the Worker from before the last upload still answers. */
  oldAnswers = 0;
  down = false;
  /** What a check finds, when not what the fake Cloudflare has. */
  checkCode: string | null = null;
  /** What the databases have that isn't ours. */
  objects: string[] = [];
  /** Whether the account was deleted. */
  deleted = false;
  /** Set to make the next prepare wait until it is called. */
  slowPrepare: { release: () => void } | null = null;

  /** Whether worlds-api lacks its secret for the keys. */
  notConfigured = false;
  /** Fails the confirmation of given-up worlds. */
  failConfirm = false;
  /** Makes a change to a connection, but loses the answer. */
  loseAnswer = false;
  /** Gives up the worlds, but fails before the new database is ours. */
  failClaim = false;
  /** Old Workers to name, when not the right ones. */
  named: string[] | null = null;

  constructor(private readonly cloudflare: FakeCloudflareApi) {}

  async handle(req: Request, url: URL): Promise<Response> {
    if (this.down) return no(503, "UNAVAILABLE");
    const [, id, action] = url.pathname
      .replace(/^\/admin\/namespaces\/[^/]+\/connections/, "")
      .split("/");
    const body = (req.method === "POST" ? await req.json() : {}) as Record<
      string,
      never
    >;
    if (!id && req.method === "GET") {
      return reply({ connections: this.connections.map((c) => this.show(c)) });
    }
    if (!id) {
      const slow = this.slowPrepare;
      if (slow) await new Promise<void>((done) => (slow.release = done));
      if (this.notConfigured) return no(503, "CONNECTIONS_NOT_CONFIGURED");
      if (this.deleted) return no(410, "NAMESPACE_DELETED");
      return this.prepare(body.cloudflareAccountId, body.replaceKey);
    }
    const connection = this.connections.find((c) => c.id === id);
    if (!connection) return no(404, "CONNECTION_NOT_FOUND");
    if (action === "activate") {
      const { removedWorldIds } = body as { removedWorldIds?: string[] };
      if (removedWorldIds && this.failConfirm) return no(503, "UNAVAILABLE");
      const answer = this.activate(
        connection,
        body.address,
        body.deletedWorkers,
      );
      if (!answer.ok || !removedWorldIds) return answer;
      connection.removed = connection.removed.filter(
        (id) => !removedWorldIds.includes(id),
      );
      return reply({ connection: this.show(connection) });
    }
    if (action === "start-empty") {
      const { address, lostWorlds } = body;
      const answer = this.startEmpty(connection, address, lostWorlds);
      return this.loseAnswer ? new Response("", { status: 522 }) : answer;
    }
    if (req.method === "DELETE") {
      connection.state = "disconnected";
      connection.replaced.push(...connection.keys.map((k) => k.workerName));
      connection.keys = [];
      if (this.loseAnswer) return new Response("", { status: 522 });
      return reply({ connection: this.show(connection) });
    }
    // Like the real one, it doesn't check an account that is disconnected.
    if (connection.state === "disconnected") {
      return reply({ connection: this.show(connection) });
    }
    const code = this.checkCode ?? this.problem(connection);
    const check = code
      ? { ok: false, code, objects: this.objects }
      : { ok: true, databaseBytes: 4096 };
    return reply({ connection: { ...this.show(connection), check } });
  }

  /** Deletes everything, as the end of an account does. */
  erase(): void {
    this.deleted = true;
    this.connections = [];
  }

  private worker(c: Connection) {
    return this.cloudflare.scripts.get(c.keys.at(-1)?.workerName ?? "");
  }

  private show(c: Connection) {
    return {
      id: c.id,
      state: c.state,
      cloudflareAccountId: c.account,
      version: c.version,
      latestVersion: this.latestVersion,
      vectors: c.vectors,
      storageId: c.storageId,
      worlds: c.worlds.length,
      removedWorldIds: c.removed,
      oldWorkers: this.named ?? c.replaced,
    };
  }

  private prepare(account: string, replaceKey: boolean): Response {
    const others = this.connections.filter((c) => c.account !== account);
    if (others.some((c) => c.state !== "disconnected")) {
      return no(409, "CONNECTION_EXISTS");
    }
    if (others.some((c) => c.worlds.length > 0)) {
      return no(409, "WORLDS_IN_OTHER_ACCOUNT");
    }
    let c = this.connections.find((one) => one.account === account);
    if (!c) {
      const id = `con_${crypto.randomUUID().slice(0, 8)}`;
      const name = `wazoo-${crypto.randomUUID().slice(0, 8)}`;
      c = {
        id,
        name,
        account,
        state: "prepared",
        keys: [],
        worlds: [],
        replaced: [],
        removed: [],
      };
      this.connections.push(c);
    }
    if (c.state === "disconnected") c.state = "prepared";
    if (c.keys.length === 0 || (replaceKey && c.keys.length === 1)) {
      const workerName = `wazoo-${crypto.randomUUID().slice(0, 8)}`;
      c.keys.push({ key: crypto.randomUUID(), workerName });
    }
    const content = `export default "${this.latestVersion}"`;
    return reply({
      connection: this.show(c),
      name: c.name,
      workerName: c.keys.at(-1)!.workerName,
      keys: JSON.stringify([c.keys.at(-1)!.key]),
      worker: {
        file: "connector.js",
        content,
        sha256: createHash("sha256").update(content).digest("hex"),
        version: this.latestVersion,
        compatibilityDate: "2026-07-18",
      },
    });
  }

  private boundDatabase(c: Connection) {
    const worker = this.worker(c);
    const id = worker?.metadata.bindings.find((b) => b.name === "DB")?.id;
    return this.cloudflare.databases.find(({ uuid }) => uuid === id);
  }

  private problem(c: Connection): string | null {
    const worker = this.worker(c);
    if (!worker?.subdomain?.enabled) return "CONNECTOR_UNREACHABLE";
    const keys = worker.metadata.bindings.find((b) => b.name === "KEYS")?.text;
    if (!keys?.includes(c.keys.at(-1)?.key ?? "none"))
      return "CONNECTOR_REFUSED";
    const database = this.boundDatabase(c);
    if (!database) return "CONNECTOR_UNREACHABLE";
    // Like the real one, it goes by the ID in the database.
    const { storageId } = database;
    if (storageId && storageId !== c.storageId) return "DATABASE_MISMATCH";
    if (!storageId && c.used) return "DATABASE_LOST";
    return this.objects.length > 0 ? "DATABASE_CHANGED" : null;
  }

  private activate(
    c: Connection,
    address: string,
    deleted: string[] = [],
  ): Response {
    if (this.unreachable > 0) {
      this.unreachable--;
      return no(502, "CONNECTOR_UNREACHABLE");
    }
    const code = this.problem(c);
    if (code && code !== "DATABASE_CHANGED")
      return no(code.startsWith("DATABASE") ? 409 : 502, code);
    c.state = code ? "blocked" : "active";
    c.address = address;
    c.storageId ??= crypto.randomUUID();
    this.boundDatabase(c)!.storageId = c.storageId;
    c.used = true;
    c.unclaimed = false;
    c.replaced.push(...c.keys.slice(0, -1).map((k) => k.workerName));
    c.replaced = c.replaced.filter((name) => !deleted.includes(name));
    c.keys = c.keys.slice(-1);
    if (c.version && this.oldAnswers > 0) this.oldAnswers--;
    else {
      const { bindings } = this.worker(c)!.metadata;
      c.version = this.latestVersion;
      c.vectors = bindings.some((b) => b.name === "VECTORS");
    }
    return reply({ connection: this.show(c) });
  }

  private startEmpty(c: Connection, address: string, lost: number): Response {
    const lostNow = this.problem(c) === "DATABASE_LOST";
    if (c.removed.length > 0 && !lostNow) {
      return reply({ connection: this.show(c), removedWorldIds: c.removed });
    }
    if (this.problem(c) === "DATABASE_MISMATCH") {
      return no(409, "DATABASE_MISMATCH");
    }
    if (!lostNow) return no(409, "DATABASE_NOT_LOST");
    if (lost !== c.worlds.length) return no(409, "LOST_WORLDS_CHANGED");
    // A repeat after a failure keeps the new one.
    if (!c.unclaimed) c.storageId = crypto.randomUUID();
    c.unclaimed = true;
    c.removed.push(...c.worlds.splice(0));
    if (this.failClaim) return no(502, "CONNECTOR_UNREACHABLE");
    c.used = false;
    this.activate(c, address);
    return reply({ connection: this.show(c), removedWorldIds: c.removed });
  }
}
