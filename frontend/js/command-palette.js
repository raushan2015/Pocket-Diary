/**
 * Command palette (Cmd+K / Ctrl+K).
 *
 * One keyboard-first launcher for the whole app: jump to any note in the
 * active workspace, or run a common action (new note, AI assistant, theme,
 * sidebar sections) without touching the mouse. The overlay DOM is built
 * here so the module is fully self-contained; styles live in
 * css/command-palette.css.
 */

import { state } from './state.js';
import { navigateTo } from './navigation.js';
import { openShortcutsHelp } from './shortcuts-help.js';
import { NOTE_TEMPLATES, createNoteFromTemplate } from './note-templates.js';

let backdrop = null;
let inputEl = null;
let listEl = null;
let items = [];
let activeIndex = 0;

function memoHaystack(memo) {
  const parts = [memo.title || '', memo.content || ''];
  if (Array.isArray(memo.checklistData)) {
    for (const item of memo.checklistData) parts.push(item?.text || '');
  }
  if (Array.isArray(memo.tags)) parts.push(memo.tags.join(' '));
  return parts.join('\n').toLowerCase();
}

function noteSnippet(memo) {
  if (memo.noteType === 'checklist' && Array.isArray(memo.checklistData)) {
    const total = memo.checklistData.length;
    const done = memo.checklistData.filter((i) => i && i.checked).length;
    return total ? `Checklist · ${done}/${total} done` : 'Checklist';
  }
  const text = (memo.content || '').replace(/\s+/g, ' ').trim();
  return text.slice(0, 90) || 'Empty note';
}

function clickById(id) {
  const el = document.getElementById(id);
  if (el) { el.click(); return true; }
  return false;
}

function buildActions() {
  return [
    {
      kind: 'action', icon: '✎', label: 'New note', hint: 'C',
      run: () => {
        navigateTo('dashboard');
        setTimeout(() => document.getElementById('quick-capture-collapsed')?.click(), 60);
      },
    },
    {
      kind: 'action', icon: '✦', label: 'Open AI assistant', hint: '',
      run: () => clickById('nav-ai-btn'),
    },
    {
      kind: 'action', icon: '⌕', label: 'Search notes', hint: '/',
      run: () => {
        navigateTo('dashboard');
        setTimeout(() => {
          const s = document.getElementById('global-search-input');
          s?.focus(); s?.select();
        }, 60);
      },
    },
    {
      kind: 'action', icon: '◐', label: 'Toggle dark / light theme', hint: '',
      run: () => clickById('theme-toggle-btn'),
    },
    { kind: 'action', icon: '▦', label: 'Go to Dashboard', hint: '', run: () => clickById('side-nav-dashboard') },
    { kind: 'action', icon: '🗒', label: 'Go to All notes', hint: '', run: () => clickById('side-nav-all') },
    { kind: 'action', icon: '🔔', label: 'Go to Reminders', hint: '', run: () => clickById('side-nav-reminders') },
    { kind: 'action', icon: '📌', label: 'Go to Pinned', hint: '', run: () => clickById('side-nav-pinned') },
    { kind: 'action', icon: '★', label: 'Go to Favorites', hint: '', run: () => clickById('side-nav-favorites') },
    { kind: 'action', icon: '🗄', label: 'Go to Archive', hint: '', run: () => clickById('side-nav-archive') },
    {
      kind: 'action', icon: '⌨', label: 'Keyboard shortcuts', hint: 'Ctrl+/',
      run: () => openShortcutsHelp(),
    },
    ...NOTE_TEMPLATES.map((tpl) => ({
      kind: 'action',
      icon: tpl.icon,
      label: `Template: ${tpl.label}`,
      hint: '',
      run: () => createNoteFromTemplate(tpl.key),
    })),
  ];
}

function matchesAllWords(haystack, words) {
  return words.every((w) => haystack.includes(w));
}

function collectItems(query) {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const memos = (state.get('allWorkspaceMemos') || []).filter((m) => m && !m.deletedAt);
  const notes = (q
    ? memos.filter((m) => matchesAllWords(memoHaystack(m), words))
    : [...memos].sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))
  ).slice(0, 8).map((memo) => ({
    kind: 'note',
    icon: memo.isPinned ? '📌' : '🗒',
    label: memo.title || 'Untitled note',
    sub: noteSnippet(memo),
    section: q ? 'Notes' : 'Recent notes',
    run: () => navigateTo('editor', { memo }),
  }));
  const actions = buildActions()
    .filter((a) => !q || matchesAllWords(a.label.toLowerCase(), words))
    .map((a) => ({ ...a, section: 'Actions' }));
  return [...notes, ...actions];
}

function render() {
  items = collectItems(inputEl.value);
  activeIndex = Math.min(activeIndex, Math.max(items.length - 1, 0));
  listEl.innerHTML = '';
  let lastSection = null;
  items.forEach((item, idx) => {
    if (item.section !== lastSection) {
      lastSection = item.section;
      const head = document.createElement('div');
      head.className = 'cmdk-section';
      head.textContent = lastSection;
      listEl.appendChild(head);
    }
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'cmdk-item' + (idx === activeIndex ? ' active' : '');
    row.innerHTML = '';
    const icon = document.createElement('span');
    icon.className = 'cmdk-item-icon';
    icon.textContent = item.icon;
    const main = document.createElement('span');
    main.className = 'cmdk-item-main';
    const label = document.createElement('span');
    label.className = 'cmdk-item-label';
    label.textContent = item.label;
    main.appendChild(label);
    if (item.sub) {
      const sub = document.createElement('span');
      sub.className = 'cmdk-item-sub';
      sub.textContent = item.sub;
      main.appendChild(sub);
    }
    row.appendChild(icon);
    row.appendChild(main);
    if (item.hint) {
      const hint = document.createElement('kbd');
      hint.className = 'cmdk-kbd';
      hint.textContent = item.hint;
      row.appendChild(hint);
    }
    row.addEventListener('mousemove', () => { if (activeIndex !== idx) { activeIndex = idx; render(); } });
    row.addEventListener('click', () => runItem(idx));
    listEl.appendChild(row);
  });
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'cmdk-empty';
    empty.textContent = 'No matches';
    listEl.appendChild(empty);
  }
}

function runItem(idx) {
  const item = items[idx];
  if (!item) return;
  closePalette();
  try { item.run(); } catch { /* action targets are best-effort */ }
}

function openPalette() {
  ensureDom();
  backdrop.classList.add('open');
  inputEl.value = '';
  activeIndex = 0;
  render();
  setTimeout(() => inputEl.focus(), 30);
}

function closePalette() {
  if (backdrop) backdrop.classList.remove('open');
}

function isOpen() {
  return !!(backdrop && backdrop.classList.contains('open'));
}

function ensureDom() {
  if (backdrop) return;
  backdrop = document.createElement('div');
  backdrop.className = 'cmdk-backdrop';
  backdrop.innerHTML = `
    <div class="cmdk-panel" role="dialog" aria-modal="true" aria-label="Command palette">
      <input type="text" class="cmdk-input" placeholder="Search notes or type a command..." autocomplete="off" spellcheck="false">
      <div class="cmdk-list" role="listbox"></div>
      <div class="cmdk-footer"><span><kbd class="cmdk-kbd">↑↓</kbd> navigate</span><span><kbd class="cmdk-kbd">Enter</kbd> open</span><span><kbd class="cmdk-kbd">Esc</kbd> close</span></div>
    </div>`;
  document.body.appendChild(backdrop);
  inputEl = backdrop.querySelector('.cmdk-input');
  listEl = backdrop.querySelector('.cmdk-list');
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closePalette(); });
  inputEl.addEventListener('input', () => { activeIndex = 0; render(); });
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); activeIndex = Math.min(activeIndex + 1, items.length - 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); activeIndex = Math.max(activeIndex - 1, 0); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); runItem(activeIndex); }
  });
}

export function initCommandPalette() {
  window.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (isOpen()) closePalette(); else openPalette();
      return;
    }
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      closePalette();
    }
  });
}
