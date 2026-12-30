import { describe, expect, it } from "vitest";
import { canRetryGuide, describeGuide, describeGuideAttempt, isUnsettledGuide } from "./guide-sending";

const TODAY = new Date("2026-12-30T15:00:00Z");
const guide = { lastDay: "2026-12-31", movesStock: true };

describe("describeGuide", () => {
  const say = (
    status: Parameters<typeof describeGuide>[0]["status"],
    more: Partial<typeof guide> = {},
    sending: Parameters<typeof describeGuide>[1] = "on",
    mayClose = false,
  ) => describeGuide({ ...guide, status, ...more }, sending, { mayRetry: true, mayClose }, TODAY);

  it("asks for another guide only when this one can no longer be accepted", () => {
    for (const status of ["rejected", "expired", "needs_fix"] as const) {
      expect(say(status).help).toMatch(/emite otra guía/i);
    }
    for (const status of ["pending", "sending", "processing", "unknown", "conflict"] as const) {
      expect(say(status).help).not.toMatch(/emite otra guía/i);
    }
    expect(say("processing", { lastDay: "2026-12-29" }).help).toContain("No emitas otra todavía");
    // SUNAT never got this one.
    expect(say("pending", { lastDay: "2026-12-29" }).help).toContain("Emite otra guía");
  });

  it("never asks for an adjustment: closing the guide brings its goods back", () => {
    for (const status of ["rejected", "expired", "needs_fix", "conflict"] as const) {
      expect(say(status).help).not.toMatch(/ajuste/i);
    }
  });

  it("warns about the stock only if the guide moved it", () => {
    expect(say("rejected").help).toContain("El dueño debe cerrar esta");
    expect(say("rejected", {}, "on", true).help).toContain("Ciérrala e indica dónde están los productos");
    expect(say("rejected", { movesStock: false }).help).not.toContain("cerrar");
    expect(say("unknown").help).not.toContain("cerrar");
  });

  it("does not promise to send it while nothing leaves", () => {
    expect(say("pending").help).toBe("Lo seguimos intentando. También puedes intentarlo ahora.");
    expect(say("pending", {}, "paused").help).toBe("Seguirá cuando se reanude el envío de guías.");
    expect(say("pending", {}, "not_ready").help).toBe("Seguirá cuando la conexión para enviar guías esté lista.");
  });
});

it("tries again only what is waiting, and only while guides are being sent", () => {
  type Args = Parameters<typeof canRetryGuide>;
  const retry = (status: Args[0]["status"], sending: Args[1] = "on", lastDay = guide.lastDay) =>
    canRetryGuide({ status, lastDay }, sending, TODAY);
  expect(retry("unknown")).toBe(true);
  expect(retry("unknown", "paused")).toBe(false);
  expect(retry("needs_fix")).toBe(false);
  // It would not be sent any more.
  expect(retry("pending", "on", "2026-12-29")).toBe(false);
  expect(retry("unknown", "on", "2026-12-29")).toBe(true);
});

it("says what each call got", () => {
  expect(describeGuideAttempt({ kind: "send", outcome: "processing" }).result).toBe(
    "SUNAT la recibió y la está revisando",
  );
  expect(describeGuideAttempt({ kind: "lookup", outcome: "processing" }).result).toBe(
    "SUNAT todavía la está revisando",
  );
  expect(describeGuideAttempt({ kind: "send", outcome: null }).result).toBe("Sin respuesta todavía");
});

it("an accepted guide has nothing to say", () => {
  expect(isUnsettledGuide("accepted")).toBe(false);
  expect(isUnsettledGuide("expired")).toBe(true);
});
