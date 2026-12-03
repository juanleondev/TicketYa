import { tokenize } from "@ticketya/search";
import type { IngestMessage } from "../src/types";

const DIMENSIONS = 1024;

/** Words the fake model treats as meaning the same thing, like a real embedding would. */
const SAME_MEANING: Record<string, string> = { tap: "faucet", spigot: "faucet" };

function hashToken(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i++) hash = Math.imul(hash ^ token.charCodeAt(i), 16777619);
  return (hash >>> 0) % DIMENSIONS;
}

/** Normalized bag-of-words vector. */
export function fakeEmbedding(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const token of tokenize(text)) {
    const index = hashToken(SAME_MEANING[token] ?? token);
    vector[index] = (vector[index] ?? 0) + 1;
  }
  const norm = Math.hypot(...vector) || 1;
  return vector.map((value) => value / norm);
}

/** Workers AI stand-in for `@cf/baai/bge-m3`; records the batch sizes. */
export function createFakeAi() {
  const calls: number[] = [];
  const ai = {
    async run(_model: string, input: { text: string[] }) {
      calls.push(input.text.length);
      return { shape: [input.text.length, DIMENSIONS], data: input.text.map(fakeEmbedding) };
    },
  };
  return { ai: ai as unknown as Ai, calls };
}

/** In-memory Vectorize index with namespaces and cosine similarity. */
export function createFakeVectorize() {
  const vectors = new Map<string, { values: number[]; namespace?: string }>();
  const index = {
    async upsert(items: Array<{ id: string; values: number[]; namespace?: string }>) {
      for (const item of items) vectors.set(item.id, { values: item.values, namespace: item.namespace });
      return { ids: items.map((item) => item.id), count: items.length };
    },
    async deleteByIds(ids: string[]) {
      for (const id of ids) vectors.delete(id);
      return { ids, count: ids.length };
    },
    async query(vector: number[], options: { topK?: number; namespace?: string } = {}) {
      const matches = [...vectors]
        .filter(([, item]) => item.namespace === options.namespace)
        .map(([id, item]) => ({ id, score: item.values.reduce((sum, value, i) => sum + value * (vector[i] ?? 0), 0) }))
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, options.topK ?? 5);
      return { matches, count: matches.length };
    },
  };
  return { index: index as unknown as VectorizeIndex, vectors };
}

/** Queue producer that keeps the messages instead of delivering them. */
export function createFakeQueue() {
  const sent: IngestMessage[] = [];
  const queue = {
    async send(message: IngestMessage) {
      sent.push(structuredClone(message));
    },
    async sendBatch(messages: Iterable<{ body: IngestMessage }>) {
      for (const message of messages) sent.push(structuredClone(message.body));
    },
  };
  return { queue: queue as unknown as Queue<IngestMessage>, sent };
}
