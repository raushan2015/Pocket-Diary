/**
 * Workspace, invite, attachment, export, folder, category, and tag handlers
 * for Pocket Diary AI tools.
 */
import { config } from '../../../config.js';
import {
  verifyWorkspaceMembership,
  createWorkspace,
} from '../../workspace.service.js';
import type { ChecklistItem } from '../../memo.service.js';
import { listFolders, createFolder, updateFolder, deleteFolder } from '../../folder.service.js';
import { listCategories, createCategory, updateCategory, deleteCategory } from '../../category.service.js';
import { listTags, createTag, renameTag, deleteTag } from '../../tag.service.js';
import { listInvites, revokeInvite } from '../../invite.service.js';
import { exportWorkspaceData } from '../../migration.service.js';
import {
  audit,
  getNoteAiAccess,
  prepareNoteForProvider,
  scanAndRedactSecrets,
} from '../privacy.service.js';
import { createProposal } from '../proposal.service.js';
import {
  WRITE_ROLES,
  emitWorkspaceChange,
  findLiveNoteGrant,
  formatStorageSize,
  resolveTargetWorkspace,
  type ToolContext,
} from './shared.js';

export async function executeManageWorkspaces(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const action = String(args.action ?? 'list');

  if (action === 'list') {
    const rows = context.dbCtx.sqlite
      .prepare(
        `SELECT w.id, w.name, w.slug, w.description, wm.role
         FROM workspaces w
         JOIN workspace_members wm ON w.id = wm.workspace_id
         WHERE wm.user_id = ?
         ORDER BY w.created_at ASC`
      )
      .all(context.userId) as Array<{ id: string; name: string; slug: string; description: string | null; role: string }>;
    return { activeWorkspaceId: context.workspaceId, workspaces: rows };
  }

  if (action === 'create') {
    const name = String(args.name ?? '').trim();
    if (!name) throw new Error('Workspace name is required');
    const slug = typeof args.slug === 'string' && args.slug.trim() ? args.slug.trim() : undefined;
    const workspace = createWorkspace(context.dbCtx.db, context.userId, { name, slug });
    emitWorkspaceChange(context, { action: 'create_workspace', workspaceId: workspace.id });
    return { ok: true, workspace };
  }

  const workspaceId = resolveTargetWorkspace(args, context);

  if (action === 'rename') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, ['owner', 'admin']);
    const name = String(args.name ?? '').trim();
    if (!name) throw new Error('Workspace name is required');
    const now = Date.now();
    context.dbCtx.sqlite
      .prepare('UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?')
      .run(name.slice(0, 120), now, workspaceId);
    const updated = context.dbCtx.sqlite
      .prepare('SELECT id, name, slug FROM workspaces WHERE id = ?')
      .get(workspaceId);
    emitWorkspaceChange(context, { action: 'rename_workspace', workspaceId });
    return { ok: true, workspace: updated };
  }

  if (action === 'storage') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    const attRow = context.dbCtx.sqlite
      .prepare('SELECT COALESCE(SUM(file_size), 0) AS total FROM attachments WHERE workspace_id = ?')
      .get(workspaceId) as { total: number } | undefined;
    const memoRow = context.dbCtx.sqlite
      .prepare('SELECT COALESCE(SUM(LENGTH(CAST(title AS BLOB)) + LENGTH(CAST(content AS BLOB))), 0) AS total FROM memos WHERE workspace_id = ? AND deleted_at IS NULL')
      .get(workspaceId) as { total: number } | undefined;
    const totalBytes = Number(attRow?.total || 0) + Number(memoRow?.total || 0);
    const maxBytes = config.storageQuotaBytes;
    const percentUsed = Math.min(100, Math.max(totalBytes > 0 ? 0.1 : 0, Number((totalBytes / maxBytes * 100).toFixed(1))));
    return {
      workspaceId,
      totalBytes,
      usedFormatted: formatStorageSize(totalBytes),
      maxBytes,
      maxFormatted: `${(maxBytes / (1024 * 1024 * 1024)).toFixed(0)} GB`,
      percentUsed,
    };
  }

  if (action === 'members') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    const members = context.dbCtx.sqlite
      .prepare(
        `SELECT wm.id, wm.role, wm.created_at as joinedAt, u.id as userId, u.name, u.email
         FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = ?
         ORDER BY wm.created_at ASC`
      )
      .all(workspaceId);
    return { workspaceId, members };
  }

  if (action === 'activities') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    const memoEvents = context.dbCtx.sqlite
      .prepare(
        `SELECT mv.id as id, 'note_edited' as type, mv.title as detail, mv.created_at as timestamp,
                u.name as userName, m.id as targetId
         FROM memo_versions mv
         JOIN memos m ON m.id = mv.memo_id
         JOIN users u ON u.id = mv.changed_by
         WHERE m.workspace_id = ?
         ORDER BY mv.created_at DESC
         LIMIT 25`
      )
      .all(workspaceId) as Array<{ id: string; type: string; detail: string; timestamp: number; userName: string; targetId: string }>;
    const memberEvents = context.dbCtx.sqlite
      .prepare(
        `SELECT wm.id as id, 'member_joined' as type, wm.role as detail, wm.created_at as timestamp,
                u.name as userName, u.id as targetId
         FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = ?
         ORDER BY wm.created_at DESC
         LIMIT 25`
      )
      .all(workspaceId) as Array<{ id: string; type: string; detail: string; timestamp: number; userName: string; targetId: string }>;
    const noteCreations = context.dbCtx.sqlite
      .prepare(
        `SELECT m.id as id, 'note_created' as type, m.title as detail, m.created_at as timestamp,
                u.name as userName, m.id as targetId
         FROM memos m
         JOIN users u ON u.id = m.created_by
         WHERE m.workspace_id = ?
         ORDER BY m.created_at DESC
         LIMIT 25`
      )
      .all(workspaceId) as Array<{ id: string; type: string; detail: string; timestamp: number; userName: string; targetId: string }>;

    const activities = [...memoEvents, ...memberEvents, ...noteCreations]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 40)
      .map((ev) => {
        if (ev.type === 'note_edited' || ev.type === 'note_created') {
          const aiAccess = getNoteAiAccess(context.dbCtx, ev.targetId, workspaceId);
          const blocked = aiAccess === 'blocked';
          const hasGrant = !blocked && findLiveNoteGrant(ev.targetId, null, context) !== null;
          return {
            ...ev,
            detail: blocked
              ? '[Blocked Note]'
              : hasGrant
                ? scanAndRedactSecrets(ev.detail || 'Untitled').text
                : '[Protected Note — grant required]',
          };
        }
        return ev;
      });
    return { workspaceId, activities };
  }

  if (action === 'leave') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    const ws = context.dbCtx.sqlite
      .prepare('SELECT name FROM workspaces WHERE id = ?')
      .get(workspaceId) as { name?: string } | undefined;
    const wsName = ws?.name ?? workspaceId;
    const proposal = createProposal(context.dbCtx, {
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId,
      action: 'leave_workspace',
      payload: {
        title: `Leave workspace "${wsName}"`,
        content: `Leave workspace "${wsName}". You will lose access to its notes unless invited again.`,
      },
    });
    return {
      ok: true,
      status: 'pending_user_confirmation',
      requiresUiConfirmation: true,
      action: 'leave_workspace',
      proposalId: proposal.id,
      workspaceId,
      message: 'Leaving a workspace requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
    };
  }

  if (action === 'change_role') {
    const actor = verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, ['owner', 'admin']);
    const targetUserId = String(args.targetUserId ?? '').trim();
    const role = String(args.role ?? '').trim();
    if (!targetUserId || !['admin', 'editor', 'viewer'].includes(role)) {
      throw new Error('targetUserId and valid role (admin, editor, viewer) are required');
    }
    const target = context.dbCtx.sqlite
      .prepare(
        `SELECT u.name, u.email, wm.role FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = ? AND wm.user_id = ?`
      )
      .get(workspaceId, targetUserId) as { name: string; email: string; role: string } | undefined;
    if (!target) throw new Error('Target user is not a member of this workspace');
    if (target.role === 'owner') throw new Error('The workspace owner role cannot be changed');
    if (actor.role !== 'owner' && (target.role === 'admin' || role === 'admin')) {
      throw new Error("Only the workspace owner can change an admin's role or grant admin permissions");
    }
    const ws = context.dbCtx.sqlite
      .prepare('SELECT name FROM workspaces WHERE id = ?')
      .get(workspaceId) as { name?: string } | undefined;
    const wsName = ws?.name ?? workspaceId;
    const proposal = createProposal(context.dbCtx, {
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId,
      action: 'change_member_role',
      payload: {
        title: `Change role for ${target.name} to ${role}`,
        content: `Change role for ${target.name} (${target.email}) from ${target.role} to ${role} in workspace "${wsName}".`,
        targetUserId,
        memberRole: role,
      },
    });
    return {
      ok: true,
      status: 'pending_user_confirmation',
      requiresUiConfirmation: true,
      action: 'change_member_role',
      proposalId: proposal.id,
      workspaceId,
      targetUserId,
      role,
      message: 'Changing a member role requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
    };
  }

  if (action === 'remove_member') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, ['owner', 'admin']);
    const targetUserId = String(args.targetUserId ?? '').trim();
    if (!targetUserId) throw new Error('targetUserId is required');
    const target = context.dbCtx.sqlite
      .prepare(
        `SELECT u.name, u.email, wm.role FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = ? AND wm.user_id = ?`
      )
      .get(workspaceId, targetUserId) as { name: string; email: string; role: string } | undefined;
    if (!target) throw new Error('Target user is not a member of this workspace');
    const ws = context.dbCtx.sqlite
      .prepare('SELECT name FROM workspaces WHERE id = ?')
      .get(workspaceId) as { name?: string } | undefined;
    const wsName = ws?.name ?? workspaceId;
    const proposal = createProposal(context.dbCtx, {
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId,
      action: 'remove_member',
      payload: {
        title: `Remove member ${target.name}`,
        content: `Remove ${target.name} (${target.email}, role: ${target.role}) from workspace "${wsName}".`,
        targetUserId,
      },
    });
    return {
      ok: true,
      status: 'pending_user_confirmation',
      requiresUiConfirmation: true,
      action: 'remove_member',
      proposalId: proposal.id,
      workspaceId,
      targetUserId,
      message: 'Removing a workspace member requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
    };
  }

  if (action === 'transfer_ownership') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, ['owner']);
    const targetUserId = String(args.targetUserId ?? '').trim();
    if (!targetUserId) throw new Error('targetUserId is required');
    const target = context.dbCtx.sqlite
      .prepare(
        `SELECT u.name, u.email FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = ? AND wm.user_id = ?`
      )
      .get(workspaceId, targetUserId) as { name: string; email: string } | undefined;
    if (!target) throw new Error('Target user is not a member of this workspace');
    const ws = context.dbCtx.sqlite
      .prepare('SELECT name FROM workspaces WHERE id = ?')
      .get(workspaceId) as { name?: string } | undefined;
    const wsName = ws?.name ?? workspaceId;
    const proposal = createProposal(context.dbCtx, {
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId,
      action: 'transfer_ownership',
      payload: {
        title: `Transfer ownership to ${target.name}`,
        content: `Transfer ownership of workspace "${wsName}" to ${target.name} (${target.email}). Your role will be downgraded to admin.`,
        targetUserId,
      },
    });
    return {
      ok: true,
      status: 'pending_user_confirmation',
      requiresUiConfirmation: true,
      action: 'transfer_ownership',
      proposalId: proposal.id,
      workspaceId,
      targetUserId,
      message: 'Transferring workspace ownership requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
    };
  }

  throw new Error(`Unsupported workspace action: ${action}`);
}

export async function executeManageInvites(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const action = String(args.action ?? 'list');
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, ['owner', 'admin']);

  if (action === 'list') {
    return { workspaceId, invites: listInvites(context.dbCtx, workspaceId) };
  }

  if (action === 'create') {
    const email = String(args.email ?? '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Valid email address is required');
    }
    const role = typeof args.role === 'string' && ['viewer', 'editor', 'admin'].includes(args.role) ? args.role : 'editor';
    if (role === 'admin') {
      verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, ['owner']);
    }
    const ws = context.dbCtx.sqlite
      .prepare('SELECT name FROM workspaces WHERE id = ?')
      .get(workspaceId) as { name?: string } | undefined;
    const wsName = ws?.name ?? workspaceId;
    const proposal = createProposal(context.dbCtx, {
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId,
      action: 'create_invite',
      payload: {
        title: `Invite ${email} as ${role}`,
        content: `Send workspace invitation to ${email} with role "${role}" in workspace "${wsName}".`,
        inviteEmail: email,
        memberRole: role,
      },
    });
    return {
      ok: true,
      status: 'pending_user_confirmation',
      requiresUiConfirmation: true,
      action: 'create_invite',
      proposalId: proposal.id,
      workspaceId,
      email,
      role,
      message: 'Creating a workspace invitation requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
    };
  }

  if (action === 'revoke') {
    const inviteId = String(args.inviteId ?? '').trim();
    if (!inviteId) throw new Error('inviteId is required');
    const revoked = revokeInvite(context.dbCtx, workspaceId, inviteId);
    if (!revoked) throw new Error('Pending invitation not found');
    emitWorkspaceChange(context, { action: 'revoke_invite', workspaceId, inviteId });
    return { ok: true, workspaceId, revokedInviteId: inviteId };
  }

  throw new Error(`Unsupported invite action: ${action}`);
}

export async function executeManageAttachments(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const action = String(args.action ?? 'list');
  const workspaceId = resolveTargetWorkspace(args, context);

  if (action === 'list') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    const memoId = typeof args.memoId === 'string' && args.memoId.trim() ? args.memoId.trim() : null;
    if (memoId && getNoteAiAccess(context.dbCtx, memoId, workspaceId) === 'blocked') {
      audit(context.dbCtx, context.userId, workspaceId, 'send_blocked', memoId, context.provider ?? null, 0);
      throw new Error('This note is marked "never share with AI" and its attachments cannot be listed.');
    }

    const rows = (memoId
      ? context.dbCtx.sqlite
          .prepare(
            `SELECT id, memo_id as memoId, file_name as fileName, file_size as fileSize, mime_type as mimeType, created_at as createdAt
             FROM attachments WHERE workspace_id = ? AND memo_id = ? ORDER BY created_at DESC`
          )
          .all(workspaceId, memoId)
      : context.dbCtx.sqlite
          .prepare(
            `SELECT id, memo_id as memoId, file_name as fileName, file_size as fileSize, mime_type as mimeType, created_at as createdAt
             FROM attachments WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`
          )
          .all(workspaceId)
    ) as Array<{ id: string; memoId: string; fileName: string; fileSize: number; mimeType: string; createdAt: number }>;

    const attachments = rows.filter((r) => getNoteAiAccess(context.dbCtx, r.memoId, workspaceId) !== 'blocked');
    return { workspaceId, attachments };
  }

  if (action === 'delete') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
    const attachmentId = String(args.attachmentId ?? '').trim();
    if (!attachmentId) throw new Error('attachmentId is required');
    const row = context.dbCtx.sqlite
      .prepare('SELECT id, memo_id as memoId, file_name as fileName, file_size as fileSize FROM attachments WHERE id = ? AND workspace_id = ?')
      .get(attachmentId, workspaceId) as { id: string; memoId: string; fileName: string; fileSize: number } | undefined;
    if (!row) throw new Error('Attachment not found');

    const proposal = createProposal(context.dbCtx, {
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId,
      action: 'delete_attachment',
      payload: {
        title: `Delete attachment "${row.fileName}"`,
        content: `Permanently delete attachment "${row.fileName}" (${formatStorageSize(Number(row.fileSize || 0))}). This cannot be undone.`,
        attachmentId: row.id,
      },
    });
    return {
      ok: true,
      status: 'pending_user_confirmation',
      requiresUiConfirmation: true,
      action: 'delete_attachment',
      proposalId: proposal.id,
      workspaceId,
      attachmentId: row.id,
      fileName: row.fileName,
      message: 'Deleting an attachment requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
    };
  }

  throw new Error(`Unsupported attachment action: ${action}`);
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsUtcTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export async function executeExportData(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const format = String(args.format ?? 'workspace_json');
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);

  const includeArchived = Boolean(args.includeArchived);
  const includeDeleted = Boolean(args.includeDeleted);
  const exported = exportWorkspaceData(context.dbCtx, workspaceId);

  let omittedBlockedCount = 0;
  let omittedUngrantedCount = 0;
  const safeMemos = [];
  for (const memo of exported.memos) {
    if (!includeDeleted && memo.deletedAt) continue;
    if (!includeArchived && memo.isArchived) continue;
    if (getNoteAiAccess(context.dbCtx, memo.id, workspaceId) === 'blocked') {
      omittedBlockedCount++;
      continue;
    }
    const grant = findLiveNoteGrant(memo.id, null, context);
    let safeTitle = '[Protected Note — grant required]';
    let safeContent = '';
    let safeChecklist: ChecklistItem[] = [];
    let safeTags: string[] = [];
    let safeLocation: string | null = null;
    let contentWithheld = true;
    let metadataWithheld = true;
    if (grant && grant.workspaceId === workspaceId) {
      const prepared = prepareNoteForProvider(context.dbCtx, { memoId: memo.id, workspaceId, grant, maxChars: 10_000 });
      if (!prepared.withheld) {
        safeTitle = prepared.title || scanAndRedactSecrets(memo.title || 'Untitled').text;
        safeContent = prepared.excerpt;
        safeChecklist = (memo.checklistData as ChecklistItem[]).map((c: ChecklistItem) => ({
          ...c,
          text: scanAndRedactSecrets(c.text).text,
        }));
        safeTags = memo.tags;
        safeLocation = memo.reminderLocation;
        contentWithheld = false;
        metadataWithheld = false;
        context.onGrantUsed?.(grant);
      }
    }
    if (contentWithheld) omittedUngrantedCount++;
    safeMemos.push({
      id: memo.id,
      title: safeTitle,
      content: safeContent,
      contentWithheld,
      metadataWithheld,
      noteType: memo.noteType,
      checklistData: safeChecklist,
      tags: safeTags,
      folderId: memo.folderId,
      categoryId: memo.categoryId,
      priority: memo.priority,
      status: memo.status,
      dueDate: memo.dueDate,
      reminderTime: memo.reminderTime,
      reminderLocation: safeLocation,
      isPinned: memo.isPinned,
      isFavorite: memo.isFavorite,
      isArchived: memo.isArchived,
      deletedAt: memo.deletedAt,
      updatedAt: memo.updatedAt,
    });
  }

  if (format === 'calendar_ics') {
    const dtStamp = formatIcsUtcTimestamp(Date.now());
    const scheduled = safeMemos.filter((m) => !m.deletedAt && (m.reminderTime || m.dueDate));
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Pocket Diary//Calendar Export//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
    ];
    for (const m of scheduled) {
      const startMs = m.reminderTime ?? m.dueDate!;
      const endMs = startMs + 30 * 60 * 1000;
      lines.push(
        'BEGIN:VEVENT',
        `UID:${m.id}@pocket-diary`,
        `DTSTAMP:${dtStamp}`,
        `DTSTART:${formatIcsUtcTimestamp(startMs)}`,
        `DTEND:${formatIcsUtcTimestamp(endMs)}`,
        `SUMMARY:${escapeIcsText(m.title)}`,
      );
      if (!m.contentWithheld && m.content.trim()) {
        lines.push(`DESCRIPTION:${escapeIcsText(m.content.slice(0, 500))}`);
      }
      if (m.reminderLocation) {
        lines.push(`LOCATION:${escapeIcsText(m.reminderLocation)}`);
      }
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');

    return {
      ok: true,
      workspaceId,
      format: 'calendar_ics',
      filename: `pocket-diary-${workspaceId.slice(0, 8)}.ics`,
      eventCount: scheduled.length,
      omittedBlockedCount,
      omittedUngrantedCount,
      icsContent: lines.join('\r\n'),
    };
  }

  if (format === 'workspace_json') {
    const visibleTagNames = new Set(
      safeMemos.filter((m) => !m.metadataWithheld).flatMap((m) => m.tags ?? [])
    );
    return {
      ok: true,
      workspaceId,
      format: 'workspace_json',
      exportedAt: exported.exportedAt,
      omittedBlockedCount,
      omittedUngrantedCount,
      categories: exported.categories,
      tags: exported.tags.filter((t) => visibleTagNames.has(t.name)),
      folders: exported.folders,
      memos: safeMemos,
    };
  }

  throw new Error(`Unsupported export format: ${format}`);
}

export async function executeManageFolders(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const action = String(args.action ?? 'list');
  const workspaceId = resolveTargetWorkspace(args, context);

  if (action === 'list') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    return { folders: listFolders(context.dbCtx, workspaceId) };
  }
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
  if (action === 'create') {
    const folder = createFolder(context.dbCtx, workspaceId, {
      name: String(args.name ?? ''),
      parentId: args.parentId === null ? null : typeof args.parentId === 'string' ? args.parentId : undefined,
    });
    emitWorkspaceChange(context, { action: 'create_folder', folderId: folder.id });
    return { ok: true, folder };
  }
  if (action === 'update') {
    const folderId = String(args.folderId ?? '').trim();
    if (!folderId) throw new Error('folderId is required');
    const folder = updateFolder(context.dbCtx, folderId, workspaceId, {
      name: typeof args.name === 'string' ? args.name : undefined,
      parentId: args.parentId === null ? null : typeof args.parentId === 'string' ? args.parentId : undefined,
    });
    emitWorkspaceChange(context, { action: 'update_folder', folderId: folder.id });
    return { ok: true, folder };
  }
  if (action === 'delete') {
    const folderId = String(args.folderId ?? '').trim();
    if (!folderId) throw new Error('folderId is required');
    deleteFolder(context.dbCtx, folderId, workspaceId);
    emitWorkspaceChange(context, { action: 'delete_folder', folderId });
    return { ok: true, deletedFolderId: folderId };
  }
  throw new Error(`Unsupported folder action: ${action}`);
}

export async function executeManageCategories(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const action = String(args.action ?? 'list');
  const workspaceId = resolveTargetWorkspace(args, context);

  if (action === 'list') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    return { categories: listCategories(context.dbCtx, workspaceId) };
  }
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
  if (action === 'create') {
    const category = createCategory(context.dbCtx, workspaceId, {
      name: String(args.name ?? ''),
      color: args.color === null ? null : typeof args.color === 'string' ? args.color : undefined,
      icon: args.icon === null ? null : typeof args.icon === 'string' ? args.icon : undefined,
    });
    emitWorkspaceChange(context, { action: 'create_category', categoryId: category.id });
    return { ok: true, category };
  }
  if (action === 'update') {
    const categoryId = String(args.categoryId ?? '').trim();
    if (!categoryId) throw new Error('categoryId is required');
    const category = updateCategory(context.dbCtx, categoryId, workspaceId, {
      name: typeof args.name === 'string' ? args.name : undefined,
      color: args.color === null ? null : typeof args.color === 'string' ? args.color : undefined,
      icon: args.icon === null ? null : typeof args.icon === 'string' ? args.icon : undefined,
    });
    emitWorkspaceChange(context, { action: 'update_category', categoryId: category.id });
    return { ok: true, category };
  }
  if (action === 'delete') {
    const categoryId = String(args.categoryId ?? '').trim();
    if (!categoryId) throw new Error('categoryId is required');
    deleteCategory(context.dbCtx, categoryId, workspaceId);
    emitWorkspaceChange(context, { action: 'delete_category', categoryId });
    return { ok: true, deletedCategoryId: categoryId };
  }
  throw new Error(`Unsupported category action: ${action}`);
}

export async function executeManageTags(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const action = String(args.action ?? 'list');
  const workspaceId = resolveTargetWorkspace(args, context);

  if (action === 'list') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    return { tags: listTags(context.dbCtx, workspaceId) };
  }
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
  if (action === 'create') {
    const tag = createTag(context.dbCtx, workspaceId, String(args.name ?? ''));
    emitWorkspaceChange(context, { action: 'create_tag', tagId: tag.id });
    return { ok: true, tag };
  }
  if (action === 'rename') {
    const tagId = String(args.tagId ?? '').trim();
    if (!tagId) throw new Error('tagId is required');
    const tag = renameTag(context.dbCtx, tagId, workspaceId, String(args.name ?? ''));
    emitWorkspaceChange(context, { action: 'rename_tag', tagId: tag.id });
    return { ok: true, tag };
  }
  if (action === 'delete') {
    const tagId = String(args.tagId ?? '').trim();
    if (!tagId) throw new Error('tagId is required');
    deleteTag(context.dbCtx, tagId, workspaceId);
    emitWorkspaceChange(context, { action: 'delete_tag', tagId });
    return { ok: true, deletedTagId: tagId };
  }
  throw new Error(`Unsupported tag action: ${action}`);
}
