import test from 'node:test';
import assert from 'node:assert/strict';
import { callGeminiStructured, AskError } from '../core/agent/gemini.js';
import { getApiKey, getPublicSettings, saveSettings, removeApiKey } from '../core/ask-settings.js';
import { redact, looksLikeKey } from '../core/agent/redact.js';

// Fake test key, built so no key-shaped string sits in the source.
const KEY = 'AI' + 'za' + 'FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE1234';
const reply = (status, body) => async () => ({ ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body });
const base = { apiKey: KEY, model: 'm1', system: 's', messages: [{ role: 'user', content: 'hi' }], schema: { type: 'object' } };
const okBody = { candidates: [{ content: { parts: [{ text: '{"say":"hi"}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 } };

test('sends the key in a header, never in the URL, with temperature 0.2 and JSON mode', async () => {
  let seen;
  const fetch = async (url, init) => { seen = { url, init }; return reply(200, okBody)(); };
  const r = await callGeminiStructured({ ...base, fetch });
  assert.equal(seen.init.headers['x-goog-api-key'], KEY);
  assert.ok(!seen.url.includes(KEY));
  const body = JSON.parse(seen.init.body);
  assert.equal(body.generationConfig.temperature, 0.2);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(r.value, { say: 'hi' });
  assert.deepEqual(r.usage, { inputTokens: 5, outputTokens: 3 });
});

test('maps assistant to model role and keeps the whole history', async () => {
  let body;
  const fetch = async (u, init) => { body = JSON.parse(init.body); return reply(200, okBody)(); };
  await callGeminiStructured({ ...base, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }], fetch });
  assert.deepEqual(body.contents.map((c) => c.role), ['user', 'model', 'user']);
});

for (const [status, code] of [[401, 'bad_key'], [403, 'bad_key'], [429, 'rate_limit'], [404, 'model_not_found'], [400, 'api']]) {
  test(`HTTP ${status} becomes ${code}`, async () => {
    await assert.rejects(callGeminiStructured({ ...base, fetch: reply(status, { error: { message: 'nope' } }) }), (e) => e instanceof AskError && e.code === code);
  });
}

const noWait = async () => {};

test('503 "high demand" is retried and the run carries on when Gemini recovers', async () => {
  let calls = 0;
  const retries = [];
  const fetch = async () => (++calls < 3 ? reply(503, { error: { message: 'This model is currently experiencing high demand.' } })() : reply(200, okBody)());
  const r = await callGeminiStructured({ ...base, fetch, sleep: noWait, onRetry: (x) => retries.push(x) });
  assert.equal(calls, 3);
  assert.deepEqual(r.value, { say: 'hi' });
  assert.deepEqual(retries.map((x) => x.attempt), [1, 2]);
});

test('if Gemini stays overloaded, stop with a friendly message after 3 retries', async () => {
  let calls = 0;
  const fetch = async () => { calls++; return reply(503, { error: { message: 'busy' } })(); };
  for (const status of [500, 502, 503, 504]) {
    calls = 0;
    await assert.rejects(
      callGeminiStructured({ ...base, fetch: async () => { calls++; return reply(status, { error: { message: 'busy' } })(); }, sleep: noWait }),
      (e) => e.code === 'overloaded' && /very busy/.test(e.message) && /What I found above is kept/.test(e.message)
    );
    assert.equal(calls, 4); // first try + 3 retries
  }
});

test('hard errors are not retried: bad key, rate limit, wrong model', async () => {
  for (const status of [401, 403, 404, 429]) {
    let calls = 0;
    await assert.rejects(callGeminiStructured({ ...base, fetch: async () => { calls++; return reply(status, {})(); }, sleep: noWait }));
    assert.equal(calls, 1, `status ${status}`);
  }
});

test('Stop works while waiting to retry', async () => {
  const c = new AbortController();
  const fetch = async () => reply(503, {})();
  const p = callGeminiStructured({ ...base, fetch, signal: c.signal, onRetry: () => c.abort() });
  await assert.rejects(p, (e) => e.name === 'AbortError');
});

test('network failure and missing key are friendly errors', async () => {
  await assert.rejects(callGeminiStructured({ ...base, fetch: async () => { throw new TypeError('fail'); } }), (e) => e.code === 'network');
  await assert.rejects(callGeminiStructured({ ...base, apiKey: '' }), (e) => e.code === 'no_key');
});

test('error messages never contain the key', async () => {
  const fetch = reply(400, { error: { message: `bad request for key ${KEY}` } });
  await assert.rejects(callGeminiStructured({ ...base, fetch }), (e) => !e.message.includes(KEY) && !looksLikeKey(e.message));
});

test('invalid JSON is reported, not thrown', async () => {
  const bad = { candidates: [{ content: { parts: [{ text: 'not json' }] } }] };
  const r = await callGeminiStructured({ ...base, fetch: reply(200, bad) });
  assert.equal(r.value, null);
  assert.ok(r.parseError);
});

test('redact removes the exact key and key-shaped strings', () => {
  assert.equal(redact(`x ${KEY} y`, KEY), 'x [key removed] y');
  assert.ok(!looksLikeKey(redact('AIza' + 'A'.repeat(35))));
});

test('settings store the key, expose only the last 4, and can remove it', async () => {
  const mem = {};
  const storage = { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) };
  await saveSettings({ apiKey: KEY, model: 'gemini-x' }, storage);
  const pub = await getPublicSettings(storage);
  assert.deepEqual(pub, { hasKey: true, last4: KEY.slice(-4), model: 'gemini-x' });
  assert.ok(!JSON.stringify(pub).includes(KEY));
  assert.equal(await getApiKey(storage), KEY);
  await removeApiKey(storage);
  assert.equal((await getPublicSettings(storage)).hasKey, false);
  assert.equal((await getPublicSettings(storage)).model, 'gemini-x');
});
