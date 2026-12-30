import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { seal, unseal } from "../src/lib/secrets";

const env = { ERP_SECRETS_KEY: randomBytes(32).toString("base64") };
const value = { password: "clave-ñ-secreta" };

describe("secrets", () => {
  it("opens only with the same key, tenant and use", async () => {
    const sealed = await seal(env, "t1", "use", value);
    expect(await unseal(env, "t1", "use", sealed)).toEqual(value);
    await expect(unseal(env, "t2", "use", sealed)).rejects.toThrow();
    await expect(unseal(env, "t1", "other", sealed)).rejects.toThrow();
    const other = { ERP_SECRETS_KEY: randomBytes(32).toString("base64") };
    await expect(unseal(other, "t1", "use", sealed)).rejects.toThrow();
  });

  it("notices any change, and never gives the same twice", async () => {
    const sealed = await seal(env, "t1", "use", value);
    expect(sealed.toString("latin1")).not.toContain("secreta");
    expect(sealed.equals(await seal(env, "t1", "use", value))).toBe(false);
    for (const position of [0, 5, sealed.length - 1]) {
      const changed = Buffer.from(sealed);
      changed[position] = (changed[position] ?? 0) ^ 1;
      await expect(unseal(env, "t1", "use", changed)).rejects.toThrow();
    }
  });

  it.each([undefined, "", "corta", randomBytes(16).toString("base64")])(
    "refuses to save with the key %s",
    async (key) => {
      await expect(seal({ ERP_SECRETS_KEY: key }, "t1", "use", value)).rejects.toMatchObject({ status: 503 });
    },
  );
});
