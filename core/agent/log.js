// Exports a run as readable markdown. The key is removed from everything before it leaves this module.
import { redact } from './redact.js';

// A code fence longer than any run of backticks inside the text, so email text cannot break out of it.
function fence(text, lang = '') {
  const longest = Math.max(2, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}${lang}\n${text}\n${ticks}`;
}
const json = (v) => JSON.stringify(v, null, 2);

export function logToMarkdown(log, { plan = null, apiKey = '' } = {}) {
  const lines = [
    '# Ask ShrinkBox run log',
    '',
    `- Prompt version: ${log.promptVersion}`,
    `- Model: ${log.model || '(unknown)'}`,
    `- Started: ${new Date(log.startedAt).toISOString()}`,
    `- Outcome: ${log.outcome?.status || 'unfinished'}${log.outcome?.message ? ` (${String(log.outcome.message).split('\n')[0]})` : ''}`,
    '',
    '## Goal',
    '',
    log.goal,
    '',
    '## Conversation',
  ];

  for (const s of log.steps) {
    let say = '';
    try { say = JSON.parse(s.raw)?.say || ''; } catch { /* raw may be invalid on purpose */ }
    lines.push('', `### Step ${s.step}`, '');
    if (say) lines.push(`**Assistant:** ${say}`, '');
    lines.push('Raw model reply:', fence(s.raw ?? '(none)', 'json'), '');
    lines.push(`Validation: ${s.validation?.ok ? 'accepted' : `rejected: ${(s.validation?.errors || []).join(' | ')}`}`);
    if (s.tool) {
      lines.push('', `Tool: \`${s.tool}\``, 'Input:', fence(json(s.args), 'json'), 'Result:', fence(json(s.result), 'json'));
    }
    const tokens = s.usage ? `, tokens in/out: ${s.usage.inputTokens}/${s.usage.outputTokens}` : '';
    lines.push('', `Duration: ${s.durationMs} ms${tokens}`);
  }

  const finalPlan = plan || log.plan;
  if (finalPlan) {
    lines.push('', '## Final plan', '', finalPlan.summary || '');
    for (const [title, key] of [['Unsubscribe and delete', 'delete'], ['Keep', 'keep'], ['Not sure', 'unsure']]) {
      lines.push('', `**${title} (${finalPlan[key].length})**`);
      for (const i of finalPlan[key]) lines.push(`- ${i.sender}: ${i.reason}`);
    }
  }
  if (log.approval) {
    lines.push('', '## Your decision', '', log.approval.cancelled ? 'You cancelled. Nothing was changed.' : log.approval.text || json(log.approval));
  }
  return redact(lines.join('\n') + '\n', apiKey);
}
