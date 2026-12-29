import { sanitizeSnapshot } from './sanitize';
import type { Content } from './types';

/**
 * A fast non-cryptographic 53-bit string hash (cyrb53). Used for fingerprints of prompts and datasets
 * in exports and for bucketing in the snapshot store. It is not a security primitive.
 */
export function stableHash(text: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `h53:${n.toString(16).padStart(14, '0')}`;
}

/**
 * Keeps ONE sanitized, frozen copy of every distinct message that was ever sent, and hands out that
 * shared copy. A request snapshot then holds references, not copies, so the memory used by the
 * snapshots of a conversation is linear in its length instead of quadratic. Every snapshot still
 * lists exactly the messages that were sent, in order, so the exact effective context of each
 * request remains inspectable.
 */
export class SnapshotStore {
  private readonly buckets = new Map<string, { raw: string; content: Content }[]>();

  constructor(private readonly getSecrets: () => readonly string[] = () => []) {}

  /** Returns the shared frozen copy of `content`, creating it the first time. */
  intern(content: Content): Content {
    const raw = JSON.stringify(content);
    const key = stableHash(raw);
    const bucket = this.buckets.get(key) ?? [];
    const hit = bucket.find((entry) => entry.raw === raw);
    if (hit) {
      return hit.content;
    }
    const clean = sanitizeSnapshot(content, this.getSecrets());
    bucket.push({ raw, content: clean });
    this.buckets.set(key, bucket);
    return clean;
  }
  get size(): number {
    let n = 0;
    for (const bucket of this.buckets.values()) {
      n += bucket.length;
    }
    return n;
  }

  clear(): void {
    this.buckets.clear();
  }
}
