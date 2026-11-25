// Cached API answers belong to the grant they came from, and the server decides every time:
//  - "withdrawn": a Gefährte whose access the website withdraws is refused on the very next
//    request, so a cached answer must never be served without asking the API;
//  - "relinked": another naturgarten.bio account linked on the same Alexa user never gets the
//    first account's answers, even when the API is unreachable and the cache is all there is.
//  - "refreshed": access tokens share nothing across a refresh, so the saved answer holds only
//    within one access token; a refreshed token with the API down hears the retry message.
//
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

const A = 'ngbat_grantA_secretAAAAAAAA';
const B = 'ngbat_grantB_secretBBBBBBBB';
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

  it('refreshed: the same-day answer is served within one access token, not after a refresh', async () => {
    const s = setup();
    const A2 = 'ngbat_grantA2_secretAAAAAAA2';
    const web = api({ [A]: 'Graz', [A2]: 'Graz' });
    await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    web.down = true;
    s.advance(30 * 60 * 1000);
    const same = await s.invoke(envelope(intent('TodayIntent'), { token: A, apl: true }));
    expect(said(same)).toContain(T.stale);
    // The token is refreshed; nothing in it ties it to the cached answer.
    const res = await s.invoke(envelope(intent('TodayIntent'), { token: A2, apl: true }));
    expect(said(res)).toContain(T.unavailable);
    expect(screenText(res)).not.toContain('Graz');
  });
});
