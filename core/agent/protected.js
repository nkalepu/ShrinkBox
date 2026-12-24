// Deterministic "never delete this" check. Used by the validator now and again at approval time.
// Keyword and domain heuristics plus engagement signals. It errs on the side of protecting.
const PATTERNS = {
  bank_or_finance: /\b(bank|banking|chase|citi|wells ?fargo|barclays|hsbc|credit ?union|visa|mastercard|amex|american express|paypal|venmo|stripe|payments?|statements?|loan|mortgage|insurance|invest|brokerage|tax)\b/i,
  receipt_or_invoice: /\b(receipts?|invoices?|billing|bills?|order|orders|purchase|shipping|delivery|refund)\b/i,
  security: /\b(security|verification|verify|one[- ]time|otp|passcode|password|sign[- ]?in|login|2fa|two[- ]factor|alerts?|fraud)\b/i,
  government: /(\.gov(\.[a-z]{2})?|\.mil)(\b|$)|\b(government|irs|dmv|passport|immigration|court|council|municipal)\b/i,
  health: /\b(health|hospital|clinic|medical|doctor|dental|pharmacy|prescription|patient|insurance)\b/i,
  travel: /\b(travel|airlines?|airways?|flights?|booking|bookings|reservations?|hotels?|airbnb|expedia|itinerary|boarding|rail|trip)\b/i,
};

// sender: { email, name }. signals (optional): { replied, starred } counts or booleans from check_engagement.
// Returns { protected, reasons[] }.
export function protectionFor(sender, signals = {}) {
  const text = `${sender?.name || ''} ${sender?.email || ''}`.replace(/[._@-]/g, ' ');
  const raw = `${sender?.name || ''} ${sender?.email || ''}`;
  const reasons = [];
  for (const [reason, re] of Object.entries(PATTERNS)) {
    if (re.test(text) || re.test(raw)) reasons.push(reason);
  }
  if (signals.replied) reasons.push('you replied to this sender');
  if (signals.starred) reasons.push('you starred their emails');
  return { protected: reasons.length > 0, reasons };
}

export const isProtected = (sender, signals) => protectionFor(sender, signals).protected;
