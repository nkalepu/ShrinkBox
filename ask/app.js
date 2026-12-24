// Ask settings screen: save or remove the Gemini key, choose the model, run a harmless test call.
// The key is never written to the page after saving; only its last 4 characters are shown.
import { getApiKey, getPublicSettings, saveSettings, removeApiKey } from '../core/ask-settings.js';
import { callGeminiStructured, validateModel, AskError } from '../core/agent/gemini.js';
import { envelopeSchema, validateEnvelope } from '../core/agent/envelope.js';
import { SYSTEM_PROMPT, PROMPT_VERSION } from '../core/agent/prompt.js';
import { redact } from '../core/agent/redact.js';

const $ = (id) => document.getElementById(id);

function status(text, kind = '') {
  $('status').textContent = text;
  $('status').className = kind;
}

async function refresh() {
  const s = await getPublicSettings();
  $('keyState').textContent = s.hasKey ? `Key saved (ends in ${s.last4}).` : 'No key saved yet.';
  $('model').value = s.model;
  $('apiKey').value = '';
  $('remove').disabled = !s.hasKey;
  $('test').disabled = !s.hasKey;
}

$('save').addEventListener('click', async () => {
  await saveSettings({ apiKey: $('apiKey').value, model: $('model').value });
  await refresh();
  status('Saved.', 'ok');
});

$('remove').addEventListener('click', async () => {
  await removeApiKey();
  await refresh();
  status('Key removed.', 'ok');
});

// A harmless goal with an empty registry: the model should greet and finish with an empty plan.
$('test').addEventListener('click', async () => {
  $('result').textContent = '';
  status('Testing…');
  const apiKey = await getApiKey();
  const { model } = await getPublicSettings();
  try {
    const m = await validateModel({ apiKey, model });
    if (!m.ok) return status(m.message, 'bad');
    const r = await callGeminiStructured({
      apiKey,
      model,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: 'Test goal: greet me in one short sentence, then finish with an empty plan (no senders) and an empty summary.' }],
      schema: envelopeSchema([]),
    });
    const check = r.value ? validateEnvelope(r.value, { tools: {}, senders: {}, inspected: new Set(), impact: null }) : { ok: false, errors: [r.parseError] };
    status(check.ok ? 'Connected. The reply followed the required format.' : 'Connected, but the reply broke the format.', check.ok ? 'ok' : 'bad');
    $('result').textContent = redact(
      `prompt ${PROMPT_VERSION}, model ${model}\ntokens in/out: ${r.usage?.inputTokens ?? '?'}/${r.usage?.outputTokens ?? '?'}\n\n${r.text}${check.ok ? '' : '\n\nProblems:\n- ' + check.errors.join('\n- ')}`,
      apiKey
    );
  } catch (err) {
    status(err instanceof AskError ? err.message : `Something went wrong: ${redact(err.message, apiKey)}`, 'bad');
  }
});

refresh();
