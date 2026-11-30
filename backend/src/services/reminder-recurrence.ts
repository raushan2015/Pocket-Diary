/**
 * Recurring reminders: how a reminder_time advances after it fires.
 *
 * Recurrence values are stored on memos.reminder_recurrence. 'none'
 * (the default) keeps the original one-shot behavior. Monthly steps
 * preserve the day-of-month and time-of-day in UTC, clamping to the
 * target month's last day (Jan 31 → Feb 28/29 → Mar 31 is NOT
 * preserved; the clamped day sticks, which matches most calendar apps
 * closely enough for a reminder).
 */

export const REMINDER_RECURRENCES = ['none', 'daily', 'weekly', 'monthly'] as const;
export type ReminderRecurrence = (typeof REMINDER_RECURRENCES)[number];

export function isReminderRecurrence(value: unknown): value is ReminderRecurrence {
  return typeof value === 'string' && (REMINDER_RECURRENCES as readonly string[]).includes(value);
}

const DAY_MS = 24 * 60 * 60 * 1000;

function addOneMonth(ms: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  const targetMonth = d.getUTCMonth() + 1;
  const lastDayOfTarget = new Date(Date.UTC(d.getUTCFullYear(), targetMonth + 1, 0)).getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(targetMonth);
  d.setUTCDate(Math.min(day, lastDayOfTarget));
  return d.getTime();
}

function stepOnce(ms: number, recurrence: ReminderRecurrence): number {
  switch (recurrence) {
    case 'daily':
      return ms + DAY_MS;
    case 'weekly':
      return ms + 7 * DAY_MS;
    case 'monthly':
      return addOneMonth(ms);
    default:
      return ms;
  }
}

/**
 * The first occurrence of a recurring reminder strictly after `afterMs`,
 * stepping from `fromMs`. Returns `fromMs` unchanged for 'none'.
 */
export function nextReminderOccurrence(fromMs: number, recurrence: ReminderRecurrence, afterMs: number): number {
  if (recurrence === 'none') return fromMs;
  let next = fromMs;
  let guard = 0;
  while (next <= afterMs && guard < 1000) {
    next = stepOnce(next, recurrence);
    guard++;
  }
  return next;
}
