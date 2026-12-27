/**
 * Application Events & UI Interactions Wiring
 * Thin orchestrator connecting top navigation, sidebar filters, Keep modules,
 * mobile drawer, keyboard shortcuts, and delegating domain UI events to
 * dedicated modules (demo-workspace, account-settings, team-members, editor-events).
 */

import { api } from './api.js';
import { state } from './state.js';
import { showToast, openModal, closeModal, toggleTheme, showConfirmDialog } from './utils.js';
import { navigateTo } from './navigation.js';
import { t } from './i18n.js';
import {
  setAuthMode,
  handleAuthSubmit,
  handleLogout,
  closeUserDropdown,
  toggleUserDropdown
} from './auth.js';
import { refreshWorkspaceMemos, loadMoreMemos } from './workspace-data.js';
import { setFilter, filterAndRenderMemos } from './search-filter.js';
import { renderSidebarTags } from './sidebar.js';
import {
  currentCalYear,
  currentCalMonth,
  setCalMonth,
  setCalYear,
  renderInteractiveCalendar
} from './calendar.js';
import {
  setupKeepQuickCapture,
  quickCaptureDraft,
  renderQuickCaptureAttachments
} from './keep-quick-capture.js';
import { setupKeepDrawingModal } from './keep-drawing.js';
import { setupKeepPopovers, closeKeepPopovers } from './keep-popovers.js';
import { setupKeepLightbox } from './keep-lightbox.js';
import { setupKeepSelection } from './keep-selection.js';
import { setupKeepLabelsModal, openKeepLabelsModal } from './keep-labels-modal.js';
import { setupServerNotifications } from './notifications.js';
import { setupKeepKeyboardShortcuts } from './keep-shortcuts.js';
import { setupMultiTabSync } from './keep-sync.js';
import { setupVoiceNotes } from './voice-notes.js';
import {
  setupKeepModalListeners,
  activeKeepModalMemo,
  renderKeepModalAttachments,
  closeKeepNoteModal
} from './keep-modal.js';
import { setEditorRefreshCallback, saveActiveMemo } from './editor.js';
import { loadDemoWorkspace } from './demo-workspace.js';
import { setupAccountSettingsEvents, openAccountSettingsModal } from './account-settings.js';
import { setupTeamMembersEvents, loadWorkspaceMembers } from './team-members.js';
import { setupEditorAndModalEvents } from './editor-events.js';

export { loadWorkspaceMembers, openAccountSettingsModal };

export function setupEventListeners() {
  // Remote multi-tab sync broadcasts arrive in bursts; coalesce them so sibling
  // tabs trigger at most one workspace refetch per change (ARCH-01 companion).
  let remoteRefreshTimer = null;
  const debouncedRemoteRefresh = () => {
    clearTimeout(remoteRefreshTimer);
    remoteRefreshTimer = setTimeout(() => void refreshWorkspaceMemos(false), 150);
  };

  // Audit L-11: return user to sign-in once on first data-endpoint 401.
  window.addEventListener('notes:session-expired', () => {
    if (!state.get('isAuthenticated')) return;
    state.clearUser();
    closeKeepPopovers?.();
    showToast(t('auth.sessionExpired'), 'warning', 5000);
    navigateTo('auth', { mode: 'login' });
  });

  // Theme Toggle Buttons
  document.getElementById('theme-toggle-btn')?.addEventListener('click', toggleTheme);
  document.getElementById('dropdown-theme-btn')?.addEventListener('click', () => {
    toggleTheme();
    closeUserDropdown();
  });

  // Top Nav Brand & Auth
  document.getElementById('nav-brand-btn')?.addEventListener('click', () => {
    if (state.get('isAuthenticated')) {
      navigateTo('dashboard');
    } else {
      navigateTo('landing');
    }
  });

  document.getElementById('nav-login-btn')?.addEventListener('click', () => navigateTo('auth', { mode: 'login' }));
  document.getElementById('nav-register-btn')?.addEventListener('click', () => navigateTo('auth', { mode: 'register' }));
  document.getElementById('hero-get-started-btn')?.addEventListener('click', () => navigateTo('auth', { mode: 'register' }));
  document.getElementById('hero-live-demo-btn')?.addEventListener('click', loadDemoWorkspace);
  document.getElementById('bottom-cta-btn')?.addEventListener('click', () => navigateTo('auth', { mode: 'register' }));

  // Landing navbar "Resources" dropdown (FAQ, API docs, GitHub).
  const resourcesToggle = document.getElementById('nav-resources-link');
  const resourcesMenu = document.getElementById('nav-resources-menu');
  if (resourcesToggle && resourcesMenu) {
    const setResourcesOpen = (open) => {
      resourcesMenu.hidden = !open;
      resourcesToggle.setAttribute('aria-expanded', String(open));
    };
    resourcesToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      setResourcesOpen(resourcesMenu.hidden);
    });
    resourcesMenu.addEventListener('click', (e) => {
      if (e.target.closest('.nav-dropdown-item')) setResourcesOpen(false);
    });
    document.addEventListener('click', (e) => {
      if (!resourcesMenu.hidden && !e.target.closest('#nav-resources-dropdown')) setResourcesOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !resourcesMenu.hidden) {
        setResourcesOpen(false);
        resourcesToggle.focus();
      }
    });
  }

  document.getElementById('auth-switch-btn')?.addEventListener('click', () => {
    const currentMode = state.get('authMode') || 'login';
    setAuthMode(currentMode === 'login' ? 'register' : 'login');
  });

  document.getElementById('password-toggle-btn')?.addEventListener('click', () => {
    const pwdInput = document.getElementById('auth-password-input');
    if (!pwdInput) return;
    pwdInput.type = pwdInput.type === 'password' ? 'text' : 'password';
  });

  document.getElementById('auth-form')?.addEventListener('submit', handleAuthSubmit);

  document.getElementById('auth-forgot-link')?.addEventListener('click', (event) => {
    event.preventDefault();
    setAuthMode('forgot');
  });

  // DATA-03: warn before closing or refreshing the tab while edits are pending.
  window.addEventListener('beforeunload', (event) => {
    if (state.get('hasUnsavedChanges')) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // Landing page pricing CTAs
  document.getElementById('pricing-free-cta')?.addEventListener('click', () => {
    navigateTo('auth', { mode: 'register' });
  });
  document.getElementById('pricing-pro-cta')?.addEventListener('click', () => {
    if (state.get('isAuthenticated')) {
      showToast('All Pro features are already enabled on your self-hosted instance.', 'info', 3500);
      navigateTo('dashboard');
    } else {
      navigateTo('auth', { mode: 'register' });
    }
  });
  document.getElementById('pricing-enterprise-cta')?.addEventListener('click', () => {
    document.getElementById('resources')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // User Profile Pill & Dropdown
  const userPill = document.getElementById('user-menu-pill');
  userPill?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleUserDropdown();
  });

  document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('user-dropdown-menu');
    if (dropdown && !dropdown.contains(e.target) && !userPill?.contains(e.target)) {
      closeUserDropdown();
    }
  });

  document.getElementById('dropdown-logout-btn')?.addEventListener('click', handleLogout);
  document.getElementById('dropdown-dashboard-btn')?.addEventListener('click', () => {
    closeUserDropdown();
    navigateTo('dashboard');
  });

  document.getElementById('dropdown-profile-btn')?.addEventListener('click', () => {
    closeUserDropdown();
    openAccountSettingsModal();
  });

  document.getElementById('dropdown-members-btn')?.addEventListener('click', async () => {
    closeUserDropdown();
    openModal('modal-members');
    await loadWorkspaceMembers();
  });

  // Sidebar Filter Links
  document.getElementById('side-nav-dashboard')?.addEventListener('click', () => setFilter('dashboard'));
  document.getElementById('side-nav-all')?.addEventListener('click', () => setFilter('all'));
  document.getElementById('side-nav-reminders')?.addEventListener('click', () => setFilter('reminders'));
  document.getElementById('side-nav-archive')?.addEventListener('click', () => setFilter('archive'));
  document.getElementById('side-nav-favorites')?.addEventListener('click', () => setFilter('favorites'));
  document.getElementById('side-nav-pinned')?.addEventListener('click', () => setFilter('pinned'));
  document.getElementById('side-nav-due-soon')?.addEventListener('click', () => setFilter('dueSoon'));
  document.getElementById('side-nav-calendar')?.addEventListener('click', () => {
    navigateTo('dashboard');
    document.querySelector('.calendar-widget-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  const handleCalendarSelect = (range) => {
    setFilter('dueDate', range);
    document.getElementById('memos-view-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  document.getElementById('calendar-prev-btn')?.addEventListener('click', () => {
    let m = currentCalMonth - 1;
    let y = currentCalYear;
    if (m < 0) { m = 11; y--; }
    setCalMonth(m);
    setCalYear(y);
    renderInteractiveCalendar(currentCalYear, currentCalMonth, handleCalendarSelect);
  });
  document.getElementById('calendar-next-btn')?.addEventListener('click', () => {
    let m = currentCalMonth + 1;
    let y = currentCalYear;
    if (m > 11) { m = 0; y++; }
    setCalMonth(m);
    setCalYear(y);
    renderInteractiveCalendar(currentCalYear, currentCalMonth, handleCalendarSelect);
  });

  document.querySelector('.card-link[href="#reminders"]')?.addEventListener('click', (event) => {
    event.preventDefault();
    setFilter('reminders');
    document.getElementById('memos-view-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('side-nav-trash')?.addEventListener('click', () => setFilter('trash'));
  document.getElementById('recent-memos-view-all')?.addEventListener('click', () => setFilter('all'));

  // Empty Trash — permanently purge every soft-deleted note in the workspace.
  document.getElementById('empty-trash-btn')?.addEventListener('click', () => {
    const activeWs = state.get('activeWorkspace');
    if (!activeWs?.id) {
      showToast('Select a workspace first', 'error');
      return;
    }
    const trashCount = (state.get('trashMemos') || []).length;
    if (trashCount === 0) {
      showToast('Trash is already empty', 'info', 1800);
      return;
    }
    showConfirmDialog(
      'Empty Trash',
      `Permanently delete all ${trashCount} note${trashCount === 1 ? '' : 's'} in the Trash of "${activeWs.name || 'this workspace'}"? This cannot be undone.`,
      async () => {
        const btn = document.getElementById('empty-trash-btn');
        const labelSpan = btn?.querySelector('span');
        if (btn) btn.disabled = true;
        if (labelSpan) labelSpan.textContent = 'Emptying…';
        try {
          const res = await api.emptyTrash(activeWs.id);
          const deleted = res?.deletedCount ?? 0;
          showToast(
            deleted > 0
              ? `Trash emptied — ${deleted} note${deleted === 1 ? '' : 's'} permanently deleted`
              : 'Trash is already empty',
            'success',
            3000
          );
          state.set('trashMemos', []);
          await refreshWorkspaceMemos();
          await filterAndRenderMemos();
        } catch (err) {
          showToast(err.message || 'Failed to empty trash', 'error', 5000);
        } finally {
          if (btn) {
            btn.disabled = ((state.get('trashMemos') || []).length) === 0;
          }
          if (labelSpan) labelSpan.textContent = 'Empty Trash';
        }
      }
    );
  });

  document.getElementById('clear-filter-btn')?.addEventListener('click', () => setFilter('all'));

  document.getElementById('dashboard-refresh-btn')?.addEventListener('click', () => {
    showToast('Refreshing workspace notes...', 'info', 1000);
    refreshWorkspaceMemos();
  });

  document.getElementById('load-more-btn')?.addEventListener('click', () => void loadMoreMemos());

  document.getElementById('filter-status-select')?.addEventListener('change', () => filterAndRenderMemos());
  document.getElementById('filter-priority-select')?.addEventListener('change', () => filterAndRenderMemos());
  document.getElementById('filter-type-select')?.addEventListener('change', () => filterAndRenderMemos());
  document.getElementById('filter-color-select')?.addEventListener('change', () => filterAndRenderMemos());
  document.getElementById('sort-memos-select')?.addEventListener('change', () => filterAndRenderMemos());

  // View Mode Switcher (Grid vs List)
  const gridBtn = document.getElementById('view-mode-grid-btn');
  const listBtn = document.getElementById('view-mode-list-btn');
  const savedViewMode = localStorage.getItem('memo_view_mode') === 'list' ? 'list' : 'grid';
  state.set('viewMode', savedViewMode);
  gridBtn?.classList.toggle('active', savedViewMode === 'grid');
  listBtn?.classList.toggle('active', savedViewMode === 'list');

  gridBtn?.addEventListener('click', () => {
    state.set('viewMode', 'grid');
    localStorage.setItem('memo_view_mode', 'grid');
    gridBtn.classList.add('active');
    listBtn?.classList.remove('active');
    filterAndRenderMemos();
  });

  listBtn?.addEventListener('click', () => {
    state.set('viewMode', 'list');
    localStorage.setItem('memo_view_mode', 'list');
    listBtn.classList.add('active');
    gridBtn?.classList.remove('active');
    filterAndRenderMemos();
  });

  // Google Keep Modules Initialization & Wiring
  setupKeepQuickCapture({ onNoteCreated: refreshWorkspaceMemos });

  setupKeepDrawingModal({
    onInsert: async (file, target) => {
      if (target === 'modal' && activeKeepModalMemo) {
        if (activeKeepModalMemo.id) {
          try {
            await api.uploadAttachment(activeKeepModalMemo.id, file);
            const res = await api.getMemo(activeKeepModalMemo.id);
            activeKeepModalMemo.attachments = res.memo?.attachments || [];
            renderKeepModalAttachments(activeKeepModalMemo);
            refreshWorkspaceMemos();
          } catch {
            showToast('Failed to upload drawing', 'error');
          }
        }
      } else {
        const previewUrl = URL.createObjectURL(file);
        quickCaptureDraft.pendingFiles = quickCaptureDraft.pendingFiles || [];
        quickCaptureDraft.pendingFiles.push({ file, previewUrl });
        renderQuickCaptureAttachments();
        const form = document.getElementById('quick-capture-form');
        const collapsed = document.getElementById('quick-capture-collapsed');
        if (form && collapsed) {
          collapsed.style.display = 'none';
          form.style.display = 'block';
        }
      }
    }
  });

  setupKeepPopovers();
  setupVoiceNotes();
  setupKeepLightbox({ onDeleted: () => refreshWorkspaceMemos() });
  setupKeepSelection({ onDone: () => refreshWorkspaceMemos() });
  setupKeepLabelsModal({
    onChanged: async () => {
      await refreshWorkspaceMemos();
      const activeWs = state.get('activeWorkspace');
      if (activeWs?.id) {
        try {
          const res = await api.listTags(activeWs.id);
          state.set('tags', res.tags || []);
          renderSidebarTags(res.tags || []);
        } catch {}
      }
    }
  });
  setupServerNotifications({ onOpenMemo: () => navigateTo('dashboard') });
  setupKeepKeyboardShortcuts({ onRefresh: refreshWorkspaceMemos });
  setupMultiTabSync({
    onMemosChanged: debouncedRemoteRefresh,
    onLabelsChanged: debouncedRemoteRefresh,
  });

  document.getElementById('sidebar-edit-labels-btn')?.addEventListener('click', () => openKeepLabelsModal());

  setupKeepModalListeners({
    onRefresh: refreshWorkspaceMemos,
    onExpand: (memo) => navigateTo('editor', { memo })
  });

  setEditorRefreshCallback(refreshWorkspaceMemos);

  // Create New Memo Buttons
  const createNewMemoHandler = () => {
    const requestedFolderId = state.get('activeFilter')?.type === 'folder' ? state.get('activeFilter').value : null;
    const newMemo = {
      title: '',
      content: '',
      categoryId: null,
      folderId: requestedFolderId || null,
      priority: 'medium',
      status: 'pending',
      dueDate: null,
      tags: [],
      isFavorite: false,
      isPinned: false,
    };
    navigateTo('editor', { memo: newMemo });
  };

  document.getElementById('dashboard-new-memo-btn')?.addEventListener('click', createNewMemoHandler);
  document.getElementById('hero-new-memo-btn')?.addEventListener('click', createNewMemoHandler);
  document.getElementById('empty-state-action-btn')?.addEventListener('click', createNewMemoHandler);
  document.getElementById('mob-nav-create')?.addEventListener('click', createNewMemoHandler);

  // Mobile quick filter tabs
  document.querySelectorAll('.mobile-filter-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const tabFilter = tab.getAttribute('data-mobile-filter');
      const statusSelect = document.getElementById('filter-status-select');
      if (tabFilter === 'favorite') {
        if (statusSelect) statusSelect.value = '';
        setFilter('favorites');
      } else if (tabFilter === 'pending') {
        if (statusSelect) statusSelect.value = 'pending';
        setFilter('all');
      } else {
        if (statusSelect) statusSelect.value = '';
        setFilter('all');
      }
    });
  });

  // Delegate domain modal & editor wiring
  setupAccountSettingsEvents();
  setupTeamMembersEvents();
  setupEditorAndModalEvents();

  // Mobile Bottom Navigation Tabs
  document.getElementById('mob-nav-home')?.addEventListener('click', () => navigateTo('dashboard'));
  document.getElementById('mob-nav-calendar')?.addEventListener('click', () => {
    navigateTo('dashboard');
    document.querySelector('.calendar-widget-card')?.scrollIntoView({ behavior: 'smooth' });
  });
  document.getElementById('mob-nav-tags')?.addEventListener('click', () => {
    navigateTo('dashboard');
    document.getElementById('sidebar-tags-group')?.scrollIntoView({ behavior: 'smooth' });
  });
  document.getElementById('mob-nav-profile')?.addEventListener('click', () => {
    if (state.get('isAuthenticated')) {
      toggleUserDropdown();
    } else {
      navigateTo('auth', { mode: 'login' });
    }
  });

  // Mobile Drawer Toggle
  const mobileToggle = document.getElementById('mobile-menu-toggle');
  const sidebar = document.getElementById('app-sidebar');
  const overlay = document.getElementById('sidebar-overlay');

  const closeMobileSidebar = () => {
    sidebar?.classList.remove('open');
    overlay?.classList.remove('active');
    mobileToggle?.setAttribute('aria-expanded', 'false');
  };
  window.__closeMobileSidebar = closeMobileSidebar;

  mobileToggle?.addEventListener('click', () => {
    const open = !sidebar?.classList.contains('open');
    sidebar?.classList.toggle('open', open);
    overlay?.classList.toggle('active', open);
    mobileToggle.setAttribute('aria-expanded', String(open));
  });

  overlay?.addEventListener('click', () => {
    sidebar?.classList.remove('open');
    overlay?.classList.remove('active');
    mobileToggle?.setAttribute('aria-expanded', 'false');
  });

  sidebar?.addEventListener('click', (e) => {
    if (e.target.closest('button, a, [role="button"]')) {
      closeMobileSidebar();
    }
  });

  // Keyboard Shortcuts: Cmd/Ctrl+K for search, Cmd/Ctrl+S to save, Esc to close modals
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      e.preventDefault();
      const searchInput = document.getElementById('global-search-input');
      if (searchInput && state.get('currentView') === 'dashboard') {
        searchInput.focus();
        searchInput.select();
      }
    }
    if (e.key === 'Escape') {
      const drawingModal = document.getElementById('modal-keep-drawing');
      if (drawingModal?.classList.contains('active')) {
        closeModal('modal-keep-drawing');
        closeUserDropdown();
        return;
      }
      const keepEditorModal = document.getElementById('modal-keep-editor');
      if (keepEditorModal?.classList.contains('active')) {
        closeKeepNoteModal();
      } else {
        document.querySelectorAll('.modal-backdrop.active').forEach((modal) => {
          modal.classList.remove('active');
        });
        closeKeepPopovers();
      }
      closeUserDropdown();
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      if (state.get('currentView') === 'editor') {
        e.preventDefault();
        saveActiveMemo();
      }
    }
  });
}
