/**
 * AI Tool Registry and Execution Engine.
 * Thin dispatcher delegating to modular domain tool handlers under ./tools/.
 */
import {
  MAX_TOOL_RESULT_CHARS,
  addAuditEntry,
  hashArgs,
  type ToolContext,
  type ToolResult,
} from './tools/shared.js';
import {
  executeListNotes,
  executeSearchNotes,
  executeReadNote,
  executeCreateNote,
  executeUpdateNote,
  executeDeleteNote,
  executeRestoreNote,
  executeEmptyTrash,
  executeManageNoteExtras,
} from './tools/notes.tools.js';
import {
  executeSetReminder,
  executeGetCalendarSchedule,
  executeListNotifications,
  executeMarkNotificationsRead,
} from './tools/calendar.tools.js';
import {
  executeManageWorkspaces,
  executeManageInvites,
  executeManageAttachments,
  executeExportData,
  executeManageFolders,
  executeManageCategories,
  executeManageTags,
} from './tools/workspace.tools.js';

export {
  type ToolDefinition,
  type ToolContext,
  type ToolResult,
  type ToolAuditEntry,
  getToolAuditLog,
  parseOptionalTimestamp,
  normalizePreviewUrl,
  extractUserTypedUrls,
  findLiveNoteGrant,
} from './tools/shared.js';

export {
  BUILTIN_TOOLS,
  GENERAL_TOOL_NAMES,
  WRITE_TOOL_NAMES,
  isWriteToolInvocation,
  getToolDefinitions,
} from './tools/definitions.js';

/** Execute a tool by name with arguments. */
export async function executeTool(
  toolName: string,
  args: Record<string, unknown>,
  context: ToolContext
): Promise<ToolResult> {
  const startTime = Date.now();
  const argsHash = hashArgs(args);

  try {
    let result: unknown;

    switch (toolName) {
      case 'list_notes':
        result = await executeListNotes(args, context);
        break;
      case 'search_notes':
        result = await executeSearchNotes(args, context);
        break;
      case 'read_note':
        result = await executeReadNote(args, context);
        break;
      case 'create_note':
        result = await executeCreateNote(args, context);
        break;
      case 'update_note':
        result = await executeUpdateNote(args, context);
        break;
      case 'delete_note':
        result = await executeDeleteNote(args, context);
        break;
      case 'restore_note':
        result = await executeRestoreNote(args, context);
        break;
      case 'empty_trash':
        result = await executeEmptyTrash(args, context);
        break;
      case 'set_reminder':
        result = await executeSetReminder(args, context);
        break;
      case 'get_calendar_schedule':
        result = await executeGetCalendarSchedule(args, context);
        break;
      case 'list_notifications':
        result = await executeListNotifications(args, context);
        break;
      case 'mark_notifications_read':
        result = await executeMarkNotificationsRead(args, context);
        break;
      case 'manage_workspaces':
        result = await executeManageWorkspaces(args, context);
        break;
      case 'manage_invites':
        result = await executeManageInvites(args, context);
        break;
      case 'manage_note_extras':
        result = await executeManageNoteExtras(args, context);
        break;
      case 'manage_attachments':
        result = await executeManageAttachments(args, context);
        break;
      case 'export_data':
        result = await executeExportData(args, context);
        break;
      case 'manage_folders':
        result = await executeManageFolders(args, context);
        break;
      case 'manage_categories':
        result = await executeManageCategories(args, context);
        break;
      case 'manage_tags':
        result = await executeManageTags(args, context);
        break;
      // Backwards-compatible aliases
      case 'list_workspaces':
        result = await executeManageWorkspaces({ action: 'list' }, context);
        break;
      case 'list_folders':
        result = await executeManageFolders({ ...args, action: 'list' }, context);
        break;
      case 'list_categories':
        result = await executeManageCategories({ ...args, action: 'list' }, context);
        break;
      default:
        return { success: false, error: `Unknown tool: ${toolName}` };
    }

    const resultStr = JSON.stringify(result);
    addAuditEntry({
      timestamp: startTime,
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId: context.workspaceId,
      toolName,
      argsHash,
      resultStatus: 'success',
      latencyMs: Date.now() - startTime,
    });

    if (resultStr.length > MAX_TOOL_RESULT_CHARS) {
      return {
        success: true,
        result: { truncated: true, preview: resultStr.slice(0, MAX_TOOL_RESULT_CHARS) },
        truncated: true,
      };
    }

    return { success: true, result };
  } catch (err) {
    addAuditEntry({
      timestamp: startTime,
      conversationId: context.conversationId,
      userId: context.userId,
      workspaceId: context.workspaceId,
      toolName,
      argsHash,
      resultStatus: 'error',
      latencyMs: Date.now() - startTime,
      errorMessage: err instanceof Error ? err.message : 'Unknown error',
    });

    return {
      success: false,
      error: err instanceof Error ? err.message : 'Tool execution failed',
    };
  }
}
