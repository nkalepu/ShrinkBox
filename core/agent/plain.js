// Turns a tool result into one plain sentence for the feed. Deterministic: no model call.
const plural = (n, one, many) => (n === 1 ? one : many);

export function plainResult(tool, args, result) {
  if (!result.ok) return `That didn't work: ${result.error}`;
  const d = result.data;
  switch (tool) {
    case 'find_senders':
      return d.matches === 0 ? 'No subscriptions matched that.' : `Found ${d.matches} matching ${plural(d.matches, 'subscription', 'subscriptions')}${d.shown < d.matches ? `, looking at the top ${d.shown}` : ''}.`;
    case 'check_engagement': {
      const bits = [`You opened ${d.read} of the ${d.is_sample ? 'latest ' : ''}${d.emails_checked} from ${d.sender} in the last ${d.days} days.`];
      if (d.starred) bits.push(`You starred ${d.starred}.`);
      if (d.you_replied_count) bits.push(`You have written to them ${d.you_replied_count} ${plural(d.you_replied_count, 'time', 'times')}.`);
      if (!d.starred && !d.you_replied_count && d.read_percent != null && d.read_percent <= 10) bits.push('Looks safe to drop.');
      return bits.join(' ');
    }
    case 'peek_emails':
      return `Peeked at the latest ${d.emails_shown} ${plural(d.emails_shown, 'email', 'emails')} from ${d.sender}.`;
    case 'estimate_impact':
      return `That would stop about ${d.emails_per_week_stopped} emails a week (${d.total_emails} in the last year) from ${d.senders} ${plural(d.senders, 'sender', 'senders')}.`;
    case 'queue_cleanup':
      return `Staged ${d.staged_now} ${plural(d.staged_now, 'sender', 'senders')}. Nothing happens until you approve.`;
    default:
      return 'Done.';
  }
}
