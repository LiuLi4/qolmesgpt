// Shared by the primary views and the dialogs rendered inside them.
const shapes = {
  projects: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18M9 9v11"/>',
  sources: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 4 16 4 16 0V6M4 12v6c0 4 16 4 16 0v-6"/>',
  approvals: '<path d="m12 2 8 3v6c0 5-4 8-8 11-4-3-8-6-8-11V5z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  refresh: '<path d="M20 9a8 8 0 1 0-.5 7M20 4v5h-5"/>',
  alert: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
} as const;

export function workbenchIcon(name: keyof typeof shapes) {
  return '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+shapes[name]+'</svg>';
}

export const workbenchNavigation = ([
  ["projects", "工作区"], ["sources", "数据源"], ["approvals", "审批与修复"],
] as const).map(([view, label]) =>
  '<button data-view="'+view+'" aria-label="'+label+'" title="'+label+'">'+workbenchIcon(view)+'<span>'+label+'</span></button>'
).join("");

export const workbenchStyles = `
:root {
  --nav-width: 64px;
  --text: #23283a;
  --muted: #59677a;
  --border: #dce1e9;
  --surface: #fff;
  --subtle: #f4f6fa;
  --accent: #4657da;
  --accent-soft: #edf0ff;
  --accent-border: #bec7fa;
  --page-bg: #f7f8fb;
  --font-ui: Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  accent-color: var(--accent);
}
body { background: var(--page-bg); }
.shell { grid-template-columns: var(--nav-width) minmax(0,1fr); }
.sidebar {
  z-index: 3; padding: 0 8px; align-items: center; gap: 16px;
  background: var(--surface); border-color: var(--border);
}
.brand { display: grid; place-items: center; width: 100%; height: 60px; margin: 0; border-bottom: 1px solid var(--border); }
.brand-mark {
  width: 34px; height: 34px; border-radius: 10px; background: var(--accent-soft); color: var(--accent);
}
.brand-mark svg { width: 25px; height: 25px; }
.nav { display: grid; gap: 9px; }
.nav button {
  display: grid; place-items: center; width: 42px; height: 42px; padding: 0; border-radius: 10px;
  background: transparent; color: var(--muted);
}
.nav button svg { width: 20px; height: 20px; }
.nav button span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.nav button:hover { color: var(--accent); background: var(--subtle); }
.nav button.active { color: var(--accent); background: var(--accent-soft); box-shadow: inset 0 0 0 1px #dce1ff; }
.main, .workspace-rail-open .main { --gutter: clamp(16px, 2.3vw, 36px); padding: 0 var(--gutter) 32px; }
.topbar {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; min-height: 60px;
  gap: 8px 16px; margin: 0 calc(0px - var(--gutter)) 20px; padding: 10px var(--gutter);
  background: var(--surface); border-bottom: 1px solid var(--border);
}
.topbar .workspace-context { flex: 1 1 auto; display: flex; align-items: center; gap: 12px; }
.product-name { font-size: 15px; font-weight: 700; letter-spacing: -.035em; line-height: 1.2; white-space: nowrap; margin: 0; }
.topbar .workspace-context h2 {
  min-width: 0; margin: 0; padding-left: 12px; border-left: 1px solid var(--border);
  color: var(--muted); font-size: 13px; line-height: 1.45; overflow-wrap: anywhere;
}
.workspace-context .context-selectors:has(.workspace-switcher:only-child) { display: none; }
.top-actions { gap: 8px; }
.top-actions svg { width: 15px; height: 15px; }
.button, .topbar .button {
  border-color: #cbd2de; border-radius: 7px; padding: 6px 12px; height: auto;
  min-height: 34px; font-size: 13px; font-weight: 550; line-height: 1.4;
}
.button:hover:not(:disabled) { border-color: #aab5c9; background: #f3f5fa; }
.button.primary { border-color: var(--accent); background: var(--accent); color: #fff; }
.button.primary:hover:not(:disabled) { border-color: #3545c2; background: #3545c2; }
.button:disabled { opacity: .55; }
:focus-visible, button:focus-visible, a:focus-visible, summary:focus-visible,
.field input:focus, .field select:focus { outline: 2px solid var(--accent); outline-offset: 2px; }
.switch-track { background: #a2aabd; }
.automation-toggle[aria-checked="true"] .switch-track, .progress i { background: var(--accent); }
.card, .workspace-card {
  background: var(--surface); border-color: var(--border); border-radius: 10px;
  box-shadow: 0 1px 3px rgb(40 55 86 / 4%);
}
.card, .workspace-card { padding: 20px; }
.section-title { gap: 12px; margin-bottom: 15px; }
.section-title h3, .workspace-card h4 { font-size: 15px; }
.stats { gap: 12px; }
.stat-label { display: flex; align-items: center; gap: 9px; font-weight: 600; color: var(--muted); }
.stat-symbol { width: 27px; height: 27px; display: grid; place-items: center; border-radius: 7px; background: var(--accent-soft); color: var(--accent); }
.stat-symbol svg { width: 15px; height: 15px; }
.stats .card:nth-child(2) .stat-symbol { background: #e4f4f1; color: #27736a; }
.stats .card:nth-child(3) .stat-symbol { background: #fff1dc; color: #996018; }
.stats .card:nth-child(4) .stat-symbol { background: #fce9ed; color: #ae4759; }
.stat-value { line-height: 1.15; font-size: 29px; letter-spacing: -.04em; }
.row.head { color: var(--muted); background: var(--subtle); border-radius: 5px; }
.row { padding: 10px 8px; }
.status { background: var(--accent-soft); color: #3f4fac; border-color: #d5dbfb; font-size: 11px; }
.status.ok, .status[data-state="VERIFIED"] { color: #1b6755; background: #e7f5ef; border: 1px solid #bddfce; }
.status.warn, .status[data-state="AWAITING_APPROVAL"] { color: #815317; background: #fff3dd; border: 1px solid #eed6aa; }
.status.bad, .status[data-state="FAILED"] { color: #98364a; background: #fff0f2; border: 1px solid #ecc8cf; }
button[aria-pressed="true"] { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent); }
.notice { border-color: #d8dffa; background: #f1f4ff; color: #36467b; }
.notice[data-state="error"] { border-color: #ecc8cf; background: #fff0f2; color: #98364a; }
.notice[data-state="success"] { border-color: #bddfce; background: #e7f5ef; color: #1b6755; }
.field input, .field select {
  min-height: 36px; padding: 7px 10px; border: 1px solid #cbd2de; border-radius: 6px; background: var(--surface);
}
.workspace-dialog { border-radius: 12px; box-shadow: 0 18px 70px rgb(37 48 80 / 18%); }
.workspace-dialog::backdrop { background: rgb(33 42 72 / 28%); }
.task-conclusion { font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; }
.task-conclusion p, #task-detail-content { white-space: pre-line; }
.task-conclusion p { margin: 0; }
.task-conclusion h5 { margin: 0 0 6px; color: var(--text); font-size: 14px; }
.task-conclusion section + section { margin-top: 18px; }
.conclusion-summary { background: var(--accent-soft); border-radius: 8px; padding: 12px 14px; }
.conclusion-summary header { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
.conclusion-summary h5 { margin: 0 auto 0 0; }
.conclusion-summary header span { color: var(--muted); font-size: 12px; }
.conclusion-summary header .evidence-warning { padding: 1px 6px; border-radius: 4px; background: #fff1d6; color: #795019; }
.task-conclusion dl { display: grid; grid-template-columns: auto minmax(0,1fr); gap: 4px 10px; margin: 10px 0 0; }
.task-conclusion dt, .task-conclusion details p { color: var(--muted); }
.task-conclusion dd { margin: 0; }
.task-conclusion details { margin-top: 14px; border-top: 1px solid var(--border); padding-top: 10px; }
.task-conclusion summary { cursor: pointer; font-weight: 600; }
.task-conclusion ul { padding-left: 18px; margin: 8px 0 0; }
.task-conclusion li + li { margin-top: 8px; }
.task-conclusion details p.read-error { color: #96374a; }
.task-list { container-type: inline-size; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
.task-list ul { list-style: none; margin: 0; padding: 0; }
.task-list li + li { border-top: 1px solid var(--border); }
.error-task-group { margin: 0 16px 12px 28px; padding-left: 12px; border-left: 2px solid var(--border); }
.error-task-group small,.error-task-link span { color: var(--muted); font-size: 12px; }
.error-task-link { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; width: 100%; padding: 7px 0; text-align: left; border: 0; background: transparent; color: var(--accent); cursor: pointer; }
.error-task-link strong,#error-task-heading { overflow-wrap: anywhere; }
.error-task-link span { flex-shrink: 0; }
#error-task-dialog { max-height: 85vh; overflow: auto; }
#error-task-body pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.task-row, .task-columns {
  display: grid; grid-template-columns: minmax(0,1fr) 64px 120px 145px;
  align-items: center; gap: 12px; padding: 12px 16px;
}
.task-columns { border-radius: 10px 10px 0 0; background: var(--subtle); color: var(--muted); font-size: 12px; }
.task-row { width: 100%; border: 0; background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.task-row:hover, .task-row:focus-visible { background: var(--accent-soft); }
.task-row:focus-visible { outline-offset: -2px; }
.task-subject { display: grid; gap: 3px; min-width: 0; }
.task-subject strong, .task-subject small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-subject strong { font-size: 14px; }
.task-subject small, .task-time, .task-counts { font-size: 12px; color: var(--muted); }
.task-row .status { justify-self: start; }
@container (max-width: 640px) {
  .task-columns { display: none; }
  .task-row { grid-template-columns: minmax(0,1fr) auto; gap: 5px 10px; padding: 12px; }
  .task-time, .task-row .status { justify-self: end; }
}
@media (min-width: 741px) and (max-width: 900px) {
  .shell.workspace-rail-open { grid-template-rows: auto 1fr; }
  .workspace-rail-open .sidebar { grid-row: 1 / 3; }
  .workspace-rail-open .workspace-rail, .workspace-rail-open .main { grid-column: 2; }
}
@media (max-width: 740px) {
  .task-detail-pane[aria-labelledby="task-result-title"] { order: -1; }
  .shell, .shell.workspace-rail-open { display: block; }
  .sidebar {
    position: static; flex-direction: row; justify-content: flex-start; height: auto; gap: 10px;
    padding: 5px 12px; border-right: 0; border-bottom: 1px solid var(--border);
  }
  .brand { border: 0; padding: 0; height: auto; width: 34px; }
  .nav { flex: 1; display: flex; justify-content: space-evenly; gap: 2px; }
  .nav button { width: auto; min-width: 46px; height: auto; padding: 4px 6px; gap: 3px; }
  .nav button span { position: static; width: auto; height: auto; clip-path: none; font-size: 10px; line-height: 1.3; }
  .nav button svg { width: 17px; height: 17px; }
  .main, .workspace-rail-open .main { --gutter: 12px; }
  .topbar { gap: 8px; margin-bottom: 12px; }
  .top-actions { justify-content: flex-start; width: auto; margin: 0; }
  .card, .workspace-card { padding: 15px; }
  .stats { gap: 8px; }
  .stat-label { gap: 6px; }
  .stat-value { font-size: 25px; }
  .field input, .field select { font-size: 16px; }
}
`;
