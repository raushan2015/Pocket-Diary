/**
 * Wiki-style note links: [[Note Title]].
 *
 * Links live directly in the note text (no schema change). This module
 * provides:
 *  - `[[` autocomplete inside the full editor's body textarea,
 *  - click-to-open for rendered wiki links (the markdown renderer turns
 *    [[Title]] into <a class="wiki-link" href="#wiki/Title">),
 *  - the editor's Links panel: outgoing links + backlinks ("linked
 *    from"), computed by scanning the workspace's notes.
 *
 * Resolution is by exact title (case-insensitive) within the workspace,
 * which is the standard wiki-link trade-off: renaming a note breaks
 * links that pointed at its old title.
 */

import { state } from './state.js';
import { navigateTo } from './navigation.js';
import { showToast } from './utils.js';

export function extractWikiTitles(text = '') {
  const titles = [];
  const re = /\[\[([^\]\n]+)\]\]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const title = m[1].trim();
    if (title && !titles.some((t) => t.toLowerCase() === title.toLowerCase())) titles.push(title);
  }
  return titles;
}

function workspaceMemos() {
  return (state.get('allWorkspaceMemos') || []).filter((m) => m && !m.deletedAt);
}

export function findNoteByTitle(title) {
  const wanted = (title || '').trim().toLowerCase();
  if (!wanted) return null;
  const matches = workspaceMemos().filter((m) => (m.title || '').trim().toLowerCase() === wanted);
  return matches.find((m) => !m.isArchived) || matches[0] || null;
}

function memoTexts(memo) {
  const parts = [memo.content || ''];
  if (Array.isArray(memo.checklistData)) {
    for (const item of memo.checklistData) parts.push(item?.text || '');
  }
  return parts.join('\n');
}

export function findBacklinks(memo) {
  if (!memo?.title) return [];
  const needle = `[[${memo.title.trim().toLowerCase()}]]`;
  return workspaceMemos().filter(
    (m) => m.id !== memo.id && memoTexts(m).toLowerCase().includes(needle),
  );
}

export function openWikiTitle(title) {
  const target = findNoteByTitle(title);
  if (target) {
    navigateTo('editor', { memo: target });
  } else {
    showToast(`No note titled "${title}" yet`, 'info', 2200);
  }
}

// ---------------------------------------------------------------------------
// Editor Links panel (outgoing + backlinks)
// ---------------------------------------------------------------------------

export function renderBacklinksPanel(memo) {
  const panel = document.getElementById('editor-backlinks');
  if (!panel) return;
  if (!memo?.id) { panel.style.display = 'none'; panel.innerHTML = ''; return; }

  const outgoing = extractWikiTitles(memo.content || '').map((title) => ({
    title,
    target: findNoteByTitle(title),
  }));
  const backlinks = findBacklinks(memo);

  if (!outgoing.length && !backlinks.length) {
    panel.style.display = 'none';
    panel.innerHTML = '';
    return;
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  let html = '';
  if (outgoing.length) {
    html += `<div class="wiki-panel-group"><div class="wiki-panel-heading">Links to</div>${outgoing.map((l) => (l.target
      ? `<button type="button" class="wiki-panel-item" data-open-memo-id="${l.target.id}">🔗 ${esc(l.title)}</button>`
      : `<span class="wiki-panel-item unresolved">🔗 ${esc(l.title)} <em>(no such note yet)</em></span>`)).join('')}</div>`;
  }
  if (backlinks.length) {
    html += `<div class="wiki-panel-group"><div class="wiki-panel-heading">Linked from</div>${backlinks.map((m) => `<button type="button" class="wiki-panel-item" data-open-memo-id="${m.id}">↩ ${esc(m.title || 'Untitled note')}</button>`).join('')}</div>`;
  }
  panel.innerHTML = html;
  panel.style.display = '';
}

// ---------------------------------------------------------------------------
// `[[` autocomplete in the editor textarea
// ---------------------------------------------------------------------------

let acBox = null;
let acItems = [];
let acIndex = 0;
let acRange = null; // { start, query } in the textarea

function closeAutocomplete() {
  if (acBox) acBox.style.display = 'none';
  acItems = [];
  acRange = null;
}

function renderAutocomplete(textarea) {
  if (!acBox) {
    acBox = document.createElement('div');
    acBox.className = 'wiki-ac-box';
    document.body.appendChild(acBox);
  }
  if (!acItems.length) { closeAutocomplete(); return; }
  const rect = textarea.getBoundingClientRect();
  acBox.style.left = `${rect.left + 14}px`;
  acBox.style.top = `${rect.top + 40}px`;
  acBox.style.width = `${Math.min(rect.width - 28, 420)}px`;
  acBox.innerHTML = acItems.map((memo, i) => `
    <button type="button" class="wiki-ac-item${i === acIndex ? ' active' : ''}" data-ac-idx="${i}">
      <span class="wiki-ac-title">${(memo.title || 'Untitled note').replace(/</g, '&lt;')}</span>
    </button>`).join('');
  acBox.style.display = 'block';
  acBox.querySelectorAll('.wiki-ac-item').forEach((el) => {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      acceptAutocomplete(textarea, Number(el.dataset.acIdx));
    });
  });
}

function acceptAutocomplete(textarea, idx) {
  const memo = acItems[idx];
  if (!memo || !acRange) return;
  const title = memo.title || 'Untitled note';
  const before = textarea.value.slice(0, acRange.start);
  const after = textarea.value.slice(textarea.selectionStart);
  const insert = `[[${title}]] `;
  textarea.value = before + insert + after;
  const caret = before.length + insert.length;
  textarea.setSelectionRange(caret, caret);
  closeAutocomplete();
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.focus();
}

function updateAutocomplete(textarea) {
  const caret = textarea.selectionStart;
  const beforeCaret = textarea.value.slice(0, caret);
  const match = beforeCaret.match(/\[\[([^\]\n]*)$/);
  const activeMemo = state.get('activeMemo');
  if (!match) { closeAutocomplete(); return; }
  const query = match[1].trim().toLowerCase();
  const words = query.split(/\s+/).filter(Boolean);
  acItems = workspaceMemos()
    .filter((m) => m.id !== activeMemo?.id)
    .filter((m) => {
      const title = (m.title || '').toLowerCase();
      return words.every((w) => title.includes(w));
    })
    .slice(0, 7);
  acIndex = 0;
  acRange = { start: caret - match[0].length, query };
  renderAutocomplete(textarea);
}

export function initWikiLinks() {
  // Clicking a rendered wiki link anywhere (editor preview, modal, cards)
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a.wiki-link');
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute('href') || '';
    let title = link.textContent || '';
    if (href.startsWith('#wiki/')) {
      try { title = decodeURIComponent(href.slice('#wiki/'.length)); } catch { /* keep text */ }
    }
    openWikiTitle(title.trim());
  });

  // Backlink / outgoing-link buttons in the editor panel
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-open-memo-id]');
    if (!btn) return;
    const memo = workspaceMemos().find((m) => m.id === btn.dataset.openMemoId);
    if (memo) navigateTo('editor', { memo });
  });

  const textarea = document.getElementById('editor-body-textarea');
  if (!textarea) return;
  textarea.addEventListener('input', () => updateAutocomplete(textarea));
  textarea.addEventListener('click', () => updateAutocomplete(textarea));
  textarea.addEventListener('blur', () => setTimeout(closeAutocomplete, 150));
  textarea.addEventListener('keydown', (e) => {
    if (!acBox || acBox.style.display === 'none' || !acItems.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); acIndex = Math.min(acIndex + 1, acItems.length - 1); renderAutocomplete(textarea); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); acIndex = Math.max(acIndex - 1, 0); renderAutocomplete(textarea); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acceptAutocomplete(textarea, acIndex); }
    else if (e.key === 'Escape') { e.preventDefault(); closeAutocomplete(); }
  });
}
