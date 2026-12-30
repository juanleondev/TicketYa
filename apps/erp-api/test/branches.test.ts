import { afterEach, describe, expect, it } from "vitest";
import { systemBranches } from "../src/lib/branch-access";
import { inTransaction } from "../src/lib/transaction";
import {
  branchBlockers,
  createBranch,
  holdActiveBranch,
  holdActiveWarehouse,
  updateBranch,
} from "../src/services/branches";
import { createWarehouse, updateWarehouse, warehouseBlockers } from "../src/services/warehouses";
import { createTenant, useDb, writeAs } from "./helpers";

const db = useDb();

async function twoBranches() {
  const { tenantId } = await createTenant(db);
  const add = (name: string, establishmentCode: string) =>
    writeAs(db, tenantId, (w) => createBranch(w, { name, establishmentCode }));
  return { tenantId, first: await add("A", "0000"), second: await add("B", "0001") };
}

const [ofBranches, ofWarehouses] = [[...branchBlockers], [...warehouseBlockers]];
const restoreBlockers = () => {
  branchBlockers.splice(0, branchBlockers.length, ...ofBranches);
  warehouseBlockers.splice(0, warehouseBlockers.length, ...ofWarehouses);
};
afterEach(() => {
  restoreBlockers();
});

describe("deactivating", () => {
  it("is refused to a branch with something pending, and only to that one", async () => {
    const { tenantId, first, second } = await twoBranches();
    branchBlockers.push(async (_tx, tenant, id) => (tenant === tenantId && id === first.id ? "Tiene stock." : null));
    const deactivate = (id: string) => writeAs(db, tenantId, (w) => updateBranch(w, id, { active: false }));
    await expect(deactivate(first.id)).rejects.toMatchObject({ status: 409, message: "Tiene stock." });
    expect(await writeAs(db, tenantId, (w) => updateBranch(w, first.id, { name: "C" }))).toMatchObject({
      active: true,
    });
    expect(await deactivate(second.id)).toMatchObject({ active: false });
  });

  it("is refused to a warehouse with stock, and to its branch", async () => {
    const { tenantId, first } = await twoBranches();
    const { id } = await writeAs(db, tenantId, (w) => createWarehouse(w, { branchId: first.id, name: "Patio" }));
    warehouseBlockers.push(async () => "Tiene stock.");
    const refused = { status: 409, message: "Tiene stock." };
    await expect(writeAs(db, tenantId, (w) => updateWarehouse(w, id, { active: false }))).rejects.toMatchObject(
      refused,
    );
    await expect(writeAs(db, tenantId, (w) => updateBranch(w, first.id, { active: false }))).rejects.toMatchObject(
      refused,
    );
    restoreBlockers();
    const hold = () => inTransaction(db, (tx) => holdActiveWarehouse({ tx, tenantId, branches: systemBranches() }, id));
    expect(await hold()).toMatchObject({ id });
    await writeAs(db, tenantId, (w) => updateWarehouse(w, id, { active: false }));
    await expect(hold()).rejects.toMatchObject({ status: 409 });
  });

  it("waits for whoever is using the branch, and nobody can use it afterwards", async () => {
    const { tenantId, first } = await twoBranches();
    const events: string[] = [];
    let deactivation: Promise<unknown> | undefined;
    await inTransaction(db, async (tx) => {
      await holdActiveBranch({ tx, tenantId, branches: systemBranches() }, first.id);
      deactivation = writeAs(db, tenantId, (w) => updateBranch(w, first.id, { active: false })).then(() =>
        events.push("deactivated"),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      events.push("used");
    });
    await deactivation;
    expect(events).toEqual(["used", "deactivated"]);
    const late = inTransaction(db, (tx) => holdActiveBranch({ tx, tenantId, branches: systemBranches() }, first.id));
    await expect(late).rejects.toMatchObject({ status: 409 });
  });
});
