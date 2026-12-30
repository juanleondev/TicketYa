import { type Database, schema } from "@ticketya/erp-db";
import { newId } from "@ticketya/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { nextNumber } from "../lib/numbers";
import type { Write } from "../lib/write";
import type {
  Adjustment,
  AdjustmentDetail,
  AdjustmentListQuery,
  AdjustmentsResponse,
  CreateAdjustmentRequest,
  CreateAdjustmentResponse,
} from "../schemas/stock-adjustments";
import { holdActiveWarehouse } from "./branches";
import { describeLine, holdProducts, PRODUCT_NOT_FOUND, paddedCode } from "./products";
import { moveStock } from "./stock";

const { product, stockAdjustment, stockAdjustmentLine, warehouse } = schema;
type Reader = Pick<Database, "select">;

const selectAdjustments = (db: Reader) =>
  db
    .select({ row: stockAdjustment, warehouse: { id: warehouse.id, name: warehouse.name } })
    .from(stockAdjustment)
    .innerJoin(
      warehouse,
      and(eq(warehouse.tenantId, stockAdjustment.tenantId), eq(warehouse.id, stockAdjustment.warehouseId)),
    );
type Joined = Awaited<ReturnType<typeof selectAdjustments>>[number];

const toAdjustment = ({ row, warehouse }: Joined): Adjustment => ({
  id: row.id,
  number: row.number,
  branchId: row.branchId,
  warehouse,
  reason: row.reason,
  createdAt: row.createdAt.toISOString(),
  createdBy: row.createdBy,
});

/** The last one first. */
export async function listAdjustments(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { branchId, page, pageSize }: AdjustmentListQuery,
): Promise<AdjustmentsResponse> {
  const where = and(eq(stockAdjustment.tenantId, tenantId), branches.where(stockAdjustment.branchId, branchId));
  const [total, rows] = await Promise.all([
    db.$count(stockAdjustment, where),
    selectAdjustments(db)
      .where(where)
      .orderBy(desc(stockAdjustment.number))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, adjustments: rows.map(toAdjustment) };
}

export async function getAdjustment(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<AdjustmentDetail> {
  const [row] = await selectAdjustments(db).where(
    and(eq(stockAdjustment.tenantId, tenantId), eq(stockAdjustment.id, id), branches.where(stockAdjustment.branchId)),
  );
  if (!row) fail(404, "Ajuste no encontrado.");
  const lines = await db
    .select({ row: stockAdjustmentLine, code: product.code })
    .from(stockAdjustmentLine)
    .innerJoin(product, and(eq(product.tenantId, tenantId), eq(product.id, stockAdjustmentLine.productId)))
    .where(and(eq(stockAdjustmentLine.tenantId, tenantId), eq(stockAdjustmentLine.adjustmentId, id)))
    .orderBy(asc(stockAdjustmentLine.position));
  return {
    ...toAdjustment(row),
    lines: lines.map(({ row, code }) => ({
      id: row.id,
      product: { id: row.productId, code: paddedCode(code), name: row.productName, unit: row.unitName },
      quantity: row.quantity,
    })),
  };
}

export async function createAdjustment(w: Write, input: CreateAdjustmentRequest): Promise<CreateAdjustmentResponse> {
  const { tx, tenantId, userId, branches, audit } = w;
  const products = await holdProducts(
    tx,
    tenantId,
    input.lines.map((line) => line.productId),
    // What is left of a deactivated product can still be adjusted.
    { includeInactive: true },
  );
  if ([...products.values()].some((row) => row.deletedAt)) fail(404, PRODUCT_NOT_FOUND);
  const { branchId } = await holdActiveWarehouse(w, input.warehouseId);
  const id = newId();
  const lines = input.lines.map(({ productId, quantity }, index) => {
    const row = products.get(productId) ?? fail(404, PRODUCT_NOT_FOUND);
    const names = { productName: row.name, unitName: row.unit.name, code: row.code };
    return { ...names, tenantId, adjustmentId: id, position: index + 1, productId, quantity };
  });
  const { shortages } = await moveStock(
    w,
    { type: "adjustment", id },
    lines.map(({ position, productId, quantity }) => ({
      line: String(position),
      productId,
      warehouseId: input.warehouseId,
      reason: "adjustment",
      quantity,
    })),
  );
  const [row] = await tx
    .insert(stockAdjustment)
    .values({
      id,
      tenantId,
      number: await nextNumber(w, stockAdjustment),
      warehouseId: input.warehouseId,
      branchId,
      reason: input.reason,
      createdBy: userId,
    })
    .returning();
  await tx.insert(stockAdjustmentLine).values(lines);
  await audit({
    action: "stock_adjustment.created",
    entity: "stock_adjustment",
    entityId: id,
    after: { ...row, lines: lines.map(describeLine) },
  });
  return { adjustment: await getAdjustment(tx, tenantId, branches, id), shortages };
}
