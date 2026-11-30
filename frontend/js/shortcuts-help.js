/**
 * Keyboard shortcuts help overlay (Ctrl+/ or Cmd+/).
 *
 * The app already had Keep-style shortcuts, but nothing in the UI listed
 * them. This overlay is the discoverable reference; it shares the command
 * palette's overlay styling (css/command-palette.css).
 */

let backdrop = null;

const SHORTCUTS = [
  ['Ctrl+K / Cmd+K', 'Open the command palette'],
  ['Ctrl+/ / Cmd+/', 'This shortcuts list'],
  ['/', 'Focus the note search'],
  ['C', 'New note (quick capture)'],
  ['E', 'Archive / unarchive the open note'],
  ['#', 'Move the open note to Trash'],
  ['Esc', 'Close dialog / clear selection'],
];

function ensureDom() {
  if (backdrop) return;
  backdrop = document.createElement('div');
  backdrop.className = 'cmdk-backdrop';
  const rows = SHORTCUTS.map(([keys, desc]) => `
    <div class="cmdk-shortcut-row">
      <span class="cmdk-shortcut-keys">${keys.split(' / ').map((k) => `<kbd class="cmdk-kbd">${k}</kbd>`).join(' ')}</span>
      <span class="cmdk-shortcut-desc">${desc}</span>
    </div>`).join('');
  backdrop.innerHTML = `
    <div class="cmdk-panel cmdk-help-panel" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
      <div class="cmdk-help-title">Keyboard shortcuts</div>
      <div class="cmdk-help-rows">${rows}</div>
      <div class="cmdk-footer"><span><kbd class="cmdk-kbd">Esc</kbd> close</span></div>
    </div>`;
  document.body.appendChild(backdrop);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeShortcutsHelp(); });
}

export function openShortcutsHelp() {
  ensureDom();
  backdrop.classList.add('open');
}

export function closeShortcutsHelp() {
  if (backdrop) backdrop.classList.remove('open');
}

function isOpen() {
  return !!(backdrop && backdrop.classList.contains('open'));
}

export function initShortcutsHelp() {
  window.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === '/') {
      e.preventDefault();
      if (isOpen()) closeShortcutsHelp(); else openShortcutsHelp();
      return;
    }
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      closeShortcutsHelp();
    }
  });
}
