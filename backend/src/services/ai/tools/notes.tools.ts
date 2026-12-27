/**
 * Note CRUD, trash, search, revision history, reordering, and safe link-preview
 * handlers for Pocket Diary AI tools.
 */
import { verifyWorkspaceMembership } from '../../workspace.service.js';
import {
  listMemos,
  getMemoById,
  createMemo,
  updateMemo,
  deleteMemo,
  restoreMemo,
  getMemoVersions,
  reorderMemos,
  VALID_MEMO_COLORS,
  VALID_PRIORITIES,
  VALID_STATUSES,
  VALID_THEMES,
  type MemoPriority,
  type MemoStatus,
} from '../../memo.service.js';
import { assertPublicHttpUrl } from '../../url-guard.js';
import { guardedFetch } from '../../safe-fetch.js';
import {
  audit,
  getNoteAiAccess,
  prepareNoteForProvider,
  redactProtectedSections,
  revokeGrantsForMemo,
  scanAndRedactSecrets,
} from '../privacy.service.js';
import { createProposal } from '../proposal.service.js';
import { expandQueryLocally, searchNotesLocally } from '../search.service.js';
import {
  WRITE_ROLES,
  emitWorkspaceChange,
  findLiveNoteGrant,
  normalizeChecklist,
  normalizePreviewUrl,
  parseOptionalTimestamp,
  requireLiveNoteGrant,
  resolveTargetWorkspace,
  type ToolContext,
} from './shared.js';

export async function executeListNotes(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);

  const page = typeof args.page === 'number' && args.page >= 1 ? Math.floor(args.page) : 1;
  const limit = Math.min(typeof args.limit === 'number' && args.limit >= 1 ? Math.floor(args.limit) : 25, 50);

  const listed = listMemos(context.dbCtx, {
    workspaceId,
    search: typeof args.search === 'string' ? args.search : undefined,
    folderId: typeof args.folderId === 'string' ? args.folderId : undefined,
    categoryId: typeof args.categoryId === 'string' ? args.categoryId : undefined,
    tagName: typeof args.tag === 'string' ? args.tag : undefined,
    status: typeof args.status === 'string' ? args.status : undefined,
    priority: typeof args.priority === 'string' ? args.priority : undefined,
    isPinned: typeof args.isPinned === 'boolean' ? args.isPinned : undefined,
    isFavorite: typeof args.isFavorite === 'boolean' ? args.isFavorite : undefined,
    isArchived: typeof args.isArchived === 'boolean' ? args.isArchived : undefined,
    hasReminder: typeof args.hasReminder === 'boolean' ? args.hasReminder : undefined,
    deletedOnly: typeof args.deletedOnly === 'boolean' ? args.deletedOnly : undefined,
    includeDeleted: typeof args.includeDeleted === 'boolean' ? args.includeDeleted : undefined,
    page,
    limit,
  });

  const notes = listed.memos.map((m) => {
    const aiAccess = getNoteAiAccess(context.dbCtx, m.id, workspaceId);
    const blocked = aiAccess === 'blocked';
    const hasGrant = !blocked && findLiveNoteGrant(m.id, null, context) !== null;
    const canRevealMetadata = !blocked && hasGrant;
    return {
      id: m.id,
      title: blocked
        ? '[Blocked Note]'
        : canRevealMetadata
          ? scanAndRedactSecrets(m.title || 'Untitled').text
          : '[Protected Note — grant required]',
      folderId: m.folderId,
      categoryId: m.categoryId,
      tags: canRevealMetadata ? m.tags : [],
      status: m.status,
      priority: m.priority,
      color: m.color,
      noteType: m.noteType,
      isPinned: m.isPinned,
      isFavorite: m.isFavorite,
      isArchived: m.isArchived,
      dueDate: m.dueDate,
      reminderTime: m.reminderTime,
      reminderLocation: canRevealMetadata ? m.reminderLocation : null,
      aiAccess,
      metadataWithheld: !canRevealMetadata,
      version: m.version,
      deletedAt: m.deletedAt,
      updatedAt: m.updatedAt,
    };
  });

  return { workspaceId, notes, total: listed.total, page: listed.page, limit: listed.limit };
}

export async function executeSearchNotes(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);

  const query = String(args.query ?? '').trim();
  if (!query) throw new Error('Search query is required');
  const phrases = Array.isArray(args.phrases) ? args.phrases.map(String) : [];
  const page = typeof args.page === 'number' ? Math.max(1, args.page) : 1;
  const limit = Math.min(typeof args.limit === 'number' ? Math.max(1, args.limit) : 25, 50);

  const result = searchNotesLocally(context.dbCtx, {
    userId: context.userId,
    workspaceId,
    isMember: true,
    queries: expandQueryLocally(query, phrases),
    page,
    limit,
  });

  return {
    workspaceId,
    total: result.total,
    page: result.page,
    limit: result.limit,
    hits: result.hits.map((h) => {
      const blocked = h.eligibility === 'blocked';
      const hasGrant = !blocked && findLiveNoteGrant(h.id, null, context) !== null;
      return {
        id: h.id,
        title: blocked
          ? '[Blocked Note]'
          : hasGrant
            ? scanAndRedactSecrets(h.title).text
            : '[Protected Note — grant required]',
        snippet: hasGrant ? scanAndRedactSecrets(h.snippet).text : '',
        eligibility: h.eligibility,
        metadataWithheld: !hasGrant,
        updatedAt: h.updatedAt,
      };
    }),
  };
}

export async function executeReadNote(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
  const memoId = String(args.memoId ?? '').trim();
  if (!memoId) throw new Error('memoId is required');

  const grantId = typeof args.grantId === 'string' && args.grantId.trim() ? args.grantId.trim() : null;
  const grant = requireLiveNoteGrant(memoId, workspaceId, grantId, context);

  const prepared = prepareNoteForProvider(context.dbCtx, {
    memoId,
    workspaceId,
    grant,
    maxChars: 50_000,
  });
  if (prepared.withheld) {
    audit(context.dbCtx, context.userId, workspaceId, 'send_blocked', memoId, context.provider ?? null, 0);
    throw new Error(`Note content withheld: ${prepared.withheldReason}`);
  }

  context.onGrantUsed?.(grant);
  audit(context.dbCtx, context.userId, workspaceId, 'send', memoId, context.provider ?? null, prepared.redactedBytes);

  const memo = getMemoById(context.dbCtx, memoId, workspaceId);
  return {
    id: prepared.memoId,
    title: prepared.title,
    content: prepared.excerpt,
    version: prepared.version,
    truncated: prepared.truncated,
    redactedBytes: prepared.redactedBytes,
    ...(memo ? {
      tags: memo.tags,
      folderId: memo.folderId,
      categoryId: memo.categoryId,
      color: memo.color,
      theme: memo.theme,
      priority: memo.priority,
      status: memo.status,
      noteType: memo.noteType,
      isPinned: memo.isPinned,
      isFavorite: memo.isFavorite,
      isArchived: memo.isArchived,
      dueDate: memo.dueDate,
      reminderTime: memo.reminderTime,
      reminderLocation: memo.reminderLocation,
      deletedAt: memo.deletedAt,
      updatedAt: memo.updatedAt,
    } : {}),
  };
}

export async function executeCreateNote(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);

  const title = String(args.title ?? '').trim().slice(0, 200) || 'Untitled note';
  const content = String(args.content ?? '').slice(0, 200_000);
  const checklistData = normalizeChecklist(args.checklistData);
  const dueDate = parseOptionalTimestamp(args.dueDate, 'dueDate');
  const reminderTime = parseOptionalTimestamp(args.reminderTime, 'reminderTime');

  const memo = createMemo(
    context.dbCtx,
    {
      workspaceId,
      title,
      content,
      folderId: args.folderId === null ? null : typeof args.folderId === 'string' ? args.folderId : undefined,
      categoryId: args.categoryId === null ? null : typeof args.categoryId === 'string' ? args.categoryId : undefined,
      tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
      checklistData,
      noteType: args.noteType === 'checklist' || (checklistData && checklistData.length > 0) ? 'checklist' : 'text',
      color: typeof args.color === 'string' && (VALID_MEMO_COLORS as readonly string[]).includes(args.color) ? args.color : undefined,
      theme: typeof args.theme === 'string' && (VALID_THEMES as readonly string[]).includes(args.theme) ? args.theme : undefined,
      priority: typeof args.priority === 'string' && (VALID_PRIORITIES as readonly string[]).includes(args.priority) ? (args.priority as MemoPriority) : undefined,
      status: typeof args.status === 'string' && (VALID_STATUSES as readonly string[]).includes(args.status) ? (args.status as MemoStatus) : undefined,
      isPinned: typeof args.isPinned === 'boolean' ? args.isPinned : undefined,
      isFavorite: typeof args.isFavorite === 'boolean' ? args.isFavorite : undefined,
      isArchived: typeof args.isArchived === 'boolean' ? args.isArchived : undefined,
      dueDate: dueDate ?? (reminderTime ?? undefined),
      reminderTime: reminderTime ?? undefined,
      reminderLocation: typeof args.reminderLocation === 'string' ? args.reminderLocation.slice(0, 500) : args.reminderLocation === null ? null : undefined,
    },
    context.userId
  );

  context.onNoteCreated?.({ id: memo.id, title: memo.title });
  context.emitUiEvent?.('note_saved', { memoId: memo.id, title: memo.title, autoApproved: true });
  emitWorkspaceChange(context, { action: 'create_note', memoId: memo.id });

  return {
    ok: true,
    status: 'saved',
    memoId: memo.id,
    title: memo.title,
    dueDate: memo.dueDate,
    reminderTime: memo.reminderTime,
    reminderLocation: memo.reminderLocation,
    version: memo.version,
  };
}

export async function executeUpdateNote(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);

  const memoId = String(args.memoId ?? '').trim();
  if (!memoId) throw new Error('memoId is required');

  const checklistData = normalizeChecklist(args.checklistData);
  const dueDate = parseOptionalTimestamp(args.dueDate, 'dueDate');
  const reminderTime = parseOptionalTimestamp(args.reminderTime, 'reminderTime');

  const updated = updateMemo(
    context.dbCtx,
    memoId,
    workspaceId,
    {
      title: typeof args.title === 'string' ? args.title.slice(0, 200) : undefined,
      content: typeof args.content === 'string' ? args.content.slice(0, 200_000) : undefined,
      folderId: args.folderId === null ? null : typeof args.folderId === 'string' ? args.folderId : undefined,
      categoryId: args.categoryId === null ? null : typeof args.categoryId === 'string' ? args.categoryId : undefined,
      tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
      checklistData,
      noteType: args.noteType === 'checklist' || args.noteType === 'text' ? args.noteType : undefined,
      color: typeof args.color === 'string' && (VALID_MEMO_COLORS as readonly string[]).includes(args.color) ? args.color : undefined,
      theme: typeof args.theme === 'string' && (VALID_THEMES as readonly string[]).includes(args.theme) ? args.theme : undefined,
      priority: typeof args.priority === 'string' && (VALID_PRIORITIES as readonly string[]).includes(args.priority) ? (args.priority as MemoPriority) : undefined,
      status: typeof args.status === 'string' && (VALID_STATUSES as readonly string[]).includes(args.status) ? (args.status as MemoStatus) : undefined,
      isPinned: typeof args.isPinned === 'boolean' ? args.isPinned : undefined,
      isFavorite: typeof args.isFavorite === 'boolean' ? args.isFavorite : undefined,
      isArchived: typeof args.isArchived === 'boolean' ? args.isArchived : undefined,
      dueDate,
      reminderTime,
      reminderLocation: args.reminderLocation === null ? null : typeof args.reminderLocation === 'string' ? args.reminderLocation.slice(0, 500) : undefined,
      version: typeof args.expectedVersion === 'number' ? args.expectedVersion : undefined,
    },
    context.userId
  );

  emitWorkspaceChange(context, { action: 'update_note', memoId: updated.id });

  return {
    ok: true,
    status: 'updated',
    memoId: updated.id,
    title: updated.title,
    version: updated.version,
    dueDate: updated.dueDate,
    reminderTime: updated.reminderTime,
    isPinned: updated.isPinned,
    isFavorite: updated.isFavorite,
    isArchived: updated.isArchived,
  };
}

export async function executeDeleteNote(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
  const memoId = String(args.memoId ?? '').trim();
  if (!memoId) throw new Error('memoId is required');
  const permanent = Boolean(args.permanent);

  const existing = getMemoById(context.dbCtx, memoId, workspaceId);
  if (!existing) throw new Error('Note not found');

  if (permanent) {
    const blocked = getNoteAiAccess(context.dbCtx, memoId, workspaceId) === 'blocked';
    const safeTitle = blocked ? '[Blocked Note]' : scanAndRedactSecrets(existing.title || 'Untitled').text;
    const proposal = createProposal(context.dbCtx, {
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId,
      action: 'permanent_delete_note',
      targetNoteId: memoId,
      payload: {
        title: `Permanently delete "${safeTitle}"`,
        content: `Irreversibly delete note "${safeTitle}" (ID: ${memoId}) and all its revision history. This cannot be undone.`,
      },
    });
    return {
      ok: true,
      status: 'pending_user_confirmation',
      requiresUiConfirmation: true,
      action: 'permanent_delete_note',
      proposalId: proposal.id,
      memoId,
      message: 'Permanent deletion requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
    };
  }

  deleteMemo(context.dbCtx, memoId, workspaceId, false);
  revokeGrantsForMemo(context.dbCtx, memoId);
  emitWorkspaceChange(context, { action: 'trash_note', memoId });

  return {
    ok: true,
    memoId,
    title: existing.title,
    status: 'moved_to_trash',
  };
}

export async function executeRestoreNote(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
  const memoId = String(args.memoId ?? '').trim();
  if (!memoId) throw new Error('memoId is required');

  const restored = restoreMemo(context.dbCtx, memoId, workspaceId);
  emitWorkspaceChange(context, { action: 'restore_note', memoId: restored.id });

  return { ok: true, memoId: restored.id, title: restored.title, status: 'restored' };
}

export async function executeEmptyTrash(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const workspaceId = resolveTargetWorkspace(args, context);
  verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);

  const countRow = context.dbCtx.sqlite
    .prepare('SELECT COUNT(*) AS n FROM memos WHERE workspace_id = ? AND deleted_at IS NOT NULL')
    .get(workspaceId) as { n: number };
  const trashedCount = Number(countRow?.n ?? 0);

  const proposal = createProposal(context.dbCtx, {
    conversationId: context.conversationId,
    userId: context.userId,
    workspaceId,
    action: 'empty_trash',
    payload: {
      title: `Empty Trash (${trashedCount} note${trashedCount === 1 ? '' : 's'})`,
      content: `Permanently purge all ${trashedCount} trashed note(s) and their attachments in this workspace. This cannot be undone.`,
    },
  });

  return {
    ok: true,
    status: 'pending_user_confirmation',
    requiresUiConfirmation: true,
    action: 'empty_trash',
    proposalId: proposal.id,
    trashedCount,
    message: 'Emptying Trash requires explicit confirmation in the UI. Click Confirm on the card to proceed.',
  };
}

async function fetchSafeLinkPreview(url: string): Promise<{
  url: string;
  title: string;
  description?: string;
  imageUrl?: string;
  faviconUrl: string;
}> {
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('Valid http or https URL is required');
  }
  const parsed = new URL(url);
  const fallback = {
    url,
    title: parsed.hostname,
    faviconUrl: `${parsed.origin}/favicon.ico`,
  };

  await assertPublicHttpUrl(url);
  let res = await guardedFetch(url, { timeoutMs: 4000, maxBytes: 256 * 1024 });
  let redirects = 0;
  while (res.status >= 300 && res.status < 400) {
    const location = Array.isArray(res.headers.location) ? res.headers.location[0] : res.headers.location;
    if (!location || redirects++ >= 3) return fallback;
    const nextUrl = new URL(location, res.url);
    res = await guardedFetch(nextUrl, { timeoutMs: 4000, maxBytes: 256 * 1024 });
  }
  if (res.status < 200 || res.status >= 300) return fallback;

  const html = res.body;
  const getMeta = (prop: string) => {
    const m = html.match(new RegExp(`<meta\\s+[^>]*(?:property|name)=["'](?:og:)?${prop}["'][^>]*content=["']([^"']+)["']`, 'i'))
      || html.match(new RegExp(`<meta\\s+[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og:)?${prop}["']`, 'i'));
    return m ? m[1].trim() : undefined;
  };
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const title = getMeta('title') || (titleMatch ? titleMatch[1].trim() : parsed.hostname);
  const description = getMeta('description');
  let imageUrl = getMeta('image');
  if (imageUrl && !imageUrl.startsWith('http')) {
    try {
      imageUrl = new URL(imageUrl, parsed.origin).href;
    } catch {
      imageUrl = undefined;
    }
  }
  return {
    url,
    title: title || parsed.hostname,
    description,
    imageUrl,
    faviconUrl: `${parsed.origin}/favicon.ico`,
  };
}

export async function executeManageNoteExtras(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const action = String(args.action ?? 'versions');
  const workspaceId = resolveTargetWorkspace(args, context);

  if (action === 'versions') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    const memoId = String(args.memoId ?? '').trim();
    if (!memoId) throw new Error('memoId is required');
    const grantId = typeof args.grantId === 'string' && args.grantId.trim() ? args.grantId.trim() : null;
    const grant = requireLiveNoteGrant(memoId, workspaceId, grantId, context);
    context.onGrantUsed?.(grant);
    const versions = getMemoVersions(context.dbCtx, memoId, workspaceId).map((v) => {
      const protectedRes = redactProtectedSections(context.dbCtx, memoId, v.content || '');
      if (protectedRes.stale) {
        throw new Error('Protected passages for this note are out of date; revision history withheld for safety.');
      }
      return {
        id: v.id,
        memoId: v.memoId,
        versionNumber: v.versionNumber,
        title: scanAndRedactSecrets(v.title || 'Untitled').text,
        content: scanAndRedactSecrets(protectedRes.text).text.slice(0, 10_000),
        changedBy: v.changedBy,
        createdAt: v.createdAt,
      };
    });
    audit(context.dbCtx, context.userId, workspaceId, 'send', memoId, context.provider ?? null, 0);
    return { workspaceId, memoId, versions };
  }

  if (action === 'reorder') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
    const memoIds = Array.isArray(args.memoIds)
      ? args.memoIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    if (memoIds.length === 0) throw new Error('memoIds array is required');
    reorderMemos(context.dbCtx, workspaceId, memoIds);
    emitWorkspaceChange(context, { action: 'reorder_memos', workspaceId, count: memoIds.length });
    return { ok: true, workspaceId, reorderedCount: memoIds.length, memoIds };
  }

  if (action === 'link_preview') {
    verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId);
    const url = String(args.url ?? '').trim();
    const normalized = normalizePreviewUrl(url);
    if (!normalized) {
      throw new Error('Valid http or https URL is required');
    }
    if (!context.userTypedUrls || !context.userTypedUrls.has(normalized)) {
      throw new Error('Only URLs explicitly typed by the user can be previewed.');
    }
    const preview = await fetchSafeLinkPreview(normalized);
    const attachToMemo = Boolean(args.attachToMemo);
    const memoId = typeof args.memoId === 'string' && args.memoId.trim() ? args.memoId.trim() : null;
    if (attachToMemo) {
      verifyWorkspaceMembership(context.dbCtx.db, context.userId, workspaceId, WRITE_ROLES);
      if (!memoId) throw new Error('memoId is required when attachToMemo is true');
      const existing = getMemoById(context.dbCtx, memoId, workspaceId);
      if (!existing) throw new Error('Note not found');
      const merged = [...existing.linkPreviews.filter((p) => p.url !== preview.url), preview].slice(-20);
      updateMemo(context.dbCtx, memoId, workspaceId, { linkPreviews: merged }, context.userId);
      emitWorkspaceChange(context, { action: 'attach_link_preview', workspaceId, memoId });
    }
    return { ok: true, workspaceId, preview, attachedToMemoId: attachToMemo ? memoId : null };
  }

  throw new Error(`Unsupported note extras action: ${action}`);
}
