import { z } from "zod";
import { catalogChangesV1Schema, catalogLookupV1Schema } from "./catalog";
import { documentStatusV1Schema } from "./document";
import { idSchema, timestampSchema } from "./fields";
import { largeMessageV1Schema } from "./large";
import { receiptV1Schema } from "./receipt";
import { saleIssuedV1Schema, saleItemLinkedV1Schema, saleVoidedV1Schema } from "./sale";

/**
 * Every message and its versions. A version never changes in a way its readers
 * could get wrong: adding an optional field that is safe to ignore is fine;
 * anything else is a new version, added next to the old one until no sender or
 * stored message uses it.
 */
export const messageSchemas = {
  "catalog.changes": { 1: catalogChangesV1Schema },
  "catalog.lookup": { 1: catalogLookupV1Schema },
  "sale_note.issued": { 1: saleIssuedV1Schema },
  "sale_note.voided": { 1: saleVoidedV1Schema },
  "sale_note.item_linked": { 1: saleItemLinkedV1Schema },
  "document.status": { 1: documentStatusV1Schema },
  "message.receipt": { 1: receiptV1Schema },
  "message.large": { 1: largeMessageV1Schema },
} as const;

type Schemas = typeof messageSchemas;
export type MessageType = keyof Schemas;

const envelopeSchema = z.object({
  /** The same every time a message is sent again: receivers use it to ignore repeats. */
  id: z.uuid(),
  type: z.string(),
  version: z.number().int().positive(),
  tenantId: idSchema,
  /** When the sender recorded it, not when it was sent. A sale's own date is its `issuedAt`. */
  occurredAt: timestampSchema,
  data: z.unknown(),
});

type MessageOf<T extends MessageType> = {
  [V in keyof Schemas[T]]: Schemas[T][V] extends z.ZodType
    ? { id: string; type: T; version: V; tenantId: string; occurredAt: string; data: z.output<Schemas[T][V]> }
    : never;
}[keyof Schemas[T]];

/** `Message<"sale_note.issued">` for one type; `Message` for any of them. Narrow with `type` and `version`. */
export type Message<T extends MessageType = MessageType> = { [K in T]: MessageOf<K> }[T];

export type ContractErrorCode =
  /** Not a message: the envelope is missing or wrong. */
  | "invalid_envelope"
  /** The sender is newer than this code. The message may be fine: keep it and try again after a deploy. */
  | "unknown_type"
  | "unknown_version"
  /** Known type and version, but its data is wrong. */
  | "invalid_data";

export class ContractError extends Error {
  readonly code: ContractErrorCode;
  /** Id of the message, when it could be read, to keep it with its reason. */
  readonly messageId: string | null;

  constructor(code: ContractErrorCode, message: string, messageId: string | null = null) {
    super(message);
    this.name = "ContractError";
    this.code = code;
    this.messageId = messageId;
  }
}

/** Paths and reasons only. The values stay out: they can be personal data, and this ends up in logs. */
function describe(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "message"}: ${issue.message}`).join("; ");
}

/**
 * What Postgres refuses in any text: NUL, which old databases use to pad names, and half an emoji, left when a
 * text is cut. Without this, one such character would keep a whole sale out of the ERP for good.
 */
function clean(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "\ufffd");
  if (Array.isArray(value)) return value.map(clean);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, clean(inner)]));
}

/**
 * Checks a message of any type. Throws `ContractError`. Fields the schema does
 * not know are dropped.
 */
export function parseMessage(input: unknown): Message {
  const envelope = envelopeSchema.safeParse(input);
  if (!envelope.success) {
    const readable = z.object({ id: z.uuid() }).safeParse(input);
    const messageId = readable.success ? readable.data.id : null;
    throw new ContractError("invalid_envelope", `Invalid message: ${describe(envelope.error)}`, messageId);
  }
  const { id, type, version, data } = envelope.data;

  if (!Object.hasOwn(messageSchemas, type)) {
    throw new ContractError("unknown_type", `Unknown message type "${type}"`, id);
  }
  const versions: Record<number, z.ZodType> = messageSchemas[type as MessageType];
  const schema = Object.hasOwn(versions, version) ? versions[version] : undefined;
  if (!schema) {
    const known = Object.keys(versions).join(", ");
    throw new ContractError("unknown_version", `Unknown version ${version} of "${type}" (known: ${known})`, id);
  }
  const parsed = schema.safeParse(clean(data));
  if (!parsed.success) {
    throw new ContractError("invalid_data", `Invalid "${type}" v${version}: ${describe(parsed.error)}`, id);
  }
  return { ...envelope.data, data: parsed.data } as Message;
}

/**
 * Builds a message to send, checked against its schema. Fields outside the
 * contract, such as a cost, never leave: they are dropped here.
 */
export function createMessage<M extends Message>(message: M): M {
  return parseMessage(message) as M;
}

/** Cloudflare Queues accept 128,000 bytes per message, with about 100 of their own. */
export const MAX_QUEUE_MESSAGE_BYTES = 127_000;

/** False when only a `message.large` fits, and its reader has to ask for it through the service binding. */
export function fitsInQueue(message: Message): boolean {
  return new TextEncoder().encode(JSON.stringify(message)).byteLength <= MAX_QUEUE_MESSAGE_BYTES;
}
