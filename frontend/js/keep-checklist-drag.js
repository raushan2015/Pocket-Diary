/**
 * Drag-to-reorder for the Keep-style checklist in the note modal
 * (Google Keep parity: every row carries a drag handle, items can be
 * dragged up/down to reorder them).
 *
 * Reordering happens inside the item's own group only — an unchecked
 * item can be dragged among the unchecked items, a completed item among
 * the completed ones — mirroring how the modal renders the two groups
 * from the single checklistData array. The group's new order is written
 * back into the array positions that group occupies, so the interleaving
 * with the other group is preserved.
 *
 * Desktop pointer drag (HTML5 drag & drop); the row only becomes
 * draggable while its handle is pressed, so text selection and editing
 * in the row's input are unaffected.
 */

let draggedItemId = null;

/** The six-dot drag handle shown at the start of every checklist row. */
export function checklistDragHandleHtml() {
  return '<span class="keep-item-drag-handle" title="Drag to reorder" aria-hidden="true">'
    + '<svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor">'
    + '<circle cx="2.5" cy="2.5" r="1.4"/><circle cx="7.5" cy="2.5" r="1.4"/>'
    + '<circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/>'
    + '<circle cx="2.5" cy="13.5" r="1.4"/><circle cx="7.5" cy="13.5" r="1.4"/>'
    + '</svg></span>';
}

function clearDropIndicators() {
  document.querySelectorAll('.keep-checklist-item.drop-before, .keep-checklist-item.drop-after')
    .forEach((el) => el.classList.remove('drop-before', 'drop-after'));
}

/** Move the dragged item next to the target item within their shared group. */
export function reorderChecklistItem(memo, draggedId, targetId, before) {
  const items = Array.isArray(memo.checklistData) ? memo.checklistData : [];
  const dragged = items.find((i) => String(i.id) === String(draggedId));
  const target = items.find((i) => String(i.id) === String(targetId));
  if (!dragged || !target || dragged === target || dragged.checked !== target.checked) return false;

  const group = items.filter((i) => i.checked === dragged.checked);
  const from = group.indexOf(dragged);
  let to = group.indexOf(target) + (before ? 0 : 1);
  group.splice(from, 1);
  if (from < to) to -= 1;
  group.splice(to, 0, dragged);

  let gi = 0;
  memo.checklistData = items.map((i) => (i.checked === dragged.checked ? group[gi++] : i));
  return true;
}

/**
 * Wire drag & drop on one rendered checklist row.
 * onReorder() is called after a successful drop (re-render + autosave).
 */
export function wireChecklistDrag(row, memo, onReorder) {
  const handle = row.querySelector('.keep-item-drag-handle');
  if (!handle) return;
  const id = row.getAttribute('data-item-id');

  handle.addEventListener('mousedown', () => { row.draggable = true; });
  handle.addEventListener('mouseup', () => { if (draggedItemId === null) row.draggable = false; });

  row.addEventListener('dragstart', (e) => {
    draggedItemId = id;
    row.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(id)); } catch { /* older browsers */ }
    }
  });

  row.addEventListener('dragend', () => {
    draggedItemId = null;
    row.draggable = false;
    row.classList.remove('dragging');
    clearDropIndicators();
  });

  row.addEventListener('dragover', (e) => {
    if (draggedItemId === null || String(draggedItemId) === String(id)) return;
    const dragged = memo.checklistData.find((i) => String(i.id) === String(draggedItemId));
    const target = memo.checklistData.find((i) => String(i.id) === String(id));
    if (!dragged || !target || dragged.checked !== target.checked) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const rect = row.getBoundingClientRect();
    const before = (e.clientY - rect.top) < rect.height / 2;
    row.classList.toggle('drop-before', before);
    row.classList.toggle('drop-after', !before);
  });

  row.addEventListener('dragleave', () => {
    row.classList.remove('drop-before', 'drop-after');
  });

  row.addEventListener('drop', (e) => {
    e.preventDefault();
    const rect = row.getBoundingClientRect();
    const before = (e.clientY - rect.top) < rect.height / 2;
    row.classList.remove('drop-before', 'drop-after');
    if (draggedItemId === null) return;
    if (reorderChecklistItem(memo, draggedItemId, id, before)) {
      onReorder();
    }
  });
}
