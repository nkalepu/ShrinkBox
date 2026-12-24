import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEnvelope, resolveSender, sanitizePlan, envelopeSchema } from '../core/agent/envelope.js';
import { protectionFor } from '../core/agent/protected.js';

// Synthetic senders only.
const senders = {
  'deals@dailydeals.example': { email: 'deals@dailydeals.example', name: 'Daily Deals Weekly', count: 120, lastDate: 1 },
  'news@techdigest.example': { email: 'news@techdigest.example', name: 'Tech Digest', count: 40, lastDate: 1 },
  'alerts@firstbank.example': { email: 'alerts@firstbank.example', name: 'First Bank Alerts', count: 12, lastDate: 1 },
  'a@shop1.example': { email: 'a@shop1.example', name: 'Shop', count: 5, lastDate: 1 },
  'b@shop2.example': { email: 'b@shop2.example', name: 'Shop', count: 6, lastDate: 1 },
};
const tools = {
  check_engagement: { parameters: { type: 'object', properties: { sender: { type: 'string' }, days: { type: 'integer', minimum: 1, maximum: 365 } }, required: ['sender'] } },
  estimate_impact: { parameters: { type: 'object', properties: { senders: { type: 'array', items: { type: 'string' } } }, required: ['senders'] } },
};
const ctx = (extra = {}) => ({ tools, senders, inspected: new Set(), impact: null, signals: {}, ...extra });
const turn = (o) => ({ say: 'Checking.', next: 'use_tool', tool: 'check_engagement', args: { sender: 'Daily Deals Weekly', days: 60 }, plan: null, ...o });
const finish = (plan) => ({ say: 'Done.', next: 'finish', tool: null, args: null, plan: { delete: [], keep: [], unsure: [], summary: 'Plan ready.', ...plan } });

test('a valid tool turn passes', () => assert.equal(validateEnvelope(turn({}), ctx()).ok, true));

test('rejects unknown tool, extra fields, bad args', () => {
  assert.match(validateEnvelope(turn({ tool: 'rm_rf' }), ctx()).errors[0], /not a tool/);
  assert.equal(validateEnvelope({ ...turn({}), extra: 1 }, ctx()).ok, false);
  assert.equal(validateEnvelope(turn({ args: { sender: 'Daily Deals Weekly', days: 9999 } }), ctx()).ok, false);
  assert.equal(validateEnvelope(turn({ args: { days: 30 } }), ctx()).ok, false); // sender missing
});

test('unknown sender gets "Did you mean"', () => {
  const r = validateEnvelope(turn({ args: { sender: 'Daily Deal Weekly' } }), ctx());
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /Did you mean "Daily Deals Weekly"/);
});

test('ambiguous display name asks for the email address', () => {
  assert.ok(resolveSender('Shop', senders).ambiguous);
  assert.match(validateEnvelope(turn({ args: { sender: 'Shop' } }), ctx()).errors[0], /several senders/);
});

test('finish needs tool null and a plan; use_tool needs plan null', () => {
  assert.equal(validateEnvelope({ ...finish({}), tool: 'check_engagement' }, ctx()).ok, false);
  assert.equal(validateEnvelope({ ...finish({}), plan: null }, ctx()).ok, false);
  assert.equal(validateEnvelope(turn({ plan: { delete: [], keep: [], unsure: [], summary: '' } }), ctx()).ok, false);
});

test('plan may only contain inspected senders', () => {
  const plan = finish({ delete: [{ sender: 'Daily Deals Weekly', reason: 'unread' }] });
  assert.match(validateEnvelope(plan, ctx()).errors[0], /not looked at/);
  assert.equal(validateEnvelope(plan, ctx({ inspected: new Set(['deals@dailydeals.example']) })).ok, true);
});

test('protected senders can never be in plan.delete', () => {
  const plan = finish({ delete: [{ sender: 'First Bank Alerts', reason: 'noisy' }] });
  const r = validateEnvelope(plan, ctx({ inspected: new Set(['alerts@firstbank.example']) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /can never go in the delete list/);
  const keep = finish({ keep: [{ sender: 'First Bank Alerts', reason: 'bank' }] });
  assert.equal(validateEnvelope(keep, ctx({ inspected: new Set(['alerts@firstbank.example']) })).ok, true);
});

test('replied or starred makes any sender protected', () => {
  const plan = finish({ delete: [{ sender: 'Tech Digest', reason: 'x' }] });
  const base = { inspected: new Set(['news@techdigest.example']) };
  assert.equal(validateEnvelope(plan, ctx(base)).ok, true);
  assert.equal(validateEnvelope(plan, ctx({ ...base, signals: { 'news@techdigest.example': { replied: 1 } } })).ok, false);
});

test('summary numbers need an impact estimate and must match it', () => {
  const base = { inspected: new Set(['deals@dailydeals.example']) };
  const plan = (summary) => finish({ delete: [{ sender: 'Daily Deals Weekly', reason: 'x' }], summary });
  assert.match(validateEnvelope(plan('Stops 30 emails a week.'), ctx(base)).errors[0], /never ran the impact estimate/);
  const impact = { numbers: [30, 120] };
  assert.equal(validateEnvelope(plan('Stops 30 emails a week, 120 in total.'), ctx({ ...base, impact })).ok, true);
  assert.equal(validateEnvelope(plan('Stops 31 emails a week.'), ctx({ ...base, impact })).ok, false);
  assert.equal(validateEnvelope(plan('A tidy plan with no figures.'), ctx(base)).ok, true);
});

test('sanitizePlan moves protected senders out of delete (approval-time backstop)', () => {
  const out = sanitizePlan(finish({ delete: [{ sender: 'First Bank Alerts', reason: 'noisy' }, { sender: 'Daily Deals Weekly', reason: 'unread' }] }).plan, ctx());
  assert.deepEqual(out.delete.map((d) => d.sender), ['Daily Deals Weekly']);
  assert.equal(out.unsure[0].sender, 'First Bank Alerts');
});

test('protection heuristics', () => {
  for (const [name, email] of [['Chase Alerts', 'a@chase.example'], ['Skyline Airlines', 'x@skyline.example'], ['PayPal Receipts', 'r@paypal.example'], ['Revenue Office', 'x@revenue.gov'], ['City Clinic', 'x@cityclinic.example']])
    assert.equal(protectionFor({ name, email }).protected, true, name);
  assert.equal(protectionFor({ name: 'Urban Threads 40% OFF', email: 'sale@urbanthreads.example' }).protected, false);
});

test('model schema puts "say" first and lists the tools', () => {
  const s = envelopeSchema(['find_senders']);
  assert.equal(Object.keys(s.properties)[0], 'say');
  assert.deepEqual(s.properties.tool.enum, ['find_senders', null]);
});
