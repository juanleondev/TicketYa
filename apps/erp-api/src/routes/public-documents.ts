import { Hono } from "hono";
import { download } from "../lib/download";
import { fail } from "../lib/errors";
import { networkOf } from "../lib/network";
import { isOurToken } from "../lib/secrets";
import type { PublicDocumentResponse } from "../schemas/document-links";
import { LINK_TOKEN } from "../services/document-links";
import { getPublicDocument, getPublicLogo, getPublicXml } from "../services/public-documents";
import type { AppEnv } from "../types";

/**
 * What a customer opens with the link of a document, without a session and only to read. Anyone can call it, so what
 * we did not sign never reaches Postgres, which would keep Neon awake, and each address has a limit.
 */
export const publicDocumentRoutes = new Hono<AppEnv>()
  .use("/:token/*", async (c, next) => {
    const { success } = await c.env.ERP_PUBLIC_LIMIT.limit({ key: networkOf(c.req.header("CF-Connecting-IP")) });
    if (!success) fail(429, "Demasiados intentos. Espera un minuto y vuelve a intentarlo.");
    if (!(await isOurToken(c.env, LINK_TOKEN, c.req.param("token")))) {
      fail(404, "Este enlace no está completo. Ábrelo tal como te lo enviaron.");
    }
    await next();
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Referrer-Policy", "no-referrer");
  })
  .get("/:token", async (c) => {
    const body: PublicDocumentResponse = await getPublicDocument(c.get("db"), c.req.param("token"));
    return c.json(body, 200, { "Cache-Control": "private, no-store" });
  })
  .get("/:token/xml", async (c) => {
    const { fileName, data } = await getPublicXml(c.get("db"), c.req.param("token"));
    return c.body(data, 200, download("application/xml", fileName));
  })
  .get("/:token/logo", async (c) => {
    const logo = await getPublicLogo(c.get("db"), c.req.param("token"));
    return c.body(new Uint8Array(logo.data), 200, {
      "Content-Type": logo.contentType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
  });
