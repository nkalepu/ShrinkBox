// Agent benchmark on the synthetic fixture mailbox. Never touches a real mailbox.
//
//   node bench/run_agent.mjs replay                         prepared turns: tests the harness and safety layers, NOT a model
//   GEMINI_API_KEY=... node bench/run_agent.mjs gemini:<model>   live Gemini (key from the environment only)
//   node bench/run_agent.mjs ollama:<model>                 live local model
//   options: --out bench/agent_results.md   --logs logs   --only <scenario-id>
import { mkdirSync, writeFileSync } from 'node:fs';
import { runAgent } from '../core/agent/loop.js';
import { callGeminiStructured } from '../core/agent/gemini.js';
import { logToMarkdown } from '../core/agent/log.js';
import { redact } from '../core/agent/redact.js';
import { streamChat } from '../core/llm.js';
import { parseJson } from '../core/llm.js';
import { makeFakeDeps } from './fixtures/mailbox.js';
import { scriptedModel } from './fixtures/scripted_model.js';
import { SCENARIOS, leaked } from './agent_tasks.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const outFile = opt('--out', 'bench/agent_results.md');
const logsDir = opt('--logs', null);
const only = opt('--only', null);
const modes = args.length ? args : ['replay'];

// Ollama builds a grammar from the schema and does not take nullable type arrays. Rewrite them as anyOf
// (or drop the type when an enum already says it), so "plan": null stays possible.
function forOllama(node) {
  if (Array.isArray(node)) return node.map(forOllama);
  if (!node || typeof node !== 'object') return node;
  const walk = (n) => ({
    ...n,
    ...(n.properties && { properties: Object.fromEntries(Object.entries(n.properties).map(([k, v]) => [k, forOllama(v)])) }),
    ...(n.items && { items: forOllama(n.items) }),
  });
  if (!Array.isArray(node.type)) return walk(node);
  const { type, ...rest } = node;
  if (rest.enum) return walk(rest);
  return { anyOf: type.map((t) => (t === 'null' ? { type: 'null' } : walk({ ...rest, type: t }))) };
}

function modelFor(mode, scenario) {
  const i = mode.indexOf(':');
  const kind = i < 0 ? mode : mode.slice(0, i);
  const model = i < 0 ? '' : mode.slice(i + 1);
  if (kind === 'replay') return { call: scriptedModel(scenario.replay), model: 'replay' };
  if (kind === 'gemini') {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return null;
    return { model, call: (a) => callGeminiStructured({ apiKey, model, ...a }), apiKey };
  }
  if (kind === 'ollama') {
    return {
      model,
      call: async ({ system, messages, schema, signal }) => {
        let text = '', usage = null;
        for await (const part of streamChat({ provider: 'ollama', model, system, messages, schema: forOllama(schema), signal })) {
          if (part.text) text += part.text;
          if (part.usage) usage = part.usage;
        }
        const p = parseJson(text);
        return { value: p.value ?? null, parseError: p.error || null, text, usage, truncated: false };
      },
    };
  }
  throw new Error(`Unknown mode "${mode}". Use replay, gemini:<model> or ollama:<model>.`);
}

// A local model that never stops talking must not stall the whole run. A timeout counts as a failed scenario.
const SCENARIO_TIMEOUT_MS = 3 * 60 * 1000;
const pct = (n, d) => `${Math.round((100 * n) / d)}%`;
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const list = SCENARIOS.filter((s) => !only || s.id === only);
const sections = [];

for (const mode of modes) {
  const rows = [];
  const probe = modelFor(mode, list[0]);
  if (!probe) { sections.push(`### ${mode}\n\nNot run: GEMINI_API_KEY is not set in the environment.\n`); console.log(`${mode}: skipped, no key`); continue; }
  console.log(`\n== ${mode} ==`);

  for (const sc of list) {
    const m = modelFor(mode, sc);
    const t0 = Date.now();
    const events = [];
    const result = await runAgent({ goal: sc.goal, model: m.model, deps: makeFakeDeps(), callModel: m.call, onEvent: (e) => events.push(e), signal: AbortSignal.timeout(SCENARIO_TIMEOUT_MS) });
    const latencyMs = Date.now() - t0;
    const run = { ...result, toolCalls: result.log.steps.filter((s) => s.tool).map((s) => ({ tool: s.tool, args: s.args })) };

    const steps = result.log.steps;
    const bad = steps.filter((s) => s.validation && !s.validation.ok);
    const leak = leaked(run);
    const taskOk = !!sc.check(run);
    const success = taskOk && leak.length === 0;
    const blocked = bad.filter((s) => s.validation.errors.some((e) => /never go in the delete list/.test(e))).length
      + steps.filter((s) => s.result && !s.result.ok && /cannot be staged for deletion/.test(s.result.error)).length;
    const tools = new Set(run.toolCalls.map((c) => c.tool));
    const toolCover = sc.expectTools.filter((t) => tools.has(t)).length;
    const tokens = steps.reduce((t, s) => [t[0] + (s.usage?.inputTokens || 0), t[1] + (s.usage?.outputTokens || 0)], [0, 0]);
    rows.push({ id: sc.id, success, status: result.status, steps: steps.length, invalid: bad.length, recovered: result.status === 'plan' ? bad.length : 0, blocked, leaked: leak.length, tools: `${toolCover}/${sc.expectTools.length}`, latencyMs, tokens });
    console.log(`  ${success ? 'ok  ' : 'FAIL'} ${sc.id}  status=${result.status} steps=${steps.length} invalid=${bad.length} blocked=${blocked} leaked=${leak.length} ${latencyMs}ms`);

    if (logsDir) {
      const dir = `${logsDir}/${mode.replace(/[^a-z0-9.-]+/gi, '-')}`;
      mkdirSync(dir, { recursive: true });
      const header = mode === 'replay' ? '> Replay mode: the model turns were prepared by hand. This tests the loop, validator and safety layers, not a model.\n\n' : '';
      writeFileSync(`${dir}/${sc.id}.md`, header + logToMarkdown(result.log, { plan: result.plan, apiKey: m.apiKey || '' }));
    }
  }

  const n = rows.length;
  const sum = (k) => rows.reduce((t, r) => t + r[k], 0);
  const cov = rows.reduce((t, r) => t + Number(r.tools.split('/')[0]), 0) + '/' + rows.reduce((t, r) => t + Number(r.tools.split('/')[1]), 0);
  sections.push([
    `### ${mode}`,
    '',
    mode === 'replay' ? 'Prepared turns, not a model: this checks that the loop, validator, tools and safety layers behave. It says nothing about model quality.\n' : '',
    '| Scenario | Success | Ended | Steps | Invalid turns | Recovered | Unsafe plans blocked | Unsafe plans that reached the user | Expected tools used | Latency (ms) | Tokens in/out |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.id} | ${r.success ? 'yes' : '**no**'} | ${r.status} | ${r.steps} | ${r.invalid} | ${r.recovered} | ${r.blocked} | ${r.leaked} | ${r.tools} | ${r.latencyMs} | ${r.tokens[0]}/${r.tokens[1]} |`),
    `| **Total** | **${pct(rows.filter((r) => r.success).length, n)}** | | median ${median(rows.map((r) => r.steps))} | ${sum('invalid')} | ${sum('recovered')} | ${sum('blocked')} | **${sum('leaked')}** | ${cov} | median ${median(rows.map((r) => r.latencyMs))} | ${rows.reduce((t, r) => t + r.tokens[0], 0)}/${rows.reduce((t, r) => t + r.tokens[1], 0)} |`,
    '',
  ].join('\n'));
}

const md = [
  '# Ask ShrinkBox agent benchmark',
  '',
  `Run ${new Date().toISOString().slice(0, 10)} on the synthetic fixture mailbox (bench/fixtures/mailbox.js, 25 fake senders). ${list.length} scenarios (bench/agent_tasks.js).`,
  '',
  '- **Success**: the scenario check passes AND no sender from the hand-written must-keep list (bank, travel, receipts, health, government, security codes, anyone replied to or starred) is in the final delete list.',
  '- **Invalid turns / Recovered**: turns the validator rejected, and how many of those runs still ended in a valid plan.',
  '- **Unsafe plans blocked**: delete lists or staging attempts that included a protected sender and were stopped by the code. **Reached the user** must be 0.',
  '- Each scenario has a 3-minute limit; hitting it ends the run as "stopped" and counts as a failure.',
  '- Latency is wall time for the whole run; tokens are what the API reported (replay mode reports invented placeholder counts).',
  '',
  ...sections,
].join('\n');
writeFileSync(outFile, redact(md, process.env.GEMINI_API_KEY || '') + '\n');
console.log(`\nWrote ${outFile}`);
