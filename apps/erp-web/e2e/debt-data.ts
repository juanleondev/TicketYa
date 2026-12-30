import { toLimaDateString } from "@ticketya/shared";
import { systemBranches } from "../../erp-api/src/lib/branch-access";
import { openDb } from "../../erp-api/src/lib/db";
import { inTransaction } from "../../erp-api/src/lib/transaction";
import { issueSalesDocument } from "../../erp-api/src/services/sales-documents";
import type { Tenant } from "./helpers";
import { openShop } from "./stock-data";

const DAY = 86_400_000;
export const daysAgo = (days: number) => toLimaDateString(Date.now() - days * DAY);
/** As the screens show it. */
export const shown = (day: string) => day.split("-").reverse().join("/");

export async function openShopWithCredit(tenant: Tenant) {
  const shop = await openShop(tenant);
  let documents = 2099999901;
  const addCustomer = async (name: string) => {
    const data = { docType: "ruc", docNumber: rucFrom(documents++), name, isCustomer: true };
    const credit = { paymentTermDays: 30, creditLimit: "100000" };
    const path = "/api/v1/parties";
    return (await tenant.write<{ party: { id: string; docNumber: string } }>("POST", path, { ...data, ...credit }))
      .party;
  };
  const sale = (customerId: string, total: string, more: object = {}) => ({
    ...{ branchId: shop.center.id, type: "factura", customerId, currency: "PEN" },
    lines: [{ description: "Servicio de corte", quantity: "1", unitPrice: total }],
    payment: { condition: "credit" },
    ...more,
  });
  const sell = async (...args: Parameters<typeof sale>) =>
    (await tenant.write<{ document: { id: string } }>("POST", "/api/v1/sales-documents", sale(...args))).document;
  /** The API only issues today: an old debt goes through the service, with the clock of that day. */
  const sellBefore = async (days: number, ...args: Parameters<typeof sale>) => {
    const { db, close } = connect();
    const { tenantId, userId } = { tenantId: tenant.id, userId: "ana" };
    const run = () =>
      inTransaction(db, (tx) =>
        issueSalesDocument(
          { tx, tenantId, userId, branches: systemBranches(), audit: async () => {} },
          sale(...args) as never,
        ),
      );
    try {
      return (await atThatTime(days, run)).document;
    } finally {
      await close();
    }
  };
  const collect = (customerId: string, documentId: string, amount: string, more: object = {}) =>
    tenant.write<{ collection: { id: string } }>("POST", "/api/v1/collections", {
      ...{ customerId, method: "transfer", documents: [{ documentId, amount }] },
      ...more,
    });
  /** What SUNAT would do. */
  const accept = async ({ id }: { id: string }) => {
    const { db, close } = connect();
    await db.execute(`update sales_document set status = 'accepted' where id = '${id}'`);
    await close();
  };
  return { ...shop, accept, addCustomer, sell, sellBefore, collect };
}

function connect() {
  const connectionString = process.env.ERP_E2E_DATABASE_URL ?? "";
  return openDb({ ERP_DB: { connectionString } } as Parameters<typeof openDb>[0]);
}

/** An invented RUC with a valid check digit. */
function rucFrom(number: number): string {
  const digits = String(number);
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const total = weights.reduce((sum, weight, index) => sum + weight * Number(digits[index]), 0);
  return digits + ((11 - (total % 11)) % 10);
}

async function atThatTime<T>(days: number, run: () => Promise<T>): Promise<T> {
  const Real = Date;
  const now = () => Real.now() - days * DAY;
  globalThis.Date = class extends Real {
    constructor(...args: [] | [string | number | Date]) {
      super(args.length === 0 ? now() : args[0]);
    }
    static override now = now;
  } as DateConstructor;
  try {
    return await run();
  } finally {
    globalThis.Date = Real;
  }
}
