import { createHash } from 'node:crypto';
import { config } from '../config';
import { errorFields, log } from '../log';
import { ResponseCache, type CacheEntry } from './cache';
import { ApiError, errorFromResponse } from './errors';
import type { Transport } from './transport';
import type { Day, DaylightDay, Envelope, Festivals, MoonDay, NextFestival, Week } from './types';

export interface ApiOptions {
  token: string;
  /** Hash of the Alexa user id: separates cache entries per user. */
  userKey: string;
  timeZone: string;
  transport: Transport;
  cache: ResponseCache;
  now: () => number;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface ApiResult<T> {
  data: T;
  /** Served from today's cache because the API could not be reached. */
  stale: boolean;
}

type Params = Record<string, string | number | undefined>;

/** The Jahresrad API for one request of one user. All API access goes through here. */
export class JahresradApi {
  constructor(private readonly o: ApiOptions) {}

  get timeZone(): string {
    return this.o.timeZone;
  }

  today() {
    return this.get<Day>('/today', { tz: this.o.timeZone });
  }

  day(date: string) {
    return this.get<Day>(`/day/${date}`, { tz: this.o.timeZone });
  }

  week(start?: string) {
    return this.get<Week>('/week', { start, tz: this.o.timeZone });
  }

  festivals(year: number) {
    return this.get<Festivals>('/festivals', { year });
  }

  nextFestival() {
    return this.get<NextFestival>('/festivals/next', { tz: this.o.timeZone });
  }

  moon(date?: string) {
    return this.get<MoonDay>('/moon', { date, tz: this.o.timeZone });
  }

  daylight(date?: string) {
    return this.get<DaylightDay>('/daylight', { date, tz: this.o.timeZone });
  }

  private async get<T>(path: string, params: Params): Promise<ApiResult<T>> {
    const query = new URLSearchParams(
      Object.entries(params)
        .filter((p): p is [string, string | number] => p[1] !== undefined && p[1] !== '')
        .map(([k, v]) => [k, String(v)]),
    ).toString();
    const url = `${this.o.baseUrl ?? config.apiBaseUrl}${path}${query ? `?${query}` : ''}`;
    // Keyed by the access token as well as the Alexa user: an account linked later on the same
    // Alexa user must never be served the earlier account's answers.
    const key = `${this.o.userKey}|${tokenKey(this.o.token)}|${path}?${query}`;
    // The same answer kept per account link, for the fallback alone: a refresh (about hourly)
    // renews the token but keeps the link, a relink makes a new one. Never revalidated, never
    // served while the API answers; only a 200 or 304 for a token of this link writes it.
    const grant = grantId(this.o.token);
    const grantKey = grant ? `${this.o.userKey}|grant:${grant}|${path}?${query}` : undefined;
    const now = this.o.now();
    const live = (e: CacheEntry | undefined) => (e && now < e.expiresAt ? e : undefined);
    const usable = live(this.o.cache.get(key));
    const saved = usable ?? (grantKey ? live(this.o.cache.get(grantKey)) : undefined);

    // Every hit is revalidated (If-None-Match → 304): the API checks the grant on each use, so a
    // withdrawn Gefährte is refused at once. Without asking, the cache serves only as the
    // fallback when the API cannot be reached.
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${this.o.token}`,
      'User-Agent': 'jahresrad-alexa-skill',
    };
    if (usable?.etag) headers['If-None-Match'] = usable.etag;

    const started = this.o.now();
    let res;
    try {
      res = await this.o.transport(url, headers, this.o.timeoutMs ?? config.apiTimeoutMs, config.apiMaxBodyBytes);
    } catch (err) {
      log('api_unreachable', { path, ...errorFields(err), ms: this.o.now() - started });
      return this.fallback<T>(saved, path, new ApiError('unavailable'));
    }

    if (res.status === 304 && usable) {
      usable.expiresAt = expiry(res.headers, now, usable.expiresAt);
      if (grantKey) this.o.cache.set(grantKey, { data: usable.data, expiresAt: usable.expiresAt });
      return { data: usable.data as T, stale: false };
    }

    if (res.status === 200) {
      let body: Envelope<T>;
      try {
        body = JSON.parse(res.body) as Envelope<T>;
      } catch {
        log('api_bad_body', { path });
        return this.fallback<T>(saved, path, new ApiError('unavailable', 200));
      }
      if (!body || typeof body !== 'object' || body.data === undefined || body.data === null) {
        log('api_bad_body', { path });
        return this.fallback<T>(saved, path, new ApiError('unavailable', 200));
      }
      const fresh: CacheEntry = {
        etag: res.headers.etag,
        data: body.data,
        expiresAt: expiry(res.headers, now, now + 5 * 60 * 1000),
      };
      this.o.cache.set(key, fresh);
      if (grantKey) this.o.cache.set(grantKey, { data: fresh.data, expiresAt: fresh.expiresAt });
      return { data: body.data, stale: false };
    }

    const error = errorFromResponse(res.status, res.body);
    log('api_error', { path, status: res.status, code: error.code ?? null, retryAfter: res.headers['retry-after'] ?? null });
    if (error.kind === 'unavailable') return this.fallback<T>(saved, path, error);
    // Refused: what was saved for this token and link is not served again, not even while the API
    // is down later — a withdrawn Gefährte keeps the link and gets renewed tokens.
    if (error.kind === 'unlinked' || error.kind === 'not_companion') {
      this.o.cache.delete(key);
      if (grantKey) this.o.cache.delete(grantKey);
    }
    throw error;
  }

  /** Today's cached answer when the API cannot be reached; otherwise the error. */
  private fallback<T>(entry: CacheEntry | undefined, path: string, error: ApiError): ApiResult<T> {
    if (entry) {
      log('api_stale_served', { path });
      return { data: entry.data as T, stale: true };
    }
    throw error;
  }
}

/** A short hash of the access token; the token itself never becomes part of a key. */
function tokenKey(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

/**
 * The account link (grant) an access token names: `ngbat_<grantId>.<id>_<secret>`, per the website's
 * docs/API.md → OAuth. Tokens of the older form `ngbat_<id>_<secret>` name none and get no fallback
 * beyond their own token. The grant id is an identifier, not a secret.
 */
export function grantId(token: string): string | undefined {
  return /^ngbat_([0-9A-Za-z]{12})\.[0-9A-Za-z]{12}_[0-9A-Za-z]{43}$/.exec(token)?.[1];
}

function expiry(headers: Record<string, string>, now: number, fallback: number): number {
  const m = /max-age=(\d+)/.exec(headers['cache-control'] ?? '');
  return m ? now + Number(m[1]) * 1000 : fallback;
}
