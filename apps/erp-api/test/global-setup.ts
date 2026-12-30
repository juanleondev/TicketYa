import { createTestDatabase } from "@ticketya/erp-db/testing";
import { Client } from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** One new database per run, shared by all files: every test uses its own tenant. */
export default async function setup(project: TestProject) {
  const database = await createTestDatabase();
  // For products.test.ts: any table with a foreign key counts as movements of a product. Not created there:
  // it locks `product`, and would block with the transactions that other files leave open on purpose.
  const client = new Client({ connectionString: database.url });
  await client.connect();
  await client.query(`create table test_movement (tenant_id text not null, product_id uuid,
    foreign key (tenant_id, product_id) references product (tenant_id, id) on delete restrict)`);
  await client.end();
  project.provide("databaseUrl", database.url);
  return database.drop;
}
