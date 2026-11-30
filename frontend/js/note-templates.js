/**
 * Note templates.
 *
 * One-click starting points for common notes (meetings, shopping,
 * journaling, project plans). Templates are plain payload builders so
 * they can be offered from anywhere — today the command palette lists
 * them; the payload shape matches quick capture's createMemo call.
 */

import { api } from './api.js';
import { state } from './state.js';
import { navigateTo } from './navigation.js';
import { showToast } from './utils.js';

function todayLong() {
  return new Date().toLocaleDateString(undefined, {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });
}

function checklistItems(texts) {
  return texts.map((text, i) => ({ id: `tpl-${Date.now()}-${i}`, text, checked: false }));
}

export const NOTE_TEMPLATES = [
  {
    key: 'meeting',
    icon: '🗓',
    label: 'Meeting notes',
    build: () => ({
      title: `Meeting notes – ${todayLong()}`,
      noteType: 'text',
      content: [
        '## Attendees',
        '- ',
        '',
        '## Agenda',
        '- ',
        '',
        '## Notes',
        '',
        '',
        '## Action items',
        '- [ ] ',
        '',
      ].join('\n'),
      checklistData: null,
    }),
  },
  {
    key: 'shopping',
    icon: '🛒',
    label: 'Shopping list',
    build: () => ({
      title: 'Shopping list',
      noteType: 'checklist',
      content: '',
      checklistData: checklistItems(['Milk', 'Eggs', 'Bread', 'Rice', 'Vegetables']),
    }),
  },
  {
    key: 'journal',
    icon: '📓',
    label: 'Daily journal',
    build: () => ({
      title: todayLong(),
      noteType: 'text',
      content: [
        '## Today',
        '',
        '',
        '## Grateful for',
        '- ',
        '',
        '## Tomorrow',
        '- ',
        '',
      ].join('\n'),
      checklistData: null,
    }),
  },
  {
    key: 'project',
    icon: '🚀',
    label: 'Project plan',
    build: () => ({
      title: 'Project plan',
      noteType: 'checklist',
      content: 'Goal:\n\n',
      checklistData: checklistItems([
        'Define the goal',
        'Research & references',
        'Plan milestones',
        'Build the first version',
        'Test everything',
        'Ship it',
      ]),
    }),
  },
  {
    key: 'blank-checklist',
    icon: '☑',
    label: 'Blank checklist',
    build: () => ({
      title: '',
      noteType: 'checklist',
      content: '',
      checklistData: checklistItems(['']),
    }),
  },
];

export async function createNoteFromTemplate(key) {
  const template = NOTE_TEMPLATES.find((tpl) => tpl.key === key);
  const activeWs = state.get('activeWorkspace');
  if (!template || !activeWs?.id) {
    showToast('Select a workspace first', 'error');
    return;
  }
  const built = template.build();
  try {
    const res = await api.createMemo({
      workspaceId: activeWs.id,
      title: built.title,
      content: built.content || '',
      noteType: built.noteType,
      checklistData: built.checklistData,
      linkPreviews: [],
      reminderTime: null,
      color: 'default',
      theme: 'none',
      isPinned: false,
      isArchived: false,
      tags: [],
      categoryId: null,
      folderId: null,
      priority: 'medium',
      status: 'pending',
    });
    if (res?.memo) {
      showToast('Note created from template', 'success', 1600);
      navigateTo('editor', { memo: res.memo });
    }
  } catch {
    showToast('Failed to create note from template', 'error');
  }
}
