/**
 * Calendar, reminder, and notification handlers for Pocket Diary AI tools.
 */
import { verifyWorkspaceMembership } from '../../workspace.service.js';
import {
  listMemos,
  createMemo,
  updateMemo,
  VALID_PRIORITIES,
  type MemoPriority,
} from '../../memo.service.js';
import {
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} from '../../notification.service.js';
import { getNoteAiAccess, scanAndRedactSecrets } from '../privacy.service.js';
import {
  WRITE_ROLES,
  emitWorkspaceChange,
  findLiveNoteGrant,
  parseOptionalTimestamp,
  resolveTargetWorkspace,
  type ToolContext,
} from './shared.js';

export async function executeSetReminder(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);

  const memoId = typeof args.memoId === 'string' && args.memoId.trim() ? args.memoId.trim() : null;
  const clear = Boolean(args.clear);
  const reminderTime = clear ? null : parseOptionalTimestamp(args.reminderTime, 'reminderTime');
  const dueDateInput = clear ? null : parseOptionalTimestamp(args.dueDate, 'dueDate');
  const dueDate = dueDateInput !== undefined ? dueDateInput : (reminderTime !== undefined ? reminderTime : undefined);
  const reminderLocation = clear
    ? null
    : args.reminderLocation === null
      ? null
      : typeof args.reminderLocation === 'string'
        ? args.reminderLocation.slice(0, 500)
        : undefined;

  if (!clear && reminderTime === undefined && dueDate === undefined) {
    throw new Error('Provide reminderTime and/or dueDate (or set clear=true).');
  }

  if (memoId) {
    const updated = updateMemo(
      context.dbCtx,
      memoId,
      workspaceId,
      {
        dueDate,
        reminderTime,
        reminderLocation,
        priority: typeof args.priority === 'string' && (VALID_PRIORITIES as readonly string[]).includes(args.priority)
          ? (args.priority as MemoPriority)
          : undefined,
        tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
      },
      context.userId
    );
    emitWorkspaceChange(context, { action: 'set_reminder', memoId: updated.id });
    return {
      ok: true,
      status: clear ? 'reminder_cleared' : 'reminder_set',
      memoId: updated.id,
      title: updated.title,
      reminderTime: updated.reminderTime,
      dueDate: updated.dueDate,
      reminderLocation: updated.reminderLocation,
    };
  }

  const title = String(args.title ?? '').trim().slice(0, 200);
  if (!title) {
    throw new Error('Provide either memoId to update an existing note or title to create a new reminder.');
  }
  const content = typeof args.content === 'string' && args.content.trim()
    ? args.content.slice(0, 200_000)
    : `Scheduled reminder: ${title}`;

  const created = createMemo(
    context.dbCtx,
    {
      workspaceId,
      title,
      content,
      dueDate: dueDate ?? null,
      reminderTime: reminderTime ?? null,
      reminderLocation: reminderLocation ?? null,
      priority: typeof args.priority === 'string' && (VALID_PRIORITIES as readonly string[]).includes(args.priority)
        ? (args.priority as MemoPriority)
        : 'medium',
      tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
    },
    context.userId
  );

  context.onNoteCreated?.({ id: created.id, title: created.title });
  context.emitUiEvent?.('note_saved', { memoId: created.id, title: created.title, autoApproved: true });
  emitWorkspaceChange(context, { action: 'create_reminder', memoId: created.id });

  return {
    ok: true,
    status: 'reminder_created',
    memoId: created.id,
    title: created.title,
    reminderTime: created.reminderTime,
    dueDate: created.dueDate,
    reminderLocation: created.reminderLocation,
  };
}

export async function executeGetCalendarSchedule(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);

  const startMs = parseOptionalTimestamp(args.startDate, 'startDate') ?? undefined;
  const endMs = parseOptionalTimestamp(args.endDate, 'endDate') ?? undefined;

  const listed = listMemos(context.dbCtx, {
    workspaceId,
    hasReminder: true,
    isArchived: false,
    limit: 100,
  });

  const events = listed.memos
    .map((m) => {
      const aiAccess = getNoteAiAccess(context.dbCtx, m.id, workspaceId);
      const blocked = aiAccess === 'blocked';
      const hasGrant = !blocked && findLiveNoteGrant(m.id, null, context) !== null;
      const at = m.reminderTime ?? m.dueDate;
      return {
        memoId: m.id,
        title: blocked
          ? '[Blocked Note]'
          : hasGrant
            ? scanAndRedactSecrets(m.title || 'Untitled').text
            : '[Protected Note — grant required]',
        dueDate: m.dueDate,
        dueDateIso: m.dueDate ? new Date(m.dueDate).toISOString() : null,
        reminderTime: m.reminderTime,
        reminderTimeIso: m.reminderTime ? new Date(m.reminderTime).toISOString() : null,
        reminderLocation: hasGrant ? m.reminderLocation : null,
        metadataWithheld: !hasGrant,
        priority: m.priority,
        status: m.status,
        sortAt: at ?? 0,
      };
    })
    .filter((ev) => {
      if (startMs !== undefined && ev.sortAt < startMs) return false;
      if (endMs !== undefined && ev.sortAt > endMs) return false;
      return true;
    })
    .sort((a, b) => a.sortAt - b.sortAt)
    .map(({ sortAt: _ignored, ...rest }) => rest);

  const notifRes = listNotifications(context.dbCtx, context.userId, { includeRead: false, limit: 20 });

  return {
    nowIso: new Date().toISOString(),
    scheduledCount: events.length,
    events,
    unreadNotifications: notifRes.unread,
    notifications: notifRes.notifications,
  };
}

export async function executeListNotifications(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const includeRead = typeof args.includeRead === 'boolean' ? args.includeRead : true;
  const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 25;
  return listNotifications(context.dbCtx, context.userId, { includeRead, limit });
}

export async function executeMarkNotificationsRead(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  if (args.all === true || !args.notificationId) {
    const marked = markAllNotificationsRead(context.dbCtx, context.userId);
    context.emitUiEvent?.('notifications_changed', { all: true, marked });
    return { ok: true, markedAll: true, count: marked };
  }
  const ok = markNotificationRead(context.dbCtx, context.userId, String(args.notificationId));
  if (!ok) throw new Error('Notification not found');
  context.emitUiEvent?.('notifications_changed', { notificationId: String(args.notificationId) });
  return { ok: true, notificationId: String(args.notificationId) };
}
