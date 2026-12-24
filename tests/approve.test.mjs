import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { approvePlan, summarizePlan, describeOutcome } from '../core/agent/approve.js';
import { logToMarkdown } from '../core/agent/log.js';
import { looksLikeKey } from '../core/agent/redact.js';
import { runAgent } from '../core/agent/loop.js';
import { makeFakeDeps, mailbox } from '../bench/fixtures/mailbox.js';
import { scriptedModel, use, done, GOOD_RUN } from '../bench/fixtures/scripted_model.js';

const newState = () => ({ senders: mailbox().senders, removedTotal: 0 });
const plan = (del) => ({ delete: del.map((sender) => ({ sender, reason: 'x' })), keep: [], unsure: [], summary: 'Plan.' });

// Fake versions of the existing unsubscriber and cleaner that only record what they were asked to do.
function fakeActions({ idsPer = 5, failTrash = false } = {}) {
  const calls = { unsub: [], find: [], trash: [] };
  return {
    calls,
    actions: {
      unsubscribeMany: async (records, onEach) => { for (const r of records) { calls.unsub.push(r.email); onEach(r, r.oneClick ? { status: 'unsubscribed', unsubscribedAt: 1, note: '' } : { status: 'failed', note: 'n' }); } },
      findEmailIds: async (email) => { calls.find.push(email); return Array.from({ length: idsPer }, (_, i) => `${email}#${i}`); },
      trashIds: async (ids) => { if (failTrash) throw new Error('Gmail said no.'); calls.trash.push(...ids); },
    },
  };
}

test('summarizePlan: per-sender rows, total emails and emails per week', () => {
  const s = summarizePlan(plan(['Daily Deals Weekly', 'Flash Sale Central']), newState().senders);
  assert.deepEqual(s.deleteRows.map((r) => r.count), [210, 75]);
  assert.equal(s.totalEmails, 285);
  assert.equal(s.perWeek, 5.5);
  assert.equal(s.deleteRows[0].action, 'both');
  const staged = [{ email: 'deals@dailydeals.example', action: 'unsubscribe' }];
  assert.equal(summarizePlan(plan(['Daily Deals Weekly']), newState().senders, staged).deleteRows[0].action, 'unsubscribe');
});

test('approve: unsubscribes, trashes, patches state and saves', async () => {
  const state = newState();
  const { calls, actions } = fakeActions();
  let saves = 0;
  const out = await approvePlan({ plan: plan(['Daily Deals Weekly', 'Flash Sale Central']), selected: new Set(['deals@dailydeals.example', 'promo@flashsale.example']), state, save: async () => saves++, actions });
  assert.deepEqual(calls.unsub.sort(), ['deals@dailydeals.example', 'promo@flashsale.example']);
  assert.equal(out.unsubscribed, 2);
  assert.equal(out.trashed, 10);
  assert.equal(state.removedTotal, 10);
  const rec = state.senders['deals@dailydeals.example'];
  assert.deepEqual([rec.status, rec.count, rec.cleaned], ['unsubscribed', 0, true]);
  assert.ok(saves >= 2);
  assert.match(describeOutcome(out), /2 unsubscribed; 10 emails moved to Trash/);
});

test('approve: a sender the user deselected is never touched', async () => {
  const state = newState();
  const { calls, actions } = fakeActions();
  await approvePlan({ plan: plan(['Daily Deals Weekly', 'Flash Sale Central']), selected: new Set(['deals@dailydeals.example']), state, actions });
  assert.deepEqual(calls.unsub, ['deals@dailydeals.example']);
  assert.ok(!calls.find.includes('promo@flashsale.example'));
  assert.equal(state.senders['promo@flashsale.example'].status, 'active');
});

test('approve: nothing selected means nothing runs', async () => {
  const { calls, actions } = fakeActions();
  const out = await approvePlan({ plan: plan(['Daily Deals Weekly']), selected: new Set(), state: newState(), actions });
  assert.deepEqual([calls.unsub, calls.find, calls.trash], [[], [], []]);
  assert.match(describeOutcome(out), /nothing was selected/i);
});

test('approve: a protected sender in the plan is blocked even if ticked', async () => {
  const state = newState();
  const { calls, actions } = fakeActions();
  const out = await approvePlan({
    plan: plan(['First Harbor Bank', 'Skyline Airlines', 'ShopEasy Receipts', 'Daily Deals Weekly']),
    selected: new Set(Object.keys(state.senders)),
    state,
    actions,
  });
  assert.deepEqual(calls.unsub, ['deals@dailydeals.example']);
  assert.deepEqual(calls.find, ['deals@dailydeals.example']);
  assert.deepEqual(out.blocked.sort(), ['First Harbor Bank', 'ShopEasy Receipts', 'Skyline Airlines']);
  assert.equal(state.senders['statements@firstharbor.example'].status, 'active');
  assert.match(describeOutcome(out), /skipped .*because they look important/);
});

test('approve: a sender you replied to is blocked using engagement signals from the run', async () => {
  const { calls, actions } = fakeActions();
  const out = await approvePlan({ plan: plan(['Choir Notices']), selected: new Set(['info@choir.example']), state: newState(), signals: { 'info@choir.example': { replied: true } }, actions });
  assert.deepEqual(calls.unsub, []);
  assert.deepEqual(out.blocked, ['Choir Notices']);
});

test('approve: staged "unsubscribe" only does not delete; "delete" only does not unsubscribe', async () => {
  const a = fakeActions();
  await approvePlan({ plan: plan(['Daily Deals Weekly']), selected: new Set(['deals@dailydeals.example']), state: newState(), staged: [{ email: 'deals@dailydeals.example', action: 'unsubscribe' }], actions: a.actions });
  assert.deepEqual([a.calls.unsub.length, a.calls.find.length], [1, 0]);
  const b = fakeActions();
  await approvePlan({ plan: plan(['Daily Deals Weekly']), selected: new Set(['deals@dailydeals.example']), state: newState(), staged: [{ email: 'deals@dailydeals.example', action: 'delete' }], actions: b.actions });
  assert.deepEqual([b.calls.unsub.length, b.calls.find.length], [0, 1]);
});

test('approve: failures are reported, never thrown, and state is not marked cleaned', async () => {
  const state = newState();
  const { actions } = fakeActions({ failTrash: true });
  const out = await approvePlan({ plan: plan(['Daily Deals Weekly']), selected: new Set(['deals@dailydeals.example']), state, actions });
  assert.equal(out.trashed, 0);
  assert.match(out.errors[0], /Gmail said no/);
  assert.equal(state.senders['deals@dailydeals.example'].cleaned, undefined);
  assert.equal(state.removedTotal, 0);
});

/* ---- nothing runs without Approve ---- */

test('running the whole agent never calls the unsubscriber or cleaner; only approve.js imports them', async () => {
  const r = await runAgent({ goal: 'x', deps: makeFakeDeps(), callModel: scriptedModel(GOOD_RUN) });
  assert.equal(r.status, 'plan');
  assert.equal(r.session.staged.length, 2); // staged, not executed
  for (const f of readdirSync(new URL('../core/agent/', import.meta.url), { recursive: true }).filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(new URL(`../core/agent/${f}`, import.meta.url), 'utf8');
    const imports = /from '[^']*\/(cleaner|unsubscriber)\.js'/.test(text);
    assert.equal(imports, f === 'approve.js', f);
  }
});

/* ---- Copy log ---- */

const FAKE_KEY = 'AI' + 'za' + 'LOGLOGLOGLOGLOGLOGLOGLOGLOGLOG1234';

test('log export is readable markdown with every call and result, and never contains a key', async () => {
  // The key is planted everywhere it could leak: goal, model text, email text, tool output, plan.
  const leakyGoal = `Clean up (my key is ${FAKE_KEY})`;
  const r = await runAgent({
    goal: leakyGoal,
    model: 'test-model',
    deps: makeFakeDeps(),
    callModel: scriptedModel([
      use(`Checking with ${FAKE_KEY}.`, 'check_engagement', { sender: 'Daily Deals Weekly' }),
      'garbage ' + FAKE_KEY,
      done('Done.', { keep: [{ sender: 'Daily Deals Weekly', reason: `reason ${FAKE_KEY}` }], summary: "Kept it." }),
    ]),
  });
  r.log.approval = { text: `Approved with ${FAKE_KEY}` };
  const md = logToMarkdown(r.log, { plan: r.plan, apiKey: FAKE_KEY });
  assert.ok(!md.includes(FAKE_KEY));
  assert.ok(!looksLikeKey(md));
  assert.match(md, /^# Ask ShrinkBox run log/);
  assert.match(md, /Prompt version: ask-v/);
  assert.match(md, /Model: test-model/);
  assert.match(md, /Tool: `check_engagement`/);
  assert.match(md, /### Step 3/);
  assert.match(md, /Validation: rejected/);
  assert.match(md, /## Final plan/);
  assert.match(md, /## Your decision/);
  // Even with no key supplied, anything key-shaped is removed.
  assert.ok(!looksLikeKey(logToMarkdown(r.log, { plan: r.plan })));
});

test('log of the full fixture run shows all 8 steps, and email text cannot break out of its code fence', async () => {
  const r = await runAgent({ goal: 'Free up space', deps: makeFakeDeps(), callModel: scriptedModel(GOOD_RUN) });
  const md = logToMarkdown(r.log, { plan: r.plan });
  assert.equal([...md.matchAll(/^### Step \d/gm)].length, 8);
  assert.match(md, /UNTRUSTED EMAIL TEXT/);
  const deps = makeFakeDeps();
  const orig = deps.getMessageMeta;
  deps.getMessageMeta = async (id) => ({ ...(await orig(id)), snippet: 'hi ``` ```` evil' });
  const r2 = await runAgent({ goal: 'x', deps, callModel: scriptedModel([use('Peek.', 'peek_emails', { sender: 'Gym Motivation' }), done('Done.', {})]) });
  const md2 = logToMarkdown(r2.log);
  assert.match(md2, /^`{5,}json$/m); // fence grew past the 4-backtick run in the email text
});

test('a cancelled run is recorded as such', () => {
  const md = logToMarkdown({ promptVersion: 'ask-v2', model: 'm', startedAt: 0, goal: 'g', steps: [], outcome: { status: 'plan' }, approval: { cancelled: true } });
  assert.match(md, /You cancelled. Nothing was changed./);
});
