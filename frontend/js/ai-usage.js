/**
 * AI token usage card for the AI Settings dialog.
 *
 * Reads GET /api/v1/ai/usage (aggregated from assistant-message
 * metadata) and renders totals, a per-day bar strip, and per-model
 * rows for the last 30 days. Providers that do not report usage
 * simply contribute requests with zero tokens.
 */

import { api } from './api.js';

function fmt(n) {
  return Number(n || 0).toLocaleString();
}

export async function renderAiUsage() {
  const container = document.getElementById('ai-usage-section');
  if (!container) return;
  container.innerHTML = '<p class="ai-usage-loading">Loading usage…</p>';
  try {
    const usage = await api.request('/api/v1/ai/usage?days=30');
    const totals = usage.totals || { requests: 0, inputTokens: 0, outputTokens: 0 };
    const byDay = usage.byDay || [];
    const byModel = usage.byModel || [];
    const maxDay = Math.max(1, ...byDay.map((d) => (d.inputTokens || 0) + (d.outputTokens || 0)));

    const bars = byDay.map((d) => {
      const total = (d.inputTokens || 0) + (d.outputTokens || 0);
      const height = Math.max(4, Math.round((total / maxDay) * 44));
      return `<span class="ai-usage-bar" style="height:${height}px" title="${d.day}: ${fmt(total)} tokens · ${d.requests} replies"></span>`;
    }).join('');

    const modelRows = byModel.map((m) => `
      <div class="ai-usage-model-row">
        <span class="ai-usage-model-name">${m.provider} · ${m.model}</span>
        <span class="ai-usage-model-nums">${fmt(m.inputTokens)} in · ${fmt(m.outputTokens)} out · ${fmt(m.requests)} replies</span>
      </div>`).join('');

    container.innerHTML = `
      <div class="ai-usage-head">
        <span class="ai-usage-title">Token usage — last 30 days</span>
        <span class="ai-usage-total">${fmt(totals.inputTokens + totals.outputTokens)} tokens</span>
      </div>
      <div class="ai-usage-summary">${fmt(totals.inputTokens)} input · ${fmt(totals.outputTokens)} output · ${fmt(totals.requests)} AI replies</div>
      ${byDay.length ? `<div class="ai-usage-bars">${bars}</div>` : '<p class="ai-usage-loading">No AI replies in this period.</p>'}
      ${modelRows}`;
  } catch {
    container.innerHTML = '<p class="ai-usage-loading">Usage unavailable right now.</p>';
  }
}
