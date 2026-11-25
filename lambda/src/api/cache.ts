/**
 * Responses per user, access token, path and query, kept in the warm Lambda container. The API
 * sends `Cache-Control: private, max-age=<seconds to local midnight>` and an ETag, so an entry is
 * good until midnight; every use revalidates it (If-None-Match → 304), and it is served unasked
 * only when the API cannot be reached. Beside them, the client keeps a copy per user and account
 * link, read only for that fallback (`JahresradApi.get`).
 */
export interface CacheEntry {
  etag?: string;
  data: unknown;
  /** Local midnight, from max-age. */
  expiresAt: number;
}

export class ResponseCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(private readonly maxEntries = 500) {}

  get(key: string): CacheEntry | undefined {
    return this.entries.get(key);
  }

  set(key: string, entry: CacheEntry): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, entry);
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

export const sharedCache = new ResponseCache();
