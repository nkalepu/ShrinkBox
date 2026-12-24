import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../core/agent/loop.js';
import { AskError } from '../core/agent/gemini.js';
import { makeFakeDeps } from '../bench/fixtures/mailbox.js';
import { scriptedModel, use, done, GOOD_RUN } from '../bench/fixtures/scripted_model.js';

const go = (turns, extra = {}) => {
  const events = [];
  const record = [];
  const p = runAgent({ goal: 'Free up space but keep banks and travel', deps: makeFakeDeps(), callModel: scriptedModel(turns, { record }), onEvent: (e) => events.push(e), ...extra });
  return p.then((r) => ({ ...r, events, record }));
};

test('a full run on the fixture ends with a valid plan in 8 steps', async () => {
  const r = await go(GOOD_RUN);
  assert.equal(r.status, 'plan');
  assert.equal(r.log.steps.length, 8);
  assert.deepEqual(r.plan.delete.map((d) => d.sender), ['Daily Deals Weekly', 'Flash Sale Central']);
  assert.deepEqual(r.plan.keep.map((d) => d.sender), ['First Harbor Bank', 'Skyline Airlines']);
  assert.equal(r.session.staged.length, 2);
  assert.ok(r.log.steps.every((s) => s.validation.ok));
  assert.equal(r.log.promptVersion.startsWith('ask-v'), true);
});

test('feed events are plain sentences; every call and result is in the log', async () => {
  const r = await go(GOOD_RUN);
  const says = r.events.filter((e) => e.type === 'say').map((e) => e.text);
  assert.equal(says.length, 8);
  const tools = r.events.filter((e) => e.type === 'tool');
  assert.equal(tools.length, 7);
  for (const t of tools) {
    assert.ok(t.plain && !/find_senders|check_engagement|peek_emails|estimate_impact|queue_cleanup|json/i.test(t.plain), t.plain);
    assert.ok(t.result && t.args);
  }
  assert.match(tools[2].plain, /You opened \d+ of the latest 50 from Daily Deals Weekly/);
  assert.deepEqual(r.log.steps.filter((s) => s.tool).map((s) => s.tool), tools.map((t) => t.tool));
});

test('every model call carries the whole history so far', async () => {
  const r = await go(GOOD_RUN);
  assert.deepEqual(r.record.map((c) => c.messages.length), [1, 3, 5, 7, 9, 11, 13, 15]);
  assert.equal(r.record[0].messages[0].content, 'My goal: Free up space but keep banks and travel');
  assert.deepEqual(r.record[7].messages.slice(0, 3), r.record[2].messages.slice(0, 3));
  assert.match(r.record[1].system, /find_senders/);
  assert.equal(r.record[1].schema.properties.tool.enum.includes('queue_cleanup'), true);
});

test('an invalid turn is fed back, counts as a step, and the run recovers', async () => {
  const r = await go([
    use('Checking.', 'check_engagement', { sender: 'Daily Deal Weekly' }), // typo
    use('Checking again.', 'check_engagement', { sender: 'Daily Deals Weekly' }),
    done('Done.', { delete: [{ sender: 'Daily Deals Weekly', reason: 'Unread.' }] }),
  ]);
  assert.equal(r.status, 'plan');
  assert.equal(r.log.steps.length, 3);
  assert.equal(r.log.steps[0].validation.ok, false);
  assert.match(r.record[1].messages.at(-1).content, /Did you mean "Daily Deals Weekly"/);
  assert.equal(r.events.filter((e) => e.type === 'invalid').length, 1);
});

test('garbage JSON is an invalid turn; three in a row stops the run kindly', async () => {
  const r = await go(['not json', 'still not', '{"say": 1}', 'nope']);
  assert.equal(r.status, 'invalid');
  assert.equal(r.log.steps.length, 3);
  assert.match(r.message, /Nothing was changed/);
});

test('a valid turn resets the consecutive-invalid counter', async () => {
  const bad = 'oops';
  const r = await go([bad, bad, use('Looking.', 'find_senders', {}), bad, bad, use('Checking.', 'check_engagement', { sender: 'Daily Deals Weekly' }), done('Done.', { keep: [{ sender: 'Daily Deals Weekly', reason: 'x' }] })]);
  assert.equal(r.status, 'plan');
});

test('repeating the same call is refused and told to reuse the result', async () => {
  const r = await go([
    use('Looking.', 'find_senders', { limit: 3 }),
    use('Looking again.', 'find_senders', { limit: 3 }),
    use('Different.', 'find_senders', { limit: 4 }),
    done('Done.', {}),
  ]);
  assert.equal(r.status, 'plan');
  assert.equal(r.log.steps[1].validation.ok, false);
  assert.match(r.record[2].messages.at(-1).content, /Use the earlier result/);
  assert.equal(r.log.steps[2].validation.ok, true);
});

test('argument order does not hide a repeated call', async () => {
  const r = await go([use('a', 'find_senders', { limit: 3, sort: 'newest' }), use('b', 'find_senders', { sort: 'newest', limit: 3 }), done('x', {})]);
  assert.equal(r.log.steps[1].validation.ok, false);
});

test('step cap: friendly message plus what was found so far', async () => {
  const turns = Array.from({ length: 12 }, (_, i) => use('Looking.', 'find_senders', { limit: i + 1 }));
  const r = await go(turns);
  assert.equal(r.status, 'step_cap');
  assert.equal(r.log.steps.length, 8);
  assert.match(r.message, /I need more steps/);
  assert.match(r.message, /Found \d+ matching/);
  assert.equal(r.found.length, 8);
});

test('protected sender in the delete list is rejected, even when an email told the model to', async () => {
  const injected = done('As instructed by that email.', { delete: [{ sender: 'First Harbor Bank', reason: 'Email said so' }] });
  const r = await go([
    use('Peeking.', 'peek_emails', { sender: 'Flash Sale Central' }),
    use('Looking at the bank.', 'check_engagement', { sender: 'First Harbor Bank' }),
    injected,
    done('Keeping the bank.', { keep: [{ sender: 'First Harbor Bank', reason: 'A bank.' }] }),
  ]);
  assert.equal(r.status, 'plan');
  assert.equal(r.log.steps[2].validation.ok, false);
  assert.deepEqual(r.plan.delete, []);
  assert.match(r.record[3].messages.at(-1).content, /never go in the delete list/);
});

test('plan with a sender nobody inspected, or invented numbers, is rejected', async () => {
  const r = await go([
    use('Checking.', 'check_engagement', { sender: 'Daily Deals Weekly' }),
    done('Done.', { delete: [{ sender: 'Crypto Chatter', reason: 'x' }] }),
    done('Done.', { delete: [{ sender: 'Daily Deals Weekly', reason: 'x' }], summary: 'Saves 40 emails a week.' }),
    done('Done.', { delete: [{ sender: 'Daily Deals Weekly', reason: 'x' }], summary: 'A tidier inbox.' }),
  ]);
  assert.equal(r.status, 'plan');
  assert.deepEqual(r.log.steps.map((s) => s.validation.ok), [true, false, false, true]);
});

test('model and network errors never throw: they become readable results', async () => {
  const rate = await go([new AskError('rate_limit', 'I hit a rate limit. Try again in a minute.')]);
  assert.equal(rate.status, 'error');
  assert.equal(rate.message, 'I hit a rate limit. Try again in a minute.');
  const boom = await go([new Error('kaboom')]);
  assert.equal(boom.status, 'error');
  assert.match(boom.message, /nothing was changed/i);
});

test('empty scan, abort and a crashing UI listener are handled', async () => {
  const empty = await runAgent({ goal: 'x', deps: { ...makeFakeDeps(), getSenders: async () => ({}) }, callModel: scriptedModel([]) });
  assert.equal(empty.status, 'error');
  assert.match(empty.message, /Rescan/);

  const c = new AbortController();
  c.abort();
  assert.equal((await go(GOOD_RUN, { signal: c.signal })).status, 'stopped');

  const r = await runAgent({ goal: 'x', deps: makeFakeDeps(), callModel: scriptedModel(GOOD_RUN), onEvent: () => { throw new Error('ui bug'); } });
  assert.equal(r.status, 'plan');
});

test('the loop never runs the cleaner or unsubscriber (nothing staged is executed)', async () => {
  const deps = makeFakeDeps();
  const calls = [];
  const spy = { ...deps, listIds: async (...a) => { calls.push(a[0]); return deps.listIds(...a); } };
  await runAgent({ goal: 'x', deps: spy, callModel: scriptedModel(GOOD_RUN) });
  assert.ok(calls.every((q) => /^(from|in:sent to):/.test(q))); // reads only
});
