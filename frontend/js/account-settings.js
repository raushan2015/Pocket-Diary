/**
 * Account Settings Modal — profile updates, password changes, active sessions,
 * backup telemetry, workspace JSON export, and Keep/Markdown/JSON import.
 */

import { api } from './api.js';
import { state } from './state.js';
import { escapeHtml } from './markdown.js';
import { showToast, openModal, closeModal } from './utils.js';
import { renderStrengthMeter } from './auth.js';
import { refreshWorkspaceMemos } from './workspace-data.js';
import {
  isTakeoutZipFile,
  buildPayloadFromTakeoutZip,
  buildPayloadFromLooseFiles,
  importIntoWorkspace
} from './keep-import.js';

export function setupAccountSettingsEvents() {
  document.getElementById('modal-profile-close-btn')?.addEventListener('click', () => closeModal('modal-profile'));
  document.getElementById('modal-profile-cancel-btn')?.addEventListener('click', () => closeModal('modal-profile'));

  // Live password strength + confirmation in the settings modal
  const profileNewPwdInput = document.getElementById('profile-new-pwd-input');
  profileNewPwdInput?.addEventListener('input', () => {
    renderStrengthMeter(
      document.getElementById('profile-strength-meter'),
      document.getElementById('profile-strength-label'),
      profileNewPwdInput.value
    );
    document.getElementById('profile-confirm-pwd-error')?.classList.remove('active');
  });
  document.getElementById('profile-confirm-pwd-input')?.addEventListener('input', () => {
    document.getElementById('profile-confirm-pwd-error')?.classList.remove('active');
  });

  document.getElementById('profile-revoke-sessions-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('profile-revoke-sessions-btn');
    btn.disabled = true;
    try {
      const res = await api.revokeOtherSessions();
      showToast(`Signed out of ${res.revoked} other session${res.revoked === 1 ? '' : 's'}`, 'success');
      await loadSessionsIntoSettings();
    } catch (err) {
      showToast(err.message || 'Failed to revoke sessions', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Import & Export (Google Keep Takeout / JSON backups) in Account Settings
  let pendingImportPrepared = null;

  document.getElementById('settings-export-btn')?.addEventListener('click', async () => {
    const activeWs = state.get('activeWorkspace');
    if (!activeWs?.id) {
      showToast('Select a workspace to export', 'error');
      return;
    }
    try {
      showToast('Generating workspace backup…', 'info', 1500);
      const data = await api.exportWorkspace(activeWs.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `notes-backup-${(activeWs.name || 'workspace').toLowerCase()}-${Date.now()}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast('Backup downloaded', 'success');
    } catch (err) {
      showToast(err.message || 'Export failed', 'error');
    }
  });

  const importInput = document.getElementById('settings-import-file-input');
  document.getElementById('settings-import-browse-btn')?.addEventListener('click', () => importInput?.click());

  importInput?.addEventListener('change', async () => {
    const files = Array.from(importInput.files || []);
    importInput.value = '';
    if (!files.length) return;

    const selectionEl = document.getElementById('settings-import-selection');
    const previewEl = document.getElementById('settings-import-preview');
    const importBtn = document.getElementById('settings-import-btn');
    pendingImportPrepared = null;
    if (selectionEl) selectionEl.textContent = files.length === 1 ? files[0].name : `${files.length} files selected`;
    if (previewEl) { previewEl.style.display = 'none'; previewEl.innerHTML = ''; }
    if (importBtn) importBtn.disabled = true;

    try {
      const prepared = files.length === 1 && isTakeoutZipFile(files[0])
        ? await buildPayloadFromTakeoutZip(files[0])
        : await buildPayloadFromLooseFiles(files);
      pendingImportPrepared = prepared;

      if (previewEl) {
        if (prepared.backupPayload) {
          previewEl.innerHTML = `Detected a <strong>Pocket Diary JSON backup</strong> with <strong>${(prepared.backupPayload.memos || []).length}</strong> note(s).`;
        } else {
          const checks = prepared.notes.filter((n) => n.noteType === 'checklist').length;
          if (prepared.source === 'markdown') {
            previewEl.innerHTML = `Detected a <strong>Markdown import</strong> with <strong>${prepared.notes.length}</strong> note(s) — each file is imported as a new note with all of its content.`;
            const tagNames = new Set();
            for (const note of prepared.notes) for (const tag of note.tags || []) tagNames.add(tag);
            if (tagNames.size) previewEl.innerHTML += ` <strong>${tagNames.size}</strong> label(s) from frontmatter.`;
          } else if (prepared.source === 'mixed') {
            previewEl.innerHTML = `Detected a <strong>mixed selection</strong> with <strong>${prepared.notes.length}</strong> note(s) from Google Keep exports and Markdown files, including <strong>${checks}</strong> checklist(s).`;
          } else {
            previewEl.innerHTML = `Detected a <strong>Google Keep export</strong> with <strong>${prepared.notes.length}</strong> note(s), `;
            previewEl.innerHTML += `<strong>${checks}</strong> checklist(s), <strong>${prepared.labels.length}</strong> label(s).`;
            if (prepared.embeddedImages) previewEl.innerHTML += ` ${prepared.embeddedImages} image(s) will be embedded.`;
            if (prepared.skippedImages) previewEl.innerHTML += ` ${prepared.skippedImages} image(s) skipped (too large).`;
            if (prepared.labels.length) previewEl.innerHTML += `<br><span style="color: var(--text-muted);">Google's export lists labels but not which note has which — labels are created so you can assign them.</span>`;
          }
        }
        previewEl.style.display = 'block';
      }
      if (importBtn) importBtn.disabled = false;
    } catch (err) {
      showToast(err.message || 'Could not read the selected file', 'error', 4000);
      if (selectionEl) selectionEl.textContent = 'No file selected';
    }
  });

  document.getElementById('settings-import-btn')?.addEventListener('click', async () => {
    if (!pendingImportPrepared) return;
    const importBtn = document.getElementById('settings-import-btn');
    importBtn.disabled = true;
    importBtn.textContent = 'Importing…';
    try {
      const result = await importIntoWorkspace(pendingImportPrepared);
      const labelPart = result.labels ? ` and ${result.labels} label(s)` : '';
      // Audit M-17: trashed Keep notes are intentionally skipped — say so.
      const trashedPart = pendingImportPrepared.trashedCount
        ? ` (${pendingImportPrepared.trashedCount} trashed note(s) skipped)`
        : '';
      showToast(`Imported ${result.memos} note(s)${labelPart}${trashedPart}`, 'success', 4500);
      pendingImportPrepared = null;
      const selectionEl = document.getElementById('settings-import-selection');
      const previewEl = document.getElementById('settings-import-preview');
      if (selectionEl) selectionEl.textContent = 'No file selected';
      if (previewEl) { previewEl.style.display = 'none'; previewEl.innerHTML = ''; }
      closeModal('modal-profile');
      await refreshWorkspaceMemos();
    } catch (err) {
      showToast(err.message || 'Import failed', 'error', 5000);
      importBtn.disabled = false;
    } finally {
      importBtn.textContent = 'Import notes';
    }
  });

  document.getElementById('profile-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('profile-name-input')?.value.trim();
    const currentPassword = document.getElementById('profile-current-pwd-input')?.value;
    const newPassword = document.getElementById('profile-new-pwd-input')?.value;
    const confirmPassword = document.getElementById('profile-confirm-pwd-input')?.value;
    const confirmError = document.getElementById('profile-confirm-pwd-error');

    if (newPassword && newPassword !== confirmPassword) {
      confirmError?.classList.add('active');
      return;
    }

    // Audit L-9: same policy as registration (the server enforces it too).
    if (newPassword && (newPassword.length < 8 || !/[a-zA-Z]/.test(newPassword) || !/\d/.test(newPassword))) {
      showToast('New password must be at least 8 characters and contain a letter and a number.', 'error', 4000);
      return;
    }

    try {
      const payload = { name };
      if (newPassword) {
        payload.currentPassword = currentPassword;
        payload.newPassword = newPassword;
      }
      const res = await api.updateProfile(payload);
      const user = res.user;
      state.set('user', { ...state.get('user'), ...user });
      const namePill = document.getElementById('user-menu-name');
      const fullnameEl = document.getElementById('dropdown-user-fullname');
      const avatarCircle = document.getElementById('user-avatar-circle');
      const profileAvatar = document.getElementById('profile-avatar-large');
      const profileNameLarge = document.getElementById('profile-name-large');
      if (namePill) namePill.textContent = (user.name || '').split(' ')[0];
      if (fullnameEl) fullnameEl.textContent = user.name || '';
      if (avatarCircle) avatarCircle.textContent = (user.name || 'U').charAt(0).toUpperCase();
      if (profileAvatar) profileAvatar.textContent = (user.name || 'U').charAt(0).toUpperCase();
      if (profileNameLarge) profileNameLarge.textContent = user.name || '';
      ['profile-current-pwd-input', 'profile-new-pwd-input', 'profile-confirm-pwd-input'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      renderStrengthMeter(document.getElementById('profile-strength-meter'), document.getElementById('profile-strength-label'), '');
      closeModal('modal-profile');
      showToast(newPassword ? 'Profile and password updated successfully' : 'Profile updated successfully', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to update profile', 'error');
    }
  });
}

/** Open the upgraded Account Settings modal with live identity, sessions and backup data. */
export async function openAccountSettingsModal() {
  const user = state.get('user');
  if (!user) return;

  const nameInput = document.getElementById('profile-name-input');
  const emailInput = document.getElementById('profile-email-input');
  const avatarEl = document.getElementById('profile-avatar-large');
  const nameLargeEl = document.getElementById('profile-name-large');
  const memberSinceEl = document.getElementById('profile-member-since');

  if (nameInput) nameInput.value = user.name || '';
  if (emailInput) emailInput.value = user.email || '';
  if (avatarEl) {
    const initial = (user.name || user.email || 'U').charAt(0).toUpperCase();
    avatarEl.textContent = initial;
    const seed = (user.id || user.email || 'u').split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
    avatarEl.style.background = `hsl(${seed % 360} 62% 45%)`;
  }
  if (nameLargeEl) nameLargeEl.textContent = user.name || user.email || 'User';
  if (memberSinceEl) {
    memberSinceEl.textContent = user.createdAt
      ? `Member since ${new Date(user.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long' })}`
      : '';
  }

  openModal('modal-profile');
  void loadSessionsIntoSettings();
  void loadBackupStatusIntoSettings();
}

async function loadSessionsIntoSettings() {
  const listEl = document.getElementById('profile-sessions-list');
  if (!listEl) return;
  try {
    const res = await api.listSessions();
    const sessions = res.sessions || [];
    if (!sessions.length) {
      listEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.8rem;">No active sessions found.</span>';
      return;
    }
    listEl.innerHTML = sessions.map((s, idx) => `
      <div class="profile-session-item" data-session-idx="${idx}">
        <span class="session-meta"></span>
        ${s.current ? '<span class="badge badge-sm badge-personal">This device</span>' : '<span class="badge badge-sm" style="background: var(--bg-hover); color: var(--text-secondary);">Other device</span>'}
        ${s.current ? '' : `<button type="button" class="btn btn-ghost btn-xs" data-revoke-session="${escapeHtml(s.id)}" title="Sign out this device" style="color: var(--color-red);">Sign out</button>`}
      </div>
    `).join('');
    listEl.querySelectorAll('.profile-session-item').forEach((row, idx) => {
      const s = sessions[idx];
      const when = new Date(s.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const agent = (s.userAgent || 'unknown device').slice(0, 42);
      row.querySelector('.session-meta').textContent = `${s.current ? 'Current session' : 'Session'} · ${s.ipAddress || 'unknown IP'} · ${agent} · ${when}`;
    });
    // Audit L-8: revoke one other device without nuking every session.
    listEl.querySelectorAll('[data-revoke-session]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api.revokeSession(btn.getAttribute('data-revoke-session'));
          showToast('Device signed out', 'success');
          await loadSessionsIntoSettings();
        } catch (err) {
          btn.disabled = false;
          showToast(err.message || 'Could not sign out that device', 'error');
        }
      });
    });
  } catch {
    listEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.8rem;">Session info unavailable.</span>';
  }
}

async function loadBackupStatusIntoSettings() {
  const el = document.getElementById('profile-backup-status');
  if (!el) return;
  try {
    const status = await api.getBackupStatus();
    const parts = [];
    if (status.lastBackupAt) {
      parts.push(`<span class="backup-ok">✓ Last local snapshot: ${new Date(status.lastBackupAt).toLocaleString()} (${status.localSnapshots} kept)</span>`);
    } else {
      parts.push('<span class="backup-warn">⚠ No local snapshot has been created yet.</span>');
    }
    if (status.replicationConfigured) {
      if (status.lastReplicatedAt) {
        parts.push(`<span class="backup-ok">✓ Off-host replication active: ${status.replicationSnapshots} snapshot(s) in ${escapeHtml(status.replicationDirectory)}</span>`);
      } else {
        parts.push(`<span class="backup-warn">⚠ Off-host replication is configured (${escapeHtml(status.replicationDirectory)}) but has not completed yet.</span>`);
      }
    } else {
      parts.push('<span class="backup-warn">⚠ Off-host replication is NOT configured. Set BACKUP_REPLICATION_DIR to a location outside the data volume to survive volume/host loss.</span>');
    }
    el.innerHTML = parts.join('');
  } catch (err) {
    // SEC-03: backup telemetry is restricted to instance administrators.
    if (err?.status === 403) {
      el.innerHTML = '<span style="color: var(--text-muted); font-size: 0.8rem;">Backup snapshots are managed by your instance administrator.</span>';
      return;
    }
    el.innerHTML = '<span style="color: var(--text-muted); font-size: 0.8rem;">Backup status unavailable.</span>';
  }
}
