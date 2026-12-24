// The JSON envelope every model turn must follow, and the checks that go beyond schema validity.
import { validate } from '../schema.js';
import { protectionFor } from './protected.js';

// One object holding every argument any tool may take, all optional. Each tool checks its own args.
export const ARGS_PROPERTIES = {
  sender: { type: 'string' },
  senders: { type: 'array', items: { type: 'string' } },
  days: { type: 'integer' },
  min_emails: { type: 'integer' },
  max_emails: { type: 'integer' },
  not_seen_days: { type: 'integer' },
  category: { type: 'string' },
  search: { type: 'string' },
  sort: { type: 'string', enum: ['most_emails', 'least_emails', 'newest', 'oldest'] },
  limit: { type: 'integer' },
  action: { type: 'string', enum: ['unsubscribe', 'delete', 'both'] },
};

const planList = { type: 'array', items: { type: 'object', properties: { sender: { type: 'string' }, reason: { type: 'string' } }, required: ['sender', 'reason'] } };

// Schema sent to Gemini. Property order matters: "say" is written before the action.
export function envelopeSchema(toolNames) {
  return {
    type: 'object',
    properties: {
      say: { type: 'string' },
      next: { type: 'string', enum: ['use_tool', 'finish'] },
      tool: { type: ['string', 'null'], enum: [...toolNames, null] },
      args: { type: ['object', 'null'], properties: ARGS_PROPERTIES },
      plan: {
        type: ['object', 'null'],
        properties: { delete: planList, keep: planList, unsure: planList, summary: { type: 'string' } },
        required: ['delete', 'keep', 'unsure', 'summary'],
      },
    },
    required: ['say', 'next', 'tool', 'args', 'plan'],
  };
}

/* ---------- finding senders ---------- */

const norm = (s) => String(s || '').trim().toLowerCase();

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

// Finds a scanned sender by email or display name.
// Returns { email } on success, { ambiguous } if a name is shared, or { suggestions } if unknown.
export function resolveSender(ref, senders) {
  const q = norm(ref);
  const all = Object.values(senders || {});
  if (!q) return { suggestions: [] };
  if (senders[q]) return { email: q };
  const byName = all.filter((s) => norm(s.name) === q);
  if (byName.length === 1) return { email: byName[0].email };
  if (byName.length > 1) return { ambiguous: byName.map((s) => s.email) };
  const scored = all
    .map((s) => {
      const label = norm(s.name) || s.email;
      const near = label.includes(q) || q.includes(label) ? 0 : distance(q, label) / Math.max(q.length, label.length);
      return { s, near };
    })
    .filter((x) => x.near < 0.6)
    .sort((a, b) => a.near - b.near)
    .slice(0, 3)
    .map((x) => x.s.name || x.s.email);
  return { suggestions: scored };
}

function senderProblem(ref, senders) {
  const r = resolveSender(ref, senders);
  if (r.email) return null;
  if (r.ambiguous) return `"${ref}" matches several senders (${r.ambiguous.join(', ')}). Use the exact email address.`;
  return `I can't find a sender called "${ref}" in the scanned data.${r.suggestions.length ? ` Did you mean ${r.suggestions.map((n) => `"${n}"`).join(' or ')}?` : ''}`;
}

/* ---------- plan checks ---------- */

const numbersIn = (text) => [...String(text).matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, '')));

// ctx: { senders, inspected:Set<email>, impact:null|{numbers:number[]}, signals:{[email]:{replied,starred}} }
function checkPlan(plan, ctx) {
  const errors = [];
  const listed = { delete: [], keep: [], unsure: [] };
  for (const bucket of ['delete', 'keep', 'unsure']) {
    for (const item of plan[bucket]) {
      const problem = senderProblem(item.sender, ctx.senders);
      if (problem) {
        errors.push(problem);
        continue;
      }
      const { email } = resolveSender(item.sender, ctx.senders);
      listed[bucket].push(email);
      if (!ctx.inspected.has(email))
        errors.push(`"${item.sender}" is in your plan but you have not looked at it yet. Check it with a tool first, or leave it out.`);
      if (bucket === 'delete') {
        const p = protectionFor(ctx.senders[email], ctx.signals?.[email]);
        if (p.protected)
          errors.push(`"${item.sender}" looks important (${p.reasons.join(', ')}), so it can never go in the delete list. Move it to keep or unsure.`);
      }
    }
  }
  const nums = numbersIn(plan.summary);
  if (nums.length) {
    if (!ctx.impact) {
      errors.push('The summary quotes numbers, but you never ran the impact estimate. Run it first, or remove the numbers from the summary.');
    } else {
      const allowed = new Set([...ctx.impact.numbers, listed.delete.length, listed.keep.length, listed.unsure.length]);
      const stray = nums.filter((n) => !allowed.has(n));
      if (stray.length) errors.push(`The summary quotes ${stray.join(', ')}, which the impact estimate did not return. Use only its figures.`);
    }
  }
  return errors;
}

// Safety net for approval time: moves protected senders out of the delete list into unsure.
export function sanitizePlan(plan, ctx) {
  const out = { ...plan, delete: [], unsure: [...plan.unsure] };
  for (const item of plan.delete) {
    const r = resolveSender(item.sender, ctx.senders);
    const rec = r.email && ctx.senders[r.email];
    const p = rec ? protectionFor(rec, ctx.signals?.[r.email]) : { protected: true, reasons: ['unknown sender'] };
    if (p.protected) out.unsure.push({ sender: item.sender, reason: `Protected (${p.reasons.join(', ')}). ${item.reason}` });
    else out.delete.push(item);
  }
  return out;
}

/* ---------- the validator ---------- */

// core/schema.js has no nullable types, so the envelope's shape is checked by hand.
function checkShape(v, toolNames) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return ['The reply must be a JSON object.'];
  const errors = [];
  for (const k of Object.keys(v)) if (!['say', 'next', 'tool', 'args', 'plan'].includes(k)) errors.push(`Unexpected field "${k}".`);
  if (typeof v.say !== 'string') errors.push('"say" must be a string.');
  if (!['use_tool', 'finish'].includes(v.next)) errors.push('"next" must be "use_tool" or "finish".');
  if (v.tool != null && !toolNames.includes(v.tool)) errors.push(`"${v.tool}" is not a tool I have. Choose one of: ${toolNames.join(', ')}.`);
  if (v.args != null) errors.push(...validate(v.args, { type: 'object', properties: ARGS_PROPERTIES, additionalProperties: false }, 'args'));
  if (v.plan != null) {
    const planSchema = { type: 'object', properties: { delete: planList, keep: planList, unsure: planList, summary: { type: 'string' } }, required: ['delete', 'keep', 'unsure', 'summary'] };
    errors.push(...validate(v.plan, planSchema, 'plan'));
  }
  return errors;
}

// ctx adds: tools: { [name]: { parameters } }
// Returns { ok: true, value } or { ok: false, errors: [plain sentences to feed back to the model] }.
export function validateEnvelope(value, ctx) {
  const tools = ctx.tools || {};
  const shapeErrors = checkShape(value, Object.keys(tools));
  if (shapeErrors.length) return { ok: false, errors: shapeErrors };
  if (!value.say.trim()) return { ok: false, errors: ['"say" must be one plain sentence.'] };

  if (value.next === 'finish') {
    const errors = [];
    if (value.tool !== null) errors.push('When you finish, "tool" must be null.');
    if (!value.plan) return { ok: false, errors: [...errors, 'When you finish, "plan" is required.'] };
    return planResult(value, errors, ctx);
  }

  const errors = [];
  if (!value.tool) return { ok: false, errors: ['"tool" is required when next is use_tool.'] };
  if (value.plan !== null) errors.push('"plan" must be null until you finish.');
  const args = value.args || {};
  errors.push(...validate(args, tools[value.tool].parameters).map((e) => e.replace(/^\$/, 'args')));
  const refs = [...(typeof args.sender === 'string' ? [args.sender] : []), ...(Array.isArray(args.senders) ? args.senders : [])];
  for (const ref of refs) {
    const problem = senderProblem(ref, ctx.senders);
    if (problem) errors.push(problem);
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

function planResult(value, errors, ctx) {
  const all = [...errors, ...checkPlan(value.plan, ctx)];
  return all.length ? { ok: false, errors: all } : { ok: true, value };
}
