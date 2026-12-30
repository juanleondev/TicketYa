import { Hono } from "hono";
import { inSnapshot } from "../lib/transaction";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import {
  type CollectionResponse,
  type CollectionsResponse,
  collectionListQuerySchema,
  recordCollectionRequestSchema,
} from "../schemas/collections";
import { idParamSchema } from "../schemas/fields";
import { voidRequestSchema } from "../schemas/purchases";
import { getCollection, listCollections, recordCollection, voidCollection } from "../services/collections";
import type { AppEnv } from "../types";

const idParam = validate("param", idParamSchema);
const canRead = requireRole("sales", "accountant");

export const collectionRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", canRead, validate("query", collectionListQuerySchema), async (c) => {
    const body: CollectionsResponse = await listCollections(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/:id", canRead, idParam, async (c) => {
    const { id } = c.req.valid("param");
    const body: CollectionResponse = {
      collection: await inSnapshot(c.get("db"), (tx) => getCollection(tx, c.get("tenantId"), c.get("branches"), id)),
    };
    return c.json(body);
  })
  .post("/", requireRole("sales"), validate("json", recordCollectionRequestSchema), async (c) => {
    const body = await write<CollectionResponse>(c, (w) => recordCollection(w, c.req.valid("json")), {
      requireKey: true,
    });
    return c.json(body, 201);
  })
  // Only the owner: whoever takes the money must not be able to say that it never came.
  .post("/:id/void", requireRole(), idParam, validate("json", voidRequestSchema), async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await write<CollectionResponse>(c, (w) => voidCollection(w, id, c.req.valid("json"))));
  });
