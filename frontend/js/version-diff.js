/**
 * Version history helpers: line diffs, checklist diffs, relative time.
 *
 * Pure functions (no DOM, no app state) so they can be unit-tested and
 * reused by the history UI in editor.js.
 */

/** Parse a version row's checklistData (JSON string, array, or null). */
export function parseVersionChecklist(version) {
  const raw = version?.checklistData;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Line-based diff from oldText to newText using an LCS table.
 * Returns [{ type: 'same' | 'del' | 'add', text }].
 * Falls back to a coarse whole-text comparison for very large inputs
 * where the quadratic table would be too big.
 */
export function diffLines(oldText = '', newText = '') {
  const a = String(oldText).split('\n');
  const b = String(newText).split('\n');
  if (a.length * b.length > 40000) {
    const out = [];
    const bSet = new Set(b);
    const aSet = new Set(a);
    for (const line of a) if (!bSet.has(line)) out.push({ type: 'del', text: line });
    for (const line of b) if (!aSet.has(line)) out.push({ type: 'add', text: line });
    return out.length ? out : [{ type: 'same', text: '(no line changes)' }];
  }
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i++; }
    else { out.push({ type: 'add', text: b[j] }); j++; }
  }
  while (i < m) { out.push({ type: 'del', text: a[i] }); i++; }
  while (j < n) { out.push({ type: 'add', text: b[j] }); j++; }
  return out;
}

/**
 * Checklist diff from an older item list to a newer one.
 * Items are matched by id first, then by exact text.
 * Returns { added, removed, stateChanged: [{ text, wasChecked, isChecked }] }.
 */
export function diffChecklist(oldItems = [], newItems = []) {
  const remaining = new Map();
  for (const item of newItems) remaining.set(item.id ?? `text:${item.text}`, item);
  const added = [];
  const removed = [];
  const stateChanged = [];

  for (const oldItem of oldItems) {
    const key = oldItem.id ?? `text:${oldItem.text}`;
    let match = remaining.get(key);
    if (!match && oldItem.id) {
      // id changed (e.g. re-created item): fall back to a text match
      for (const [k, candidate] of remaining) {
        if (candidate.text === oldItem.text) { match = candidate; remaining.delete(k); break; }
      }
    } else if (match) {
      remaining.delete(key);
    }
    if (!match) {
      removed.push(oldItem);
    } else if (!!match.checked !== !!oldItem.checked) {
      stateChanged.push({ text: oldItem.text, wasChecked: !!oldItem.checked, isChecked: !!match.checked });
    }
  }
  for (const item of remaining.values()) added.push(item);
  return { added, removed, stateChanged };
}

/** "just now", "5 min ago", "2 hours ago", "Yesterday", or a date. */
export function relativeTime(ts) {
  const then = Number(ts) || 0;
  if (!then) return '';
  const diffMs = Date.now() - then;
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
