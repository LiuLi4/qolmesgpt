import { taskFilters } from "./task-filters.js";
import { workbenchIcon, workbenchNavigation, workbenchStyles } from "./workbench.js";
import { createSharedSources, logSourceName, sharedSourceEditor, sharedSourcesStyles } from "./shared-sources.js";
import { designerStyles, workspaceRail, designerMarkup, designerScript } from "./workspace-designer.js";
const logoSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none"><circle cx="14" cy="14" r="10" stroke="currentColor" stroke-width="3"/><path d="m21.5 21.5 6 6M8 15h4l2-5 3 9 2-4h2" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export const page = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>QolmesGPT 控制室</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(logoSvg.replaceAll("currentColor", "#4657da"))}" />
<style>
:root{font-family:var(--font-ui);font-size:14px;line-height:1.6;color:var(--text);background:var(--surface);color-scheme:light;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;min-height:100vh;background:var(--surface)}button,input,select,textarea{font:inherit;color:inherit}button{cursor:pointer}button:disabled{cursor:default;opacity:.55}button:focus-visible,summary:focus-visible,a:focus-visible{outline:2px solid var(--text);outline-offset:3px}h1,h2,h3,p{margin-top:0}h1,h2,h3{line-height:1.3;text-wrap:balance}small{font-size:12px;line-height:1.6;color:var(--muted)}.muted{color:var(--muted);text-wrap:pretty}
.shell{display:grid;min-height:100vh}.sidebar{position:sticky;top:0;height:100vh;display:flex;flex-direction:column;border-right:1px solid var(--border)}.brand-mark{display:grid;place-items:center}.nav button{border:0;font:inherit}
.main{padding:32px 36px 56px;max-width:1600px;width:100%;min-width:0}.topbar{display:flex;justify-content:space-between;align-items:center;gap:24px;margin-bottom:32px}.topbar .top-actions{align-self:center}.topbar .button,.topbar .pill,.workspace-switcher select{height:44px;min-height:44px}.topbar .pill{border-radius:8px}.workspace-switcher select{font-size:16px}.eyebrow{font-size:12px;font-weight:600;letter-spacing:.06em;color:var(--muted)}.topbar h2{font-size:28px;margin:8px 0 10px;letter-spacing:-.02em}.topbar .muted{max-width:58ch}.top-actions{display:flex;gap:10px;align-items:center;flex-shrink:0}.pill{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--border);border-radius:999px;padding:6px 10px;font-size:12px;white-space:nowrap}.dot{width:6px;height:6px;border-radius:50%;background:var(--text)}
.button{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #d4d4d4;background:var(--surface);border-radius:8px;padding:9px 14px;min-height:40px;white-space:nowrap;transition:background-color .15s,transform .12s}.button:hover:not(:disabled){background:#f2f2f2}.button:active:not(:disabled){transform:scale(.96)}.button.primary{border-color:var(--text);font-weight:600;background:var(--subtle)}.button.ghost{background:var(--surface)}.icon-button{padding:8px 12px;min-width:40px;font-size:18px}.toolbar{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.grid{display:grid;gap:16px}.stats{grid-template-columns:repeat(4,minmax(0,1fr));margin-bottom:20px}.card{border:1px solid var(--border);background:var(--surface);border-radius:12px;padding:24px}.stat-label,.stat-note{font-size:12px;color:var(--muted)}.stat-value{font-size:30px;line-height:1.3;font-weight:600;margin:12px 0 6px;font-variant-numeric:tabular-nums}.columns{grid-template-columns:1.35fr .9fr}.section-title{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:20px}.section-title h3{font-size:16px;margin:0}.section-title span{font-size:12px;color:var(--muted)}.table{display:grid;gap:2px}.row{display:grid;grid-template-columns:1.15fr .85fr .7fr;gap:12px;align-items:center;padding:14px 0;border-bottom:1px solid var(--border);font-size:13px;overflow-wrap:anywhere}.row:last-child{border-bottom:0}.row.head{color:var(--muted);font-size:12px;padding-top:0}.status{display:inline-flex;justify-content:center;align-items:center;border:1px solid #d4d4d4;background:var(--subtle);border-radius:999px;padding:3px 9px;font-size:12px;width:max-content;white-space:nowrap}.status.bad{border-style:dashed}.status.warn{border-color:#a3a3a3}.status.ok{border-color:#a3a3a3}.timeline{display:grid;gap:16px}.timeline-item{display:grid;grid-template-columns:10px 1fr;gap:11px}.timeline-dot{width:7px;height:7px;border-radius:50%;margin-top:7px;background:var(--text)}.timeline-item strong{font-size:14px}.timeline-item p{font-size:12px;color:var(--muted);margin:3px 0 0}
.workspace{display:flex;justify-content:space-between;gap:18px;align-items:center;min-width:0}.workspace>div{min-width:0}.workspace+.workspace{margin-top:16px;padding-top:16px;border-top:1px solid var(--border)}.workspace-name{font-size:16px;font-weight:600;overflow-wrap:anywhere}.workspace-meta{font-size:12px;color:var(--muted);margin-top:6px;overflow-wrap:anywhere}.workspace-header{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:20px}.workspace-header h3{font-size:16px;margin:0 0 4px}.workspace-header p{font-size:13px;color:var(--muted);margin:0}.workspace-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,330px),1fr));gap:18px;align-items:start}.workspace-card{border:1px solid var(--border);border-radius:12px;padding:24px;min-width:0;background:var(--surface)}.workspace-card-head{display:flex;gap:12px;justify-content:space-between;align-items:flex-start;margin-bottom:20px}.workspace-card h4{font-size:16px;line-height:1.5;margin:0;overflow-wrap:anywhere}.workspace-card .workspace-facts{display:flex;flex-wrap:wrap;gap:8px 16px;font-size:13px;margin-bottom:18px}.workspace-card .workspace-facts span{color:var(--muted)}.workspace-card .toolbar{margin-top:20px}.repository-list{margin-top:18px;border-top:1px solid var(--border);padding-top:14px}.repository-list summary{cursor:pointer;font-size:13px}.repository-list ul{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:10px}.repository-list li{display:flex;justify-content:space-between;gap:12px;font-size:12px;align-items:flex-start;overflow-wrap:anywhere}.repository-list li>span:first-child{min-width:0}.progress{height:4px;background:var(--border);border-radius:4px;margin-top:10px;overflow:hidden}.progress i{display:block;height:100%;background:var(--text)}
.view{display:none}.view.active{display:block}.source-card{display:grid;grid-template-columns:1fr auto;gap:18px;align-items:center;margin-bottom:8px}.source-logo{width:44px;height:44px;border-radius:10px;display:grid;place-items:center;background:var(--subtle);border:1px solid var(--border);font-weight:600;flex-shrink:0}.source-main{display:flex;gap:14px;align-items:center;min-width:0}.source-title{font-size:16px;font-weight:600}.source-sub{font-size:12px;color:var(--muted);margin-top:4px;overflow-wrap:anywhere}.form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin-top:20px}.field{display:grid;gap:7px;align-content:start;min-width:0}.field label{font-size:13px;font-weight:500}.field input,.field select{width:100%;min-width:0;border:1px solid #d4d4d4;border-radius:8px;background:var(--surface);padding:10px 12px;min-height:44px}.field input:focus,.field select:focus{outline:2px solid var(--text);outline-offset:2px}.field input:disabled,.field select:disabled{background:var(--subtle)}.notice{margin-top:18px;padding:12px 14px;border:1px solid var(--border);border-radius:8px;background:var(--subtle);font-size:13px;overflow-wrap:anywhere}.task-row{display:grid;grid-template-columns:1.1fr 1.8fr .75fr .8fr auto;gap:14px;align-items:center;padding:16px 0;border-bottom:1px solid var(--border);overflow-wrap:anywhere}.task-row:last-child{border:0}.task-id{font-size:13px;font-weight:600}.task-title{font-size:14px}.empty{padding:40px 24px;text-align:center;color:var(--muted);border:1px dashed #d4d4d4;border-radius:12px}.toast{position:fixed;right:24px;bottom:24px;background:var(--surface);border:1px solid var(--border);color:var(--text);padding:12px 16px;border-radius:10px;font-size:13px;box-shadow:0 4px 24px #00000014;opacity:0;pointer-events:none;transition:opacity .15s;max-width:calc(100vw - 48px);z-index:5}.toast.show{opacity:1}
.workspace-dialog{width:min(640px,calc(100vw - 32px));max-height:calc(100dvh - 48px);padding:28px;border:1px solid var(--border);border-radius:16px;background:var(--surface);color:var(--text);box-shadow:0 12px 48px #0000001a;overflow:auto}.workspace-dialog::backdrop{background:#00000040}.dialog-header{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:8px}.dialog-header h2{margin:0;font-size:22px;letter-spacing:-.02em}.dialog-description{font-size:13px;max-width:60ch}.auth-section{padding-top:20px}.auth-section .field+.field{margin-top:18px}.auth-section .toolbar{margin-top:20px}.dialog-footer{display:flex;justify-content:space-between;gap:12px;align-items:center;border-top:1px solid var(--border);padding-top:20px;margin-top:24px}.dialog-footer small{max-width:38ch}.dialog-status{display:flex;gap:10px;align-items:flex-start}.dialog-status[data-state="error"]{border-color:#737373}.dialog-status[data-state="success"]{border-color:var(--text)}.dialog-status[data-state="progress"]::before{content:"";width:14px;height:14px;margin-top:3px;flex-shrink:0;border:2px solid #d4d4d4;border-top-color:var(--text);border-radius:50%;animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
@media(max-width:1150px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.columns{grid-template-columns:1fr}.topbar{flex-wrap:wrap}.top-actions{margin-left:auto}.main{padding:28px}}
@media(max-width:740px){.shell{display:block}.main{padding:24px 16px 40px}.topbar{gap:18px;margin-bottom:24px}.topbar h2{font-size:24px}.top-actions{width:100%;margin:0;flex-wrap:wrap}.top-actions .pill{margin-right:auto}.stats{grid-template-columns:1fr 1fr}.row{grid-template-columns:1.2fr .8fr;gap:8px}.row>*:nth-child(n+3){display:none}.source-card{grid-template-columns:1fr}.form-grid{grid-template-columns:1fr}.field input,.field select{font-size:16px}.card,.workspace-card{padding:20px}.workspace-header{align-items:flex-start}.workspace-grid{grid-template-columns:1fr}.task-row{grid-template-columns:1fr auto}.task-row>*:nth-child(n+3){display:none}.workspace-dialog{padding:20px;max-height:calc(100dvh - 32px)}.dialog-footer{align-items:flex-start;flex-direction:column}.workspace{flex-wrap:wrap}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
.workspace-switcher{min-width:0;max-width:100%}.workspace-switcher label{display:block;font-size:12px;color:var(--muted);margin-bottom:4px}.workspace-switcher select{font:inherit;font-size:22px;font-weight:600;border:1px solid var(--border);border-radius:8px;background:var(--surface);padding:8px 32px 8px 12px;max-width:100%;width:360px;min-height:48px}.topbar .workspace-switcher select{height:44px;min-height:44px;font-size:16px}.workspace-switcher h2{font-size:13px;font-weight:400;color:var(--muted);margin:8px 0 0}.monitor-bar{margin-bottom:28px}.monitor-facts{display:flex;flex-wrap:wrap;gap:8px 24px;font-size:12px;color:var(--muted);margin:12px 0}.recent-logs{margin-top:14px}.log-line{display:grid;grid-template-columns:160px 36px minmax(0,1fr);gap:10px;font-size:12px;padding:10px 0;border-top:1px solid var(--border);overflow-wrap:anywhere}#history-panel{padding-top:20px}button[aria-pressed="true"]{border-color:var(--text);font-weight:600;background:var(--subtle)}@media(max-width:740px){.log-line{grid-template-columns:1fr 36px}.log-line>span:last-child{grid-column:1/-1}.workspace-switcher{width:100%}.workspace-switcher select{width:100%}}

.workspace-context{flex:1;min-width:0}.context-selectors{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}.workspace-context .workspace-switcher{width:auto;min-width:0}.workspace-context .workspace-switcher select{width:100%;height:44px;min-height:44px;font-size:14px}.topbar .workspace-context h2{font-size:13px;font-weight:400;color:var(--muted);margin:8px 0 0}.recent-log-title{font-size:13px;font-weight:600;margin:0 0 8px}.log-storage-note{font-size:12px;margin:0}.monitor-bar .section-title{flex-wrap:wrap;gap:8px}@media(max-width:1150px){.topbar .workspace-context{flex-basis:100%}}@media(max-width:740px){.context-selectors{gap:12px}.workspace-context .workspace-switcher select{font-size:16px}}

.task-detail-dialog{width:min(1280px,calc(100vw - 48px));padding:24px}.task-detail-header{align-items:flex-start}.task-detail-header>div{min-width:0}.task-detail-header h3{font-size:20px;margin:0}.task-detail-id{font-size:12px;color:var(--muted);margin:6px 0 0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}.task-detail-toolbar{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin:20px 0}.task-detail-toolbar p{font-size:12px;white-space:pre-line;margin:0;overflow-wrap:anywhere}.task-detail-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}.task-detail-pane{border:1px solid var(--border);border-radius:10px;min-width:0;overflow:hidden}.task-detail-pane>h4{font-size:14px;margin:0;padding:14px 16px;border-bottom:1px solid var(--border);background:var(--subtle)}.task-pane-content{padding:16px;max-height:calc(100dvh - 280px);overflow:auto;overscroll-behavior:contain}.task-pane-content pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:13px;line-height:1.8;margin:0}.task-pane-content h5{font-size:13px;margin:24px 0 12px}@media(max-width:700px){.task-detail-dialog{width:calc(100vw - 24px);padding:16px}.task-detail-layout{grid-template-columns:1fr}.task-pane-content{max-height:45dvh}.task-detail-toolbar{flex-wrap:wrap}}

.automation-toggle{font-size:12px}.switch-track{display:inline-block;position:relative;width:28px;height:16px;flex-shrink:0;border-radius:10px;background:#d4d4d4;transition:background-color .15s}.switch-track::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;transition:transform .15s}.automation-toggle[aria-checked="true"] .switch-track{background:var(--text)}.automation-toggle[aria-checked="true"] .switch-track::after{transform:translateX(12px)}
${designerStyles}
${sharedSourcesStyles}
.topbar:has(#close-workspace-setup:not([hidden])){flex-wrap:wrap;container-type:inline-size}
.topbar:has(#close-workspace-setup:not([hidden])) .workspace-context{flex-basis:100%}
.top-actions:has(> #close-workspace-setup:not([hidden])){display:grid;grid-template-columns:auto minmax(0,1fr) auto;width:100%}
.top-actions:has(> #close-workspace-setup:not([hidden])) #automation-toggle{justify-self:end}
@container (max-width:440px){
  .top-actions:has(> #close-workspace-setup:not([hidden])) #refresh{grid-column:3;grid-row:1}
  .top-actions:has(> #close-workspace-setup:not([hidden])) #automation-toggle{grid-column:1/-1;grid-row:2}
}
${workbenchStyles}
</style>
</head>
<body>
<div class="shell" id="app-shell">
<aside class="sidebar"><div class="brand" title="QolmesGPT"><div class="brand-mark" aria-hidden="true">${logoSvg}</div></div>
<nav class="nav" aria-label="主导航">${workbenchNavigation}</nav></aside>
${workspaceRail}
<main class="main"><div class="topbar"><div class="workspace-context"><h1 class="product-name" lang="en">QolmesGPT</h1><div class="context-selectors"><div class="workspace-switcher"><label for="active-workspace">当前 Workspace</label><select id="active-workspace" aria-label="切换 Workspace"><option value="">正在加载…</option></select></div></div><h2 id="page-title">运行总览</h2></div>
<div class="top-actions"><button class="button ghost" id="close-workspace-setup" hidden>返回 Workspace</button><button class="button automation-toggle" id="automation-toggle" role="switch" aria-checked="false" aria-label="自动读取日志" title="控制当前 Workspace 的自动日志读取。已入队的任务会继续分析。" disabled><span class="switch-track" aria-hidden="true"></span><span id="automation-label">自动读取日志：加载中</span></button><button class="button ghost" id="refresh">${workbenchIcon("refresh")}刷新数据</button></div></div>
<section class="view active" id="projects"><section class="card workspace-create-page" id="workspace-create-page" hidden aria-labelledby="workspace-create-title">
<div class="dialog-header"><h2 id="workspace-create-title" tabindex="-1">第一步：连接 GitLab</h2></div>
<div id="workspace-gitlab-step"><p class="muted dialog-description" id="workspace-create-description">选择 GitLab Group，包含子 Group 中当前账号可访问的仓库，每个仓库保留独立 checkout。</p>
<div id="workspace-setup"><div class="auth-section"><div class="field"><label for="gitlab-instance">GitLab 实例</label><input id="gitlab-instance" value="http://git.quantgroup.cn" type="url" /><small id="gitlab-transport-hint">当前实例使用 HTTP。Token 和仓库内容会明文传输，请仅在可信内网或 VPN 中连接。</small></div>
<div class="field"><label for="gitlab-auth-method">连接方式</label><select id="gitlab-auth-method"><option value="pat">Personal Access Token（PAT）</option><option value="oauth">OAuth 2.0</option></select></div>
<div class="field" id="gitlab-pat-field"><label for="gitlab-pat">Personal Access Token</label><input id="gitlab-pat" type="password" autocomplete="new-password" /><small>Token 仅发送到当前 QolmesGPT 服务端，并加密保存。</small></div>
<p class="muted dialog-description" id="gitlab-oauth-hint" hidden>将前往 GitLab 完成授权。实例需已配置 OAuth 应用。</p>
<div class="toolbar"><button class="button" id="connect-gitlab">使用 PAT 连接</button></div></div>
<div class="form-grid" id="gitlab-picker" hidden><div class="field"><label for="gitlab-group">GitLab Group（含子 Group）</label><select id="gitlab-group"></select></div></div>
</div>
<div class="notice dialog-status" id="gitlab-result" role="status" aria-live="polite" hidden></div>
<div class="dialog-footer"><small>仓库同步完成后，可继续配置日志数据源。</small><div class="toolbar"><button class="button primary" id="create-workspace" hidden>建立并继续</button></div></div></div>
<div id="workspace-log-step" hidden><div id="wizard-source-slot"></div><div class="dialog-footer"><button class="button primary" id="finish-workspace">完成</button></div></div>
</section>${designerMarkup}<section id="workspace-overview" role="tabpanel" aria-labelledby="workspace-tab-overview"><div class="grid stats"><div class="card"><div class="stat-label"><span class="stat-symbol">${workbenchIcon("projects")}</span>接入项目</div><div class="stat-value" id="stat-projects">—</div><div class="stat-note">当前 Workspace 中的仓库</div></div><div class="card"><div class="stat-label"><span class="stat-symbol">${workbenchIcon("sources")}</span>检测数据源</div><div class="stat-value" id="stat-sources">—</div><div class="stat-note">Aliyun SLS</div></div><div class="card"><div class="stat-label"><span class="stat-symbol">${workbenchIcon("approvals")}</span>待审批修复</div><div class="stat-value" id="stat-approvals">—</div><div class="stat-note">需要 Group Developer 审批</div></div><div class="card"><div class="stat-label"><span class="stat-symbol">${workbenchIcon("alert")}</span>最近 24h 错误</div><div class="stat-value" id="stat-errors">—</div><div class="stat-note">按日志发生时间统计</div></div></div>
<div class="grid columns"><div class="card"><div class="section-title"><h3>项目状态</h3><span>实时同步</span></div><div class="table" id="project-table"></div></div><div class="card"><div class="section-title"><h3>最近活动</h3><span>UTC+8</span></div><div class="timeline" id="activity"></div></div></div></section>
<section id="workspace-sources" hidden aria-label="Workspace 日志数据源"><div id="tab-source-slot"><div class="monitor-bar card" id="source-telemetry"><div class="section-title source-heading"><h3>当前日志实时详情</h3><span id="live-updated" role="status">每 5 秒自动刷新</span><button type="button" class="button primary" id="configure-source" aria-haspopup="dialog" aria-controls="shared-source-editor" disabled>添加日志源</button></div>${sharedSourceEditor}<p class="muted" id="source-list-status" role="status"></p><div class="field source-monitor-select" id="monitor-source-picker" hidden><label for="monitor-source">共享日志源</label><select id="monitor-source" aria-label="切换日志数据源"><option value="">正在加载…</option></select></div><strong id="monitor-source-name" hidden></strong><div id="monitor-source-info" hidden><span class="muted" id="monitor-endpoint"></span><span class="status" id="monitor-source-status"></span><button class="button" id="enable-source" hidden>验证并启用</button><button class="button" id="edit-error-rules" aria-haspopup="dialog">错误筛选规则</button><button class="button ghost" id="delete-source" type="button" disabled>删除日志源</button></div><dialog class="workspace-dialog" id="error-rules-editor" aria-labelledby="error-rules-title">
<form id="error-rules-form"><div class="section-title"><h3 id="error-rules-title">错误筛选规则</h3></div><p class="muted" id="error-rules-source"></p>
<div class="form-grid"><div class="field"><label for="rule-level">最低日志级别</label><input id="rule-level" type="number" step="1" min="0" max="1000" placeholder="留空停用"></div>
<div class="field"><label for="rule-status">最低状态码</label><input id="rule-status" type="number" step="1" min="100" max="599" placeholder="留空停用"></div></div>
<div class="field"><label for="rule-keywords">错误关键词（每行一个）</label><textarea id="rule-keywords" rows="4"></textarea></div>
<div class="field"><label for="rule-ignore">关键词匹配时忽略的短语（每行一个）</label><textarea id="rule-ignore" rows="2" placeholder="例如 failed=0"></textarea></div>
<p class="muted">级别、状态码或关键词满足任一项即判为错误。忽略短语仅从关键词匹配文本中移除。</p>
<p id="rules-error" role="alert"></p><div class="toolbar"><button class="button primary" type="submit" id="save-error-rules">保存规则</button><button class="button" type="button" id="cancel-error-rules">取消</button></div></form></dialog><div id="workspace-monitor" role="status" aria-live="polite">正在加载检测状态…</div><div class="toolbar" style="margin-top:16px"><button class="button ghost" id="view-sls-tasks">查看调查任务</button><button class="button ghost" id="show-history">补查历史日志</button></div><div class="repository-list"><h4 class="recent-log-title">最近一批日志</h4><p class="log-storage-note muted">原始日志保留在阿里云 SLS；错误日志与调查结果保存到系统数据库。此处展示最近一批最多 5 条日志预览，每 5 秒更新。</p><div id="recent-logs" class="recent-logs"></div></div><div id="history-panel" hidden><p class="muted">首次消费从启用时间开始。补查会为指定时间范围内的错误生成任务，并按日志位置去重；单次最多 24 小时。</p><div class="form-grid"><div class="field"><label for="history-from">开始时间（本地时间）</label><input id="history-from" type="datetime-local" /></div><div class="field"><label for="history-to">结束时间（本地时间）</label><input id="history-to" type="datetime-local" /></div></div><div class="toolbar" style="margin-top:16px"><button class="button" id="run-history">开始补查</button><span id="history-result" role="status" aria-live="polite"></span></div></div></div></div></section><div id="workspace-activity" hidden><div class="workspace-header"><div><h3>调查任务</h3><p id="task-count">正在加载任务…</p></div><div class="toolbar"><button class="button" id="filter-all" aria-pressed="true">全部</button>${Object.entries(taskFilters).map(([key, { label }]) => `<button class="button ghost" id="filter-${key}" aria-pressed="false">${label}</button>`).join("")}</div></div><div id="task-list" class="task-list"></div><dialog class="workspace-dialog task-detail-dialog" id="task-detail" aria-labelledby="task-detail-title" aria-describedby="task-detail-id"><div class="section-title task-detail-header"><div><h3 id="task-detail-title">调查详情</h3><p id="task-detail-id" class="task-detail-id"></p></div><button class="button ghost" id="close-task-detail" aria-label="关闭调查详情">关闭</button></div><div class="task-detail-toolbar"><p id="task-detail-meta" class="muted"></p><button class="button" id="retry-investigation">重新调查</button></div><div class="task-detail-layout"><section class="task-detail-pane" aria-labelledby="task-logs-title"><h4 id="task-logs-title">错误日志</h4><div class="task-pane-content"><pre id="task-detail-logs"></pre><h5>同请求上下文与取证状态</h5><pre id="task-context-logs"></pre></div></section><section class="task-detail-pane" aria-labelledby="task-result-title"><h4 id="task-result-title">调查结论</h4><div class="task-pane-content task-conclusion">
<div id="task-detail-content"></div>
<details id="conclusion-code" hidden><summary id="conclusion-code-label">代码与日志依据</summary><ul id="conclusion-code-list"></ul></details>
<details id="conclusion-versions" hidden><summary id="conclusion-version-label">仓库取证记录</summary><p id="conclusion-version-notice"></p><ul id="conclusion-version-list"></ul></details>
</div></section></div></dialog></div></section>
<section class="view" id="approvals"><div class="card"><div class="section-title"><h3>审批与修复</h3><span>单人审批 · Group Developer+</span></div><div class="notice">修复 Worker 只会在人工审批后运行。执行结果会回写任务卡片，并创建 GitLab Merge Request。</div><div id="approval-list" style="margin-top:16px"></div></div></section>
</main></div>

<dialog id="error-task-dialog" class="task-detail-dialog" aria-labelledby="error-task-heading"><div class="section-title"><h3 id="error-task-heading">报错子任务</h3><button class="button" id="close-error-task" type="button">关闭</button></div><div id="error-task-body"></div></dialog>
<div class="toast" id="toast" role="status"></div>
<script>
(function(){
var filterLabels=${JSON.stringify(Object.fromEntries(Object.entries(taskFilters).map(([key, { label }]) => [key, label])))};
var taskFilterKeys=['all'].concat(Object.keys(filterLabels));
var detailTask=null;var retryingTask=null;var automationBusy=false;var currentState={};var activeWorkspaceId='';var monitorSourceId='';var taskFilter='all';var refreshPromise=null;var refreshUrl='';var historyBusy=false;
try{activeWorkspaceId=localStorage.getItem('qolmesgpt-workspace')||''}catch{}
var titles={overview:'运行总览',projects:'运行总览',designer:'仓库设计器',sources:'数据源',tasks:'调查任务',approvals:'审批与修复'};var gitlabConnectionId='';var gitlabGroups=[];var groupWorkspaces=[];var dataSources=[];var toastEl=document.getElementById('toast');
function toast(message){toastEl.textContent=message;toastEl.classList.add('show');setTimeout(function(){toastEl.classList.remove('show')},2600)}
function markNavigation(route){
  document.querySelectorAll('.nav button').forEach(function(el){
    var active=el.dataset.view===route;el.classList.toggle('active',active);el.setAttribute('aria-current',active?'page':'false');
  });
}
function updateGlobalTitle(route){
  if(route!=='approvals')return;
  var workspace=groupWorkspaces.find(function(item){return item.id===activeWorkspaceId});
  document.getElementById('page-title').textContent=titles[route]+(workspace?' · '+workspaceLabel(workspace):'');
}
function setView(name){
  var route=name==='overview'?'projects':name;
  if(route!=='approvals'){
    var tab=route==='projects'?'overview':route;
    workspaceDesigner.showCreate(false);moveSourcePanel(false);workspaceDesigner.showTab(tab);name='projects';
  }
  if(typeof workspaceDesigner!=='undefined')workspaceDesigner.show(name);
  document.querySelectorAll('.view').forEach(function(el){el.classList.toggle('active',el.id===name)});
  markNavigation(route==='designer'||route==='tasks'?'projects':route);
  updateGlobalTitle(route);
  var createOpen=name==='projects'&&!document.getElementById('workspace-create-page').hidden;
  document.getElementById('close-workspace-setup').hidden=!createOpen;history.replaceState(null,'','#'+route);
}
document.querySelectorAll('.nav button').forEach(function(el){el.addEventListener('click',function(){
  setView(el.dataset.view)
})});
function esc(v){return String(v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]})}
function moveSourcePanel(wizard){
  var slot=document.getElementById(wizard?'wizard-source-slot':'tab-source-slot');
  var panel=document.getElementById('source-telemetry');
  if(panel.parentElement!==slot)slot.appendChild(panel);
}
document.getElementById('view-sls-tasks').addEventListener('click',function(){setView('tasks')});
function render(state,selectedWorkspaceId){
currentState=state;dataSources=state.sources||[];groupWorkspaces=state.workspaces||[];
var ready=groupWorkspaces.filter(function(w){return w.status==='READY'});var chosen=selectedWorkspaceId||activeWorkspaceId;activeWorkspaceId=groupWorkspaces.some(function(w){return w.id===chosen})?chosen:(ready[0]?ready[0].id:'');
if(inLogSetup()&&document.getElementById('workspace-log-step').dataset.workspaceId!==activeWorkspaceId){workspaceDesigner.showCreate(false);moveSourcePanel(false)}
var options=ready.map(function(w){return '<option value="'+esc(w.id)+'">'+esc(workspaceLabel(w))+'</option>'}).join('')||'<option value="">暂无已就绪的 Workspace</option>';
var select=document.getElementById('active-workspace');select.innerHTML=options;select.value=activeWorkspaceId;
var workspace=groupWorkspaces.find(function(w){return w.id===activeWorkspaceId});var automationEnabled=Boolean(workspace&&workspace.automationEnabled!==false);var automationButton=document.getElementById('automation-toggle');automationButton.disabled=!workspace||automationBusy;automationButton.setAttribute('aria-checked',String(automationEnabled));document.getElementById('automation-label').textContent=automationBusy?'正在更新…':!workspace?'自动读取日志：未配置':automationEnabled?'自动读取日志：已开启':'自动读取日志：已暂停';var projects=workspace?(workspace.repositories||[]):[];
var sources=dataSources.filter(function(source){return source.workspaceId===activeWorkspaceId});var tasks=(state.tasks||[]).filter(function(task){return task.workspaceId===activeWorkspaceId});
if(!sources.some(function(source){return source.id===monitorSourceId})){monitorSourceId=sources[0]?sources[0].id:'';document.getElementById('history-panel').hidden=true;document.getElementById('history-result').textContent='';}var monitorSelect=document.getElementById('monitor-source');monitorSelect.innerHTML=sources.map(function(source){return '<option value="'+esc(source.id)+'">'+esc(formatLogSourceName(source))+'</option>'}).join('')||'<option value="">暂无数据源</option>';monitorSelect.value=monitorSourceId;document.getElementById('monitor-source-picker').hidden=sources.length<2;monitorSelect.disabled=historyBusy||sources.length===0;renderMonitor(sources.find(function(source){return source.id===monitorSourceId}));sharedSources.setWorkspace(activeWorkspaceId,Boolean(workspace&&workspace.status==='READY'));
document.getElementById('stat-projects').textContent=projects.length;document.getElementById('stat-sources').textContent=sources.length;var scopedSummary=workspace&&state.overview&&state.overview.workspaceId===activeWorkspaceId?state.overview:null;
document.getElementById('stat-approvals').textContent=scopedSummary?scopedSummary.pendingApprovals:'—';
document.getElementById('stat-errors').textContent=scopedSummary?scopedSummary.errorCount:'—';
document.getElementById('activity').innerHTML=tasks.slice(0,5).map(function(task){return '<div class="timeline-item"><span class="timeline-dot" aria-hidden="true"></span><div><strong>'+esc(task.title)+'</strong><p>'+esc(task.statusLabel)+' · '+esc(formatTime(task.lastSeenAt))+'</p></div></div>'}).join('')||'<p class="muted">暂无调查活动</p>';
var checkoutLabels={READY:'已检出',DIRTY:'有本地修改',FAILED:'检出失败',OCCUPIED:'使用中',INITIALIZING:'待检出'};
document.getElementById('project-table').innerHTML='<div class="row head"><span>项目</span><span>所属 Workspace</span><span>代码状态</span></div>'+projects.map(function(p){return '<div class="row"><strong>'+esc(p.pathWithNamespace.split('/').pop())+'</strong><span class="muted" title="'+esc(p.checkoutPath||'')+'">'+esc(workspaceLabel(workspace))+'</span><span class="status '+(p.status==='READY'?'ok':'warn')+'">'+esc(checkoutLabels[p.status]||'待检出')+'</span></div>'}).join('');
updateRetryControl();
var filtered=state[taskFilter+'Tasks'];
var visibleTasks=taskFilter==='all'?tasks:(filtered||[]).filter(function(t){return t.workspaceId===activeWorkspaceId});
var emptyTasks='当前 Workspace 暂无错误任务。可查看检测状态，或补查启用前的历史日志。';
if(taskFilter!=='all')emptyTasks=filtered?'当前没有'+filterLabels[taskFilter]+'的调查任务。':'正在读取'+filterLabels[taskFilter]+'的调查任务…';
document.getElementById('task-count').textContent=visibleTasks.length+' 个任务 · 展示最近 100 条，按日志发生时间排列';
document.getElementById('task-list').innerHTML=visibleTasks.length
  ? '<div class="task-columns" aria-hidden="true"><span>任务 / 日志来源</span><span>状态</span><span>日志 / 请求</span><span>最近发生</span></div><ul role="list">'+visibleTasks.map(renderTaskRow).join('')+'</ul>'
  : '<div class="empty">'+(!activeWorkspaceId?'请先新建并完成 Workspace。':emptyTasks)+'</div>';
document.getElementById('approval-list').innerHTML=tasks.filter(function(t){return t.status==='AWAITING_APPROVAL' && !t.approved}).map(function(t){return '<div class="workspace"><div><div class="workspace-name">'+esc(t.id)+' · '+esc(t.title)+'</div><div class="workspace-meta">根因分析已完成，建议修改 '+esc(t.file)+'</div></div><button class="button primary" data-approve="'+esc(t.id)+'" '+(t.projectId && (t.repositories||[]).length?'':'disabled')+'>' + (t.projectId && (t.repositories||[]).length?'批准修复':'待逐仓修复支持') + '</button></div>'}).join('')||'<div class="empty">当前没有待审批修复</div>';
if(nameEditor&&nameEditor.id!==activeWorkspaceId)closeNameEditor();
showNameEditor();
if(typeof workspaceDesigner!=='undefined')workspaceDesigner.render(state,activeWorkspaceId);
updateGlobalTitle(location.hash.slice(1));
document.querySelectorAll('#task-list [data-task]').forEach(function(b){function openTask(){var dialog=document.getElementById('task-detail');dialog.dataset.task=b.dataset.task;detailTask=null;
['conclusion-code','conclusion-versions'].forEach(function(id){var details=document.getElementById(id);details.open=false;details.hidden=true});
updateRetryControl();document.getElementById('task-detail-id').textContent='任务 ID：'+b.dataset.task;document.getElementById('task-detail-meta').textContent='正在读取任务详情…';document.getElementById('task-detail-logs').textContent='正在读取错误日志…';document.getElementById('task-context-logs').textContent='';document.getElementById('task-detail-content').textContent='正在读取调查结论…';if(!dialog.open)dialog.showModal();fetch('/api/tasks/'+encodeURIComponent(b.dataset.task)).then(function(r){return r.json().then(function(data){if(!r.ok)throw new Error(data.message||'无法读取任务详情');return data})}).then(function(data){if(dialog.open&&dialog.dataset.task===data.id)renderTaskDetail(data)}).catch(function(error){if(dialog.open&&dialog.dataset.task===b.dataset.task)document.getElementById('task-detail-content').textContent=error.message})}b.addEventListener('click',openTask)});document.querySelectorAll('[data-approve]').forEach(function(b){b.addEventListener('click',function(){approve(b.dataset.approve)})});
}
function renderTaskRow(task){
  var origin=taskOrigin(task);
  var lastSeen=formatTime(task.lastSeenAt||task.detectedAt||task.updatedAt);
  return '<li><button type="button" class="task-row" data-task="'+esc(task.id)+'" aria-haspopup="dialog">'+
    '<span class="task-subject"><strong title="'+esc(task.title)+'">'+esc(task.title)+'</strong><small title="'+esc(origin)+'">'+esc(origin)+'</small></span>'+
    '<span class="status" data-state="'+esc(task.status)+'">'+esc(task.statusLabel)+'</span>'+
    '<span class="task-counts">'+esc(task.occurrenceCount||1)+' 条日志 · '+esc(task.requestCount||1)+' 次请求</span>'+
    '<span class="task-time">'+esc(lastSeen)+'</span></button>'+renderErrorTasks(task)+'</li>';
}
function errorTaskButton(parentId, child){
 return '<button class="error-task-link" type="button" data-parent="'+esc(parentId)+'" data-error-task="'+esc(child.id)+'" aria-haspopup="dialog"><strong>'+esc(child.title)+'</strong><span>'+esc(child._count.events)+' 条日志</span></button>';
}
function renderErrorTasks(task){
 if(!task.errorTaskCount)return '';
 var items=task.errorTasks.map(function(child){return '<li>'+errorTaskButton(task.id,child)+'</li>'}).join('');
 var more=task.errorTaskCount>task.errorTasks.length?'<button class="button" type="button" data-parent="'+esc(task.id)+'" data-error-page="1">更多子任务</button>':'';
 return '<div class="error-task-group"><small>报错子任务 · '+esc(task.errorTaskCount)+'</small><ul>'+items+'</ul>'+more+'</div>';
}
var errorTaskRequest=0;
async function openErrorTask(button){
 var dialog=document.getElementById('error-task-dialog'),body=document.getElementById('error-task-body');
 var heading=document.getElementById('error-task-heading'),parent=button.dataset.parent,id=button.dataset.errorTask;
 var page=Number(button.dataset.errorPage||0),request=++errorTaskRequest;
 heading.textContent='报错子任务';body.textContent='正在读取…';if(!dialog.open)dialog.showModal();
 try{
  var url='/api/tasks/'+encodeURIComponent(parent)+'/errors'+(id?'/'+encodeURIComponent(id):'?page='+page);
  var response=await fetch(url),data=await response.json();
  if(!dialog.open||request!==errorTaskRequest)return;
  if(!response.ok)throw new Error(data.message||'读取失败');
  if(!id){
   body.innerHTML=data.items.map(function(child){return errorTaskButton(parent,child)}).join('')+
    [page>0?['上一页',page-1]:null,data.hasMore?['下一页',page+1]:null].filter(Boolean).map(function(p){return '<button class="button" type="button" data-parent="'+esc(parent)+'" data-error-page="'+p[1]+'">'+p[0]+'</button>'}).join('');
   return;
  }
  heading.textContent=data.title;
  var details=data.billingDetails.map(function(item){return '<li>'+esc(item.date)+' · 商户 '+esc(item.merchant)+(item.tenant?' · 租户 '+esc(item.tenant):'')+' · '+item.occurrences+' 次</li>'}).join('');
  body.innerHTML='<p>子任务 ID · '+esc(data.id)+'</p><p>联合调查 · '+esc(data.statusLabel)+' · '+data._count.events+' 条日志</p>'+
    (details?'<h4>业务明细'+(data._count.events>100?'（最近 100 条日志）':'')+'</h4><ul>'+details+'</ul>':'')+
    '<h4>原始日志（'+data.events.length+' 条）</h4><pre></pre>';
  body.querySelector('pre').textContent=JSON.stringify(data.events,null,2);
 }catch(error){if(dialog.open&&request===errorTaskRequest)body.textContent=error.message}
}
function handleErrorTaskClick(event){
 var button=event.target.closest('[data-error-task],[data-error-page]');if(button)openErrorTask(button);
}
document.getElementById('task-list').addEventListener('click',handleErrorTaskClick);
document.getElementById('error-task-body').addEventListener('click',handleErrorTaskClick);
document.getElementById('close-error-task').addEventListener('click',function(){document.getElementById('error-task-dialog').close()});
function taskOrigin(task,includeId){
  var stream=task.triggerSourceName||task.triggerSourceId||'未记录';
  if(includeId&&task.triggerSourceName&&task.triggerSourceId)stream+=' ('+task.triggerSourceId+')';
  return '触发日志源：'+stream+' · 报错仓库：'+(task.reportingRepository?.pathWithNamespace||'待识别');
}
function updateRetryControl(){
  var workspace=groupWorkspaces.find(function(w){return w.id===activeWorkspaceId});
  var canRetry=detailTask&&['PENDING_IDENTIFICATION','FAILED','INVESTIGATION_PENDING','AWAITING_APPROVAL'].includes(detailTask.status)&&!detailTask.mergedIntoTaskId&&!(detailTask.approvals||[]).length;
  document.getElementById('retry-investigation').disabled=!workspace||!canRetry||retryingTask!==null;
}
function renderTaskDetail(data){
detailTask=data;updateRetryControl();
document.getElementById('task-detail-id').textContent='任务 ID：'+data.id;
var labels={PENDING_IDENTIFICATION:'待识别',INVESTIGATION_PENDING:'待调查',INVESTIGATING:'调查中',AWAITING_APPROVAL:'待审批',REPAIRING:'修复中',VERIFIED:'已验证',FAILED:'失败',CLOSED:'已关闭'};
document.getElementById('task-detail-meta').textContent='状态：'+(labels[data.status]||data.status)+' · 错误日志 '+data.occurrenceCount+' 条 · 请求 '+data.requestCount+' 次\n首次：'+formatTime(data.firstSeenAt)+' · 最近：'+formatTime(data.lastSeenAt)+(data.mergedIntoTaskId?'\n已归并至任务：'+data.mergedIntoTaskId:'');
document.getElementById('task-detail-meta').textContent+='\n'+taskOrigin(data,true);
if(data.billingDetails?.length){
 var lines=data.billingDetails.map(function(row){return row.date+' · 商户 '+row.merchant+(row.tenant?' · 租户 '+row.tenant:'')+' · '+row.code+' · '+row.occurrences+' 次';});
 document.getElementById('task-detail-meta').textContent+='\n业务失败明细'+(data.occurrenceCount>100?'（已展示的 100 条日志）':'')+'\n'+lines.join('\n');
}
var result=data.investigation||{};var logs=data.groupedLogs||[];
document.getElementById('task-detail-logs').textContent=logs.length?'聚合日志（最多展示 100 条）\n\n'+JSON.stringify(logs,null,2):data.logEvidence?JSON.stringify(data.logEvidence,null,2):'尚无错误日志证据。';
document.getElementById('task-context-logs').textContent=result.evidence?JSON.stringify({taskSummary:result.evidence.summary||'旧调查未记录全任务统计',selection:result.evidence.selection||'旧调查未记录取证覆盖率',relatedLogs:result.evidence.relatedLogs||[]},null,2):'尚未取得同请求上下文。';
renderConclusionEvidence(result);
var panel=document.getElementById('task-detail-content');
var merged=data.mergedIntoTaskId?'本任务已归并，请查看主任务的最新调查结论。':'';
if(result.summary){
  var versions=result.evidence?.repositoryVersions||[];
  var cause=result.rootRepository;
  var source=cause&&versions.find(function(v){return v.projectId===cause.projectId});
  var confidence=({low:'低',medium:'中',high:'高'})[result.confidence];
  var badges=(result.evidence?.codeEvidenceIncomplete?'<span class="evidence-warning">证据不完整</span>':'')+(confidence?'<span>置信度 · '+confidence+'</span>':'');
  var root=source?[source.projectPath,cause.location,cause.evidenceId&&'日志 '+cause.evidenceId].filter(Boolean).join(' · '):'证据不足，尚未确定';
  panel.innerHTML=(merged?'<p>'+merged+'</p>':'')+'<section class="conclusion-summary"><header><h5>摘要</h5>'+badges+'</header><p>'+esc(result.summary)+'</p></section>'+
    '<section><h5>根因</h5><p>'+esc(result.rootCause||'尚未确定')+'</p><dl><dt>根因仓库</dt><dd>'+esc(root)+'</dd><dt>受影响仓库</dt><dd>'+esc((data.repositories||[]).join('、')||'尚未确定')+'</dd></dl></section>'+
    (result.proposedFix?'<section><h5>修复建议</h5><p>'+esc(result.proposedFix)+'</p></section>':'')+
    (versions.length?'':'<p class="muted">此次调查未记录实际读取的 commit SHA。</p>');
  return;
}
var lines=[];if(data.status==='PENDING_IDENTIFICATION')lines.push('报错仓库待识别',data.identificationReason||'尚无足够证据确认报错仓库。');else if(data.status==='INVESTIGATION_PENDING'){
  lines.push('已排队，等待调查进程领取。');
  if(result.errorCode)lines.push('上次调查错误：'+result.errorCode);
}else if(data.status==='INVESTIGATING')lines.push('调查进程已领取任务，正在调查。');
else lines.push(result.errorCode?'调查失败：'+result.errorCode:'尚无调查结论。');
if(merged)lines.unshift(merged,'');
panel.textContent=lines.join('\n');
}
function renderConclusionEvidence(result){
  var evidence=result.evidence||{};
  var versions=evidence.repositoryVersions||[];
  var context=result.codeContext||[];
  document.getElementById('conclusion-code').hidden=!context.length;
  document.getElementById('conclusion-code-label').textContent='代码与日志依据（'+context.length+' 条）';
  document.getElementById('conclusion-code-list').innerHTML=context.map(function(item){return '<li>'+esc(item)+'</li>'}).join('');
  document.getElementById('conclusion-versions').hidden=!versions.length;
  document.getElementById('conclusion-version-label').textContent='仓库取证记录（'+versions.length+' 个仓库）';
  document.getElementById('conclusion-version-notice').textContent=evidence.versionNotice||'当前按所选分支分析。';
  document.getElementById('conclusion-version-list').innerHTML=versions.map(function(v){
    return '<li><strong>'+esc(v.projectPath)+'</strong><p>'+esc(v.branch)+' · '+esc(formatTime(v.readAt))+'</p>'+
      (v.commitSha?'<code>'+esc(v.commitSha)+'</code>':'')+
      (v.errorCode||!v.commitSha?'<p class="read-error">'+(v.commitSha?'取证不完整':'读取失败')+'：'+esc(v.errorCode||'未取得代码')+'</p>':'')+
      (v.reason?'<p>调查依据：'+esc(v.reason)+'</p>':'')+'</li>';
  }).join('');
}
function approve(id){fetch('/api/tasks/'+encodeURIComponent(id)+'/approve',{method:'POST'}).then(function(r){return r.json()}).then(function(data){toast(data.message||'审批已提交');return refreshState()}).catch(function(){toast('审批请求失败，请检查服务端')})}
function formatTime(value){if(value===null||value===undefined||value==='')return '暂无';var date=new Date(value);return Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{hour12:false}):'暂无'}
var nameForm=document.getElementById('workspace-name-form'),nameInput=document.getElementById('workspace-name-input'),nameEdit=document.getElementById('edit-workspace-name'),nameError=document.getElementById('workspace-name-error');
var nameEditor=null;
function showNameEditor(){
  nameForm.hidden=!nameEditor;
  nameEdit.hidden=Boolean(nameEditor)||!activeWorkspaceId;
  document.getElementById('workspace-detail-name').hidden=Boolean(nameEditor);
  var saving=Boolean(nameEditor&&nameEditor.saving);
  nameInput.disabled=saving;
  document.getElementById('save-workspace-name').disabled=saving;
  document.getElementById('cancel-workspace-name').disabled=saving;
}
function closeNameEditor(){
  nameEditor=null;
  nameError.textContent='';
  showNameEditor();
}
nameEdit.addEventListener('click',function(){
  var workspace=groupWorkspaces.find(function(w){return w.id===activeWorkspaceId});
  if(!workspace)return;
  nameEditor={id:workspace.id,saving:false};
  nameInput.value=workspaceLabel(workspace);
  showNameEditor();
  nameInput.focus();
});
function cancelRename(){if(nameEditor&&!nameEditor.saving){closeNameEditor();nameEdit.focus()}}
document.getElementById('cancel-workspace-name').addEventListener('click',cancelRename);
nameInput.addEventListener('keydown',function(event){if(event.key==='Escape'){event.preventDefault();cancelRename()}});
nameForm.addEventListener('submit',async function(event){
  event.preventDefault();
  var editor=nameEditor;
  if(!editor||editor.saving)return;
  var value=nameInput.value.trim();
  if(!value){nameError.textContent='请输入 Workspace 名称。';nameInput.focus();return}
  editor.saving=true;
  nameError.textContent='';
  showNameEditor();
  try{
    var response=await fetch('/api/workspaces/'+encodeURIComponent(editor.id)+'/name',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({displayName:value})});
    var result=await response.json();
    if(!response.ok)throw new Error(result.message||'保存名称失败');
    var workspace=groupWorkspaces.find(function(w){return w.id===editor.id});
    if(workspace)workspace.displayName=result.displayName;
    if(editor===nameEditor){closeNameEditor();nameEdit.focus();document.getElementById('workspace-opened-feedback').hidden=true}
    refreshPromise=null;
    render(currentState);
    refreshState();
  }catch(error){if(editor===nameEditor){editor.saving=false;showNameEditor();nameError.textContent=error.message;nameInput.focus()}}
});
function switchWorkspace(id){if(historyBusy)return;if(document.getElementById('error-task-dialog').open)document.getElementById('error-task-dialog').close();moveSourcePanel(false);activeWorkspaceId=id;monitorSourceId='';try{localStorage.setItem('qolmesgpt-workspace',id)}catch{}if(document.getElementById('task-detail').open)document.getElementById('task-detail').close();document.getElementById('history-panel').hidden=true;if(location.hash==='#approvals')setView('projects');workspaceDesigner.showCreate(false);render(currentState,id);var selected=groupWorkspaces.find(function(item){return item.id===id});if(selected){var feedback=document.getElementById('workspace-opened-feedback');feedback.textContent='已打开 Workspace 详情：'+workspaceLabel(selected);feedback.hidden=false}refreshState()}
document.getElementById('active-workspace').addEventListener('change',function(){switchWorkspace(this.value)});
document.getElementById('automation-toggle').addEventListener('click',async function(){
if(automationBusy||!activeWorkspaceId)return;var workspace=groupWorkspaces.find(function(item){return item.id===activeWorkspaceId});if(!workspace)return;var workspaceId=workspace.id;automationBusy=true;render(currentState);
try{var response=await fetch('/api/workspaces/'+encodeURIComponent(workspaceId)+'/automation',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:workspace.automationEnabled===false})});var data=await response.json();if(!response.ok)throw new Error(data.message||'开关更新失败');workspace.automationEnabled=data.automationEnabled;toast(data.message);await refreshState()}catch(error){toast(error.message)}finally{automationBusy=false;render(currentState)}
});

function showMonitor(id){
  if(historyBusy)return;
  monitorSourceId=id;
  document.getElementById('monitor-source').value=id;
  document.getElementById('history-panel').hidden=true;
  renderMonitor(dataSources.find(function(source){return source.workspaceId===activeWorkspaceId&&source.id===id}));
}
document.getElementById('monitor-source').addEventListener('change',function(){showMonitor(this.value)});
var rulesDialog=document.getElementById('error-rules-editor');
var rulesTarget=null;
document.getElementById('edit-error-rules').addEventListener('click',function(){
  var source=dataSources.find(function(s){return s.workspaceId===activeWorkspaceId&&s.id===monitorSourceId});
  if(!source||!source.errorRules)return;
  rulesTarget={workspace:activeWorkspaceId,id:source.id};
  var rules=source.errorRules;
  document.getElementById('error-rules-source').textContent=formatLogSourceName(source);
  document.getElementById('rule-level').value=rules.minLevel==null?'':rules.minLevel;
  document.getElementById('rule-status').value=rules.minStatus==null?'':rules.minStatus;
  document.getElementById('rule-keywords').value=rules.keywords.join('\n');
  document.getElementById('rule-ignore').value=rules.ignorePhrases.join('\n');
  document.getElementById('rules-error').textContent='';
  document.getElementById('save-error-rules').disabled=false;
  rulesDialog.showModal();
});
document.getElementById('cancel-error-rules').addEventListener('click',function(){rulesDialog.close()});
rulesDialog.addEventListener('close',function(){rulesTarget=null});
document.getElementById('error-rules-form').addEventListener('submit',async function(event){
  event.preventDefault();
  var target=rulesTarget,save=document.getElementById('save-error-rules');
  if(!target||save.disabled)return;
  function threshold(id){var value=document.getElementById(id).value;return value===''?null:Number(value)}
  function phrases(id){return document.getElementById(id).value.split(/\r?\n/).map(function(s){return s.trim()}).filter(Boolean)}
  var rules={minLevel:threshold('rule-level'),minStatus:threshold('rule-status'),keywords:phrases('rule-keywords'),ignorePhrases:phrases('rule-ignore')};
  save.disabled=true;
  try{
    var response=await fetch('/api/workspaces/'+encodeURIComponent(target.workspace)+'/log-sources/'+encodeURIComponent(target.id)+'/error-rules',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(rules)});
    var data=await response.json();
    if(!response.ok)throw new Error(data.message||'规则保存失败');
    if(target===rulesTarget){rulesDialog.close();toast('已保存错误筛选规则')}
    if(refreshPromise)await refreshPromise;
    await refreshState();
  }catch(error){if(target===rulesTarget)document.getElementById('rules-error').textContent=error.message}
  finally{if(target===rulesTarget)save.disabled=false}
});
function renderMonitor(source){
if(rulesTarget&&(!source||rulesTarget.id!==source.id||rulesTarget.workspace!==activeWorkspaceId))rulesDialog.close();
var result=document.getElementById('workspace-monitor');var workspace=groupWorkspaces.find(function(w){return w.id===activeWorkspaceId});var paused=workspace&&workspace.automationEnabled===false;
var ready=!paused&&source&&source.consumerStatus==='RUNNING'&&Date.now()-Date.parse(source.lastHeartbeatAt||'')<45000;
var labels={FAILED:'检测失败',DEGRADED:'检测异常，正在重试',STARTING:'检测启动中',STOPPED:'检测未启动'};
var sourceStatus={PAUSED:'日志源已暂停',FAILED:'日志源验证失败',CONFIGURED:'已配置，尚未启用',VERIFIED:'已验证，尚未启用'};
var sourceName=document.getElementById('monitor-source-name');
sourceName.hidden=!source||!document.getElementById('monitor-source-picker').hidden;
sourceName.textContent=source?formatLogSourceName(source):'';
document.getElementById('monitor-source-info').hidden=!source;
document.getElementById('monitor-endpoint').textContent=source?source.endpoint||'':'';
var configLabels={PAUSED:'已暂停',FAILED:'验证失败',CONFIGURED:'已配置',VERIFIED:'已验证',ENABLED:'已启用'};
document.getElementById('monitor-source-status').textContent=source?(configLabels[source.status]||source.status):'';
document.getElementById('enable-source').hidden=!source||source.status==='ENABLED';
var headline='';
if(source){
  if(paused)headline='自动日志读取已暂停';
  else if(sourceStatus[source.status])headline=sourceStatus[source.status];
  else if(ready)headline='正在检测 · '+(source.lagging?'正在追赶日志':'已追平日志');
  else headline=labels[source.consumerStatus]||'检测心跳已过期';
}
result.innerHTML=!source?'当前 Workspace 尚未配置共享日志源。':('<strong>'+esc(headline)+'</strong><div class="monitor-facts"><span>最近心跳 '+esc(formatTime(source.lastHeartbeatAt))+'</span><span>最近日志 '+esc(formatTime(source.lastLogAt))+'</span><span>已读取 '+esc(source.logsConsumed||0)+' 条</span></div><small>启用时间 '+esc(formatTime(source.enabledAt))+'；启用前的日志需要历史补查。'+esc(source.consumerErrorCode||'')+'</small>');
document.getElementById('show-history').disabled=!source||source.status!=='ENABLED'||historyBusy;
document.getElementById('recent-logs').innerHTML=source&&(source.recentLogs||[]).length?source.recentLogs.slice().reverse().map(function(log){var content=log.content&&typeof log.content==='object'?log.content:{};return '<div class="log-line"><time>'+esc(formatTime(Number(log.__time__)*1000))+'</time><span>'+esc(log.level||content.level||'—')+'</span><span>'+esc(String(log.msg||log.message||content.msg||content.message||log.content||'日志已读取').slice(0,400))+'</span></div>'}).join(''):'<p class="muted">尚无最近读取日志；等待消费者读取新日志后自动更新。</p>';
}
function refreshState(){
var requestedWorkspace=activeWorkspaceId;
var url='/api/state'+(requestedWorkspace?'?workspaceId='+encodeURIComponent(requestedWorkspace)+(taskFilter==='all'?'':'&taskFilter='+taskFilter):'');
if(refreshPromise&&refreshUrl===url)return refreshPromise;
refreshUrl=url;
var request=fetch(url).then(function(r){
  var preview=document.getElementById('preview-version');
  var version=preview&&r.headers.get('X-Preview-Version');
  if(version&&version!==preview.content){location.reload();return null}
  if(!r.ok)throw new Error('状态读取失败');
  return r.json();
}).then(function(state){if(!state||refreshPromise!==request||requestedWorkspace!==activeWorkspaceId)return;render(state);if(!requestedWorkspace&&activeWorkspaceId)refreshState();document.getElementById('live-updated').textContent='每 5 秒刷新 · '+formatTime(new Date())}).catch(function(){if(refreshPromise===request){document.getElementById('live-updated').textContent='刷新失败，正在重试';if(taskFilter!=='all'&&!currentState[taskFilter+'Tasks'])document.getElementById('task-list').textContent='读取'+filterLabels[taskFilter]+'任务失败，正在重试。'}}).finally(function(){if(refreshPromise===request)refreshPromise=null});refreshPromise=request;return request}
refreshState();setInterval(function(){if(!document.hidden){refreshState();var d=document.getElementById('task-detail');if(d.open&&d.dataset.task)fetch('/api/tasks/'+encodeURIComponent(d.dataset.task)).then(function(r){if(!r.ok)throw new Error('读取失败');return r.json()}).then(function(data){if(d.open&&d.dataset.task===data.id)renderTaskDetail(data)}).catch(function(){})}},5000);
document.getElementById('refresh').addEventListener('click',function(){refreshState();sharedSources.reload()});
taskFilterKeys.forEach(function(filter){document.getElementById('filter-'+filter).addEventListener('click',function(){taskFilter=filter;taskFilterKeys.forEach(function(value){document.getElementById('filter-'+value).setAttribute('aria-pressed',String(value===filter))});render(currentState);refreshState()})});
function localInput(date){return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16)}
document.getElementById('show-history').addEventListener('click',function(){var panel=document.getElementById('history-panel');panel.hidden=!panel.hidden;if(!panel.hidden){var now=new Date();var start=new Date(now);start.setHours(0,0,0,0);document.getElementById('history-from').value=localInput(start);document.getElementById('history-to').value=localInput(now);document.getElementById('history-result').textContent=''}});
document.getElementById('run-history').addEventListener('click',async function(){
if(historyBusy)return;var source=dataSources.find(function(item){return item.workspaceId===activeWorkspaceId&&item.id===monitorSourceId});if(!source||source.status!=='ENABLED')return;
var from=new Date(document.getElementById('history-from').value);var to=new Date(document.getElementById('history-to').value);var result=document.getElementById('history-result');if(!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||to<=from||to-from>86400000||to>Date.now()){result.textContent='请选择截至当前的有效时间范围，最多 24 小时。';return}
historyBusy=true;this.disabled=true;document.getElementById('active-workspace').disabled=true;document.getElementById('monitor-source').disabled=true;var cursors;var scanned=0;var created=0;
try{do{result.textContent='正在补查，已扫描 '+scanned+' 条，新建 '+created+' 个任务…';var response=await fetch('/api/sls/backfill',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sourceId:source.id,from:from.toISOString(),to:to.toISOString(),cursors:cursors})});var data=await response.json();if(!response.ok||!data.ok)throw new Error(data.message||'历史补查失败');scanned+=data.scanned;created+=data.created;cursors=data.complete?null:data.cursors;await refreshState()}while(cursors);result.textContent='补查完成：扫描 '+scanned+' 条日志，新建 '+created+' 个错误任务（已去重）。'}catch(error){result.textContent=error.message}finally{historyBusy=false;this.disabled=false;document.getElementById('active-workspace').disabled=false;document.getElementById('monitor-source').disabled=false;refreshState()}
});
var workspaceBusy=false;var connectionBusy=false;
function workspaceMessage(message,state){var result=document.getElementById('gitlab-result');result.hidden=!message;result.textContent=message;result.dataset.state=state||'info'}
function workspaceControls(){document.getElementById('create-workspace').disabled=workspaceBusy||connectionBusy;document.getElementById('connect-gitlab').disabled=workspaceBusy||connectionBusy;document.getElementById('close-workspace-setup').disabled=workspaceBusy;['gitlab-instance','gitlab-auth-method','gitlab-pat','gitlab-group'].forEach(function(id){document.getElementById(id).disabled=workspaceBusy||connectionBusy})}
function showCreationStep(workspace){
  document.getElementById('workspace-gitlab-step').hidden=Boolean(workspace);
  var logStep=document.getElementById('workspace-log-step');
  logStep.hidden=!workspace;
  logStep.dataset.workspaceId=workspace?workspace.id:'';
  var title=document.getElementById('workspace-create-title');
  title.textContent=workspace?'第二步：配置日志数据源 · '+workspaceLabel(workspace):'第一步：连接 GitLab';
  moveSourcePanel(Boolean(workspace));
  if(workspace)sharedSources.reload();
  title.focus();
}
function inLogSetup(){
  return !document.getElementById('workspace-create-page').hidden&&!document.getElementById('workspace-log-step').hidden;
}
function showWorkspaceSetup(){if(workspaceBusy)return;setView('projects');workspaceDesigner.showCreate(true);document.getElementById('page-title').textContent='新建 Workspace';document.getElementById('workspace-setup').hidden=false;document.getElementById('create-workspace').hidden=!gitlabConnectionId||!gitlabGroups.length;workspaceMessage(gitlabConnectionId&&gitlabGroups.length?'GitLab 已连接，请选择 Group 并建立 Workspace。':'');showCreationStep(null)}
function closeWorkspaceSetup(){if(workspaceBusy)return;moveSourcePanel(false);document.getElementById('gitlab-pat').value='';workspaceDesigner.showCreate(false);render(currentState,activeWorkspaceId);document.getElementById('rail-new-workspace').focus()}
document.getElementById('close-workspace-setup').addEventListener('click',closeWorkspaceSetup);
document.getElementById('finish-workspace').addEventListener('click',closeWorkspaceSetup);
function clearGitlabSelection(){gitlabConnectionId='';gitlabGroups=[];document.getElementById('gitlab-picker').hidden=true;document.getElementById('create-workspace').hidden=true;workspaceMessage('')}
function updateTransportHint(){document.getElementById('gitlab-transport-hint').textContent=document.getElementById('gitlab-instance').value.trim().startsWith('http:')?'当前实例使用 HTTP。Token 和仓库内容会明文传输，请仅在可信内网或 VPN 中连接。':'使用此 GitLab 实例完成账号授权并读取可访问的 Group。'}
document.getElementById('gitlab-instance').addEventListener('input',function(){clearGitlabSelection();updateTransportHint()});
document.getElementById('gitlab-auth-method').addEventListener('change',function(){var oauth=this.value==='oauth';document.getElementById('gitlab-pat-field').hidden=oauth;document.getElementById('gitlab-oauth-hint').hidden=!oauth;document.getElementById('gitlab-pat').value='';document.getElementById('connect-gitlab').textContent=oauth?'使用 OAuth 连接':'使用 PAT 连接';clearGitlabSelection()});
function jsonResponse(response){return response.json().then(function(data){if(!response.ok)throw new Error(data.message||'GitLab 请求失败');return data})}
function showGitlabGroups(data){gitlabGroups=data.items||[];var select=document.getElementById('gitlab-group');select.innerHTML=gitlabGroups.map(function(g){return '<option value="'+esc(g.id)+'">'+esc(g.fullPath)+' ('+esc(g.role)+')</option>'}).join('');document.getElementById('gitlab-picker').hidden=!gitlabGroups.length;document.getElementById('create-workspace').hidden=!gitlabGroups.length;workspaceMessage(gitlabGroups.length?'GitLab 已连接，请选择 Group 并建立 Workspace（包含子 Group）。':'当前账号没有可访问的 GitLab Group。',gitlabGroups.length?'info':'error')}
document.getElementById('connect-gitlab').addEventListener('click',function(){
if(connectionBusy||workspaceBusy)return;connectionBusy=true;workspaceControls();var oauth=document.getElementById('gitlab-auth-method').value==='oauth';var instance=document.getElementById('gitlab-instance').value;workspaceMessage(oauth?'正在初始化 OAuth 授权…':'正在连接 GitLab 并读取 Group…','progress');
var request=oauth?fetch('/api/gitlab/oauth/start?instanceUrl='+encodeURIComponent(instance)).then(jsonResponse).then(function(data){window.location.href=data.authorizationUrl}):fetch('/api/gitlab/pat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({instanceUrl:instance,personalAccessToken:document.getElementById('gitlab-pat').value})}).then(jsonResponse).then(function(data){gitlabConnectionId=data.connection.id;document.getElementById('gitlab-pat').value='';return fetch('/api/gitlab/connections/'+encodeURIComponent(gitlabConnectionId)+'/groups')}).then(jsonResponse).then(showGitlabGroups);
request.catch(function(error){workspaceMessage(error.message,'error')}).finally(function(){connectionBusy=false;workspaceControls()});
});
function createWorkspace(){
if(workspaceBusy||connectionBusy||inLogSetup())return;var group=document.getElementById('gitlab-group').value;if(!gitlabConnectionId||!group){workspaceMessage('请先连接 GitLab 并选择 Group。','error');return}
workspaceBusy=true;workspaceControls();document.getElementById('create-workspace').textContent='正在同步仓库…';workspaceMessage('正在建立 Workspace 并同步仓库，请稍候…','progress');var workspaceId;
fetch('/api/workspaces',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({connectionId:gitlabConnectionId,groupId:group})}).then(jsonResponse).then(function(data){workspaceId=data.workspace.id;return fetch('/api/state').then(jsonResponse).then(function(state){return {workspaceId:workspaceId,state:state}})}).then(function(result){var created=(result.state.workspaces||[]).find(function(item){return item.id===result.workspaceId});if(!created||created.status!=='READY'){render(result.state);throw new Error(created&&created.errorMessage?created.errorMessage:'Workspace 仓库同步尚未完成，请检查仓库状态后重试')}render(result.state,result.workspaceId);setView('projects');workspaceDesigner.showCreate(true);document.getElementById('gitlab-pat').value='';showCreationStep(created);toast(workspaceLabel(created)+' 已就绪，'+created.repositories.length+' 个仓库已同步')}).catch(function(error){workspaceMessage(error.message,'error')}).finally(function(){workspaceBusy=false;workspaceControls();document.getElementById('create-workspace').textContent='建立并继续'});
}

document.getElementById('retry-investigation').addEventListener('click',async function(){var id=document.getElementById('task-detail').dataset.task;if(!id||this.disabled)return;retryingTask=id;updateRetryControl();try{var response=await fetch('/api/tasks/'+encodeURIComponent(id)+'/investigate',{method:'POST'});var data=await response.json();if(!response.ok)throw new Error(data.message||'重新调查失败');toast(data.message);if(document.getElementById('task-detail').dataset.task===id)detailTask=null;await refreshState()}catch(error){toast(error.message)}finally{retryingTask=null;updateRetryControl()}});document.getElementById('close-task-detail').addEventListener('click',function(){document.getElementById('task-detail').close()});document.getElementById('create-workspace').addEventListener('click',createWorkspace);
fetch('/api/gitlab/connections').then(jsonResponse).then(function(data){var connection=(data.connections||[]).find(function(item){return item.status==='ACTIVE'});if(!connection)return;gitlabConnectionId=connection.id;document.getElementById('gitlab-instance').value=connection.instanceUrl;updateTransportHint();return fetch('/api/gitlab/connections/'+encodeURIComponent(connection.id)+'/groups').then(jsonResponse).then(showGitlabGroups)}).catch(function(error){workspaceMessage(error.message,'error')});
${designerScript}
var formatLogSourceName=${logSourceName.toString()};
var sharedSources=(${createSharedSources.toString()})(esc,function(){return dataSources.find(function(source){return source.workspaceId===activeWorkspaceId&&source.id===monitorSourceId})},async function(){if(refreshPromise)await refreshPromise;await refreshState()});
var workspaceDesigner=createWorkspaceDesigner({onSelect:switchWorkspace,onNew:showWorkspaceSetup,onTab:function(tab){
  var route=tab==='overview'?'projects':tab;
  markNavigation(route==='designer'||route==='tasks'?'projects':route);
  history.replaceState(null,'','#'+route);
  if(tab==='sources')sharedSources.reload();
}});
var initial=location.hash.slice(1);setView(titles[initial]?initial:'projects');
})();
</script></body></html>`;
