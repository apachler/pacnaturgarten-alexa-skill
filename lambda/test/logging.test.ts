// Error logs carry the error's name and its code or HTTP status, never its message: SDK and AWS
// messages are free text, and `redact()` masks only token shapes at a word boundary. Each test
// plants the access token (glued to a letter, so `redact()` cannot catch it) and the Alexa user id
// in an error message and looks for them in every log line.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deps } from '../src/context';
import { errorFields } from '../src/log';
import { envelope, intent, launch, setup, TOKEN, USER } from './helpers';

/** The real Alexa Settings lookup, taken before setup() replaces it with a fixed time zone. */
const settingsTimeZone = deps.timeZone;

const PLANTED = `planted-marker: request for x${TOKEN} by ${USER}`;
const planted = (fields: Record<string, unknown> = {}) => Object.assign(new Error(PLANTED), fields);

let t: ReturnType<typeof setup>;
let lines: string[];
beforeEach(() => {
  t = setup();
  lines = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** The one log line of `event`, parsed; and no line carries the planted message, token or id. */
function logged(event: string): Record<string, unknown> {
  const all = lines.join('\n');
  expect(all).not.toContain(TOKEN);
  expect(all).not.toContain(USER);
  expect(all).not.toContain('planted-marker');
  const found = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === event);
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe('error logs carry name and code, never the message', () => {
  it('api_unreachable', async () => {
    deps.transport = async () => {
      throw planted({ code: 'ECONNRESET' });
    };
    await t.invoke(envelope(intent('TodayIntent')));
    expect(logged('api_unreachable')).toMatchObject({ path: '/today', name: 'Error', code: 'ECONNRESET' });
  });

  it('handler_error', async () => {
    deps.timeZone = async () => {
      throw planted();
    };
    await t.invoke(envelope(intent('TodayIntent')));
    expect(logged('handler_error')).toMatchObject({ name: 'Error', request: 'IntentRequest', intent: 'TodayIntent' });
  });

  it('attributes_read_failed and attributes_write_failed', async () => {
    const aws = () => planted({ name: 'ProvisionedThroughputExceededException', $metadata: { httpStatusCode: 400 } });
    vi.spyOn(t.adapter, 'getAttributes').mockRejectedValue(aws());
    vi.spyOn(t.adapter, 'saveAttributes').mockRejectedValue(aws());
    await t.invoke(envelope(launch()));
    const expected = { name: 'ProvisionedThroughputExceededException', status: 400 };
    expect(lines.filter((l) => l.includes('"attributes_read_failed"')).length).toBeGreaterThan(0);
    for (const l of lines.map((x) => JSON.parse(x) as Record<string, unknown>).filter((x) => String(x.event).startsWith('attributes_'))) {
      expect(l).toMatchObject(expected);
    }
    logged('attributes_write_failed');
  });

  it('timezone_lookup_failed', async () => {
    const hi = {
      requestEnvelope: envelope(intent('TodayIntent')),
      serviceClientFactory: {
        getUpsServiceClient: () => ({ getSystemTimeZone: () => Promise.reject(planted({ name: 'ServiceError', statusCode: 403 })) }),
      },
    };
    expect(await settingsTimeZone(hi as never)).toBe('Europe/Vienna');
    expect(logged('timezone_lookup_failed')).toEqual({ event: 'timezone_lookup_failed', name: 'ServiceError', status: 403 });
  });

  it('attributes_delete_failed', async () => {
    vi.spyOn(t.adapter, 'deleteAttributes').mockRejectedValue(planted({ code: 'AccessDenied', statusCode: 403 }));
    await t.invoke(envelope({ type: 'AlexaSkillEvent.SkillDisabled' }));
    expect(logged('attributes_delete_failed')).toMatchObject({ name: 'Error', code: 'AccessDenied', status: 403 });
  });

  it('session_error', async () => {
    await t.invoke(envelope({ type: 'SessionEndedRequest', reason: 'ERROR', error: { type: 'INVALID_RESPONSE', message: PLANTED } }));
    expect(logged('session_error')).toEqual({ event: 'session_error', type: 'INVALID_RESPONSE' });
  });
});

describe('errorFields', () => {
  it('keeps identifiers only, drops anything that reads like a sentence', () => {
    expect(errorFields(planted({ name: 'Bad name with x' + TOKEN, code: `E ${TOKEN}` }))).toEqual({ name: 'unknown' });
    expect(errorFields('a string error')).toEqual({ name: 'string' });
    expect(errorFields(null)).toEqual({ name: 'object' });
    expect(errorFields(planted({ code: 42, status: 502 }))).toEqual({ name: 'Error', code: '42', status: 502 });
  });
});
