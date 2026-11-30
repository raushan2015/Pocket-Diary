/**
 * Version history view builders (pure HTML strings, no app state).
 *
 * Used by editor.js's showMemoHistory: a version list, and a detail
 * view per version with a "Changes since this version" diff (text +
 * checklist), the full text for reading/copying, and restore actions.
 */

import { diffLines, diffChecklist, parseVersionChecklist, relativeTime } from './version-diff.js';
import { escapeHtml } from './markdown.js';

export function versionFullText(version) {
  const parts = [];
  if (version.title) parts.push(version.title);
  const items = parseVersionChecklist(version);
  if (items.length) {
    parts.push(items.map((i) => `- [${i.checked ? 'x' : ' '}] ${i.text || ''}`).join('\n'));
  }
  if (version.content) parts.push(version.content);
  return parts.join('\n\n');
}

function isCurrentVersion(version, memo) {
  if (!memo) return false;
  const sameChecklist = JSON.stringify(parseVersionChecklist(version))
    === JSON.stringify(Array.isArray(memo.checklistData) ? memo.checklistData : []);
  return (version.title || '') === (memo.title || '')
    && (version.content || '') === (memo.content || '')
    && sameChecklist;
}

export function renderVersionListHtml(versions, memo) {
  return versions.map((v) => {
    const current = isCurrentVersion(v, memo);
    const preview = (v.content || parseVersionChecklist(v).map((i) => i.text).join(', ') || '').replace(/\s+/g, ' ').slice(0, 110);
    return `
    <button type="button" class="vh-row${current ? ' current' : ''}" data-version-idx="${v._idx}">
      <span class="vh-row-main">
        <span class="vh-row-title">Version ${v.versionNumber}${current ? ' · Current' : ''}</span>
        <span class="vh-row-sub">${escapeHtml(v.title || 'Untitled')}${preview ? ` — ${escapeHtml(preview)}` : ''}</span>
      </span>
      <span class="vh-row-time">${relativeTime(v.createdAt)}</span>
    </button>`;
  }).join('');
}

function renderChecklistDiffHtml(oldItems, newItems) {
  const { added, removed, stateChanged } = diffChecklist(oldItems, newItems);
  if (!added.length && !removed.length && !stateChanged.length) return '';
  const rows = [
    ...removed.map((i) => `<div class="vh-diff-line del"><span class="vh-diff-sign">−</span><span>${i.checked ? '☑' : '☐'} ${escapeHtml(i.text || '')}</span></div>`),
    ...added.map((i) => `<div class="vh-diff-line add"><span class="vh-diff-sign">+</span><span>${i.checked ? '☑' : '☐'} ${escapeHtml(i.text || '')}</span></div>`),
    ...stateChanged.map((c) => `<div class="vh-diff-line change"><span class="vh-diff-sign">~</span><span>${escapeHtml(c.text || '')}: ${c.wasChecked ? 'checked' : 'unchecked'} → ${c.isChecked ? 'checked' : 'unchecked'}</span></div>`),
  ];
  return `<div class="vh-diff-block"><div class="vh-diff-caption">Checklist changes</div>${rows.join('')}</div>`;
}

function renderTextDiffHtml(oldText, newText) {
  const diff = diffLines(oldText, newText);
  const changes = diff.filter((d) => d.type !== 'same');
  if (!changes.length) return '<p class="vh-none">No text changes since this version.</p>';
  // Show changed lines with up to 2 lines of context around them.
  const keep = new Set();
  diff.forEach((d, i) => {
    if (d.type !== 'same') {
      for (let k = Math.max(0, i - 2); k <= Math.min(diff.length - 1, i + 2); k++) keep.add(k);
    }
  });
  let html = '';
  let lastKept = -2;
  diff.forEach((d, i) => {
    if (!keep.has(i)) {
      if (lastKept === i - 1) html += '<div class="vh-diff-gap">···</div>';
      return;
    }
    lastKept = i;
    const sign = d.type === 'del' ? '−' : d.type === 'add' ? '+' : ' ';
    html += `<div class="vh-diff-line ${d.type}"><span class="vh-diff-sign">${sign}</span><span>${escapeHtml(d.text) || '&nbsp;'}</span></div>`;
  });
  return `<div class="vh-diff-block">${html}</div>`;
}

export function renderVersionDetailHtml(version, memo) {
  const current = isCurrentVersion(version, memo);
  const oldItems = parseVersionChecklist(version);
  const newItems = Array.isArray(memo?.checklistData) ? memo.checklistData : [];
  const titleChanged = (version.title || '') !== (memo?.title || '');
  return `
  <div class="vh-detail">
    <div class="vh-detail-head">
      <button type="button" class="btn btn-ghost btn-xs" data-vh-back>← All versions</button>
      <span class="vh-detail-title">Version ${version.versionNumber} · ${relativeTime(version.createdAt)} · ${new Date(version.createdAt).toLocaleString()}</span>
      ${current ? '<span class="vh-badge">Current</span>' : ''}
    </div>
    ${titleChanged ? `<p class="vh-title-change">Title was: <strong>${escapeHtml(version.title || 'Untitled')}</strong> (now: ${escapeHtml(memo?.title || 'Untitled')})</p>` : ''}
    <div class="vh-tabs">
      <button type="button" class="vh-tab active" data-vh-tab="changes">Changes since this version</button>
      <button type="button" class="vh-tab" data-vh-tab="full">Full text</button>
    </div>
    <div class="vh-pane" data-vh-pane="changes">
      ${renderTextDiffHtml(version.content || '', memo?.content || '')}
      ${renderChecklistDiffHtml(oldItems, newItems)}
    </div>
    <div class="vh-pane" data-vh-pane="full" style="display:none">
      <pre class="vh-full-text">${escapeHtml(versionFullText(version))}</pre>
    </div>
    <div class="vh-actions">
      ${current ? '' : '<button type="button" class="btn btn-primary btn-sm" data-vh-restore>Restore this version</button>'}
      <button type="button" class="btn btn-outline btn-sm" data-vh-copy>Copy full text</button>
    </div>
    ${current ? '' : '<p class="vh-hint">Restoring replaces the editor content with this version. Your current state stays in history, so you can undo it here.</p>'}
  </div>`;
}
