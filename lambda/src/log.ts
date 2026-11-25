/**
 * One JSON line per event in CloudWatch. Never pass tokens, Authorization headers or full
 * Alexa ids: callers log only listed fields, errors only through `errorFields()`, and `redact()`
 * is a backstop for anything token-shaped that slips through anyway.
 */
const TOKEN_LIKE = /\b(ngb(?:at|rt|ac)_[A-Za-z0-9_.]+|ngb_(?:live|test)_[A-Za-z0-9_]+|Atza\|[^\s"]+|Bearer\s+[^\s"]+)/g;

export const redact = (text: string): string => text.replace(TOKEN_LIKE, '[redacted]');

export function log(event: string, fields: Record<string, unknown> = {}): void {
  console.log(redact(JSON.stringify({ event, ...fields })));
}

/** A short identifier: an error name or code, never a sentence that could carry data. */
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/**
 * What an error may put into the log: its `name`, and its `code` and HTTP status where it has
 * them. Never its message: SDK and AWS messages are free text, and nothing guarantees they hold
 * no id or token.
 */
export function errorFields(err: unknown): { name: string; code?: string; status?: number } {
  if (!err || typeof err !== 'object') return { name: typeof err };
  const e = err as { name?: unknown; code?: unknown; statusCode?: unknown; status?: unknown; $metadata?: { httpStatusCode?: unknown } };
  const name = typeof e.name === 'string' && IDENTIFIER.test(e.name) ? e.name : 'unknown';
  const out: { name: string; code?: string; status?: number } = { name };
  if (typeof e.code === 'string' && IDENTIFIER.test(e.code)) out.code = e.code;
  else if (typeof e.code === 'number' && Number.isInteger(e.code)) out.code = String(e.code);
  const status = [e.statusCode, e.status, e.$metadata?.httpStatusCode].find((v) => typeof v === 'number' && Number.isInteger(v));
  if (status !== undefined) out.status = status as number;
  return out;
}
