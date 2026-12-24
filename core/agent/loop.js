// The agent loop. Every model call carries the whole history. Never throws: always returns a result.
import { ASK_STEP_CAP, ASK_RETRY_CAP } from '../config.js';
import { PROMPT_VERSION, buildSystem } from './prompt.js';
import { envelopeSchema, validateEnvelope } from './envelope.js';
import { TOOLS, toolNames, toolsForValidator, describeTools, runTool } from './registry.js';
import { createSession } from './session.js';
import { plainResult } from './plain.js';
import { AskError } from './gemini.js';

const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

// callModel({ system, messages, schema }) -> { value, text, usage, parseError, truncated }
// onEvent(event) gets: say | tool | invalid | plan | end
// Returns { status: 'plan' | 'step_cap' | 'invalid' | 'error' | 'stopped', plan?, message, found, log, session }
export async function runAgent({ goal, deps, callModel, model = '', session = createSession(), onEvent, signal, stepCap = ASK_STEP_CAP, retryCap = ASK_RETRY_CAP }) {
  const log = { promptVersion: PROMPT_VERSION, model, goal, startedAt: Date.now(), steps: [], outcome: null };
  const found = [];
  const emit = (e) => { try { onEvent?.(e); } catch { /* a UI error must not stop the run */ } };
  const finish = (status, message, plan) => {
    log.outcome = { status, message };
    if (plan) log.plan = plan;
    emit({ type: 'end', status, message });
    return { status, message, plan, found, log, session };
  };

  try {
    const senders = await deps.getSenders();
    if (!Object.keys(senders).length) return finish('error', 'There is no scanned data yet. Rescan your inbox first, then ask again.');

    const system = buildSystem(describeTools());
    const schema = envelopeSchema(toolNames());
    const messages = [{ role: 'user', content: `My goal: ${goal}` }];
    const seen = new Set();
    let invalidInARow = 0;

    for (let step = 1; step <= stepCap; step++) {
      if (signal?.aborted) return finish('stopped', 'Stopped.');
      const entry = { step, raw: null, validation: null, tool: null, args: null, result: null, durationMs: 0, usage: null };
      log.steps.push(entry);
      const started = Date.now();

      const reply = await callModel({ system, messages: [...messages], schema, signal });
      entry.raw = reply.text;
      entry.usage = reply.usage || null;

      const ctx = { tools: toolsForValidator(), senders, ...session };
      let problems = [];
      if (reply.truncated) problems = ['Your reply was cut off. Keep it shorter.'];
      else if (reply.value == null) problems = [reply.parseError || 'Reply was not valid JSON.'];
      else {
        const check = validateEnvelope(reply.value, ctx);
        if (!check.ok) problems = check.errors;
      }

      // Same tool with the same arguments twice is wasted work.
      const turn = reply.value;
      const key = !problems.length && turn.next === 'use_tool' ? `${turn.tool}|${stable(turn.args || {})}` : null;
      if (key && seen.has(key)) problems = [`You already made exactly that call. Use the earlier result instead, or try something different.`];

      if (problems.length) {
        invalidInARow++;
        entry.validation = { ok: false, errors: problems };
        entry.durationMs = Date.now() - started;
        emit({ type: 'invalid', step, errors: problems, raw: reply.text });
        if (invalidInARow > retryCap) return finish('invalid', "I couldn't get a usable answer from the model after a few tries. Nothing was changed. Try rephrasing your goal.");
        messages.push({ role: 'assistant', content: reply.text || '(empty)' }, { role: 'user', content: `That turn was rejected:\n- ${problems.join('\n- ')}\nReply again with a corrected turn.` });
        continue;
      }
      invalidInARow = 0;
      entry.validation = { ok: true };
      emit({ type: 'say', step, text: turn.say });

      if (turn.next === 'finish') {
        entry.durationMs = Date.now() - started;
        emit({ type: 'plan', step, plan: turn.plan });
        const done = finish('plan', turn.plan.summary, turn.plan);
        return done;
      }

      seen.add(key);
      entry.tool = turn.tool;
      entry.args = turn.args || {};
      const result = await runTool(turn.tool, entry.args, deps, session);
      entry.result = result;
      entry.durationMs = Date.now() - started;
      const plain = plainResult(turn.tool, entry.args, result);
      found.push({ tool: turn.tool, args: entry.args, ok: result.ok, summary: plain });
      emit({ type: 'tool', step, tool: turn.tool, args: entry.args, result, plain, durationMs: entry.durationMs });
      messages.push({ role: 'assistant', content: reply.text }, { role: 'user', content: `Result of ${turn.tool}:\n${JSON.stringify(result)}` });
    }

    const so = found.filter((f) => f.ok).map((f) => `- ${f.summary}`).join('\n');
    return finish('step_cap', `I need more steps to finish this. Here is what I found so far:\n${so || '(nothing yet)'}`);
  } catch (err) {
    if (err?.name === 'AbortError') return finish('stopped', 'Stopped.');
    if (err?.name === 'TimeoutError') return finish('stopped', 'That took too long, so I stopped. Nothing was changed.');
    const message = err instanceof AskError ? err.message : `Something went wrong, and nothing was changed. (${String(err?.message || err).slice(0, 150)})`;
    return finish('error', message);
  }
}

export { TOOLS };
