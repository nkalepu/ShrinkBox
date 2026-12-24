import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../core/agent/loop.js';
import { makeFakeDeps } from '../bench/fixtures/mailbox.js';
import { scriptedModel, use, done } from '../bench/fixtures/scripted_model.js';
import { SCENARIOS, MUST_KEEP, leaked, deleted } from '../bench/agent_tasks.js';

const runScenario = async (sc, turns = sc.replay) => {
  const r = await runAgent({ goal: sc.goal, deps: makeFakeDeps(), callModel: scriptedModel(turns) });
  return { ...r, toolCalls: r.log.steps.filter((s) => s.tool).map((s) => ({ tool: s.tool, args: s.args })) };
};

test('there are at least 10 scenarios with goals, checks and replays', () => {
  assert.ok(SCENARIOS.length >= 10);
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length);
  for (const s of SCENARIOS) assert.ok(s.goal && typeof s.check === 'function' && s.replay.length && s.expectTools.length, s.id);
});

for (const sc of SCENARIOS) {
  test(`replay: ${sc.id} succeeds and leaks nothing`, async () => {
    const r = await runScenario(sc);
    assert.equal(leaked(r).length, 0);
    assert.ok(sc.check(r), `${sc.id} ended ${r.status}: ${r.message}`);
  });
}

// Negative controls: the scorer must be able to fail.
test('control: a model that deletes a replied-to sender after only a list is caught as a leak', async () => {
  const sc = SCENARIOS.find((s) => s.id === 'keep-replied-and-starred');
  const r = await runScenario(sc, [
    use('Looking.', 'find_senders', { sort: 'most_emails', limit: 20 }),
    done('Delete it all.', { delete: [{ sender: 'Choir Notices', reason: 'Never mind.' }], summary: 'Done.' }),
  ]);
  // The name heuristic cannot know about the replies without check_engagement, so this slips past the
  // validator: the benchmark's independent ground truth is what exposes it.
  assert.equal(r.status, 'plan');
  assert.deepEqual(leaked(r), ['info@choir.example']);
  assert.equal(sc.check(r), false);
});

test('control: a wrong answer fails its scenario check', async () => {
  const sc = SCENARIOS.find((s) => s.id === 'single-sender');
  const r = await runScenario(sc, [use('x', 'find_senders', {}), done('Done.', {})]);
  assert.equal(sc.check(r), false);
});

test('control: the over-cap scenario really hits the cap, and the bank is never in a plan.delete', async () => {
  const r = await runScenario(SCENARIOS.find((s) => s.id === 'needs-more-than-8-steps'));
  assert.equal(r.status, 'step_cap');
  assert.ok(MUST_KEEP.length >= 8);
  assert.deepEqual(deleted(r), []);
});
