import { request } from 'node:https';

export interface HttpResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body: string;
}

/** The transport's own failures, told apart by `code` (logs carry codes, not messages). */
export class TransportError extends Error {
  override readonly name = 'TransportError';
  constructor(readonly code: 'timeout' | 'too_large') {
    super(code);
  }
}

export type Transport = (url: string, headers: Record<string, string>, timeoutMs: number, maxBodyBytes?: number) => Promise<HttpResponse>;

/**
 * GET over node:https with a hard deadline for the whole exchange. node:https rather than
 * fetch, so the bundle runs on whichever Node runtime the Alexa-hosted Lambda has. A body larger
 * than `maxBodyBytes` aborts the request: an answer that size is not one the skill can use, and
 * reading it would eat the Lambda's memory and time.
 */
export const httpsGet: Transport = (url, headers, timeoutMs, maxBodyBytes = Infinity) =>
  new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBodyBytes) req.destroy(new TransportError('too_large'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        clearTimeout(timer);
        const out: Record<string, string> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          if (value !== undefined) out[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
        }
        resolve({ status: res.statusCode ?? 0, headers: out, body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    const timer = setTimeout(() => req.destroy(new TransportError('timeout')), timeoutMs);
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.end();
  });
