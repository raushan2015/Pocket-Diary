/**
 * Editor Action Wiring & Entity Creation Modals (Share, Workspace, Category, Tag, Folder)
 */

import { api } from './api.js';
import { state } from './state.js';
import { showToast, openModal, closeModal } from './utils.js';
import { navigateTo } from './navigation.js';
import { refreshWorkspaceMemos } from './workspace-data.js';
import { renderSidebarFolders } from './sidebar.js';
import {
  flushEditorAutosave,
  editorHasUnsavedChanges,
  saveActiveMemo,
  loadMemoIntoEditor,
  setupFormattingToolbar,
  setEditorTab,
  renderEditorTags,
  syncMobileTagChips,
  populateFolderSelect
} from './editor.js';

export function setupEditorAndModalEvents() {
  // Editor Actions
  document.getElementById('editor-back-btn')?.addEventListener('click', async () => {
    await flushEditorAutosave();
    if (!editorHasUnsavedChanges) await navigateTo('dashboard');
  });

  window.addEventListener('popstate', async () => {
    if (state.get('currentView') === 'editor') {
      await flushEditorAutosave();
      if (!editorHasUnsavedChanges) {
        try { window.history.replaceState({ memoManagerDashboard: true }, '', window.location.pathname); } catch {}
        await navigateTo('dashboard');
      } else {
        try { window.history.pushState({ memoManagerEditor: true }, '', '#editor'); } catch {}
        showToast('Note not saved yet. Check your connection and try again.', 'error', 5000);
      }
    }
  });

  document.getElementById('editor-save-btn')?.addEventListener('click', () => saveActiveMemo({ quiet: false }));

  // Editor overflow menu ("More note actions")
  const moreBtn = document.getElementById('editor-more-btn');
  const moreMenu = document.getElementById('editor-more-menu');
  if (moreBtn && moreMenu) {
    const setMoreOpen = (open) => {
      moreMenu.hidden = !open;
      moreBtn.setAttribute('aria-expanded', String(open));
    };
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setMoreOpen(moreMenu.hidden);
    });
    moreMenu.addEventListener('click', (e) => {
      if (e.target.closest('.editor-more-item')) setMoreOpen(false);
    });
    document.addEventListener('click', (e) => {
      if (!moreMenu.hidden && !moreMenu.contains(e.target) && !moreBtn.contains(e.target)) {
        setMoreOpen(false);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !moreMenu.hidden) {
        setMoreOpen(false);
        moreBtn.focus();
      }
    });
  }

  document.getElementById('editor-share-btn')?.addEventListener('click', () => {
    const memo = state.get('activeMemo');
    if (!memo) return;
    openModal('modal-share');
    const titleEl = document.getElementById('share-modal-memo-title');
    const linkInput = document.getElementById('share-link-input');
    if (titleEl) titleEl.textContent = memo.title || 'Untitled Note';
    if (linkInput) linkInput.value = `${window.location.origin}/#memo=${memo.id || 'draft'}`;
  });

  document.getElementById('share-copy-link-btn')?.addEventListener('click', () => {
    const linkInput = document.getElementById('share-link-input');
    if (linkInput) {
      navigator.clipboard?.writeText(linkInput.value);
      showToast('Note link copied to clipboard!', 'success');
    }
  });

  document.getElementById('share-copy-markdown-btn')?.addEventListener('click', () => {
    const memo = state.get('activeMemo');
    const content = `# ${memo?.title || 'Untitled Note'}\n\n${memo?.content || ''}`;
    navigator.clipboard?.writeText(content);
    showToast('Markdown content copied to clipboard!', 'success');
  });

  document.getElementById('share-download-md-btn')?.addEventListener('click', () => {
    const memo = state.get('activeMemo');
    const content = `# ${memo?.title || 'Untitled Note'}\n\n${memo?.content || ''}`;
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(memo?.title || 'note').toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.md`;
    link.click();
    URL.revokeObjectURL(url);
    showToast('Markdown file downloaded!', 'success');
  });

  document.getElementById('modal-share-close-btn')?.addEventListener('click', () => closeModal('modal-share'));
  document.getElementById('modal-share-cancel-btn')?.addEventListener('click', () => closeModal('modal-share'));

  // Upgrade Plan Modal Handlers (MOCK-02: informational self-hosted notice)
  document.getElementById('storage-upgrade-btn')?.addEventListener('click', () => openModal('modal-upgrade-plan'));
  document.getElementById('modal-plan-close-btn')?.addEventListener('click', () => closeModal('modal-upgrade-plan'));
  document.getElementById('modal-plan-close-footer-btn')?.addEventListener('click', () => closeModal('modal-upgrade-plan'));

  // Version History Modal Close Handlers
  document.getElementById('modal-history-close-btn')?.addEventListener('click', () => closeModal('modal-history'));
  document.getElementById('modal-history-cancel-btn')?.addEventListener('click', () => closeModal('modal-history'));

  document.getElementById('editor-fav-btn')?.addEventListener('click', () => {
    const memo = state.get('activeMemo');
    if (!memo) return;
    memo.isFavorite = !memo.isFavorite;
    const btn = document.getElementById('editor-fav-btn');
    if (btn) {
      btn.classList.toggle('active', !!memo.isFavorite);
      btn.querySelector('svg')?.setAttribute('fill', memo.isFavorite ? 'currentColor' : 'none');
    }
  });

  document.getElementById('editor-pin-btn')?.addEventListener('click', () => {
    const memo = state.get('activeMemo');
    if (!memo) return;
    memo.isPinned = !memo.isPinned;
    const btn = document.getElementById('editor-pin-btn');
    if (btn) {
      btn.classList.toggle('pinned-active', !!memo.isPinned);
    }
  });

  document.getElementById('editor-delete-btn')?.addEventListener('click', async () => {
    const memo = state.get('activeMemo');
    if (!memo || !memo.id) {
      await flushEditorAutosave();
      if (!editorHasUnsavedChanges) await navigateTo('dashboard');
      return;
    }

    try {
      await flushEditorAutosave();
      if (editorHasUnsavedChanges) return;
      await api.deleteMemo(memo.id, false);
      showToast('Note moved to Trash', 'info', 2000);
      await refreshWorkspaceMemos();
      navigateTo('dashboard');
    } catch {
      showToast('Failed to delete note', 'error');
    }
  });

  document.getElementById('editor-conflict-reload-btn')?.addEventListener('click', async () => {
    const memo = state.get('activeMemo');
    if (!memo || !memo.id) return;
    try {
      const res = await api.getMemo(memo.id);
      if (res && res.memo) {
        loadMemoIntoEditor(res.memo);
        showToast('Loaded latest version of note', 'info');
      }
    } catch {
      showToast('Failed to reload note', 'error');
    }
  });

  setupFormattingToolbar();

  document.getElementById('tab-write-btn')?.addEventListener('click', () => setEditorTab('write'));
  document.getElementById('tab-preview-btn')?.addEventListener('click', () => setEditorTab('preview'));
  document.getElementById('tab-split-btn')?.addEventListener('click', () => setEditorTab('split'));

  document.getElementById('memo-due-date-clear-btn')?.addEventListener('click', () => {
    const input = document.getElementById('memo-due-date-input');
    const mobileInput = document.getElementById('mobile-memo-due-date-input');
    if (input) input.value = '';
    if (mobileInput) mobileInput.value = '';
  });

  const addTagHandler = () => {
    const input = document.getElementById('editor-new-tag-input');
    const tagName = input?.value.trim().toLowerCase().replace(/^[#\s]+/, '');
    if (!tagName) return;

    const memo = state.get('activeMemo');
    if (memo) {
      memo.tags = memo.tags || [];
      if (!memo.tags.includes(tagName)) {
        memo.tags.push(tagName);
        renderEditorTags(memo.tags);
        syncMobileTagChips();
      }
    }
    if (input) input.value = '';
  };

  document.getElementById('editor-add-tag-btn')?.addEventListener('click', addTagHandler);
  document.getElementById('editor-new-tag-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTagHandler();
    }
  });

  // Modal Triggers: Add Workspace, Add Category, Add Tag, Add Folder
  document.getElementById('add-workspace-btn')?.addEventListener('click', () => openModal('modal-workspace'));
  document.getElementById('modal-ws-close-btn')?.addEventListener('click', () => closeModal('modal-workspace'));
  document.getElementById('modal-ws-cancel-btn')?.addEventListener('click', () => closeModal('modal-workspace'));

  document.getElementById('create-workspace-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('ws-name-input');
    const slugInput = document.getElementById('ws-slug-input');
    const alertEl = document.getElementById('workspace-modal-alert');

    const name = nameInput?.value.trim();
    const slug = slugInput?.value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');

    if (!name || !slug) return;

    try {
      const res = await api.createWorkspace({ name, slug });
      showToast(`Created workspace: ${res.workspace.name}`, 'success');
      closeModal('modal-workspace');
      nameInput.value = '';
      slugInput.value = '';

      const meData = await api.getMe();
      if (meData && meData.workspaces) {
        state.set('workspaces', meData.workspaces);
        state.set('activeWorkspace', res.workspace);
        await refreshWorkspaceMemos();
      }
    } catch (err) {
      if (alertEl) {
        alertEl.className = 'auth-alert error active';
        alertEl.textContent = err.message || 'Failed to create workspace';
      }
    }
  });

  document.getElementById('add-category-btn')?.addEventListener('click', () => openModal('modal-category'));
  document.getElementById('modal-cat-close-btn')?.addEventListener('click', () => closeModal('modal-category'));
  document.getElementById('modal-cat-cancel-btn')?.addEventListener('click', () => closeModal('modal-category'));

  document.getElementById('create-category-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const activeWs = state.get('activeWorkspace');
    if (!activeWs || !activeWs.id) return;

    const nameInput = document.getElementById('cat-name-input');
    const colorInput = document.querySelector('input[name="cat-color"]:checked');

    const name = nameInput?.value.trim();
    const color = colorInput?.value || '#3b82f6';

    if (!name) return;

    try {
      await api.createCategory({ workspaceId: activeWs.id, name, color });
      showToast(`Created category: ${name}`, 'success');
      closeModal('modal-category');
      nameInput.value = '';
      await refreshWorkspaceMemos();
    } catch (err) {
      showToast(err.message || 'Failed to create category', 'error');
    }
  });

  document.getElementById('add-tag-btn')?.addEventListener('click', () => openModal('modal-tag'));
  document.getElementById('modal-tag-close-btn')?.addEventListener('click', () => closeModal('modal-tag'));
  document.getElementById('modal-tag-cancel-btn')?.addEventListener('click', () => closeModal('modal-tag'));

  document.getElementById('create-tag-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const activeWs = state.get('activeWorkspace');
    if (!activeWs || !activeWs.id) return;

    const nameInput = document.getElementById('tag-name-input');
    const name = nameInput?.value.trim().toLowerCase().replace(/^[#\s]+/, '');

    if (!name) return;

    try {
      await api.createTag({ workspaceId: activeWs.id, name });
      showToast(`Created tag: #${name}`, 'success');
      closeModal('modal-tag');
      nameInput.value = '';
      await refreshWorkspaceMemos();
    } catch (err) {
      showToast(err.message || 'Failed to create tag', 'error');
    }
  });

  document.getElementById('add-folder-btn')?.addEventListener('click', () => openModal('modal-folder'));
  document.getElementById('modal-folder-close-btn')?.addEventListener('click', () => closeModal('modal-folder'));
  document.getElementById('modal-folder-cancel-btn')?.addEventListener('click', () => closeModal('modal-folder'));

  document.getElementById('create-folder-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const activeWs = state.get('activeWorkspace');
    const nameInput = document.getElementById('folder-name-input');
    const name = nameInput?.value.trim();
    if (!activeWs?.id || !name) return;

    try {
      const result = await api.createFolder({ workspaceId: activeWs.id, name });
      const folders = [...(state.get('folders') || []), result.folder];
      state.set('folders', folders);
      renderSidebarFolders(folders);
      populateFolderSelect(result.folder.id);
      closeModal('modal-folder');
      if (nameInput) nameInput.value = '';
      showToast(`Created folder: ${result.folder.name}`, 'success');
    } catch (error) {
      showToast(error.message || 'Failed to create folder', 'error');
    }
  });
}
