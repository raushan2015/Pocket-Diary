/**
 * Shared types, helpers, audit logging, URL allowlisting, and note-grant
 * verification for Pocket Diary AI tools.
 */
import type { DatabaseContext } from '../../../db/index.js';
import type { ChecklistItem } from '../../memo.service.js';
import {
  audit,
  getLiveGrant,
  getNoteAiAccess,
  type GrantRecord,
} from '../privacy.service.js';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolContext {
  dbCtx: DatabaseContext;
  userId: string;
  workspaceId: string;
  conversationId: string;
  provider?: string | null;
  providerConfigId?: string;
  noteGrant?: { grantId: string; memoId: string; version: number; expiresAt: number } | null;
  searchGrantIds?: string[];
  /** Canonical http/https URLs explicitly typed by the user in their prompt. */
  userTypedUrls?: Set<string>;
  onGrantUsed?: (grant: GrantRecord) => void;
  emitUiEvent?: (event: string, data: unknown) => void;
  onNoteCreated?: (memo: { id: string; title: string }) => void;
}

export interface ToolResult {
  success: boolean;
  result?: unknown;
  error?: string;
  truncated?: boolean;
}

export const MAX_TOOL_RESULT_CHARS = 12_000;
export const WRITE_ROLES = ['owner', 'admin', 'editor'];

export interface ToolAuditEntry {
  timestamp: number;
  conversationId: string;
  userId: string;
  workspaceId: string;
  toolName: string;
  argsHash: string;
  resultStatus: 'success' | 'error' | 'timeout';
  latencyMs: number;
  errorMessage?: string;
}

const toolAuditLog: ToolAuditEntry[] = [];
const MAX_AUDIT_ENTRIES = 10000;

export function hashArgs(args: Record<string, unknown>): string {
  return JSON.stringify(args).slice(0, 200);
}

export function addAuditEntry(entry: ToolAuditEntry): void {
  toolAuditLog.push(entry);
  if (toolAuditLog.length > MAX_AUDIT_ENTRIES) {
    toolAuditLog.shift();
  }
}

export function getToolAuditLog(filters?: {
  conversationId?: string;
  userId?: string;
  toolName?: string;
  limit?: number;
}): ToolAuditEntry[] {
  let result = [...toolAuditLog].reverse();
  if (filters?.conversationId) result = result.filter((e) => e.conversationId === filters.conversationId);
  if (filters?.userId) result = result.filter((e) => e.userId === filters.userId);
  if (filters?.toolName) result = result.filter((e) => e.toolName === filters.toolName);
  return result.slice(0, filters?.limit ?? 100);
}

/** Parse either Unix ms integer or ISO-8601 / date string into Unix ms (or null to clear). */
export function parseOptionalTimestamp(value: unknown, fieldName = 'timestamp'): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Invalid ${fieldName}`);
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{10,16}$/.test(trimmed)) {
      const n = Number(trimmed);
      return trimmed.length === 10 ? n * 1000 : n;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isNaN(parsed)) {
      throw new Error(`Invalid ${fieldName}: "${trimmed}". Use ISO-8601 (e.g. 2026-11-14T09:00:00Z) or Unix ms.`);
    }
    return parsed;
  }
  throw new Error(`Invalid ${fieldName}`);
}

export function normalizeChecklist(raw: unknown): ChecklistItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.slice(0, 500).map((item, idx) => {
    const rec = (item ?? {}) as Record<string, unknown>;
    return {
      id: String(rec.id ?? `chk-${idx}`).slice(0, 64),
      text: String(rec.text ?? '').slice(0, 5000),
      checked: Boolean(rec.checked ?? rec.completed ?? false),
    };
  });
}

export function resolveTargetWorkspace(args: Record<string, unknown>, context: ToolContext): string {
  return typeof args.workspaceId === 'string' && args.workspaceId.trim()
    ? args.workspaceId.trim()
    : context.workspaceId;
}

export function emitWorkspaceChange(context: ToolContext, detail: Record<string, unknown>): void {
  try {
    context.emitUiEvent?.('workspace_changed', detail);
  } catch {
    // non-fatal
  }
}

export function formatStorageSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} bytes`;
}

/** Normalize an http/https URL to its canonical href for exact comparison. */
export function normalizePreviewUrl(raw: string): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Extract canonical http/https URLs explicitly typed by the user.
 * Prevents prompt-injection exfiltration through link_preview: the server
 * only fetches a URL that literally appeared in the user's message.
 */
export function extractUserTypedUrls(text: string): Set<string> {
  const urls = new Set<string>();
  if (typeof text !== 'string' || !text) return urls;
  const matches = text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  for (const raw of matches) {
    let candidate = raw.replace(/[.,;:!?\]}>]+$/, '');
    while (candidate.endsWith(')')) {
      const opens = (candidate.match(/\(/g) ?? []).length;
      const closes = (candidate.match(/\)/g) ?? []).length;
      if (closes > opens) candidate = candidate.slice(0, -1);
      else break;
    }
    const normalized = normalizePreviewUrl(candidate);
    if (normalized) urls.add(normalized);
  }
  return urls;
}

/** Find a live server-issued grant authorizing this user/conversation to read `memoId`. */
export function findLiveNoteGrant(
  memoId: string,
  explicitGrantId: string | null,
  context: ToolContext
): GrantRecord | null {
  if (explicitGrantId) {
    const grant = getLiveGrant(context.dbCtx, explicitGrantId, {
      userId: context.userId,
      conversationId: context.conversationId,
    });
    if (grant && grant.memoId === memoId) return grant;
    return null;
  }
  if (context.noteGrant && context.noteGrant.memoId === memoId) {
    const grant = getLiveGrant(context.dbCtx, context.noteGrant.grantId, {
      userId: context.userId,
      conversationId: context.conversationId,
      kind: 'current_note',
    });
    if (grant && grant.memoId === memoId) return grant;
  }
  if (Array.isArray(context.searchGrantIds)) {
    for (const gid of context.searchGrantIds) {
      const grant = getLiveGrant(context.dbCtx, gid, {
        userId: context.userId,
        conversationId: context.conversationId,
        kind: 'search_excerpts',
      });
      if (grant && grant.memoId === memoId) return grant;
    }
  }
  return null;
}

export function requireLiveNoteGrant(
  memoId: string,
  workspaceId: string,
  explicitGrantId: string | null,
  context: ToolContext
): GrantRecord {
  const policy = getNoteAiAccess(context.dbCtx, memoId, workspaceId);
  if (policy === 'blocked') {
    audit(context.dbCtx, context.userId, workspaceId, 'send_blocked', memoId, context.provider ?? null, 0);
    throw new Error('This note is marked "never share with AI" and cannot be read.');
  }
  const grant = findLiveNoteGrant(memoId, explicitGrantId, context);
  if (!grant) {
    audit(context.dbCtx, context.userId, workspaceId, 'send_blocked', memoId, context.provider ?? null, 0);
    // Emit a browser-only UI event so the user can click "Allow reading this note"
    // directly in chat. Title goes ONLY to the authenticated owner's browser, never to the LLM.
    const memoRow = context.dbCtx.sqlite
      .prepare('SELECT id, title FROM memos WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL')
      .get(memoId, workspaceId) as { id: string; title: string } | undefined;
    if (memoRow) {
      context.emitUiEvent?.('grant_request', {
        memoId: memoRow.id,
        workspaceId,
        title: memoRow.title || '',
      });
    }
    throw new Error(
      'Reading this note requires an explicit user grant. An "Allow reading this note" button has been shown to the user.'
    );
  }
  if (grant.workspaceId !== workspaceId) {
    audit(context.dbCtx, context.userId, workspaceId, 'send_blocked', memoId, context.provider ?? null, 0);
    throw new Error('Grant does not authorize reading notes in this workspace.');
  }
  return grant;
}
