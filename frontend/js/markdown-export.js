/**
 * Markdown export: download every note in the workspace as a .zip of
 * .md files — the round-trip counterpart of the Markdown importer.
 *
 * Each file: "# Title", a small meta line (tags / created / updated),
 * checklist items as - [ ] / - [x] lines, then the note body. Filenames
 * are sanitized titles, de-duplicated with (2), (3)… suffixes.
 */

import { api } from './api.js';
import { state } from './state.js';
import { showToast } from './utils.js';
import { createZipBlob } from './zip-store.js';

function tagNames(memo) {
  if (!Array.isArray(memo.tags)) return [];
  return memo.tags.map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean);
}

export function memoToMarkdown(memo) {
  const parts = [`# ${memo.title || 'Untitled'}`];
  const meta = [];
  const tags = tagNames(memo);
  if (tags.length) meta.push(`Tags: ${tags.map((t) => `#${t}`).join(' ')}`);
  if (memo.createdAt) meta.push(`Created: ${new Date(memo.createdAt).toISOString().slice(0, 10)}`);
  if (memo.updatedAt) meta.push(`Updated: ${new Date(memo.updatedAt).toISOString().slice(0, 10)}`);
  if (meta.length) parts.push(meta.join(' · '));
  const items = Array.isArray(memo.checklistData) ? memo.checklistData : [];
  if (items.length) {
    parts.push(items.map((i) => `- [${i.checked ? 'x' : ' '}] ${i.text || ''}`).join('\n'));
  }
  if (memo.content) parts.push(memo.content);
  return parts.join('\n\n') + '\n';
}

function fileNameFor(memo, used) {
  let base = (memo.title || 'Untitled').replace(/[\\/:*?"<>|#]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';
  let name = `${base}.md`;
  let n = 2;
  while (used.has(name.toLowerCase())) {
    name = `${base} (${n}).md`;
    n++;
  }
  used.add(name.toLowerCase());
  return name;
}

async function fetchAllMemos(workspaceId) {
  const all = [];
  const limit = 100;
  for (let offset = 0; offset < 5000; offset += limit) {
    const res = await api.request(`/api/v1/memos?workspaceId=${encodeURIComponent(workspaceId)}&limit=${limit}&offset=${offset}`);
    const memos = res.memos || [];
    all.push(...memos);
    if (memos.length < limit) break;
  }
  return all;
}

export async function exportNotesAsMarkdownZip() {
  const workspace = state.get('activeWorkspace');
  if (!workspace?.id) { showToast('Open a workspace first', 'error'); return; }
  try {
    showToast('Preparing Markdown export…', 'info', 1800);
    const memos = await fetchAllMemos(workspace.id);
    const visible = memos.filter((m) => !m.deletedAt);
    if (!visible.length) { showToast('No notes to export', 'info'); return; }
    const used = new Set();
    const files = visible.map((memo) => ({ name: fileNameFor(memo, used), text: memoToMarkdown(memo) }));
    const blob = createZipBlob(files);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pocket-diary-notes-${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(`Exported ${files.length} note${files.length === 1 ? '' : 's'} as Markdown`, 'success');
  } catch (error) {
    showToast(error.message || 'Markdown export failed', 'error');
  }
}

export function initMarkdownExport() {
  document.getElementById('settings-export-md-btn')?.addEventListener('click', exportNotesAsMarkdownZip);
}
