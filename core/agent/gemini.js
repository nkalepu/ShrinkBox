// One structured Gemini call for the Ask agent. REST, non-streaming, multi-turn, key in a header.
// Kept separate from core/llm.js so the existing AI check and triage are untouched.
import { parseJson } from '../llm.js';
import { redact } from './redact.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';

export class AskError extends Error {
  // code: no_key | bad_key | rate_limit | overloaded | model_not_found | network | bad_response | api
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const detailOf = async (res) => {
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body);
      return String(j.error?.message || body);
    } catch {
      return body;
    }
  } catch {
    return '';
  }
};

async function send(fetchFn, url, init, apiKey) {
  let res;
  try {
    res = await fetchFn(url, init);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AskError('network', "I couldn't reach Gemini. Check your internet connection and try again.");
  }
  if (res.ok) return res;
  const detail = redact((await detailOf(res)).slice(0, 200), apiKey);
  if (res.status === 401 || res.status === 403)
    throw new AskError('bad_key', 'Gemini rejected the API key. Open Ask settings and check it.');
  if (res.status === 429)
    throw new AskError('rate_limit', 'I hit a rate limit. Try again in a minute.');
  if (res.status === 404)
    throw new AskError('model_not_found', 'Gemini does not know that model name. Open Ask settings and pick a current model.');
  if ([500, 502, 503, 504].includes(res.status)) {
    // Temporary trouble on Google's side ("high demand"). callGeminiStructured retries these.
    const err = new AskError('overloaded', 'Gemini is very busy right now, so I stopped. What I found above is kept. Try again in a minute, or pick a different model in Ask settings.');
    err.retryAfterMs = Math.min(20000, (Number(res.headers?.get?.('retry-after')) || 0) * 1000);
    throw err;
  }
  throw new AskError('api', `Gemini returned an error (${res.status}). ${detail}`);
}

const RETRY_DELAYS_MS = [2000, 5000, 10000]; // up to 3 retries, about 17 seconds in all
const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Cancelled', 'AbortError')); }, { once: true });
  });

// messages: [{ role: 'user' | 'assistant', content }]. Returns { value, text, usage, model }.
// onRetry({ attempt, waitMs }) is called before each wait so the UI can say Gemini is busy.
export async function callGeminiStructured({ apiKey, model, system, messages, schema, signal, onRetry, sleep = wait, fetch: fetchFn = globalThis.fetch }) {
  if (!apiKey) throw new AskError('no_key', 'Add your Gemini API key in Ask settings first.');
  const url = `${API}/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    },
  };
  const init = { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body), signal };
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await send(fetchFn, url, init, apiKey);
      break;
    } catch (err) {
      if (err.code !== 'overloaded' || attempt >= RETRY_DELAYS_MS.length) throw err;
      const waitMs = Math.max(RETRY_DELAYS_MS[attempt], err.retryAfterMs || 0);
      onRetry?.({ attempt: attempt + 1, waitMs });
      await sleep(waitMs, signal);
    }
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new AskError('bad_response', 'Gemini sent a reply I could not read.');
  }
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  const u = data.usageMetadata;
  const usage = u ? { inputTokens: u.promptTokenCount || 0, outputTokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) } : null;
  if (!text) {
    const why = data.promptFeedback?.blockReason || cand?.finishReason || 'empty reply';
    throw new AskError('bad_response', `Gemini gave no answer (${why}).`);
  }
  const parsed = parseJson(text);
  return { value: parsed.value ?? null, parseError: parsed.error || null, text, usage, model, truncated: cand?.finishReason === 'MAX_TOKENS' };
}

// Checks the chosen model against Gemini's model list. Returns { ok, message? }.
// If the list itself cannot be fetched we do not block the run.
const checked = new Set();
export async function validateModel({ apiKey, model, fetch: fetchFn = globalThis.fetch, signal }) {
  const id = `${apiKey.slice(-4)}|${model}`;
  if (checked.has(id)) return { ok: true };
  let res;
  try {
    res = await send(fetchFn, `${API}/models?pageSize=1000`, { headers: { 'x-goog-api-key': apiKey }, signal }, apiKey);
  } catch (err) {
    if (err.code === 'bad_key' || err.code === 'no_key') throw err;
    return { ok: true, skipped: true };
  }
  const data = await res.json().catch(() => null);
  const models = data?.models;
  if (!Array.isArray(models)) return { ok: true, skipped: true };
  const found = models.find((m) => m.name === `models/${model}`);
  if (!found || (found.supportedGenerationMethods && !found.supportedGenerationMethods.includes('generateContent'))) {
    return { ok: false, message: `Gemini does not offer a model called "${model}" for this key. Open Ask settings and pick a current model.` };
  }
  checked.add(id);
  return { ok: true };
}
