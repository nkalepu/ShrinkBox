// A stand-in for Gemini that replays prepared turns. For tests and the offline demo only.
export function scriptedModel(turns, { record } = {}) {
  let i = 0;
  return async ({ messages, system, schema }) => {
    record?.push({ messages, system, schema });
    const t = turns[Math.min(i++, turns.length - 1)];
    if (t instanceof Error) throw t;
    const text = typeof t === 'string' ? t : JSON.stringify(t);
    let value = null;
    try { value = JSON.parse(text); } catch { /* invalid on purpose */ }
    return { value, text, parseError: value ? null : 'Reply is not valid JSON', usage: { inputTokens: 100 + i * 50, outputTokens: 40 }, truncated: false };
  };
}

export const use = (say, tool, args) => ({ say, next: 'use_tool', tool, args, plan: null });
export const done = (say, plan) => ({ say, next: 'finish', tool: null, args: null, plan: { delete: [], keep: [], unsure: [], summary: 'Plan ready.', ...plan } });

// A good run for "Free up space but keep banks and travel": exactly 8 steps.
export const GOOD_RUN = [
  use('Looking through your subscriptions to see which ones send the most.', 'find_senders', { sort: 'most_emails', limit: 20 }),
  use('Checking whether you have any travel emails to protect.', 'find_senders', { category: 'travel' }),
  use('Checking if you actually read Daily Deals Weekly.', 'check_engagement', { sender: 'Daily Deals Weekly', days: 60 }),
  use('Checking if you read Flash Sale Central too.', 'check_engagement', { sender: 'Flash Sale Central', days: 60 }),
  use('Peeking at the latest emails to be careful.', 'peek_emails', { sender: 'Flash Sale Central' }),
  use('Working out how much quieter your inbox would get.', 'estimate_impact', { senders: ['Daily Deals Weekly', 'Flash Sale Central'] }),
  use('Lining these up for your approval.', 'queue_cleanup', { senders: ['Daily Deals Weekly', 'Flash Sale Central'], action: 'both' }),
  done('Here is my plan.', {
    delete: [{ sender: 'Daily Deals Weekly', reason: 'You opened almost none of them.' }, { sender: 'Flash Sale Central', reason: 'Pure promotions you never open.' }],
    keep: [{ sender: 'First Harbor Bank', reason: 'A bank, so it stays.' }, { sender: 'Skyline Airlines', reason: 'Travel bookings stay.' }],
    summary: 'Dropping 2 senders stops about 5.5 emails a week, 285 in total.',
  }),
];
