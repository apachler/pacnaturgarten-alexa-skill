// Cached API answers belong to the grant they came from, and the server decides every time:
//  - "withdrawn": a Gefährte whose access the website withdraws is refused on the very next
//    request, so a cached answer must never be served without asking the API;
//  - "relinked": another naturgarten.bio account linked on the same Alexa user never gets the
//    first account's answers, even when the API is unreachable and the cache is all there is.
//  - "renewed": a token renewed by a refresh names the same account link (grant), so with the
//    API down it still gets today's saved answer; a relink is a new grant and gets nothing;
//  - "old form": tokens without a grant id fall back only within the same token.
//
// Tokens have the website's real shapes (docs/API.md → OAuth): `ngbat_<grantId>.<id>_<secret>`,
// and the older `ngbat_<id>_<secret>`, with 12-character ids and a 43-character secret.
// The fake API sends an ETag derived from the content (as the real one does), the place is a
// profile place (shown on the main screen, `apl/screens.ts` `place`), and the device has a screen.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deps } from '../src/context';
import type { HttpResponse } from '../src/api/transport';
import { T } from '../src/speech/texts';
import { directive, envelope, fixture, intent, said, setup } from './helpers';

type Today = { location: { type: string; label: string } };

/** A /today endpoint per token, with content ETags; `down` makes every call fail like a timeout. */
function api(places: Record<string, string>) {
  const state = { down: false, problem: undefined as undefined | { status: number; code: string }, calls: [] as string[] };
  deps.transport = async (_url, headers): Promise<HttpResponse> => {
    const auth = headers.Authorization ?? '';
    state.calls.push(auth);
    if (state.down) throw new Error('timeout');
    if (state.problem) return { status: state.problem.status, headers: {}, body: JSON.stringify({ status: state.problem.status, code: state.problem.code }) };
    const token = auth.replace(/^Bearer /, '');
    const data = structuredClone(fixture<Today>('today'));
    data.location = { ...data.location, type: 'profile', label: places[token]! };
    const body = JSON.stringify({ data, meta: { api_version: 'v1' } });
    const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"`;
    if (headers['If-None-Match'] === etag) return { status: 304, headers: { etag, 'cache-control': 'private, max-age=3600' }, body: '' };
    return { status: 200, headers: { etag, 'cache-control': 'private, max-age=68400' }, body };
  };
  return state;
}

const token = (grant: string, id: string, secret: string) => `ngbat_${grant}.${id}_${secret.repeat(43)}`;
/** Account A's first token, A's token after a refresh (same grant), and account B (another grant). */
const A = token('GrantAAAAAAA', 'TokenA000001', 'a');
const A2 = token('GrantAAAAAAA', 'TokenA000002', 'b');
const B = token('GrantBBBBBBB', 'TokenB000001', 'c');
/** The older form, which names no grant. */
const OLD = `ngbat_TokenO000001_${'o'.repeat(43)}`;
const OLD2 = `ngbat_TokenO000002_${'p'.repeat(43)}`;
const screenText = (res: unknown) => JSON.stringify(directive(res as never)?.document ?? {});

describe('cached API answers follow the linked account', () => {
  it('withdrawn: a Gefährte whose access was withdrawn is refused on the next request, not served from cache', async () => {
    const s = setup();
    const web = api({ [A]: 'Graz' });
    await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    web.problem = { status: 403, code: 'not_a_companion' };
    s.advance(10 * 60 * 1000);
    const res = await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    expect(said(res)).toContain(T.notCompanion);
  });

  it('relinked: another account linked on the same Alexa user never gets the first account’s place', async () => {
    const s = setup();
    const web = api({ [A]: 'Graz', [B]: 'Linz' });
    const first = await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    expect(screenText(first)).toContain('Graz'); // the place label is on the screen at all
    // The same Alexa user links account B; the API is unreachable for B's next question.
    web.down = true;
    s.advance(2 * 60 * 60 * 1000);
    const res = await s.invoke(envelope(intent('TodayIntent'), { token: B, apl: true }));
    expect(screenText(res)).not.toContain('Graz');
    expect(said(res)).not.toContain('Graz');
  });

  it('renewed: a refreshed token of the same link gets today’s saved answer while the API is down', async () => {
    const s = setup();
    const web = api({ [A]: 'Graz', [A2]: 'Graz' });
    await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    web.down = true;
    s.advance(2 * 60 * 60 * 1000);
    // The token was refreshed; its grant id ties it to the answer A saved.
    const res = await s.invoke(envelope(intent('TodayIntent'), { token: A2, apl: true }));
    expect(said(res)).toContain(T.stale);
    expect(screenText(res)).toContain('Graz');
  });

  it('renewed, while the API answers: the new token is asked like any other, never served the saved answer', async () => {
    const s = setup();
    const web = api({ [A]: 'Graz', [A2]: 'Graz' });
    await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    web.problem = { status: 401, code: 'revoked_credentials' };
    const res = await s.invoke(envelope(intent('TodayIntent'), { token: A2, apl: true }));
    expect(said(res)).not.toContain('Graz');
    expect(said(res)).not.toContain(T.stale);
    expect(web.calls.at(-1)).toBe(`Bearer ${A2}`);
  });

  it('withdrawn, then renewed: once the API refuses the link, its saved answer is gone, also for later tokens', async () => {
    const s = setup();
    const web = api({ [A]: 'Graz', [A2]: 'Graz' });
    await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    web.problem = { status: 403, code: 'not_a_companion' };
    expect(said(await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true })))).toContain(T.notCompanion);
    web.problem = undefined;
    web.down = true;
    for (const t of [A, A2]) {
      const res = await s.invoke(envelope(intent('TodayIntent'), { token: t, apl: true }));
      expect(said(res)).toContain(T.unavailable);
      expect(screenText(res)).not.toContain('Graz');
    }
  });

  it('old form: a token without a grant id gets the saved answer within itself only, not after a refresh', async () => {
    const s = setup();
    const web = api({ [OLD]: 'Graz', [OLD2]: 'Graz' });
    await s.invoke(envelope(intent('TodayIntent'), { token: OLD, apl: true }));
    web.down = true;
    s.advance(30 * 60 * 1000);
    const same = await s.invoke(envelope(intent('TodayIntent'), { token: OLD, apl: true }));
    expect(said(same)).toContain(T.stale);
    const res = await s.invoke(envelope(intent('TodayIntent'), { token: OLD2, apl: true }));
    expect(said(res)).toContain(T.unavailable);
    expect(screenText(res)).not.toContain('Graz');
  });
});
