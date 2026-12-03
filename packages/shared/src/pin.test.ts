import { describe, expect, it } from "vitest";
import { hashPin, PIN_HASH_ITERATIONS, verifyPin } from "./pin";

describe("hashPin", () => {
  it("encodes scheme, iterations, a 16-byte salt and a 32-byte hash", async () => {
    const encoded = await hashPin("1234");
    const [scheme, iterations, salt, hash] = encoded.split("$");
    expect(scheme).toBe("pbkdf2");
    expect(Number(iterations)).toBe(PIN_HASH_ITERATIONS);
    expect(atob(salt ?? "")).toHaveLength(16);
    expect(atob(hash ?? "")).toHaveLength(32);
  });

  it("uses a random salt per hash", async () => {
    expect(await hashPin("123456")).not.toBe(await hashPin("123456"));
  });

  it.each(["123", "1234567", "12a4", ""])("rejects the invalid PIN %j", async (pin) => {
    await expect(hashPin(pin)).rejects.toThrow();
  });
});

describe("verifyPin", () => {
  it("accepts the right PIN and rejects a wrong one", async () => {
    const encoded = await hashPin("4821");
    expect(await verifyPin("4821", encoded)).toBe(true);
    expect(await verifyPin("4822", encoded)).toBe(false);
    expect(await verifyPin("48210", encoded)).toBe(false);
  });

  it("binds the hash to its iteration count", async () => {
    const encoded = await hashPin("2468");
    const [, , salt, hash] = encoded.split("$");
    expect(await verifyPin("2468", `pbkdf2$10000$${salt}$${hash}`)).toBe(false);
  });

  it.each([
    "",
    "plain",
    "bcrypt$20000$abc$def",
    "pbkdf2$abc$AAAA$AAAA",
    "pbkdf2$10$AAAA$AAAA",
    "pbkdf2$20000$***$AAAA",
    "pbkdf2$20000$AAAA$AAAA$extra",
  ])("returns false for the malformed hash %j", async (encoded) => {
    expect(await verifyPin("1234", encoded)).toBe(false);
  });

  it("returns false for an invalid PIN without throwing", async () => {
    expect(await verifyPin("12", await hashPin("1234"))).toBe(false);
  });
});
