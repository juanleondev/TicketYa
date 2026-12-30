import { expect, it, vi } from "vitest";

vi.mock("../local-db", () => ({ localDb: {} }));
vi.mock("../api", () => ({}));
vi.mock("./sync-engine", () => ({}));

import { type DocumentAnswer, waitForDocument } from "./document-print";

const ready = { status: "ready", document: { series: "B001" } } as unknown as DocumentAnswer;
const times = { waitMs: 100, retryMs: 10 };
const answers = (...list: DocumentAnswer[]) => {
  let asked = 0;
  const ask = vi.fn(async () => list[Math.min(asked++, list.length - 1)] as DocumentAnswer);
  return ask;
};
const wait = (ask: () => Promise<DocumentAnswer>, signal = new AbortController().signal) =>
  waitForDocument(ask, signal, times);

it("asks until it is ready, also when the ERP failed once", async () => {
  const ask = answers({ status: "pending" }, { status: "unavailable" }, ready);
  expect(await wait(ask)).toBe(ready);
  expect(ask).toHaveBeenCalledTimes(3);
});

it("stops at once when it will not come", async () => {
  const refused: DocumentAnswer = { status: "refused", reason: "No se pudo emitir." };
  for (const [answer, expected] of [
    [refused, refused],
    [{ status: "offline" }, null],
  ] as const) {
    const ask = answers(answer);
    expect(await wait(ask)).toEqual(expected);
    expect(ask).toHaveBeenCalledTimes(1);
  }
});

it("does not wait forever", async () => {
  const start = Date.now();
  expect(await wait(answers({ status: "pending" }))).toBeNull();
  expect(Date.now() - start).toBeLessThan(500);
});

it("an answer that comes after closing is not printed", async () => {
  const controller = new AbortController();
  const ask = async () => {
    controller.abort();
    return ready;
  };
  expect(await wait(ask, controller.signal)).toBeNull();
});
