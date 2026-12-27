/**
 * Workspace Team Members, Invitations & Activity Modal
 */

import { api } from './api.js';
import { state } from './state.js';
import { escapeHtml } from './markdown.js';
import { showToast, closeModal, showConfirmDialog } from './utils.js';

export function setupTeamMembersEvents() {
  document.getElementById('modal-members-close-btn')?.addEventListener('click', () => closeModal('modal-members'));
  document.getElementById('modal-members-cancel-btn')?.addEventListener('click', () => closeModal('modal-members'));

  document.getElementById('invite-member-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const activeWs = state.get('activeWorkspace');
    const email = document.getElementById('invite-email-input')?.value.trim();
    const role = document.getElementById('invite-role-select')?.value;
    const alertEl = document.getElementById('invite-alert');
    if (!email || !activeWs?.id) return;

    alertEl.className = 'auth-alert';
    alertEl.textContent = '';

    try {
      const res = await api.createWorkspaceInvite(activeWs.id, { email, role });
      document.getElementById('invite-email-input').value = '';

      // Build the shareable link from this app's own origin (the backend's
      // APP_URL-based link is only used inside emails).
      const inviteLink = res.invite?.token
        ? `${window.location.origin}/#invite=${res.invite.token}`
        : res.inviteUrl;

      if (res.emailDelivery !== 'sent') {
        alertEl.className = 'auth-alert active';
        alertEl.innerHTML = res.emailDelivery === 'failed'
          ? `Invitation email could not be delivered — share this invite link: <strong>${escapeHtml(inviteLink)}</strong>`
          : `Email delivery is not configured on this server — share this invite link: <strong>${escapeHtml(inviteLink)}</strong>`;
        alertEl.innerHTML += ` <button type="button" class="btn btn-secondary btn-xs" data-copy-invite="${escapeHtml(inviteLink)}">Copy link</button>`;
      } else {
        alertEl.className = 'auth-alert success active';
        alertEl.textContent = `Invitation email sent to ${email}.`;
      }

      showToast(`Invitation created for ${email}`, 'success');
      await loadWorkspaceMembers();
    } catch (err) {
      alertEl.className = 'auth-alert error active';
      alertEl.textContent = err.message || 'Failed to create invitation';
    }
  });

  // Delegate: "Copy link" buttons inside the invite alert
  document.getElementById('invite-alert')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-copy-invite]');
    if (!btn) return;
    try {
      await navigator.clipboard.writeText(btn.dataset.copyInvite);
      showToast('Invitation link copied — share it with your teammate', 'success');
    } catch {
      showToast('Could not copy automatically — select the link text manually', 'error');
    }
  });
}

export async function loadWorkspaceMembers() {
  const activeWs = state.get('activeWorkspace');
  if (!activeWs?.id) return;
  const listEl = document.getElementById('workspace-members-list');
  const invitesEl = document.getElementById('workspace-invites-list');
  const actListEl = document.getElementById('workspace-activities-list');
  if (listEl) listEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">Loading members...</span>';
  if (invitesEl) invitesEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">Loading invitations...</span>';
  if (actListEl) actListEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">Loading activity...</span>';

  try {
    const [membersRes, actRes, invitesRes] = await Promise.allSettled([
      api.getWorkspaceMembers(activeWs.id),
      api.getWorkspaceActivities(activeWs.id),
      api.listWorkspaceInvites(activeWs.id),
    ]);
    const members = (membersRes.status === 'fulfilled' && membersRes.value?.members) || [];

    const currentUser = state.get('user');
    // Derive the viewer's role from the members response itself — state.workspaces
    // may not carry roles immediately after registration.
    const meMember = members.find((m) => m.userId === currentUser?.id);
    const canManage = meMember?.role === 'owner' || meMember?.role === 'admin';

    if (listEl) {
      if (!members.length) {
        listEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">No members found.</span>';
      } else {
        listEl.innerHTML = members.map((m) => `
          <div class="member-row" data-member-user-id="${escapeHtml(m.userId)}">
            <div class="member-main">
              <span class="member-avatar">${escapeHtml((m.name || 'M').charAt(0).toUpperCase())}</span>
              <div>
                <span class="member-name"></span>
                <span class="member-email"></span>
              </div>
            </div>
            <div class="member-actions">
              ${m.role === 'owner'
                ? '<span class="badge badge-sm badge-personal" style="text-transform: capitalize;">Owner</span>'
                : canManage
                  ? `<select class="filter-select member-role-select" data-member-user-id="${escapeHtml(m.userId)}" aria-label="Role for ${escapeHtml(m.name)}">
                      <option value="admin" ${m.role === 'admin' ? 'selected' : ''}>Admin</option>
                      <option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Editor</option>
                      <option value="viewer" ${m.role === 'viewer' ? 'selected' : ''}>Viewer</option>
                    </select>
                    <button type="button" class="btn btn-ghost btn-xs" data-member-remove="${escapeHtml(m.userId)}" title="Remove member" style="color: var(--color-red);">×</button>`
                  : `<span class="badge badge-sm" style="background: var(--bg-hover); color: var(--text-secondary); text-transform: capitalize;">${escapeHtml(m.role)}</span>`
              }
            </div>
          </div>
        `).join('');

        // Text via textContent to avoid injection
        listEl.querySelectorAll('.member-row').forEach((row, idx) => {
          const m = members[idx];
          row.querySelector('.member-name').textContent = `${m.name || 'Member'}${m.userId === currentUser?.id ? ' (you)' : ''}`;
          row.querySelector('.member-email').textContent = m.email || '';
        });

        // Role change
        listEl.querySelectorAll('.member-role-select').forEach((select) => {
          select.addEventListener('change', async () => {
            const userId = select.dataset.memberUserId;
            try {
              await api.changeMemberRole(activeWs.id, userId, select.value);
              showToast(`Role updated to ${select.value}`, 'success', 1800);
              await loadWorkspaceMembers();
            } catch (err) {
              showToast(err.message || 'Failed to change role', 'error');
              await loadWorkspaceMembers();
            }
          });
        });

        // Remove member
        listEl.querySelectorAll('[data-member-remove]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const userId = btn.dataset.memberRemove;
            const member = members.find((m) => m.userId === userId);
            showConfirmDialog(
              'Remove Member',
              `Remove ${member?.name || 'this member'} from this workspace? They lose access to its notes immediately.`,
              async () => {
                try {
                  await api.removeWorkspaceMember(activeWs.id, userId);
                  showToast('Member removed', 'success', 2000);
                  await loadWorkspaceMembers();
                } catch (err) {
                  showToast(err.message || 'Failed to remove member', 'error');
                }
              }
            );
          });
        });
      }
    }

    // Pending invitations
    if (invitesEl) {
      const invites = (invitesRes.status === 'fulfilled' && invitesRes.value?.invites) || [];
      const pending = invites.filter((i) => i.status === 'pending' && i.expiresAt > Date.now());
      if (!pending.length) {
        invitesEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">No pending invitations.</span>';
      } else {
        invitesEl.innerHTML = pending.map((i) => `
          <div class="invite-row" data-invite-id="${escapeHtml(i.id)}">
            <div class="invite-info">
              <span class="invite-email"></span>
              <span class="invite-meta"></span>
            </div>
            <div class="invite-actions">
              <button type="button" class="btn btn-secondary btn-xs" data-invite-copy-link="${escapeHtml(i.id)}">Copy link</button>
              ${canManage ? `<button type="button" class="btn btn-ghost btn-xs" data-invite-revoke="${escapeHtml(i.id)}" title="Revoke invitation" style="color: var(--color-red);">Revoke</button>` : ''}
            </div>
          </div>
        `).join('');

        invitesEl.querySelectorAll('.invite-row').forEach((row, idx) => {
          const i = pending[idx];
          row.querySelector('.invite-email').textContent = i.email;
          row.querySelector('.invite-meta').textContent = `${i.role} · expires ${new Date(i.expiresAt).toLocaleDateString()}`;
        });

        invitesEl.querySelectorAll('[data-invite-copy-link]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const inviteId = btn.dataset.inviteCopyLink;
            const activeWs2 = state.get('activeWorkspace');
            try {
              const inviteRow = pending.find((inv) => inv.id === inviteId);
              if (!inviteRow) return;
              const res = await api.createWorkspaceInvite(activeWs2.id, { email: inviteRow.email, role: inviteRow.role });
              const link = res.invite?.token ? `${window.location.origin}/#invite=${res.invite.token}` : res.inviteUrl;
              await navigator.clipboard.writeText(link);
              showToast('Invitation link copied', 'success', 2000);
            } catch {
              showToast('Could not copy invitation link', 'error');
            }
          });
        });

        invitesEl.querySelectorAll('[data-invite-revoke]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await api.revokeWorkspaceInvite(activeWs.id, btn.dataset.inviteRevoke);
              showToast('Invitation revoked', 'info', 2000);
              await loadWorkspaceMembers();
            } catch (err) {
              showToast(err.message || 'Failed to revoke invitation', 'error');
            }
          });
        });
      }
    }

    if (actListEl) {
      const activities = (actRes.status === 'fulfilled' && actRes.value?.activities) || [];
      if (!activities.length) {
        actListEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">No recent activity in this workspace yet.</span>';
      } else {
        actListEl.innerHTML = activities.map((a) => {
          let actionLabel = 'Action';
          if (a.type === 'note_edited') actionLabel = `Edited note "${escapeHtml(a.detail || 'Untitled')}"`;
          else if (a.type === 'note_created') actionLabel = `Created note "${escapeHtml(a.detail || 'Untitled')}"`;
          else if (a.type === 'member_joined') actionLabel = `Joined as ${escapeHtml(a.detail || 'member')}`;
          const timeStr = a.timestamp ? new Date(a.timestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
          return `
            <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.4rem 0.6rem; background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 6px; font-size: 0.8rem;">
              <div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 70%;">
                <span style="font-weight: 600; color: var(--text-primary);">${escapeHtml(a.userName || a.userEmail || 'User')}</span>
                <span style="color: var(--text-secondary); margin-left: 0.25rem;">${actionLabel}</span>
              </div>
              <span style="font-size: 0.7rem; color: var(--text-muted); white-space: nowrap;">${timeStr}</span>
            </div>
          `;
        }).join('');
      }
    }
  } catch {
    if (listEl) listEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">Members available on active workspace.</span>';
    if (invitesEl) invitesEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">Invitations unavailable.</span>';
    if (actListEl) actListEl.innerHTML = '<span style="color: var(--text-muted); font-size: 0.85rem;">Activity log unavailable.</span>';
  }
}
