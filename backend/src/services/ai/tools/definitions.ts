/**
 * Tool JSON-Schema definitions and write-permission classification for
 * Pocket Diary AI built-in workspace tools.
 */
import {
  VALID_MEMO_COLORS,
  VALID_PRIORITIES,
  VALID_STATUSES,
  VALID_THEMES,
} from '../../memo.service.js';
import type { ToolDefinition } from './shared.js';

export const BUILTIN_TOOLS: ToolDefinition[] = [
  {
    name: 'list_notes',
    description: 'List notes in the workspace with filters (search, folderId, categoryId, tag, status, priority, isPinned, isFavorite, isArchived, hasReminder, deletedOnly, includeDeleted). Returns metadata (never blocked note contents).',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        search: { type: 'string', description: 'Optional keyword search' },
        folderId: { type: 'string' },
        categoryId: { type: 'string' },
        tag: { type: 'string', description: 'Filter by tag name' },
        status: { type: 'string', enum: [...VALID_STATUSES] },
        priority: { type: 'string', enum: [...VALID_PRIORITIES] },
        isPinned: { type: 'boolean' },
        isFavorite: { type: 'boolean' },
        isArchived: { type: 'boolean' },
        hasReminder: { type: 'boolean' },
        deletedOnly: { type: 'boolean', description: 'True to list only trashed notes' },
        includeDeleted: { type: 'boolean' },
        page: { type: 'integer', minimum: 1, default: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 25 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_note',
    description: 'Read the redacted content of a note by memoId. Requires a live user-issued grant (current-note or AI Search approval); blocked and ungranted notes cannot be read.',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        memoId: { type: 'string', description: 'Note ID to read' },
        grantId: { type: 'string', description: 'Optional explicit grant ID if already issued' },
      },
      required: ['memoId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_note',
    description: 'Create and immediately save a new note or checklist in the workspace (with optional folder, category, tags, color, theme, priority, status, pin/favorite, dueDate, reminderTime, reminderLocation).',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        title: { type: 'string', maxLength: 200 },
        content: { type: 'string', description: 'Note content in Markdown' },
        folderId: { type: ['string', 'null'] },
        categoryId: { type: ['string', 'null'] },
        tags: { type: 'array', items: { type: 'string' } },
        checklistData: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              checked: { type: 'boolean' },
            },
            required: ['text'],
            additionalProperties: false,
          },
        },
        noteType: { type: 'string', enum: ['text', 'checklist'] },
        color: { type: 'string', enum: [...VALID_MEMO_COLORS] },
        theme: { type: 'string', enum: [...VALID_THEMES] },
        priority: { type: 'string', enum: [...VALID_PRIORITIES] },
        status: { type: 'string', enum: [...VALID_STATUSES] },
        isPinned: { type: 'boolean' },
        isFavorite: { type: 'boolean' },
        isArchived: { type: 'boolean' },
        dueDate: { type: ['string', 'integer', 'null'], description: 'ISO-8601 date/time or Unix ms' },
        reminderTime: { type: ['string', 'integer', 'null'], description: 'ISO-8601 date/time or Unix ms' },
        reminderLocation: { type: ['string', 'null'] },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_note',
    description: 'Directly update any existing note (title, content, checklist, tags, folderId, categoryId, color, theme, priority, status, isPinned, isFavorite, isArchived, dueDate, reminderTime, reminderLocation). Pass null to clear optional fields.',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        memoId: { type: 'string', description: 'Note ID to update' },
        title: { type: 'string', maxLength: 200 },
        content: { type: 'string' },
        folderId: { type: ['string', 'null'] },
        categoryId: { type: ['string', 'null'] },
        tags: { type: 'array', items: { type: 'string' } },
        checklistData: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              checked: { type: 'boolean' },
            },
            required: ['text'],
            additionalProperties: false,
          },
        },
        noteType: { type: 'string', enum: ['text', 'checklist'] },
        color: { type: 'string', enum: [...VALID_MEMO_COLORS] },
        theme: { type: 'string', enum: [...VALID_THEMES] },
        priority: { type: 'string', enum: [...VALID_PRIORITIES] },
        status: { type: 'string', enum: [...VALID_STATUSES] },
        isPinned: { type: 'boolean' },
        isFavorite: { type: 'boolean' },
        isArchived: { type: 'boolean' },
        dueDate: { type: ['string', 'integer', 'null'], description: 'ISO-8601 date/time, Unix ms, or null to clear' },
        reminderTime: { type: ['string', 'integer', 'null'], description: 'ISO-8601 date/time, Unix ms, or null to clear' },
        reminderLocation: { type: ['string', 'null'] },
        expectedVersion: { type: 'integer' },
      },
      required: ['memoId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_note',
    description: 'Delete a note by memoId. Moves the note to Trash by default (permanent=false). When permanent=true, creates a confirmation card that requires an explicit UI click from the user.',
    parameters: {
      type: 'object',
      properties: {
        memoId: { type: 'string', description: 'Note ID to delete' },
        permanent: { type: 'boolean', default: false, description: 'True to request irreversible hard delete (requires user UI confirmation); false moves to Trash' },
      },
      required: ['memoId'],
      additionalProperties: false,
    },
  },
  {
    name: 'restore_note',
    description: 'Restore a trashed (soft-deleted) note back to active notes.',
    parameters: {
      type: 'object',
      properties: {
        memoId: { type: 'string', description: 'Note ID in Trash to restore' },
      },
      required: ['memoId'],
      additionalProperties: false,
    },
  },
  {
    name: 'empty_trash',
    description: 'Request permanently purging all trashed notes in the current workspace. Always creates a confirmation card requiring an explicit UI click from the user before anything is deleted.',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_reminder',
    description: 'Create a calendar reminder/event (or set/update/clear reminderTime & dueDate on an existing memoId). Accepts ISO-8601 strings or Unix ms.',
    parameters: {
      type: 'object',
      properties: {
        memoId: { type: 'string', description: 'Existing note ID (omit to create a new scheduled note/reminder)' },
        title: { type: 'string', maxLength: 200, description: 'Title if creating a new reminder note' },
        content: { type: 'string', description: 'Optional description/details if creating a new reminder note' },
        reminderTime: { type: ['string', 'integer', 'null'], description: 'Reminder trigger timestamp (ISO-8601 or Unix ms, null to clear)' },
        dueDate: { type: ['string', 'integer', 'null'], description: 'Calendar due date (defaults to reminderTime when setting a reminder)' },
        reminderLocation: { type: ['string', 'null'] },
        priority: { type: 'string', enum: [...VALID_PRIORITIES] },
        tags: { type: 'array', items: { type: 'string' } },
        clear: { type: 'boolean', description: 'Set true to remove reminderTime and dueDate from memoId' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_calendar_schedule',
    description: 'Get calendar events, due dates, upcoming/overdue reminders, and recent reminder notifications in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        startDate: { type: ['string', 'integer'], description: 'Optional window start (ISO-8601 or Unix ms)' },
        endDate: { type: ['string', 'integer'], description: 'Optional window end (ISO-8601 or Unix ms)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_notifications',
    description: 'List reminder notifications for the signed-in user.',
    parameters: {
      type: 'object',
      properties: {
        includeRead: { type: 'boolean', default: true },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 25 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'mark_notifications_read',
    description: 'Mark a specific notification read or mark all reminder notifications read.',
    parameters: {
      type: 'object',
      properties: {
        notificationId: { type: 'string', description: 'Notification ID (omit or pass all=true to mark all read)' },
        all: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_notes',
    description: 'Local SQLite FTS search across workspace notes. Returns non-sensitive hit metadata (IDs, titles; snippets only for granted notes).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query text' },
        phrases: { type: 'array', items: { type: 'string' } },
        page: { type: 'integer', minimum: 1, default: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 25 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'manage_workspaces',
    description: 'List/create/rename workspaces, check storage/members/activities, or request permission/destructive actions (change_role, leave, remove_member, transfer_ownership — these always require user UI confirmation).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'rename', 'storage', 'members', 'activities', 'leave', 'change_role', 'remove_member', 'transfer_ownership'] },
        workspaceId: { type: 'string', description: 'Target workspace ID (defaults to active workspace)' },
        name: { type: 'string', description: 'Workspace name (for create/rename)' },
        slug: { type: 'string', description: 'Optional slug (for create)' },
        targetUserId: { type: 'string', description: 'Target member user ID' },
        role: { type: 'string', enum: ['admin', 'editor', 'viewer'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'manage_invites',
    description: 'List or revoke workspace invitations, or request creating an invitation (owner/admin only; creating an invite always requires user UI confirmation).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'revoke'] },
        workspaceId: { type: 'string' },
        email: { type: 'string' },
        role: { type: 'string', enum: ['admin', 'editor', 'viewer'] },
        inviteId: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'manage_note_extras',
    description: 'View note revision history (versions — requires a live note grant), reorder notes (reorder), or fetch a safe URL link preview (link_preview — only for URLs explicitly typed by the user).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['versions', 'reorder', 'link_preview'] },
        workspaceId: { type: 'string' },
        memoId: { type: 'string', description: 'Note ID (for versions or attachToMemo)' },
        grantId: { type: 'string', description: 'Optional explicit grant ID (for versions)' },
        memoIds: { type: 'array', items: { type: 'string' }, description: 'Ordered memo IDs (for reorder)' },
        url: { type: 'string', description: 'Public http/https URL explicitly typed by the user (for link_preview)' },
        attachToMemo: { type: 'boolean', description: 'Save preview onto memoId when true' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'manage_attachments',
    description: 'List non-blocked note attachments (without revealing server paths) or request deleting an attachment (requires user UI confirmation).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'delete'] },
        workspaceId: { type: 'string' },
        memoId: { type: 'string', description: 'Optional memo ID filter for list' },
        attachmentId: { type: 'string', description: 'Attachment ID (required for delete)' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'export_data',
    description: 'Export non-blocked workspace notes/metadata (workspace_json; note bodies require grants) or RFC-5545 .ics calendar feed of scheduled reminders (calendar_ics).',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['workspace_json', 'calendar_ics'] },
        workspaceId: { type: 'string' },
        includeArchived: { type: 'boolean', default: false },
        includeDeleted: { type: 'boolean', default: false },
      },
      required: ['format'],
      additionalProperties: false,
    },
  },
  {
    name: 'manage_folders',
    description: 'List, create, rename/move, or delete folders in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'update', 'delete'] },
        workspaceId: { type: 'string' },
        folderId: { type: 'string', description: 'Required for update/delete' },
        name: { type: 'string', description: 'Folder name (required for create)' },
        parentId: { type: ['string', 'null'], description: 'Optional parent folder ID' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'manage_categories',
    description: 'List, create, update, or delete categories in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'update', 'delete'] },
        workspaceId: { type: 'string' },
        categoryId: { type: 'string', description: 'Required for update/delete' },
        name: { type: 'string', description: 'Category name (required for create)' },
        color: { type: ['string', 'null'] },
        icon: { type: ['string', 'null'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'manage_tags',
    description: 'List, create, rename, or delete tags in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'rename', 'delete'] },
        workspaceId: { type: 'string' },
        tagId: { type: 'string', description: 'Required for rename/delete' },
        name: { type: 'string', description: 'Tag name (required for create/rename)' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
];

export const GENERAL_TOOL_NAMES = new Set<string>([
  ...BUILTIN_TOOLS.map((t) => t.name),
  // Backwards-compatible aliases
  'list_workspaces',
  'list_folders',
  'list_categories',
]);

export const WRITE_TOOL_NAMES = new Set<string>([
  'create_note',
  'update_note',
  'delete_note',
  'restore_note',
  'empty_trash',
  'set_reminder',
  'mark_notifications_read',
  'manage_workspaces',
  'manage_invites',
  'manage_note_extras',
  'manage_attachments',
  'manage_folders',
  'manage_categories',
  'manage_tags',
]);

const WRITE_ACTION_TOOLS: Record<string, Set<string>> = {
  manage_folders: new Set(['create', 'update', 'delete']),
  manage_categories: new Set(['create', 'update', 'delete']),
  manage_tags: new Set(['create', 'rename', 'delete']),
  manage_workspaces: new Set(['create', 'rename', 'leave', 'change_role', 'remove_member', 'transfer_ownership']),
  manage_invites: new Set(['create', 'revoke']),
  manage_attachments: new Set(['delete']),
};

/** Returns true when invoking `toolName` with `args` mutates workspace state. */
export function isWriteToolInvocation(toolName: string, args: Record<string, unknown>): boolean {
  if (!WRITE_TOOL_NAMES.has(toolName)) return false;
  if (toolName === 'manage_note_extras') {
    const action = typeof args.action === 'string' ? args.action : '';
    return action === 'reorder' || (action === 'link_preview' && Boolean(args.attachToMemo));
  }
  const gatedActions = WRITE_ACTION_TOOLS[toolName];
  if (gatedActions) {
    const action = typeof args.action === 'string' ? args.action : '';
    return gatedActions.has(action);
  }
  return true;
}

/** Get tool definitions exposed to providers. */
export function getToolDefinitions(): ToolDefinition[] {
  return BUILTIN_TOOLS;
}
