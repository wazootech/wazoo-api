import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWorldsHarness } from "./helpers/worlds-harness";

const send = vi.fn();
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));
const { default: worker } = await import("../src/worker");

const h = useWorldsHarness();
const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse("2027-01-01T00:00:00Z");
let percent: number;
let status: number;

beforeEach(async () => {
  await h.env.DB.prepare("DELETE FROM rate_limit_entries").run();
  status = 200;
  send.mockReset().mockResolvedValue({ data: { id: "1" }, error: null });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      expect(url).toMatch(/\/admin\/database-size$/);
      expect(init.headers.authorization).toMatch(/^Bearer ./);
      const body = { bytes: percent * 1e8, maxBytes: 1e10 };
      return new Response(JSON.stringify(body), { status });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function run(at: number, day = 0, email: string | undefined = "a@b.c") {
  percent = at;
  vi.useFakeTimers({ now: START + day * DAY_MS, toFake: ["Date"] });
  await worker.scheduled({}, { ...h.env, ALERT_EMAIL: email });
}
const subjects = () => send.mock.calls.map(([mail]) => mail.subject);

it("emails once past 10%, once past 50%, and again while it stays", async () => {
  await run(9.9);
  expect(send).not.toHaveBeenCalled();
  await run(10);
  await run(12, 1);
  expect(subjects()).toEqual(["Worlds database is over 10% full"]);
  expect(send.mock.calls[0]![0]).toMatchObject({ to: "a@b.c" });
  await run(50, 2);
  await run(51, 2.5);
  expect(subjects().slice(1)).toEqual(["Worlds database is over 50% full"]);
  await run(51, 3.1);
  await run(12, 8);
  expect(subjects().slice(2)).toEqual([
    "Worlds database is over 50% full",
    "Worlds database is over 10% full",
  ]);
});

it("fails and tries again when the email isn't sent", async () => {
  send.mockResolvedValueOnce({ data: null, error: { name: "invalid_key" } });
  await expect(run(20)).rejects.toThrow("invalid_key");
  await run(20);
  expect(send).toHaveBeenCalledTimes(2);
});

it("fails when it can't read the size", async () => {
  status = 500;
  await expect(run(20)).rejects.toThrow("500");
  expect(send).not.toHaveBeenCalled();
});

it("does nothing where no address is set", async () => {
  await run(60, 0, "");
  expect(send).not.toHaveBeenCalled();
});
