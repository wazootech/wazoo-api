import { reply, type Account } from "./cloudflare-fake";

type Database = {
  uuid: string;
  name: string;
  created_at: string;
  /** The ID in its table wazoo_connection, if it has one. */
  storageId?: string;
};
type Script = {
  metadata: {
    main_module: string;
    bindings: Record<string, string>[];
    tags?: string[];
    observability?: { enabled: boolean };
  };
  code: string;
  subdomain?: { enabled: boolean; previews_enabled: boolean };
};

const ok = (result: unknown, total = 0) =>
  reply({ success: true, result, result_info: { total_count: total } });
const no = (status: number, code: number, message = "not found") =>
  reply({ success: false, errors: [{ code, message }] }, status);

/** A fake of the parts of Cloudflare's API that a setup uses. */
export class FakeCloudflareApi {
  subdomain: string | null = "example";
  databases: Database[] = [];
  indexes = new Map<string, { description?: string; metadata: string[] }>();
  scripts = new Map<string, Script>();
  /** A call that gets no answer until `resume`, but is done then. */
  hangs: RegExp | null = null;
  resume = () => {};
  /** Every change that was asked for. */
  changes: string[] = [];
  /** Fails a call. "after" does what was asked first, as a lost answer would. */
  failure: { on: RegExp; answer: Response | null; after?: boolean } | null =
    null;

  async handle(req: Request, url: URL, accounts: Account[]): Promise<Response> {
    const path = url.pathname.replace("/client/v4", "");
    const call = `${req.method} ${path}`;
    if (req.method !== "GET") this.changes.push(call);
    if (this.hangs?.test(call)) {
      await new Promise<void>((resolve) => (this.resume = resolve));
    }
    if (path === "/accounts") return ok(accounts, accounts.length);
    if (!accounts.some(({ id }) => path.startsWith(`/accounts/${id}/`))) {
      return no(403, 10000, "Authentication error");
    }
    const fail = this.failure?.on.test(call) ? this.failure : null;
    if (fail) this.failure = null;
    if (!fail || fail.after) {
      const answer = await this.answer(req, url, path.split("/").slice(3));
      if (!fail) return answer;
    }
    if (fail?.answer) return fail.answer;
    throw new TypeError("connection lost");
  }

  private async answer(
    req: Request,
    url: URL,
    [product, ...rest]: string[],
  ): Promise<Response> {
    if (product === "d1") return this.d1(req, url);
    if (product === "vectorize") return this.vectorize(req, rest.slice(2));
    if (rest[0] === "subdomain") {
      return this.subdomain
        ? ok({ subdomain: this.subdomain })
        : no(404, 10007, "You need a workers.dev subdomain");
    }
    return this.script(req, rest[1]!, rest[2]);
  }

  private async d1(req: Request, url: URL): Promise<Response> {
    if (req.method === "GET") {
      const part = url.searchParams.get("name") ?? "";
      return ok(this.databases.filter(({ name }) => name.includes(part)));
    }
    if (url.pathname.endsWith("/query")) {
      const asked = this.databases.find(({ uuid }) =>
        url.pathname.includes(`/${uuid}/`),
      );
      return asked?.storageId
        ? ok([{ results: [{ id: asked.storageId }], success: true }])
        : no(400, 7500, "no such table: wazoo_connection: SQLITE_ERROR");
    }
    const { name } = (await req.json()) as { name: string };
    if (this.databases.some((database) => database.name === name)) {
      return no(400, 7502, "a database with that name already exists");
    }
    const uuid = crypto.randomUUID();
    const database = { uuid, name, created_at: new Date().toISOString() };
    this.databases.push(database);
    return ok(database);
  }

  private async vectorize(
    req: Request,
    [name, part, action]: string[],
  ): Promise<Response> {
    const body = req.method === "POST" ? await req.json() : {};
    if (!name) {
      const { name: created, description } = body as Record<string, string>;
      this.indexes.set(created!, { description, metadata: [] });
      return ok({});
    }
    const index = this.indexes.get(name);
    if (!index) return no(404, 3000);
    if (part && action === "create") {
      index.metadata.push((body as { propertyName: string }).propertyName);
      return ok({ mutationId: "m" });
    }
    if (!part) return ok({ name, description: index.description });
    const names = index.metadata.map((propertyName) => ({ propertyName }));
    return ok({ metadataIndexes: names });
  }

  private async script(
    req: Request,
    name: string,
    part?: string,
  ): Promise<Response> {
    const script = this.scripts.get(name);
    if (req.method === "PUT") {
      const form = await req.formData();
      const metadata = JSON.parse(
        await (form.get("metadata") as Blob).text(),
      ) as Script["metadata"];
      const code = await (form.get(metadata.main_module) as Blob).text();
      this.scripts.set(name, { ...script, metadata, code });
      return ok({});
    }
    if (!script) return no(404, 10007, "This Worker does not exist");
    if (req.method === "DELETE") {
      this.scripts.delete(name);
      return ok(null);
    }
    if (part === "settings") return ok({ tags: script.metadata.tags ?? null });
    script.subdomain = (await req.json()) as Script["subdomain"];
    return ok(script.subdomain);
  }
}
