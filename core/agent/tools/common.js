import { validate } from '../../schema.js';
import { resolveSender } from '../envelope.js';
import { ARGS_PROPERTIES } from '../envelope.js';

export const pick = (...names) => Object.fromEntries(names.map((n) => [n, ARGS_PROPERTIES[n]]));
export const fail = (error) => ({ ok: false, error });
export const ok = (data) => ({ ok: true, data });

// Strips control characters, shortens, and defuses our own block delimiters.
export const clean = (text, max) =>
  String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/<<<|>>>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export const day = (ms) => new Date(ms).toISOString().slice(0, 10);
export const SAFE_ADDRESS = /^[^\s"()<>{}]+@[^\s"()<>{}]+$/;

// Each tool checks its own args too, so it is safe to call without the loop's validator.
export function checkArgs(tool, args) {
  const errors = validate(args || {}, tool.parameters);
  return errors.length ? fail(`Bad arguments: ${errors.join('; ')}. Fix them and try again.`) : null;
}

// Resolves one sender reference, or returns a failure result the model can recover from.
export async function lookup(ref, deps) {
  const senders = await deps.getSenders();
  const r = resolveSender(ref, senders);
  if (r.email) return { rec: senders[r.email], senders };
  if (r.ambiguous) return { error: fail(`"${ref}" matches several senders (${r.ambiguous.join(', ')}). Use the exact email address.`) };
  return {
    error: fail(`I can't find a sender called "${ref}".${r.suggestions.length ? ` Did you mean ${r.suggestions.map((n) => `"${n}"`).join(' or ')}?` : ' Use find_senders to see what exists.'}`),
  };
}
