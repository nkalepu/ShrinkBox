// Ask ShrinkBox settings. Stored in chrome.storage.local under "askSettings", separate from the
// existing "aiSettings" so the AI triage page is unaffected. The key never leaves this module
// except as the return value of getApiKey(), which only the Gemini call uses.
import { ASK_DEFAULT_MODEL } from './config.js';

const KEY = 'askSettings';
const area = (storage) => storage || globalThis.chrome?.storage?.local;

async function read(storage) {
  const got = await area(storage).get(KEY);
  return got[KEY] || {};
}

export async function getApiKey(storage) {
  return (await read(storage)).apiKey || '';
}

export async function getModel(storage) {
  return (await read(storage)).model || ASK_DEFAULT_MODEL;
}

// Safe to show in the UI: never contains the key, only whether one is saved and its last 4 characters.
export async function getPublicSettings(storage) {
  const s = await read(storage);
  return { hasKey: !!s.apiKey, last4: s.apiKey ? s.apiKey.slice(-4) : '', model: s.model || ASK_DEFAULT_MODEL };
}

export async function saveSettings({ apiKey, model }, storage) {
  const current = await read(storage);
  const next = { ...current };
  if (typeof apiKey === 'string' && apiKey.trim()) next.apiKey = apiKey.trim();
  if (typeof model === 'string') next.model = model.trim() || ASK_DEFAULT_MODEL;
  await area(storage).set({ [KEY]: next });
}

export async function removeApiKey(storage) {
  const { apiKey, ...rest } = await read(storage);
  await area(storage).set({ [KEY]: rest });
}
