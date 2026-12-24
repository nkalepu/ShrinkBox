// Runs the agent on the synthetic fixture mailbox and prints the feed.
//   node bench/ask_demo.mjs                      replayed turns, no network
//   GEMINI_API_KEY=... node bench/ask_demo.mjs "your goal" [model]   live Gemini (key from env only)
import { runAgent } from '../core/agent/loop.js';
import { callGeminiStructured } from '../core/agent/gemini.js';
import { redact } from '../core/agent/redact.js';
import { ASK_DEFAULT_MODEL } from '../core/config.js';
import { makeFakeDeps } from './fixtures/mailbox.js';
import { scriptedModel, GOOD_RUN } from './fixtures/scripted_model.js';

const goal = process.argv[2] || 'Free up space but keep banks and travel';
const key = process.env.GEMINI_API_KEY;
const model = process.argv[3] || ASK_DEFAULT_MODEL;
const callModel = key ? (a) => callGeminiStructured({ apiKey: key, model, ...a }) : scriptedModel(GOOD_RUN);
console.log(`Mode: ${key ? `live Gemini (${model})` : 'replayed turns (no key set)'}\nGoal: ${goal}\n`);

const result = await runAgent({
  goal,
  model,
  deps: makeFakeDeps(),
  callModel,
  onEvent(e) {
    if (e.type === 'say') console.log(`• ${e.text}`);
    if (e.type === 'tool') console.log(`    ${e.plain}\n    [details] ${e.tool} ${JSON.stringify(e.args)} (${e.durationMs} ms)`);
    if (e.type === 'invalid') console.log(`• (correcting) ${e.errors.join(' | ')}`);
  },
});
console.log(`\nStatus: ${result.status}`);
if (result.plan) console.log(JSON.stringify(result.plan, null, 2));
else console.log(redact(result.message, key));
console.log(`Steps used: ${result.log.steps.length}`);
