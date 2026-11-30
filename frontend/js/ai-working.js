/**
 * Pocket Diary AI — "working" indicator for the chat drawer.
 *
 * Why this exists (2026-11-30): when a task was assigned to the AI, the
 * chat looked stuck. The old typing dots were only shown on reconnect,
 * the streaming bubble starts out empty, and the backend's activity
 * events (`status`, `tool` — emitted while it searches, reads and writes
 * notes) were ignored by the UI. During a Full Control note task the
 * model can work for tens of seconds before the first text delta, so
 * the user saw nothing move at all.
 *
 * This module owns the single working indicator in the message list:
 * animated dots + a live status label (what the AI is doing right now)
 * + an elapsed timer, so a long task visibly keeps working instead of
 * looking frozen. It never touches the network and holds no state
 * beyond the indicator element and its timer.
 */

const TOOL_LABELS = {
  search_notes: 'Searching your notes',
  read_note: 'Reading a note',
  create_note: 'Creating a note',
  update_note: 'Updating a note',
  list_workspaces: 'Listing workspaces',
  list_folders: 'Listing folders',
  list_categories: 'Listing categories',
  web_search: 'Searching the web',
  fetch_url: 'Fetching a page',
};

/** Human phrase for a backend tool name, e.g. `create_note` → "Creating a note". */
export function friendlyToolName(name) {
  if (!name) return '';
  if (TOOL_LABELS[name]) return TOOL_LABELS[name];
  const words = String(name).replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

let timerId = null;
let startedAt = 0;

function formatElapsed(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}m ${seconds}s`;
}

function indicatorEl() {
  return document.getElementById('ai-typing-indicator');
}

function stopTimer() {
  if (timerId !== null) {
    clearInterval(timerId);
    timerId = null;
  }
}

function startTimer() {
  stopTimer();
  startedAt = Date.now();
  timerId = setInterval(() => {
    const elapsed = indicatorEl()?.querySelector('.ai-working-elapsed');
    if (!elapsed) {
      stopTimer();
      return;
    }
    elapsed.textContent = formatElapsed(Date.now() - startedAt);
  }, 1000);
}

/**
 * Show the working indicator inside `container` (the AI message list),
 * or refresh its label if it is already visible. The elapsed timer keeps
 * running from the first show, so tool updates don't reset the clock.
 */
export function showWorking(container, label) {
  if (!container) return;
  const existing = indicatorEl();
  if (existing) {
    if (label) updateWorking(label);
    return;
  }
  const el = document.createElement('div');
  el.className = 'ai-typing ai-working';
  el.id = 'ai-typing-indicator';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');

  const dots = document.createElement('span');
  dots.className = 'ai-working-dots';
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 3; i += 1) dots.appendChild(document.createElement('span'));

  const labelEl = document.createElement('span');
  labelEl.className = 'ai-working-label';
  labelEl.textContent = label || '';

  const elapsedEl = document.createElement('span');
  elapsedEl.className = 'ai-working-elapsed';
  elapsedEl.textContent = '0s';

  el.appendChild(dots);
  el.appendChild(labelEl);
  el.appendChild(elapsedEl);
  container.appendChild(el);
  startTimer();
}

/** Change the status label of the visible working indicator, if any. */
export function updateWorking(label) {
  const labelEl = indicatorEl()?.querySelector('.ai-working-label');
  if (labelEl && label) labelEl.textContent = label;
}

/** Remove the working indicator and stop its timer. */
export function hideWorking() {
  stopTimer();
  indicatorEl()?.remove();
}
