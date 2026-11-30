/**
 * Checklist panel for the full note editor (#view-editor).
 *
 * Checklist-type notes store their items in memo.checklistData, separate
 * from the markdown `content`. The full editor used to load only the
 * content, so a checklist note opened there showed just its text and the
 * checklist was nowhere to be seen (the dashboard card and the Keep-style
 * modal render checklistData; the editor's #editor-checklist-container
 * existed in the HTML but was never wired). This module renders the
 * checklist into that container with the same row UI as the note modal —
 * drag handles and drag-to-reorder included — and reports every change
 * through onChange so the editor can autosave.
 */

import { escapeHtml } from './markdown.js';
import { checklistDragHandleHtml, wireChecklistDrag } from './keep-checklist-drag.js';

let completedExpanded = true;

function newItem(text = '') {
  return { id: 'chk_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4), text, checked: false };
}

export function memoHasChecklist(memo) {
  return !!memo && (memo.noteType === 'checklist'
    || (Array.isArray(memo.checklistData) && memo.checklistData.length > 0));
}

/**
 * Render the checklist of `memo` into #editor-checklist-container.
 * Mutations are applied to memo.checklistData in place; onChange() is
 * invoked after every mutation.
 */
export function renderEditorChecklist(memo, onChange) {
  const container = document.getElementById('editor-checklist-container');
  if (!container) return;

  if (!memoHasChecklist(memo)) {
    container.style.display = 'none';
    container.innerHTML = '';
    return;
  }

  memo.checklistData = Array.isArray(memo.checklistData) ? memo.checklistData : [];
  const items = memo.checklistData;
  const active = items.filter((i) => !i.checked);
  const completed = items.filter((i) => i.checked);
  container.style.display = 'block';

  const rowHtml = (item) => `
    <div class="keep-checklist-item${item.checked ? ' completed' : ''}" data-item-id="${escapeHtml(item.id)}">
      ${checklistDragHandleHtml()}
      <input type="checkbox" ${item.checked ? 'checked' : ''} aria-label="Toggle item">
      <input type="text" class="keep-item-input" value="${escapeHtml(item.text || '')}" placeholder="List item">
      <button type="button" class="keep-item-remove-btn" title="Delete item">✕</button>
    </div>`;

  container.innerHTML = `
    <div class="keep-checklist-items">${active.map(rowHtml).join('')}</div>
    <div class="keep-checklist-add-row">
      <span class="keep-checklist-plus">+</span>
      <input type="text" class="keep-checklist-add-input" id="editor-checklist-new-item" placeholder="List item" aria-label="Add list item">
    </div>
    ${completed.length ? `
    <div class="keep-checklist-completed-section">
      <button type="button" class="keep-checklist-completed-toggle${completedExpanded ? ' open' : ''}" id="editor-completed-toggle">
        <svg class="keep-caret-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
        <span>${completed.length} Completed item${completed.length === 1 ? '' : 's'}</span>
      </button>
      <div class="keep-checklist-items completed" id="editor-completed-items" style="display: ${completedExpanded ? 'block' : 'none'};">
        ${completed.map(rowHtml).join('')}
      </div>
    </div>` : ''}
  `;

  const rerender = () => renderEditorChecklist(memo, onChange);
  const changed = () => { rerender(); onChange(); };

  container.querySelectorAll('.keep-checklist-item').forEach((row) => {
    const id = row.getAttribute('data-item-id');
    const item = items.find((i) => String(i.id) === String(id));
    if (!item) return;
    const chk = row.querySelector('input[type="checkbox"]');
    const txt = row.querySelector('.keep-item-input');
    const rm = row.querySelector('.keep-item-remove-btn');

    wireChecklistDrag(row, memo, changed);

    chk?.addEventListener('change', () => {
      item.checked = chk.checked;
      changed();
    });

    txt?.addEventListener('input', () => {
      item.text = txt.value;
      onChange();
    });

    txt?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const idx = items.findIndex((i) => String(i.id) === String(id));
        const created = newItem();
        items.splice(idx + 1, 0, created);
        changed();
        setTimeout(() => {
          container.querySelector(`[data-item-id="${created.id}"] .keep-item-input`)?.focus();
        }, 20);
      } else if (e.key === 'Backspace' && txt.value === '' && items.length > 1) {
        e.preventDefault();
        const idx = items.findIndex((i) => String(i.id) === String(id));
        const prev = items[idx - 1];
        items.splice(idx, 1);
        changed();
        if (prev) {
          setTimeout(() => {
            const prevInput = container.querySelector(`[data-item-id="${prev.id}"] .keep-item-input`);
            if (prevInput) {
              prevInput.focus();
              prevInput.setSelectionRange(prevInput.value.length, prevInput.value.length);
            }
          }, 20);
        }
      }
    });

    rm?.addEventListener('click', () => {
      memo.checklistData = items.filter((i) => String(i.id) !== String(id));
      changed();
    });
  });

  const addInput = container.querySelector('#editor-checklist-new-item');
  addInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const text = addInput.value.trim();
      if (!text) return;
      items.push(newItem(text));
      changed();
      setTimeout(() => container.querySelector('#editor-checklist-new-item')?.focus(), 20);
    }
  });

  container.querySelector('#editor-completed-toggle')?.addEventListener('click', () => {
    completedExpanded = !completedExpanded;
    rerender();
  });
}
