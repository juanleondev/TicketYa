import { type Database, schema } from "@ticketya/db";
import type { Voucher, VoucherContentType, VoucherSource } from "@ticketya/shared";
import { and, desc, eq, gt } from "drizzle-orm";
import { fail } from "../lib/errors";
import type { Bindings } from "../types";

const { paymentVoucher } = schema;

const INBOX_LIMIT = 10;

/** R2 key of a payment voucher photo. */
export const voucherKey = (tenantId: string, id: string) => `tenants/${tenantId}/vouchers/${id}`;

/** Image type from the file's first bytes; the browser-supplied type is not trusted. */
export function sniffImageType(bytes: Uint8Array): VoucherContentType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

function toVoucher(row: { id: string; source: VoucherSource; createdAt: Date }): Voucher {
  return { id: row.id, source: row.source, createdAt: row.createdAt.toISOString() };
}

/**
 * Stores a voucher photo in R2. Idempotent by id, so devices can retry an
 * upload: a voucher already stored for the same register is returned as is.
 */
export async function storeVoucher(
  env: Pick<Bindings, "FILES">,
  db: Database,
  input: { tenantId: string; registerId: string; id: string; source: VoucherSource; file: File },
): Promise<Voucher> {
  const existing = await db.query.paymentVoucher.findFirst({
    where: eq(paymentVoucher.id, input.id),
    columns: { id: true, tenantId: true, registerId: true, source: true, createdAt: true },
  });
  if (existing) {
    if (existing.tenantId !== input.tenantId || existing.registerId !== input.registerId) {
      fail(409, "El comprobante ya existe.");
    }
    return toVoucher(existing);
  }

  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const contentType = sniffImageType(bytes);
  if (!contentType) fail(400, "La foto del comprobante debe ser una imagen JPEG, PNG o WebP.");

  const fileKey = voucherKey(input.tenantId, input.id);
  await env.FILES.put(fileKey, bytes, { httpMetadata: { contentType } });
  const createdAt = new Date();
  await db
    .insert(paymentVoucher)
    .values({
      id: input.id,
      tenantId: input.tenantId,
      registerId: input.registerId,
      source: input.source,
      fileKey,
      contentType,
      size: bytes.byteLength,
      createdAt,
    })
    // Two concurrent retries of the same upload: the object is the same, keep the first row.
    .onConflictDoNothing();
  return toVoucher({ id: input.id, source: input.source, createdAt });
}

/** Photos the linked phone sent to a register after `since`, newest first. */
export async function listPhoneVouchers(
  db: Database,
  tenantId: string,
  registerId: string,
  since: Date,
): Promise<Voucher[]> {
  const rows = await db
    .select({ id: paymentVoucher.id, source: paymentVoucher.source, createdAt: paymentVoucher.createdAt })
    .from(paymentVoucher)
    .where(
      and(
        eq(paymentVoucher.tenantId, tenantId),
        eq(paymentVoucher.registerId, registerId),
        eq(paymentVoucher.source, "phone"),
        gt(paymentVoucher.createdAt, since),
      ),
    )
    .orderBy(desc(paymentVoucher.createdAt))
    .limit(INBOX_LIMIT);
  return rows.map(toVoucher);
}

/** The photo as a response body. With `registerId`, only that register's vouchers are found. */
export async function getVoucherFile(
  env: Pick<Bindings, "FILES">,
  db: Database,
  tenantId: string,
  id: string,
  registerId?: string,
): Promise<{ body: ReadableStream; contentType: string }> {
  const conditions = [eq(paymentVoucher.tenantId, tenantId), eq(paymentVoucher.id, id)];
  if (registerId) conditions.push(eq(paymentVoucher.registerId, registerId));
  const row = await db.query.paymentVoucher.findFirst({
    where: and(...conditions),
    columns: { fileKey: true, contentType: true },
  });
  if (!row) fail(404, "Comprobante no encontrado.");
  const object = await env.FILES.get(row.fileKey);
  if (!object) fail(404, "Comprobante no encontrado.");
  return { body: object.body, contentType: row.contentType };
}
