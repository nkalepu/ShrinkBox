// The five tools, plus the one place that runs them: it records what each tool saw into the
// session, limits result size, and turns any crash into a readable error.
import find_senders from './tools/find_senders.js';
import check_engagement from './tools/check_engagement.js';
import peek_emails from './tools/peek_emails.js';
import estimate_impact from './tools/estimate_impact.js';
import queue_cleanup from './tools/queue_cleanup.js';

export const TOOLS = [find_senders, check_engagement, peek_emails, estimate_impact, queue_cleanup];
export const toolNames = () => TOOLS.map((t) => t.name);

// The shape validateEnvelope() expects.
export const toolsForValidator = () => Object.fromEntries(TOOLS.map((t) => [t.name, { parameters: t.parameters }]));

// What the model is told about the tools (for the prompt).
export const describeTools = () => TOOLS.map((t) => `- ${t.name}: ${t.description}`).join('\n');

export const MAX_RESULT_CHARS = 6000;

function limit(data) {
  let out = data;
  let text = JSON.stringify(out);
  if (text.length <= MAX_RESULT_CHARS) return out;
  const key = ['rows', 'per_sender', 'staged'].find((k) => Array.isArray(out[k]));
  if (key) {
    out = { ...out, [key]: [...out[key]], truncated: true };
    while (out[key].length > 1 && JSON.stringify(out).length > MAX_RESULT_CHARS) out[key].pop();
    text = JSON.stringify(out);
  }
  return text.length <= MAX_RESULT_CHARS ? out : { truncated: true, text: text.slice(0, MAX_RESULT_CHARS) };
}

// Records what the sender-level tools returned so the validator can check the final plan.
function record(name, data, session) {
  if (name === 'find_senders') data._senders?.forEach((e) => session.inspected.add(e));
  if (name === 'check_engagement' || name === 'peek_emails') session.inspected.add(data._email);
  if (name === 'check_engagement') session.signals[data._email] = { ...session.signals[data._email], ...data._signals };
  if (name === 'estimate_impact') session.impact = { numbers: data._numbers };
}

export async function runTool(name, args, deps, session) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `There is no tool called "${name}". Choose one of: ${toolNames().join(', ')}.` };
  let result;
  try {
    result = await tool.run(args || {}, { ...deps, session });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return { ok: false, error: `That step failed (${String(err?.message || err).slice(0, 150)}). Try a different approach or finish with what you have.` };
  }
  if (!result.ok) return result;
  record(name, result.data, session);
  const visible = Object.fromEntries(Object.entries(result.data).filter(([k]) => !k.startsWith('_')));
  return { ok: true, data: limit(visible) };
}
