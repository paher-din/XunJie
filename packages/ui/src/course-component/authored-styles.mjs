// Authoring layer foundation styles aligned with DESIGN.md and tokens.css.
export const authoredStyles = `
:root[data-theme='light'] { color-scheme: light; }
:root {
  --canvas: var(--paper);
  --hover: var(--hover-bg);
  --chip: var(--chip-bg);
  --tint: var(--accent-soft);
  --ease-s: cubic-bezier(0.3, 1, 0.35, 1);
  --ease-b: cubic-bezier(0.34, 1.56, 0.64, 1);
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --mono: var(--font-mono);
}

body {
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  caret-color: var(--accent);
  accent-color: var(--accent);
}
::selection { background: var(--accent-soft); color: var(--ink); }

* {
  scrollbar-width: thin;
  scrollbar-color: var(--scroll-thumb) transparent;
}
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb {
  background: var(--scroll-thumb);
  border-radius: 99px;
  border: 3px solid transparent;
  background-clip: padding-box;
}
::-webkit-scrollbar-thumb:hover { background: var(--scroll-thumb-hover); }
::-webkit-scrollbar-corner { background: transparent; }

textarea.st-input {
  height: auto;
  min-height: 88px;
  padding: 10px 12px;
  line-height: 1.6;
  resize: vertical;
}
select.st-input { cursor: pointer; }
fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
legend { padding: 0; margin-bottom: 8px; font-size: 13px; font-weight: 600; color: var(--ink-soft); }
label { font-size: 13px; color: var(--ink-soft); }

/* ── Official button roles & state transitions (DESIGN.md) ── */
.primary, .outline, .ghost, .chip, .seg, .choice {
  transition:
    background-color 150ms var(--ease-s),
    border-color 150ms var(--ease-s),
    color 150ms var(--ease-s),
    box-shadow 150ms var(--ease-s);
}
.primary:hover:not(:disabled) {
  background: var(--primary-hover);
  filter: none;
}
.outline:hover:not(:disabled) {
  background: var(--hover-bg);
  border-color: var(--line-strong);
  color: var(--ink);
  filter: none;
}
.outline:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected),
.outline:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected):hover {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent-deep);
  filter: none;
}

.ghost {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--control-radius);
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}
.ghost:hover:not(:disabled) {
  background: var(--chip-bg);
  color: var(--ink);
  filter: none;
}
.ghost:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected),
.ghost:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected):hover {
  background: var(--accent-soft);
  border-color: transparent;
  color: var(--accent-deep);
  filter: none;
}

.chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: var(--tag-radius);
  background: var(--chip-bg);
  color: var(--ink-soft);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.chip:hover:not(:disabled) {
  border-color: var(--line-strong);
  color: var(--ink);
  filter: none;
}
.chip:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected),
.chip:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected):hover {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent-deep);
  filter: none;
}

.xj-seg {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  max-width: 100%;
  padding: 3px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--chip-bg);
}
.seg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--tag-radius);
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}
.seg:hover:not(:disabled) {
  color: var(--ink);
  filter: none;
}
.seg:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected),
.seg:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected):hover {
  background: var(--chip-on);
  border-color: transparent;
  color: var(--ink);
  box-shadow: var(--shadow-control);
  filter: none;
}

.choice {
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  height: auto;
  padding: 10px 14px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--paper);
  color: var(--ink);
  font-size: 15px;
  font-weight: 400;
  line-height: 1.5;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
}
.choice:hover:not(:disabled) {
  background: var(--hover-bg);
  border-color: var(--line-strong);
  filter: none;
}
.choice:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected),
.choice:is([aria-pressed='true'], [aria-selected='true'], [aria-checked='true'], .is-active, .is-selected):hover {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--ink);
  filter: none;
}

/* ── Compositional layout, surface, prose, badge, table & metric primitives ── */
.xj-header {
  padding-bottom: 16px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--line);
}
.xj-header h1 { margin-top: 0; }
.xj-lead {
  margin-top: 6px;
  max-width: 66ch;
  font-size: 13px;
  line-height: 1.6;
  color: var(--muted);
}

.xj-split {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(260px, 1fr);
  gap: 20px;
  align-items: start;
}
.xj-split > * { min-width: 0; }

.xj-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.xj-stack-sm { gap: 10px; }
.xj-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.xj-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.xj-surface {
  min-width: 0;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: var(--panel-radius);
  background: var(--paper);
  box-shadow: var(--panel-shadow);
}
.xj-inset {
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--sunken);
}

.xj-divider {
  border: 0;
  height: 1px;
  margin: 16px 0;
  background: var(--line);
}
.xj-divider--dashed {
  background: repeating-linear-gradient(90deg, var(--line-strong) 0 4px, transparent 4px 9px);
}

.xj-prose {
  max-width: 68ch;
  font-size: 15px;
  line-height: 1.75;
  color: var(--ink);
}
.xj-prose > * + * { margin-top: 12px; }
.xj-prose blockquote {
  margin: 12px 0;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--sunken);
  color: var(--ink-soft);
}
.xj-prose mark {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--tint-amber-bg);
  color: var(--ink);
}

.xj-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--tag-radius);
  background: var(--chip-bg);
  color: var(--ink-soft);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.xj-badge--info { background: var(--status-progress-bg); color: var(--status-progress-fg); }
.xj-badge--ok { background: var(--status-done-bg); color: var(--status-done-fg); }
.xj-badge--warn { background: var(--status-pending-bg); color: var(--status-pending-fg); }
.xj-badge--danger { background: var(--status-overdue-bg); color: var(--status-overdue-fg); }

.xj-tag--blue { background: var(--tag-blue-bg); color: var(--tag-blue-fg); border: 1px solid var(--tag-blue-line); }
.xj-tag--teal { background: var(--tag-teal-bg); color: var(--tag-teal-fg); border: 1px solid var(--tag-teal-line); }
.xj-tag--green { background: var(--tag-green-bg); color: var(--tag-green-fg); border: 1px solid var(--tag-green-line); }
.xj-tag--amber { background: var(--tag-amber-bg); color: var(--tag-amber-fg); border: 1px solid var(--tag-amber-line); }
.xj-tag--rose { background: var(--tag-rose-bg); color: var(--tag-rose-fg); border: 1px solid var(--tag-rose-line); }
.xj-tag--violet { background: var(--tag-violet-bg); color: var(--tag-violet-fg); border: 1px solid var(--tag-violet-line); }

.xj-callout {
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--sunken);
  color: var(--ink-soft);
  font-size: 13px;
  line-height: 1.6;
}
.xj-callout--info { background: var(--tint-blue-bg); color: var(--tint-blue-fg); border-color: var(--tint-blue-line); }
.xj-callout--ok { background: var(--tint-green-bg); color: var(--tint-green-fg); border-color: var(--tint-green-line); }
.xj-callout--warn { background: var(--tint-amber-bg); color: var(--tint-amber-fg); border-color: var(--tint-amber-line); }
.xj-callout--danger { background: var(--tint-rose-bg); color: var(--tint-rose-fg); border-color: var(--tint-rose-line); }

.xj-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--paper);
}
.xj-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ink);
}
.xj-table th,
.xj-table td {
  padding: 8px 12px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}
.xj-table th {
  font-weight: 500;
  color: var(--muted);
  background: var(--sunken);
  white-space: nowrap;
}
.xj-table tbody tr:last-child td { border-bottom: 0; }
.xj-table .is-num {
  text-align: right;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.xj-mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.xj-metric {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.xj-metric-label {
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
}
.xj-metric-value {
  font-family: var(--font-mono);
  font-size: 28px;
  font-weight: 600;
  line-height: 1.1;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 680px) {
  .xj-split { grid-template-columns: minmax(0, 1fr); gap: 16px; }
}
@media (max-width: 520px) {
  main { padding: 14px; }
  .xj-surface { padding: 16px; }
  .xj-header { padding-bottom: 12px; margin-bottom: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
