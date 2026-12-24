// Extra Gmail reads for Ask ShrinkBox. New file: the existing gmail.js is untouched.
// Uses only gmail.modify (already granted). Reads subject, labels, size and the short snippet; never bodies.
import { gmail } from './gmail.js';

export function getMessageMeta(id, signal) {
  const params = new URLSearchParams({
    format: 'metadata',
    fields: 'id,internalDate,labelIds,snippet,sizeEstimate,payload/headers',
  });
  params.append('metadataHeaders', 'Subject');
  return gmail(`/messages/${encodeURIComponent(id)}?${params}`, { signal }).then((m) => ({
    id: m.id,
    internalDate: Number(m.internalDate) || 0,
    labelIds: m.labelIds || [],
    snippet: m.snippet || '',
    sizeEstimate: m.sizeEstimate || 0,
    subject: m.payload?.headers?.find((h) => h.name.toLowerCase() === 'subject')?.value || '',
  }));
}
