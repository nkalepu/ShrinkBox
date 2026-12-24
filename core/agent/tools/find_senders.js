import { protectionFor } from '../protected.js';
import { DAY } from '../../util.js';
import { pick, ok, clean, day, checkArgs } from './common.js';

const MAX_ROWS = 20;
const CATEGORY_OF = { bank_or_finance: 'finance', receipt_or_invoice: 'receipts', security: 'security', government: 'government', health: 'health', travel: 'travel' };

const tool = {
  name: 'find_senders',
  description: 'List scanned subscriptions. Filter by email count, how long since the last email, a rough category or a name search. Returns at most 20 rows.',
  parameters: {
    type: 'object',
    properties: {
      ...pick('min_emails', 'max_emails', 'not_seen_days', 'category', 'search', 'sort', 'limit'),
      limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS },
    },
  },

  async run(args, deps) {
    args = args || {};
    const bad = checkArgs(tool, args);
    if (bad) return bad;
    const now = deps.now();
    const q = (args.search || '').trim().toLowerCase();
    const senders = Object.values(await deps.getSenders()).filter((s) => s.status !== 'unsubscribed');

    let rows = senders.map((s) => {
      const p = protectionFor(s);
      return {
        sender: clean(s.name || s.email, 80),
        email: s.email,
        emails: s.count,
        last_received: day(s.lastDate),
        days_since_last: Math.floor((now - s.lastDate) / DAY),
        category: p.reasons.length ? CATEGORY_OF[p.reasons[0]] || 'important' : 'unknown',
      };
    });
    if (args.min_emails != null) rows = rows.filter((r) => r.emails >= args.min_emails);
    if (args.max_emails != null) rows = rows.filter((r) => r.emails <= args.max_emails);
    if (args.not_seen_days != null) rows = rows.filter((r) => r.days_since_last >= args.not_seen_days);
    if (args.category) rows = rows.filter((r) => r.category === args.category.toLowerCase());
    if (q) rows = rows.filter((r) => r.sender.toLowerCase().includes(q) || r.email.includes(q));

    const sorts = {
      most_emails: (a, b) => b.emails - a.emails,
      least_emails: (a, b) => a.emails - b.emails,
      newest: (a, b) => a.days_since_last - b.days_since_last,
      oldest: (a, b) => b.days_since_last - a.days_since_last,
    };
    rows.sort(sorts[args.sort || 'most_emails']);
    const matches = rows.length;
    rows = rows.slice(0, Math.min(args.limit || MAX_ROWS, MAX_ROWS));
    return ok({
      matches,
      shown: rows.length,
      note: 'Categories are rough guesses from names; "unknown" means no guess. Counts cover the last year of subscription email.',
      rows,
      _senders: rows.map((r) => r.email), // consumed by the registry to record what was seen
    });
  },
};

export default tool;
