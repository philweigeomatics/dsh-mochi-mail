/**
 * Subject-line helpers for signed task mail. The signed block itself lives in
 * message text and is parsed by signed-envelope.js.
 */

export function normalizeTag(tag) {
  return String(tag ?? 'DESKTOP-TASK').trim().replace(/^\[|\]$/g, '').trim() || 'DESKTOP-TASK';
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Does the subject carry the visible tag, e.g. [DESKTOP-TASK] or DESKTOP-TASK: ? */
export function hasSubjectTag(subject, tag = 'DESKTOP-TASK') {
  const clean = normalizeTag(tag);
  const escaped = escapeRegExp(clean);
  const value = String(subject ?? '');
  if (new RegExp(`\\[\\s*${escaped}\\s*\\]`, 'i').test(value)) return true;
  return new RegExp(`^\\s*${escaped}\\s*[:\\-–—]`, 'i').test(value);
}

/** Human-readable title: drop the tag and reply/forward prefixes. */
export function subjectTitle(subject, tag = 'DESKTOP-TASK') {
  let value = String(subject ?? '').trim();
  const escaped = escapeRegExp(normalizeTag(tag));
  value = value.replace(new RegExp(`\\[\\s*${escaped}\\s*\\]`, 'gi'), ' ');
  for (let i = 0; i < 5; i++) {
    const next = value.replace(/^\s*(?:re|fw|fwd)\s*:\s*/i, '');
    if (next === value) break;
    value = next;
  }
  value = value.replace(/\s+/g, ' ').trim();
  return value.slice(0, 180) || 'Email task';
}
