// Keeps API keys out of logs and exports.
const KEY_SHAPE = /AIza[0-9A-Za-z_-]{30,}/g;

export const looksLikeKey = (text) => /AIza[0-9A-Za-z_-]{30,}/.test(String(text));

// Removes the exact key (if given) and anything shaped like a Google API key.
export function redact(text, apiKey) {
  let out = String(text);
  if (apiKey && apiKey.length >= 8) out = out.split(apiKey).join('[key removed]');
  return out.replace(KEY_SHAPE, '[key removed]');
}
