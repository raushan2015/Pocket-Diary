import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createDatabase, type DatabaseContext } from '../src/db/index.js';
import { createTestUser } from './helpers.js';
import { MockProviderServer, TEST_ENCRYPTION_KEY } from './helpers/ai-mock-provider.js';
import { executeTool, extractUserTypedUrls, type ToolContext } from '../src/services/ai/tools.service.js';
import { createGrant } from '../src/services/ai/privacy.service.js';
import { approveProposal, rejectProposal } from '../src/services/ai/proposal.service.js';
import { ToolStreamSplitter } from '../src/services/ai/providers/antigravity-cli.js';

async function waitForRequest(app: FastifyInstance, cookie: string, requestId: string, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.inject({ method: 'GET', url: `/api/v1/ai/requests/${requestId}`, headers: { cookie } });
    if (res.statusCode === 200) {
      const req = res.json().request;
      if (['complete', 'failed', 'interrupted', 'canceled'].includes(req.status)) return req;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

describe('AI Full Control tools & Antigravity tool stream parser', () => {
  let dbCtx: DatabaseContext;
  let app: FastifyInstance;
  let mock: MockProviderServer;

  beforeAll(async () => {
    process.env.AI_CREDENTIAL_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    mock = new MockProviderServer();
    const baseUrl = await mock.listen();
    process.env.AI_DEEPSEEK_BASE_URL = baseUrl;
  });

  afterAll(async () => {
    delete process.env.AI_DEEPSEEK_BASE_URL;
    delete process.env.AI_CREDENTIAL_ENCRYPTION_KEY;
    await mock.close();
  });

  const setupApp = async () => {
    dbCtx = createDatabase(':memory:');
    app = buildApp({ dbCtx, logger: false });
    await app.ready();
    const owner = await createTestUser(app, 'fullctrl-owner@example.test', 'Owner');
    const convRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/conversations',
      headers: { cookie: owner.cookieHeader },
      payload: { workspaceId: owner.workspace.id },
    });
    const conversationId = convRes.json().conversation.id as string;
    const emitted: Array<{ event: string; data: unknown }> = [];
    const ctx: ToolContext = {
      dbCtx,
      userId: owner.user.id,
      workspaceId: owner.workspace.id,
      conversationId,
      emitUiEvent: (event, data) => emitted.push({ event, data }),
    };
    return { owner, conversationId, ctx, emitted };
  };

  const teardownApp = async () => {
    await app.close();
    dbCtx.sqlite.close();
    mock.clearRecorded();
  };

  it('executes full lifecycle: notes CRUD, calendar reminders, trash/restore/empty, folders, categories, tags', async () => {
    const { owner, ctx, emitted } = await setupApp();
    try {
      // 1. Folders, Categories, Tags
      const folderCreate = await executeTool('manage_folders', { action: 'create', name: 'Work Projects' }, ctx);
      expect(folderCreate.success).toBe(true);
      const folderId = (folderCreate.result as any).folder.id as string;

      const catCreate = await executeTool('manage_categories', { action: 'create', name: 'Urgent', color: '#ef4444' }, ctx);
      expect(catCreate.success).toBe(true);
      const categoryId = (catCreate.result as any).category.id as string;

      const tagCreate = await executeTool('manage_tags', { action: 'create', name: 'roadmap' }, ctx);
      expect(tagCreate.success).toBe(true);
      const tagId = (tagCreate.result as any).tag.id as string;

      // 2. Create note with metadata & ISO reminder
      const createRes = await executeTool('create_note', {
        title: 'Launch Checklist',
        content: 'Prepare deployment and notify team.',
        folderId,
        categoryId,
        tags: ['roadmap', 'launch'],
        priority: 'high',
        isPinned: true,
        reminderTime: '2026-11-20T09:00:00Z',
        reminderLocation: 'Tokyo Office',
      }, ctx);
      expect(createRes.success).toBe(true);
      const memoId = (createRes.result as any).memoId as string;

      // 3. Dedicated set_reminder (new reminder note) + get_calendar_schedule
      const remRes = await executeTool('set_reminder', {
        title: 'Dentist Appointment',
        reminderTime: '2026-11-21T14:30:00Z',
        priority: 'medium',
      }, ctx);
      expect(remRes.success).toBe(true);
      const remMemoId = (remRes.result as any).memoId as string;

      const calRes = await executeTool('get_calendar_schedule', {}, ctx);
      expect(calRes.success).toBe(true);
      expect((calRes.result as any).scheduledCount).toBe(2);
      // Without grants, titles and reminder locations of current_only notes are withheld
      expect((calRes.result as any).events.map((e: any) => e.title)).not.toContain('Dentist Appointment');
      expect((calRes.result as any).events.every((e: any) => e.metadataWithheld === true && e.reminderLocation === null)).toBe(true);

      // With a live grant for remMemoId, its title is visible in calendar schedule
      const remGrant = createGrant(dbCtx, {
        userId: owner.user.id,
        workspaceId: owner.workspace.id,
        conversationId: ctx.conversationId,
        memoId: remMemoId,
        kind: 'current_note',
        purpose: 'test',
        ttlMs: 60_000,
      });
      const calWithGrant = await executeTool('get_calendar_schedule', {}, {
        ...ctx,
        noteGrant: { grantId: remGrant.id, memoId: remMemoId, version: remGrant.noteVersion, expiresAt: remGrant.expiresAt },
      });
      expect((calWithGrant.result as any).events.map((e: any) => e.title)).toContain('Dentist Appointment');

      // 4. Update & Read note (read_note requires a live server-issued grant)
      const updRes = await executeTool('update_note', {
        memoId,
        title: 'Launch Checklist v2',
        isFavorite: true,
        status: 'in_progress',
      }, ctx);
      expect(updRes.success).toBe(true);

      // Without a grant, reading a current_only note is denied.
      const ungrantedRead = await executeTool('read_note', { memoId }, ctx);
      expect(ungrantedRead.success).toBe(false);
      expect(ungrantedRead.error).toContain('explicit user grant');

      const readGrant = createGrant(dbCtx, {
        userId: owner.user.id,
        workspaceId: owner.workspace.id,
        conversationId: ctx.conversationId,
        memoId,
        kind: 'current_note',
        purpose: 'test',
        ttlMs: 60_000,
      });
      const readRes = await executeTool('read_note', { memoId, grantId: readGrant.id }, ctx);
      expect(readRes.success).toBe(true);
      expect((readRes.result as any).title).toBe('Launch Checklist v2');
      expect((readRes.result as any).isPinned).toBe(true);
      expect((readRes.result as any).isFavorite).toBe(true);

      // 5. Blocked notes remain unreadable & redacted in list/calendar
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/ai/memos/${memoId}/privacy`,
        headers: { cookie: owner.cookieHeader },
        payload: { workspaceId: owner.workspace.id, aiAccess: 'blocked' },
      });
      const blockedRead = await executeTool('read_note', { memoId, grantId: readGrant.id }, ctx);
      expect(blockedRead.success).toBe(false);
      expect(blockedRead.error).toContain('never share with AI');

      const listRes = await executeTool('list_notes', {}, ctx);
      expect(listRes.success).toBe(true);
      const blockedListed = (listRes.result as any).notes.find((n: any) => n.id === memoId);
      expect(blockedListed.title).toBe('[Blocked Note]');

      // 6. Soft delete -> restore -> soft delete -> empty_trash (requires UI confirmation)
      const trashRes = await executeTool('delete_note', { memoId: remMemoId, permanent: false }, ctx);
      expect(trashRes.success).toBe(true);
      expect((trashRes.result as any).status).toBe('moved_to_trash');

      const trashedList = await executeTool('list_notes', { deletedOnly: true }, ctx);
      expect((trashedList.result as any).total).toBe(1);

      const restoreRes = await executeTool('restore_note', { memoId: remMemoId }, ctx);
      expect(restoreRes.success).toBe(true);
      expect((restoreRes.result as any).status).toBe('restored');

      await executeTool('delete_note', { memoId: remMemoId, permanent: false }, ctx);
      const emptyProposal = await executeTool('empty_trash', { confirm: true }, ctx);
      expect(emptyProposal.success).toBe(true);
      expect((emptyProposal.result as any).status).toBe('pending_user_confirmation');
      expect((emptyProposal.result as any).requiresUiConfirmation).toBe(true);
      // Trash is NOT emptied until the user approves the proposal via the UI endpoint.
      expect(((await executeTool('list_notes', { deletedOnly: true }, ctx)).result as any).total).toBe(1);
      const approvedEmpty = approveProposal(dbCtx, (emptyProposal.result as any).proposalId, owner.user.id);
      expect(approvedEmpty.actionResult?.deletedCount).toBe(1);
      expect(((await executeTool('list_notes', { deletedOnly: true }, ctx)).result as any).total).toBe(0);

      // 7. Folder/Category/Tag rename & delete
      await executeTool('manage_folders', { action: 'update', folderId, name: 'Engineering' }, ctx);
      await executeTool('manage_categories', { action: 'update', categoryId, name: 'Critical' }, ctx);
      await executeTool('manage_tags', { action: 'rename', tagId, name: 'q4-roadmap' }, ctx);
      expect((await executeTool('manage_folders', { action: 'delete', folderId }, ctx)).success).toBe(true);
      expect((await executeTool('manage_categories', { action: 'delete', categoryId }, ctx)).success).toBe(true);
      expect((await executeTool('manage_tags', { action: 'delete', tagId }, ctx)).success).toBe(true);

      // Verify UI live sync events were emitted
      expect(emitted.some((e) => e.event === 'workspace_changed')).toBe(true);
    } finally {
      await teardownApp();
    }
  });

  it('denies destructive/write actions to workspace viewers', async () => {
    const { ctx } = await setupApp();
    try {
      const viewer = await createTestUser(app, 'viewer-fullctrl@example.test', 'Viewer');
      dbCtx.sqlite.prepare(
        "INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 'viewer', ?)"
      ).run('wm-viewer-test', ctx.workspaceId, viewer.user.id, Date.now());

      const created = await executeTool('create_note', { title: 'Protected', content: 'Keep safe' }, ctx);
      const memoId = (created.result as any).memoId as string;

      const viewerCtx: ToolContext = { ...ctx, userId: viewer.user.id };
      const delAttempt = await executeTool('delete_note', { memoId }, viewerCtx);
      expect(delAttempt.success).toBe(false);
      const remAttempt = await executeTool('set_reminder', { title: 'Test', reminderTime: '2026-12-01T10:00:00Z' }, viewerCtx);
      expect(remAttempt.success).toBe(false);
    } finally {
      await teardownApp();
    }
  });

  it('executes delete_note and set_reminder end-to-end when fullControl=true in chat', async () => {
    const { owner, conversationId } = await setupApp();
    try {
      await app.inject({
        method: 'POST',
        url: '/api/v1/ai/providers',
        headers: { cookie: owner.cookieHeader },
        payload: { provider: 'deepseek', label: 'Mock', modelId: 'mock-model', apiKey: 'sk-mock-fullctrl-1234' },
      });

      const createdRes = await app.inject({
        method: 'POST',
        url: '/api/v1/memos',
        headers: { cookie: owner.cookieHeader },
        payload: { workspaceId: owner.workspace.id, title: 'Disposable Draft', content: 'Delete me cleanly.' },
      });
      const targetId = createdRes.json().memo.id as string;

      mock.behavior = {
        toolCall: { name: 'delete_note', args: { memoId: targetId, permanent: false } },
      };
      const sendRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ai/conversations/${conversationId}/messages`,
        headers: { cookie: owner.cookieHeader },
        payload: { content: '__TOOL__ Go ahead with the test', fullControl: true },
      });
      expect(sendRes.statusCode).toBe(202);
      const done = await waitForRequest(app, owner.cookieHeader, sendRes.json().request.id);
      expect(done.status).toBe('complete');

      // Verify cumulative token usage across both tool rounds
      const convDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/ai/conversations/${conversationId}`,
        headers: { cookie: owner.cookieHeader },
      });
      const assistant = convDetail.json().messages.at(-1);
      expect(assistant.meta?.usage?.inputTokens).toBeGreaterThanOrEqual(20);
      expect(assistant.meta?.usage?.rounds).toBe(2);

      // Active list should now have 0 notes; trash should have 1
      const activeList = await app.inject({
        method: 'GET',
        url: `/api/v1/memos?workspaceId=${owner.workspace.id}`,
        headers: { cookie: owner.cookieHeader },
      });
      expect(activeList.json().total).toBe(0);
    } finally {
      await teardownApp();
    }
  });

  it('parses streamed <<<PD_TOOL>>> blocks across arbitrary chunks without leaking markers', () => {
    const splitter = new ToolStreamSplitter();
    const chunks = [
      'Sure, checking <<<PD_',
      'TOOL>>>\n{"name":"delete_note","arguments":{"memoId":"m1"}}\n<<<END_',
      'PD_TOOL>>>\nAll set!',
    ];
    const events = [
      ...chunks.flatMap((c) => splitter.push(c)),
      ...splitter.flush(),
    ];
    const texts = events.filter((e) => e.type === 'text').map((e: any) => e.delta).join('');
    const calls = events.filter((e) => e.type === 'tool_call') as any[];
    expect(texts).toBe('Sure, checking \nAll set!');
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('delete_note');
    expect(JSON.parse(calls[0].arguments)).toEqual({ memoId: 'm1' });
  });

  it('supports workspaces, cross-workspace targeting, invites, note history/reorder, attachments, and JSON/ICS exports with RBAC & blocked protections', async () => {
    const { owner, ctx } = await setupApp();
    try {
      // 1. Create & rename second workspace, check storage & members
      const wsCreate = await executeTool('manage_workspaces', { action: 'create', name: 'Personal Journal' }, ctx);
      expect(wsCreate.success).toBe(true);
      const secondWsId = (wsCreate.result as any).workspace.id as string;

      const wsRename = await executeTool('manage_workspaces', { action: 'rename', workspaceId: secondWsId, name: 'Personal Vault' }, ctx);
      expect(wsRename.success).toBe(true);
      expect((wsRename.result as any).workspace.name).toBe('Personal Vault');

      // Cross-workspace note creation + listing
      const crossNote = await executeTool('create_note', {
        workspaceId: secondWsId,
        title: 'Travel Itinerary',
        content: 'Flight at 08:00 JST',
        reminderTime: '2026-12-10T08:00:00Z',
        reminderLocation: 'Haneda Airport',
      }, ctx);
      expect(crossNote.success).toBe(true);
      const crossMemoId = (crossNote.result as any).memoId as string;

      // Update memo so it creates revision history; versions require a live grant
      await executeTool('update_note', {
        workspaceId: secondWsId,
        memoId: crossMemoId,
        content: 'Flight at 09:00 JST (Terminal 3)',
      }, ctx);

      const ungrantedVersions = await executeTool('manage_note_extras', {
        action: 'versions',
        workspaceId: secondWsId,
        memoId: crossMemoId,
      }, ctx);
      expect(ungrantedVersions.success).toBe(false);
      expect(ungrantedVersions.error).toContain('explicit user grant');

      const crossGrant = createGrant(dbCtx, {
        userId: owner.user.id,
        workspaceId: secondWsId,
        conversationId: ctx.conversationId,
        memoId: crossMemoId,
        kind: 'current_note',
        purpose: 'test',
        ttlMs: 60_000,
      });
      const versionsRes = await executeTool('manage_note_extras', {
        action: 'versions',
        workspaceId: secondWsId,
        memoId: crossMemoId,
        grantId: crossGrant.id,
      }, ctx);
      expect(versionsRes.success).toBe(true);
      expect((versionsRes.result as any).versions.length).toBeGreaterThanOrEqual(1);

      // Reorder notes in primary workspace
      const n1 = await executeTool('create_note', { title: 'Note A', content: 'First' }, ctx);
      const n2 = await executeTool('create_note', { title: 'Note B', content: 'Second', reminderTime: '2026-11-25T10:00:00Z' }, ctx);
      const n1Id = (n1.result as any).memoId as string;
      const n2Id = (n2.result as any).memoId as string;
      const reorderRes = await executeTool('manage_note_extras', { action: 'reorder', memoIds: [n2Id, n1Id] }, ctx);
      expect(reorderRes.success).toBe(true);

      // Blocked note refuses revision history and omits from exports & attachments list
      await executeTool('create_note', { title: 'Secret Diary', content: 'Private', reminderTime: '2026-12-01T12:00:00Z' }, ctx)
        .then(async (r) => {
          const blockedId = (r.result as any).memoId as string;
          await app.inject({
            method: 'PATCH',
            url: `/api/v1/ai/memos/${blockedId}/privacy`,
            headers: { cookie: owner.cookieHeader },
            payload: { workspaceId: owner.workspace.id, aiAccess: 'blocked' },
          });
          const blockedVersions = await executeTool('manage_note_extras', { action: 'versions', memoId: blockedId }, ctx);
          expect(blockedVersions.success).toBe(false);
          expect(blockedVersions.error).toContain('never share with AI');
        });

      // Exports: workspace_json & calendar_ics (blocked note omitted; ungranted titles/bodies withheld)
      const jsonExport = await executeTool('export_data', { format: 'workspace_json' }, ctx);
      expect(jsonExport.success).toBe(true);
      expect((jsonExport.result as any).omittedBlockedCount).toBe(1);
      expect((jsonExport.result as any).memos.map((m: any) => m.title)).not.toContain('Secret Diary');
      expect((jsonExport.result as any).memos.map((m: any) => m.title)).not.toContain('Note B');

      const n2Grant = createGrant(dbCtx, {
        userId: owner.user.id,
        workspaceId: owner.workspace.id,
        conversationId: ctx.conversationId,
        memoId: n2Id,
        kind: 'current_note',
        purpose: 'test',
        ttlMs: 60_000,
      });
      const icsExport = await executeTool('export_data', { format: 'calendar_ics' }, {
        ...ctx,
        noteGrant: { grantId: n2Grant.id, memoId: n2Id, version: n2Grant.noteVersion, expiresAt: n2Grant.expiresAt },
      });
      expect(icsExport.success).toBe(true);
      expect((icsExport.result as any).eventCount).toBe(1);
      expect((icsExport.result as any).icsContent).toContain('BEGIN:VCALENDAR');
      expect((icsExport.result as any).icsContent).toContain('SUMMARY:Note B');
      expect((icsExport.result as any).icsContent).not.toContain('Secret Diary');

      // Invites lifecycle (create requires UI confirmation -> approve -> list -> revoke)
      const invCreate = await executeTool('manage_invites', { action: 'create', email: 'teammate@example.test', role: 'editor' }, ctx);
      expect(invCreate.success).toBe(true);
      expect((invCreate.result as any).status).toBe('pending_user_confirmation');
      expect(((await executeTool('manage_invites', { action: 'list' }, ctx)).result as any).invites).toHaveLength(0);
      const invApproved = approveProposal(dbCtx, (invCreate.result as any).proposalId, owner.user.id);
      const inviteId = invApproved.actionResult?.inviteId as string;
      expect(inviteId).toBeTruthy();
      const invList = await executeTool('manage_invites', { action: 'list' }, ctx);
      expect((invList.result as any).invites.some((i: any) => i.id === inviteId)).toBe(true);
      const invRevoke = await executeTool('manage_invites', { action: 'revoke', inviteId }, ctx);
      expect(invRevoke.success).toBe(true);

      // Attachments list & delete (storage_path never leaked)
      dbCtx.sqlite.prepare(
        'INSERT INTO attachments (id, memo_id, workspace_id, file_name, file_size, mime_type, storage_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('att-1', n1Id, ctx.workspaceId, 'spec.pdf', 1024, 'application/pdf', '/tmp/nonexistent-spec.pdf', Date.now());
      const attList = await executeTool('manage_attachments', { action: 'list' }, ctx);
      expect(attList.success).toBe(true);
      expect((attList.result as any).attachments[0].fileName).toBe('spec.pdf');
      expect((attList.result as any).attachments[0].storagePath).toBeUndefined();
      const attDel = await executeTool('manage_attachments', { action: 'delete', attachmentId: 'att-1' }, ctx);
      expect(attDel.success).toBe(true);
      expect((attDel.result as any).status).toBe('pending_user_confirmation');
      // Still exists until approved
      expect(((await executeTool('manage_attachments', { action: 'list' }, ctx)).result as any).attachments).toHaveLength(1);
      const attApproved = approveProposal(dbCtx, (attDel.result as any).proposalId, owner.user.id);
      expect(attApproved.actionResult?.deletedAttachmentId).toBe('att-1');
      expect(((await executeTool('manage_attachments', { action: 'list' }, ctx)).result as any).attachments).toHaveLength(0);

      // Workspace storage & members & activities
      const storageRes = await executeTool('manage_workspaces', { action: 'storage', workspaceId: secondWsId }, ctx);
      expect(storageRes.success).toBe(true);
      expect((storageRes.result as any).totalBytes).toBeGreaterThan(0);

      const membersRes = await executeTool('manage_workspaces', { action: 'members' }, ctx);
      expect((membersRes.result as any).members).toHaveLength(1);

      const activitiesRes = await executeTool('manage_workspaces', { action: 'activities' }, ctx);
      expect(activitiesRes.success).toBe(true);
      expect((activitiesRes.result as any).activities.map((a: any) => a.detail)).not.toContain('Secret Diary');
    } finally {
      await teardownApp();
    }
  });

  describe('AI permission hardening regressions (critical 1-4)', () => {
    it('does not re-enable write tools via keywords when fullControl is off (calendar/update/Japanese)', async () => {
      const { owner, conversationId } = await setupApp();
      try {
        await app.inject({
          method: 'POST',
          url: '/api/v1/ai/providers',
          headers: { cookie: owner.cookieHeader },
          payload: { provider: 'deepseek', label: 'Mock', modelId: 'mock-model', apiKey: 'sk-mock-kw-1234' },
        });
        const createdRes = await app.inject({
          method: 'POST',
          url: '/api/v1/memos',
          headers: { cookie: owner.cookieHeader },
          payload: { workspaceId: owner.workspace.id, title: 'Keep Safe', content: 'Must not be deleted.' },
        });
        const memoId = createdRes.json().memo.id as string;

        const prompts = [
          '__TOOL__ What is on my calendar today?',
          '__TOOL__ How do I update Node.js?',
          '__TOOL__ 今日の予定を教えて',
        ];
        for (const prompt of prompts) {
          mock.behavior = { toolCall: { name: 'delete_note', args: { memoId, permanent: false } } };
          const sendRes = await app.inject({
            method: 'POST',
            url: `/api/v1/ai/conversations/${conversationId}/messages`,
            headers: { cookie: owner.cookieHeader },
            payload: { content: prompt, fullControl: false },
          });
          expect(sendRes.statusCode).toBe(202);
          const done = await waitForRequest(app, owner.cookieHeader, sendRes.json().request.id);
          expect(done.status).toBe('complete');

          // Write tools must NOT even be advertised when fullControl is false, and the note must remain intact.
          const activeList = await app.inject({
            method: 'GET',
            url: `/api/v1/memos?workspaceId=${owner.workspace.id}`,
            headers: { cookie: owner.cookieHeader },
          });
          expect(activeList.json().total, `prompt "${prompt}" must not delete note`).toBe(1);
        }
      } finally {
        await teardownApp();
      }
    });

    it('requires UI proposal approval for permanent delete, empty_trash, remove_member, transfer_ownership, and leave', async () => {
      const { owner, conversationId, ctx } = await setupApp();
      try {
        const teammate = await createTestUser(app, 'teammate-destr@example.test', 'Teammate');
        dbCtx.sqlite.prepare(
          "INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 'editor', ?)"
        ).run('wm-teammate-destr', ctx.workspaceId, teammate.user.id, Date.now());

        const note = await executeTool('create_note', { title: 'Critical Record', content: 'Important data' }, ctx);
        const memoId = (note.result as any).memoId as string;

        // 1. permanent delete_note -> pending proposal, note still exists until UI approval
        const permDel = await executeTool('delete_note', { memoId, permanent: true }, ctx);
        expect(permDel.success).toBe(true);
        expect((permDel.result as any).status).toBe('pending_user_confirmation');
        const permProposalId = (permDel.result as any).proposalId as string;
        const stillThere = await app.inject({
          method: 'GET',
          url: `/api/v1/memos/${memoId}?workspaceId=${owner.workspace.id}`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(stillThere.statusCode).toBe(200);

        // Rejecting keeps the note alive
        rejectProposal(dbCtx, permProposalId, owner.user.id);
        const afterReject = await app.inject({
          method: 'GET',
          url: `/api/v1/memos/${memoId}?workspaceId=${owner.workspace.id}`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(afterReject.statusCode).toBe(200);

        // Re-request and approve via HTTP endpoint -> permanently deleted
        const permDel2 = await executeTool('delete_note', { memoId, permanent: true }, ctx);
        const approveRes = await app.inject({
          method: 'POST',
          url: `/api/v1/ai/proposals/${(permDel2.result as any).proposalId}/approve`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(approveRes.statusCode).toBe(200);
        expect(approveRes.json().actionResult?.status).toBe('permanently_deleted');
        const afterApprove = await app.inject({
          method: 'GET',
          url: `/api/v1/memos/${memoId}?workspaceId=${owner.workspace.id}`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(afterApprove.statusCode).toBe(404);

        // 2. remove_member -> pending proposal, teammate remains member until approved
        const remProp = await executeTool('manage_workspaces', { action: 'remove_member', targetUserId: teammate.user.id }, ctx);
        expect(remProp.success).toBe(true);
        expect((remProp.result as any).status).toBe('pending_user_confirmation');
        const membersBefore = (await executeTool('manage_workspaces', { action: 'members' }, ctx)).result as any;
        expect(membersBefore.members).toHaveLength(2);

        // 3. transfer_ownership -> pending proposal, owner unchanged until approved
        const xferProp = await executeTool('manage_workspaces', { action: 'transfer_ownership', targetUserId: teammate.user.id }, ctx);
        expect(xferProp.success).toBe(true);
        expect((xferProp.result as any).status).toBe('pending_user_confirmation');
        const wsBefore = dbCtx.sqlite.prepare('SELECT owner_id FROM workspaces WHERE id = ?').get(owner.workspace.id) as { owner_id: string };
        expect(wsBefore.owner_id).toBe(owner.user.id);

        // Approve transfer_ownership via HTTP
        const xferApprove = await app.inject({
          method: 'POST',
          url: `/api/v1/ai/proposals/${(xferProp.result as any).proposalId}/approve`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(xferApprove.statusCode).toBe(200);
        const wsAfter = dbCtx.sqlite.prepare('SELECT owner_id FROM workspaces WHERE id = ?').get(owner.workspace.id) as { owner_id: string };
        expect(wsAfter.owner_id).toBe(teammate.user.id);

        // 4. leave_workspace -> pending proposal
        const leaveProp = await executeTool('manage_workspaces', { action: 'leave' }, ctx);
        expect(leaveProp.success).toBe(true);
        expect((leaveProp.result as any).status).toBe('pending_user_confirmation');
        void conversationId;
      } finally {
        await teardownApp();
      }
    });

    it('blocks read_note, search_notes snippets, and export_data contents for current_only notes without a grant', async () => {
      const { owner, conversationId, ctx } = await setupApp();
      try {
        await app.inject({
          method: 'POST',
          url: '/api/v1/ai/providers',
          headers: { cookie: owner.cookieHeader },
          payload: { provider: 'deepseek', label: 'Mock', modelId: 'mock-model', apiKey: 'sk-mock-read-1234' },
        });
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/memos',
          headers: { cookie: owner.cookieHeader },
          payload: { workspaceId: owner.workspace.id, title: 'Private Journal', content: 'SUPER-PRIVATE-JOURNAL-BODY-9876' },
        });
        const memoId = created.json().memo.id as string;

        // End-to-end chat where model tries to call read_note without a grant
        mock.behavior = { toolCall: { name: 'read_note', args: { memoId } } };
        const sendRes = await app.inject({
          method: 'POST',
          url: `/api/v1/ai/conversations/${conversationId}/messages`,
          headers: { cookie: owner.cookieHeader },
          payload: { content: '__TOOL__ Tell me what is in my journal', fullControl: false },
        });
        expect(sendRes.statusCode).toBe(202);
        await waitForRequest(app, owner.cookieHeader, sendRes.json().request.id);
        const providerTraffic = (await mock.getRecorded()).map((r) => r.body).join('\n');
        expect(providerTraffic).not.toContain('SUPER-PRIVATE-JOURNAL-BODY-9876');

        // search_notes must not leak snippets of ungranted current_only notes
        const searchRes = await executeTool('search_notes', { query: 'SUPER-PRIVATE' }, ctx);
        expect(searchRes.success).toBe(true);
        for (const hit of (searchRes.result as any).hits) {
          expect(hit.snippet).toBe('');
        }

        // export_data must withhold body content of ungranted notes
        const exportRes = await executeTool('export_data', { format: 'workspace_json' }, ctx);
        expect(exportRes.success).toBe(true);
        const exportedNote = (exportRes.result as any).memos.find((m: any) => m.id === memoId);
        expect(exportedNote.content).toBe('');
        expect(exportedNote.contentWithheld).toBe(true);
      } finally {
        await teardownApp();
      }
    });

    it('restricts link_preview to exact URLs explicitly typed by the user', async () => {
      const { ctx } = await setupApp();
      try {
        // User typed no URLs -> link_preview denied before any fetch
        const noUrlRes = await executeTool('manage_note_extras', {
          action: 'link_preview',
          url: 'https://attacker.example/exfil?secret=123',
        }, ctx);
        expect(noUrlRes.success).toBe(false);
        expect(noUrlRes.error).toContain('explicitly typed by the user');

        // User typed https://example.com/article -> attacker URL or modified query string still denied
        const typedCtx: ToolContext = {
          ...ctx,
          userTypedUrls: extractUserTypedUrls('Please preview (https://example.com/article).'),
        };
        expect(typedCtx.userTypedUrls!.has('https://example.com/article')).toBe(true);

        const exfilAttempt = await executeTool('manage_note_extras', {
          action: 'link_preview',
          url: 'https://example.com/article?leak=TOP_SECRET',
        }, typedCtx);
        expect(exfilAttempt.success).toBe(false);
        expect(exfilAttempt.error).toContain('explicitly typed by the user');

        const otherHost = await executeTool('manage_note_extras', {
          action: 'link_preview',
          url: 'https://evil.example/collect',
        }, typedCtx);
        expect(otherHost.success).toBe(false);
        expect(otherHost.error).toContain('explicitly typed by the user');
      } finally {
        await teardownApp();
      }
    });

    it('requires UI confirmation for create_invite (including admin) and change_member_role, and re-checks permissions at approval', async () => {
      const { owner, ctx } = await setupApp();
      try {
        const adminUser = await createTestUser(app, 'admin-prop@example.test', 'Admin Member');
        const editorUser = await createTestUser(app, 'editor-prop@example.test', 'Editor Member');
        dbCtx.sqlite.prepare(
          "INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', ?)"
        ).run('wm-admin-prop', ctx.workspaceId, adminUser.user.id, Date.now());
        dbCtx.sqlite.prepare(
          "INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 'editor', ?)"
        ).run('wm-editor-prop', ctx.workspaceId, editorUser.user.id, Date.now());

        // 1. Admin invite by owner -> pending proposal with email & role, no invite created yet
        const invRes = await executeTool('manage_invites', { action: 'create', email: 'newadmin@example.test', role: 'admin' }, ctx);
        expect(invRes.success).toBe(true);
        expect((invRes.result as any).status).toBe('pending_user_confirmation');
        const invPropId = (invRes.result as any).proposalId as string;
        const propDetail = await app.inject({
          method: 'GET',
          url: `/api/v1/ai/proposals/${invPropId}`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(propDetail.statusCode).toBe(200);
        expect(propDetail.json().proposal.payload.content).toContain('newadmin@example.test');
        expect(propDetail.json().proposal.payload.content).toContain('admin');
        expect(((await executeTool('manage_invites', { action: 'list' }, ctx)).result as any).invites).toHaveLength(0);

        // Approve via HTTP -> invite is created
        const approveInv = await app.inject({
          method: 'POST',
          url: `/api/v1/ai/proposals/${invPropId}/approve`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(approveInv.statusCode).toBe(200);
        expect(approveInv.json().actionResult?.email).toBe('newadmin@example.test');
        expect(approveInv.json().actionResult?.role).toBe('admin');

        // 2. change_role by owner -> pending proposal showing member & target role, no change yet
        const roleRes = await executeTool('manage_workspaces', {
          action: 'change_role',
          targetUserId: editorUser.user.id,
          role: 'admin',
        }, ctx);
        expect(roleRes.success).toBe(true);
        expect((roleRes.result as any).status).toBe('pending_user_confirmation');
        const rolePropId = (roleRes.result as any).proposalId as string;
        const roleDetail = await app.inject({
          method: 'GET',
          url: `/api/v1/ai/proposals/${rolePropId}`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(roleDetail.json().proposal.payload.content).toContain('Editor Member');
        expect(roleDetail.json().proposal.payload.content).toContain('admin');
        const beforeRole = dbCtx.sqlite.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ctx.workspaceId, editorUser.user.id) as { role: string };
        expect(beforeRole.role).toBe('editor');

        const approveRole = await app.inject({
          method: 'POST',
          url: `/api/v1/ai/proposals/${rolePropId}/approve`,
          headers: { cookie: owner.cookieHeader },
        });
        expect(approveRole.statusCode).toBe(200);
        const afterRole = dbCtx.sqlite.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(ctx.workspaceId, editorUser.user.id) as { role: string };
        expect(afterRole.role).toBe('admin');

        // 3. Permissions re-checked at approval time: admin creates an editor invite proposal,
        // then gets demoted to viewer before clicking Approve -> approval MUST fail 403!
        const adminConvRes = await app.inject({
          method: 'POST',
          url: '/api/v1/ai/conversations',
          headers: { cookie: adminUser.cookieHeader },
          payload: { workspaceId: owner.workspace.id },
        });
        const adminCtx: ToolContext = {
          dbCtx,
          userId: adminUser.user.id,
          workspaceId: owner.workspace.id,
          conversationId: adminConvRes.json().conversation.id,
        };
        const adminInv = await executeTool('manage_invites', { action: 'create', email: 'demoted@example.test', role: 'viewer' }, adminCtx);
        expect(adminInv.success).toBe(true);
        const demotedPropId = (adminInv.result as any).proposalId as string;
        // Demote adminUser to viewer before approval
        dbCtx.sqlite.prepare("UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?").run(owner.workspace.id, adminUser.user.id);
        const deniedApprove = await app.inject({
          method: 'POST',
          url: `/api/v1/ai/proposals/${demotedPropId}/approve`,
          headers: { cookie: adminUser.cookieHeader },
        });
        expect(deniedApprove.statusCode).toBe(403);
      } finally {
        await teardownApp();
      }
    });

    it('withholds titles, tags, and reminder locations of ungranted current_only notes and emits browser-only grant_request', async () => {
      const { owner, conversationId, ctx, emitted } = await setupApp();
      try {
        await app.inject({
          method: 'POST',
          url: '/api/v1/ai/providers',
          headers: { cookie: owner.cookieHeader },
          payload: { provider: 'deepseek', label: 'Mock', modelId: 'mock-model', apiKey: 'sk-mock-meta-1234' },
        });
        const created = await app.inject({
          method: 'POST',
          url: '/api/v1/memos',
          headers: { cookie: owner.cookieHeader },
          payload: {
            workspaceId: owner.workspace.id,
            title: 'SECRET-SALARY-TITLE',
            content: 'Confidential salary details',
            tags: ['secret-hr-tag'],
            reminderTime: Date.now() + 3_600_000,
            reminderLocation: 'SECRET-BOARDROOM-42',
          },
        });
        const memoId = created.json().memo.id as string;

        const listed = JSON.stringify((await executeTool('list_notes', {}, ctx)).result);
        const searched = JSON.stringify((await executeTool('search_notes', { query: 'salary' }, ctx)).result);
        const cal = JSON.stringify((await executeTool('get_calendar_schedule', {}, ctx)).result);
        const expJson = JSON.stringify((await executeTool('export_data', { format: 'workspace_json' }, ctx)).result);
        const expIcs = JSON.stringify((await executeTool('export_data', { format: 'calendar_ics' }, ctx)).result);
        const acts = JSON.stringify((await executeTool('manage_workspaces', { action: 'activities' }, ctx)).result);

        for (const payload of [listed, searched, cal, expJson, expIcs, acts]) {
          expect(payload).not.toContain('SECRET-SALARY-TITLE');
          expect(payload).not.toContain('secret-hr-tag');
          expect(payload).not.toContain('SECRET-BOARDROOM-42');
        }

        // Direct read_note denial emits a browser-only grant_request UI event
        const deniedRead = await executeTool('read_note', { memoId }, ctx);
        expect(deniedRead.success).toBe(false);
        expect(emitted.some((e) => e.event === 'grant_request' && (e.data as any).memoId === memoId)).toBe(true);

        // End-to-end chat: provider never sees the title/content, while assistant message metadata carries grantRequests
        mock.behavior = { toolCall: { name: 'read_note', args: { memoId } } };
        const sendRes = await app.inject({
          method: 'POST',
          url: `/api/v1/ai/conversations/${conversationId}/messages`,
          headers: { cookie: owner.cookieHeader },
          payload: { content: '__TOOL__ read my salary note', fullControl: false },
        });
        expect(sendRes.statusCode).toBe(202);
        await waitForRequest(app, owner.cookieHeader, sendRes.json().request.id);
        const providerBodies = (await mock.getRecorded()).map((r) => r.body).join('\n');
        expect(providerBodies).not.toContain('SECRET-SALARY-TITLE');
        expect(providerBodies).not.toContain('Confidential salary details');

        const convDetail = await app.inject({
          method: 'GET',
          url: `/api/v1/ai/conversations/${conversationId}`,
          headers: { cookie: owner.cookieHeader },
        });
        const assistant = convDetail.json().messages.at(-1);
        expect(assistant.meta?.grantRequests).toEqual([
          { memoId, workspaceId: owner.workspace.id, title: 'SECRET-SALARY-TITLE' },
        ]);
      } finally {
        await teardownApp();
      }
    });
  });
});
