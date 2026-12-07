import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { page } from "../dist/ui.js";

// Run the served page script against a small DOM/HTTP fixture without adding a browser dependency.
async function openPage(workspaces, sources = [], tasks = [], hash = "#projects", projects = [], confirm = () => false) {
  const intervals = [];
  const storage = new Map();
  let stateCalls = 0;
  const elements = new Map();
  let taskRows = [];
  const sourceElements = new Map();
  const sourceRequests = [];
  const connections = new Map();
  let taskDetailCalls = 0;
  let focused;
  function element(id, dataset = {}) {
    let html = "";
    return { id, dataset, value: "", textContent: "", disabled: false, hidden: false, open: false, style: {}, listeners: {},
      classList: { add() {}, remove() {}, toggle() {} },
      appendChild(child) { child.parentElement = this; },
      addEventListener(event, callback) { (this.listeners[event] ??= []).push(callback); },
      dispatch(type, event = {}) { event.preventDefault ??= () => {}; for (const callback of this.listeners[type] ?? []) callback.call(this, event); this.parent?.dispatch(type, event); },
      click() { if (!this.disabled) this.dispatch("click"); },
      input(value) { this.value = value; this.dispatch("input"); },
      change(value) { this.value = value; this.dispatch("change"); },
      showModal() { this.open = true; },
      close() { this.open = false; this.dispatch("close"); },
      setAttribute(name, value) { this[name] = value; },
      focus() { focused = id; },
      get innerHTML() { return html; },
      set innerHTML(value) {
        html = value;
        if (["active-workspace", "gitlab-group"].includes(id)) this.value = /<option value="([^"]*)"/.exec(value)?.[1] ?? "";
        if (id === "store-options") {
          for (const attr of ["data-store-name"]) {
            const key = attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            const entries = [...value.matchAll(new RegExp('<(button|select|input)[^>]*'+attr+'="([^"]+)"([^>]*)>', 'g'))];
            sourceElements.set(id+attr, entries.map(([, tag, v, attrs]) => {
              const e = element(tag+'-'+v, { [key]: v });
              e.disabled = /disabled/.test(attrs);
              e.checked = /checked/.test(attrs);
              return e;
            }));
          }
        }
        if (id === "task-list") taskRows = [...value.matchAll(/<button[^>]*data-task="([^"]+)"/g)].map(([, task]) => element(`row-${task}`, { task }));
        if (id === "workspace-choices") workspaceChoices = [...value.matchAll(/<button class="workspace-choice" data-workspace-choice="([^"]+)" aria-current="([^"]+)">/g)].map(([, workspaceId, selected]) => element(`workspace-choice-${workspaceId}`, { workspaceChoice: workspaceId, selected }));
      },
    };
  }
  for (const match of page.matchAll(/<[^>]*id="([^"]+)"[^>]*>/g)) { const item=element(match[1]); item.hidden=/\shidden(?:\s|>)/.test(match[0]); elements.set(match[1],item); }
  elements.get("close-task-detail").parent = elements.get("task-detail");
  elements.get("retry-investigation").parent = elements.get("task-detail");
  elements.get("gitlab-auth-method") && (elements.get("gitlab-auth-method").value = "pat");
  const nav = ["projects", "sources", "approvals"].map((view) => element(`nav-${view}`, { view }));
  const location = { hash };
  let pendingCreate;
  let createCalls = 0;
  let workspaceChoices = [];
  let state = { projects, tasks, workspaces, sources };
  const document = {
    getElementById: (id) => elements.get(id),
    querySelectorAll(selector) {
      if (selector === ".nav button") return nav;
      if (selector === ".view") return nav.map((item) => elements.get(item.dataset.view)).filter(Boolean);
      if (selector === "#task-list [data-task]") return taskRows;
      if (selector === "[data-workspace-choice]") return workspaceChoices;
      if (selector === "[data-store-name]") {
        const attr = selector.slice(1, -1);
        return [...sourceElements].filter(([k])=>k.endsWith(attr)).flatMap(([, list])=>list);
      }
      if (selector === "[data-task]") return [...taskRows, ...(elements.get("task-detail").dataset.task ? [elements.get("task-detail")] : [])];
      return [];
    },
  };
  const response = (data) => ({ ok: true, json: async () => data });
  runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document, location, confirm, URLSearchParams, history: { replaceState: (_state, _title, hash) => { location.hash = hash; } },
    setTimeout() {}, setInterval(callback) { intervals.push(callback); },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async (url, options) => {
      if (url.startsWith("/api/state")) {
        stateCalls++;
        const params = new URLSearchParams(url.split("?")[1]);
        const scope = params.get("workspaceId");
        const overview = scope ? {workspaceId:scope,errorCount:scope==="second"?17:2,pendingApprovals:scope==="second"?3:1} : null;
        const filter = params.get("taskFilter");
        const statuses = {pending:["INVESTIGATION_PENDING"], open:["INVESTIGATING","REPAIRING"], approval:["AWAITING_APPROVAL"], completed:["CLOSED","VERIFIED"]};
        if (statuses[filter]) {
          return response({ ...state, overview, [filter+"Tasks"]: state.tasks.filter(t => t.workspaceId === scope && statuses[filter].includes(t.status)) });
        }
        return response({ ...state, overview });
      }
      if (url === "/api/gitlab/connections") return response({ connections: [{ id: "connection", status: "ACTIVE", instanceUrl: "http://git.example" }] });
      if (url.includes("/groups")) return response({ items: [{ id: "group", fullPath: "acme/platform", role: "MAINTAINER" }] });
      if (/^\/api\/workspaces\/[^/]+\/automation$/.test(url)) {
        const id = url.split("/")[3]; const enabled = JSON.parse(options.body).enabled;
        state = { ...state, workspaces: state.workspaces.map((workspace) => workspace.id === id ? { ...workspace, automationEnabled: enabled } : workspace) };
        return response({ automationEnabled: enabled, message: enabled ? "已开启" : "已暂停" });
      }
      if (url.endsWith("/name") && options.method === "PATCH") {
        const displayName = JSON.parse(options.body).displayName;
        state = { ...state, workspaces: state.workspaces.map(w => w.id === url.split("/")[3] ? {...w, displayName} : w) };
        return response({displayName});
      }
      if (url.endsWith("/repository-groups")) return response({ version: 0, connectionId: "connection", nodes: [] });
      if (url === "/api/workspaces") { createCalls++; return new Promise((resolve) => { pendingCreate = resolve; }); }
      if (url.includes("/log-sources") || url.includes("/sls-connections")) {
        const id = url.split("/")[3];
        const body = options?.body && JSON.parse(options.body);
        sourceRequests.push({url, body});
        if (url.endsWith("/error-rules")) {
          const sourceId = url.split("/")[5];
          state.sources = state.sources.map(s => s.workspaceId === id && s.id === sourceId ? {...s,errorRules:body} : s);
          return response({errorRules:body});
        }
        if (url.endsWith("/log-sources")) {
          if (!options || options.method === "GET") return response({connections: connections.get(id) || [], sources: state.sources.filter(s => s.workspaceId === id)});
          if (body.logstores.includes("unreadable")) return {ok:false,json:async()=>({message:"Logstore read denied"})};
          const connection = connections.get(id).find(c => c.id === body.connectionId);
          const saved = body.logstores.map(logstore=>({id:id+"-"+logstore, workspaceId:id, project:connection.project, endpoint:connection.endpoint,
            logstore, status:"ENABLED", recentLogs:[{msg:"live-"+logstore}] }));
          state.sources.push(...saved);
          return response({sources:saved});
        }
        if (url.endsWith("/sls-connections")) {
          const connection = {id:"connection-"+id,project:body.project,endpoint:body.endpoint};
          connections.set(id,[connection]);
          return response(connection);
        }
        if (url.includes("/logstores?")) {
          const params = new URLSearchParams(url.split("?")[1]);
          const name = params.get("search") || (params.get("offset")==="0"?"first":"second");
          const connection = connections.get(id).find(c => c.id === url.split("/")[5]);
          const configured = state.sources.some(s=>s.workspaceId===id && s.project===connection.project && s.logstore===name);
          return response({items:[{name, configured}],
            nextOffset:params.get("search")||params.get("offset")!=="0"?null:1});
        }
        if (options?.method === "DELETE") {
          const sourceId = url.split("/")[5];
          state = { ...state, sources: state.sources.filter(s => s.workspaceId !== id || s.id !== sourceId) };
          return response({ id: sourceId });
        }
        if (url.endsWith("/enable")) {
          const source = state.sources.find(s=>s.workspaceId===id && s.id===url.split("/")[5]);
          source.status="ENABLED";
          return response(source);
        }
      }
      if (url.startsWith("/api/tasks/")) {
        taskDetailCalls++;
        return response({ approvals: [], groupedLogs: [], ...state.tasks.find((task) => url === `/api/tasks/${task.id}`) });
      }
      throw new Error(`Unexpected fixture request: ${url}`);
    },
  });
  await setImmediate();
  return { elements, location, get stateCalls() { return stateCalls; }, get storage() { return storage; }, get workspaceChoices() { return workspaceChoices; },
    sourceElements: attr=>document.querySelectorAll("[data-"+attr+"]"), sourceRequests, nav, connections, get taskRows() { return taskRows; }, get taskDetailCalls() { return taskDetailCalls; },
    update(next) { state = { ...state, ...next }; },
    async tick() { intervals.forEach((callback) => callback()); await setImmediate(); },
    get focused() { return focused; }, get createCalls() { return createCalls; },
    completeCreate(workspace, nextWorkspaces) { state = { ...state, workspaces: nextWorkspaces }; pendingCreate(response({ ok: true, workspace, message: "Workspace 已建立" })); },
  };
}

function workspace(id, status = "READY") { return { id, group: `acme/${id}`, relativePath: `groups/${id}`, status, repositories: [{ id:id+"-api", pathWithNamespace: `acme/${id}/api`, status }], errorMessage: status === "FAILED" ? "1 repository checkout requires attention" : null }; }

test("successful creation opens log setup for the new Workspace before finishing", async () => {
  const first = workspace("first");
  const second = workspace("second");
  const ui = await openPage([first], [{ workspaceId: first.id, project: "first-logs", logstore: "first-store", endpoint: "https://cn-shanghai.log.aliyuncs.com", status: "ENABLED" }]);
  const button = ui.elements.get("create-workspace");
  ui.elements.get("rail-new-workspace").click();
  button.click();
  button.click();
  assert.equal(button.disabled, true);
  assert.equal(ui.createCalls, 1);
  // The creation response can precede synchronization; the refreshed state is authoritative.
  ui.completeCreate({ ...second, status: "READY" }, [first, second]);
  await setImmediate();
  assert.equal(ui.elements.get("workspace-gitlab-step").hidden, true);
  assert.equal(ui.elements.get("workspace-log-step").hidden, false);
  assert.match(ui.elements.get("workspace-create-title").textContent, /第二步.*acme\/second/);
  assert.match(ui.elements.get("workspace-monitor").innerHTML, /尚未配置共享日志源/);
  assert.equal(ui.elements.get("configure-source").disabled, false);
  assert.equal(ui.elements.get("source-telemetry").parentElement.id, "wizard-source-slot");
  assert.equal(ui.elements.get("workspace-sources").hidden, true);
  assert.equal(ui.elements.get("workspace-log-step").hidden, false);
  ui.elements.get("finish-workspace").click();
  assert.equal(ui.elements.get("workspace-create-page").hidden, true);
  assert.equal(ui.elements.get("close-workspace-setup").hidden, true);
  assert.equal(ui.elements.get("workspace-overview").hidden, false);
  assert.equal(ui.location.hash, "#projects");
  assert.equal(ui.elements.get("active-workspace").value, second.id);
  assert.match(ui.elements.get("page-title").textContent, /运行总览/);
  assert.equal(ui.createCalls, 1);
  assert.equal(button.disabled, false);
});

test("failed synchronization stays in inline creation and reports the failure", async () => {
  const failed = workspace("failed", "FAILED");
  const ui = await openPage([]);
  const button = ui.elements.get("create-workspace");
  ui.elements.get("rail-new-workspace").click();
  button.click();
  ui.completeCreate(failed, [failed]);
  await setImmediate();
  assert.equal(ui.location.hash, "#projects");
  assert.match(ui.elements.get("gitlab-result").textContent, /1 repository checkout requires attention/);
  assert.equal(ui.elements.get("workspace-create-page").hidden, false);
  assert.equal(button.disabled, false);
});

test("workspace creation is hidden until requested and authentication methods are mutually exclusive", async () => {
  const ui = await openPage([workspace("ready")]);
  const createPage = ui.elements.get("workspace-create-page");
  const backButton = ui.elements.get("close-workspace-setup");
  assert.equal(createPage.hidden, true);
  assert.equal(backButton.hidden, true);
  assert.match(ui.elements.get("active-workspace").innerHTML, /acme\/ready/);
  assert.equal(ui.elements.has("new-workspace"), false);
  ui.elements.get("rail-new-workspace").click();
  assert.equal(createPage.hidden, false);
  assert.equal(backButton.hidden, false);
  assert.equal(ui.focused, "workspace-create-title");
  assert.equal(ui.elements.get("workspace-overview").hidden, true);
  assert.equal(ui.elements.get("gitlab-pat-field").hidden, false);
  ui.elements.get("gitlab-auth-method").change("oauth");
  assert.equal(ui.elements.get("gitlab-pat-field").hidden, true);
  assert.equal(ui.elements.get("connect-gitlab").textContent, "使用 OAuth 连接");
  ui.elements.get("gitlab-auth-method").change("pat");
  assert.equal(ui.elements.get("gitlab-pat-field").hidden, false);
  assert.equal(ui.elements.get("connect-gitlab").textContent, "使用 PAT 连接");
  ui.elements.get("gitlab-pat").input("fixture-token");
  backButton.click();
  assert.equal(createPage.hidden, true);
  assert.equal(backButton.hidden, true);
  assert.equal(ui.elements.get("workspace-overview").hidden, false);
  assert.equal(ui.elements.get("gitlab-pat").value, "");
  assert.equal(ui.focused, "rail-new-workspace");
});

function source() { return { id: "source-1", workspaceId: "ready", project: "custom-project", logstore: "custom-logstore", endpoint: "https://cn-shanghai.log.aliyuncs.com", consumerGroup: "custom-consumer", status: "ENABLED" }; }

test("sidebar data sources opens shared stream configuration for the selected ready Workspace", async () => {
  const ui = await openPage([workspace("ready"), workspace("failed","FAILED")]);
  ui.nav.find(n=>n.dataset.view==="sources").click();
  await setImmediate();
  assert.equal(ui.elements.get("workspace-sources").hidden,false);
  assert.match(ui.elements.get("workspace-monitor").innerHTML,/尚未配置共享日志源/);
  assert.equal(ui.location.hash,"#sources");
  assert.doesNotMatch(ui.elements.get("active-workspace").innerHTML,/acme\/failed/);
});

test("workspace switching scopes task rows, the open filter works, and polling discovers new tasks", async () => {
  const task = (id, workspaceId, status = "INVESTIGATION_PENDING") => ({ id, workspaceId, project: "acme/api", title: id, status, statusLabel: status, updatedAt: new Date().toISOString() });
  const ui = await openPage([workspace("first"), workspace("second")], [], [task("first-error", "first"), task("second-error", "second"), task("second-closed", "second", "CLOSED")]);
  assert.match(ui.elements.get("task-list").innerHTML, /<ul role="list"><li><button[^>]+data-task="first-error"[^>]+aria-haspopup="dialog"/);
  assert.match(ui.elements.get("task-list").innerHTML, /日志 \/ 请求[\s\S]*最近发生/);
  assert.doesNotMatch(ui.elements.get("task-list").innerHTML, /second-error/);
  ui.elements.get("active-workspace").change("second");
  await setImmediate();
  assert.match(ui.elements.get("task-list").innerHTML, /second-error/);
  assert.doesNotMatch(ui.elements.get("task-list").innerHTML, /first-error/);
  ui.elements.get("filter-pending").click();
  await setImmediate();
  assert.deepEqual(ui.taskRows.map(card => card.dataset.task), ["second-error"]);
  ui.elements.get("filter-open").click();
  await setImmediate();
  assert.equal(ui.taskRows.length, 0);
  ui.update({ tasks: [task("new-error", "second", "INVESTIGATING")] });
  await ui.tick();
  assert.match(ui.elements.get("task-list").innerHTML, /new-error/);
  ui.elements.get("filter-approval").click();
  await setImmediate();
  assert.equal(ui.taskRows.length, 0);
  ui.update({tasks: [task("approved-next", "second", "AWAITING_APPROVAL"), task("waiting", "second")]});
  await ui.tick();
  assert.deepEqual(ui.taskRows.map(card => card.dataset.task), ["approved-next"]);
  assert.equal(ui.elements.get("filter-approval")["aria-pressed"], "true");
  assert.ok(ui.stateCalls >= 3);
  assert.doesNotMatch(page, /data-view="tasks"/);
  assert.doesNotMatch(page, /id="workspace-list"/);
});

test("completed filter stays selected through polling, respects Workspace and returns to all tasks", async () => {
  const statuses = ["VERIFIED","CLOSED","FAILED","AWAITING_APPROVAL","INVESTIGATION_PENDING"];
  const tasks = statuses.map(status => ({ id:status, workspaceId:"first", title:status, status }));
  const ui = await openPage([workspace("first"),workspace("other")], [], tasks);
  const el = id => ui.elements.get(id);
  el("filter-completed").click();
  await setImmediate();
  assert.equal(el("filter-completed")["aria-pressed"],"true");
  assert.equal(el("filter-open")["aria-pressed"],"false");
  assert.deepEqual(ui.taskRows.map(card => card.dataset.task),["VERIFIED","CLOSED"]);
  ui.update({tasks:tasks.filter(t=>t.status !== "CLOSED")});
  await ui.tick();
  assert.deepEqual(ui.taskRows.map(card => card.dataset.task),["VERIFIED"]);
  el("active-workspace").change("other");
  await setImmediate();
  assert.match(el("task-list").innerHTML,/当前没有已完成的调查任务/);
  el("active-workspace").change("first");
  el("filter-all").click();
  await setImmediate();
  assert.equal(el("filter-completed")["aria-pressed"],"false");
  assert.equal(ui.taskRows.length,4);
});

test("task detail stays closed after polling and can be reopened without dialog click or keyboard handlers", async () => {
  const task = { id: "task-1", workspaceId: "ready", title: "Request error", status: "AWAITING_APPROVAL", occurrenceCount: 4, requestCount: 2 };
  const ui = await openPage([workspace("ready")], [], [task]);
  const dialog = ui.elements.get("task-detail");
  const close = ui.elements.get("close-task-detail");
  for (let cycle = 0; cycle < 2; cycle++) {
    ui.taskRows[0].click();
    await setImmediate();
    assert.equal(dialog.open, true);
    assert.match(ui.elements.get("task-detail-meta").textContent, /错误日志 4 条 · 请求 2 次/);
    await ui.tick();
    await ui.tick();
    const reads = ui.taskDetailCalls;
    close.click();
    await setImmediate();
    assert.equal(dialog.open, false, "closing must not bubble into an open-task handler on the dialog");
    assert.equal(ui.taskDetailCalls, reads, "closing must not fetch and reopen the same task");
    close.dispatch("keydown", { key: "Enter" });
    assert.equal(dialog.open, false, "keyboard events inside a closed dialog must not reopen it");
    await ui.tick();
    assert.equal(dialog.open, false);
    assert.equal(ui.taskDetailCalls, reads);
  }
});

test("overview opens each Workspace and investigation tasks are its last tab", () => {
  const topbar = page.slice(page.indexOf('<div class="topbar">'), page.indexOf('<section class="view active"'));
  assert.doesNotMatch(topbar, /monitor-source|<label[^>]*>日志数据源/);
  const tabs = page.slice(page.indexOf('id="workspace-tabs"'), page.indexOf('id="workspace-designer"'));
  assert.match(tabs, /workspace-tab-overview[\s\S]*workspace-tab-designer[\s\S]*workspace-tab-sources[\s\S]*workspace-tab-tasks/);
  assert.doesNotMatch(page, /data-view="overview"/);
  const sources = page.slice(page.indexOf('<section id="workspace-sources"'), page.indexOf('<div id="workspace-activity"'));
  assert.doesNotMatch(sources, /id="shared-sources-panel"/);
  assert.equal((sources.match(/id="configure-source"/g) || []).length, 1);
  assert.match(sources, /id="source-telemetry"><div class="section-title source-heading"><h3>当前日志实时详情<\/h3><span[^>]*>[^<]*<\/span><button[^>]*id="configure-source"/);
  assert.match(page, /id="workspace-log-step" hidden>[\s\S]*?id="wizard-source-slot"[\s\S]*?id="finish-workspace"/);
  assert.match(sources, /id="monitor-source" aria-label="切换日志数据源"/);
  assert.match(sources, /当前日志实时详情/);
  assert.match(sources, /原始日志保留在阿里云 SLS；错误日志与调查结果保存到系统数据库/);
});


test("task detail displays the full task ID and separates error evidence from investigation conclusions", async () => {
  const task = { id: "351c324a-4034-4384-9ee9-a311b2a1c666", workspaceId: "ready", title: "Request error", status: "AWAITING_APPROVAL", occurrenceCount: 5, requestCount: 5,
    groupedLogs: [{ logEvidenceJson: { msg: "raw-error-evidence", status: "502" } }],
    investigation: { summary: "investigation-summary <img>", rootCause: "root-cause", proposedFix: "fix-proposal", confidence: "low", codeContext: ["handler.ts:12"], evidence: { relatedLogs: [{ msg: "request-context" }], summary: { totalLogs: 66, totalRequests: 48 }, selection: { omittedLogs: 2 } } } };
  const ui = await openPage([workspace("ready")], [], [task]);
  ui.taskRows[0].click();
  await setImmediate();
  assert.equal(ui.elements.get("task-detail-id").textContent, `任务 ID：${task.id}`);
  assert.match(ui.elements.get("task-detail-logs").textContent, /raw-error-evidence/);
  assert.match(ui.elements.get("task-context-logs").textContent, /request-context/);
  assert.match(ui.elements.get("task-context-logs").textContent, /totalLogs[\s\S]*66[\s\S]*omittedLogs[\s\S]*2/);
  assert.match(ui.elements.get("task-detail-content").innerHTML, /investigation-summary &lt;img&gt;[\s\S]*root-cause[\s\S]*fix-proposal/);
  assert.doesNotMatch(ui.elements.get("task-detail-content").innerHTML, /raw-error-evidence|request-context/);
  assert.match(ui.elements.get("task-detail-content").innerHTML, /根因仓库[\s\S]*证据不足，尚未确定[\s\S]*未记录实际读取的 commit SHA/);
  assert.equal(ui.elements.get("conclusion-versions").hidden,true);
  assert.match(ui.elements.get("conclusion-code-list").innerHTML,/handler.ts:12/);
  assert.match(ui.elements.get("task-detail-meta").textContent, /待审批 · 错误日志 5 条 · 请求 5 次/);
});


test("automation switch reflects persisted pause, controls its workspace and refreshes without resuming", async () => {
  const paused = { ...workspace("paused"), automationEnabled: false };
  const ui = await openPage([paused]);
  assert.equal(ui.elements.get("automation-toggle")["aria-checked"], "false");
  assert.match(ui.elements.get("automation-label").textContent, /已暂停/);
  await ui.tick();
  assert.equal(ui.elements.get("automation-toggle")["aria-checked"], "false");
  ui.elements.get("automation-toggle").click();
  await setImmediate();
  assert.equal(ui.elements.get("automation-toggle")["aria-checked"], "true");
  ui.elements.get("automation-toggle").click();
  await setImmediate();
  assert.equal(ui.elements.get("automation-toggle")["aria-checked"], "false");
  assert.match(ui.elements.get("automation-label").textContent, /已暂停/);
});


test("selecting a Workspace opens its right-side detail and gives visible feedback",async()=>{
 const ui=await openPage([workspace("first"),workspace("second")]);
 assert.equal(ui.elements.get("workspace-overview").hidden,false);
 assert.match(ui.elements.get("page-title").textContent,/acme\/first/);
 ui.workspaceChoices[0].click();
 assert.match(ui.elements.get("workspace-opened-feedback").textContent,/已打开 Workspace 详情：acme\/first/);
 ui.workspaceChoices[1].click();
 assert.equal(ui.elements.get("active-workspace").value,"second");
 assert.equal(ui.storage.get("qolmesgpt-workspace"),"second");
 assert.match(ui.elements.get("page-title").textContent,/运行总览 · acme\/second/);
 assert.match(ui.elements.get("workspace-opened-feedback").textContent,/已打开 Workspace 详情/);
});

test("new Workspace opens an inline right-side creation page and closes back to selected detail",async()=>{
 const ui=await openPage([workspace("ready")]);
 ui.elements.get("rail-new-workspace").click();
 assert.equal(ui.elements.get("workspace-create-page").hidden,false);
 assert.equal(ui.elements.get("workspace-dialog"),undefined);
 assert.equal(ui.elements.get("workspace-overview").hidden,true);
 ui.elements.get("close-workspace-setup").click();
 assert.equal(ui.elements.get("workspace-create-page").hidden,true);
 assert.equal(ui.elements.get("workspace-overview").hidden,false);
});


test("a Workspace without repositories configures multiple shared streams across directory pages and searches", async () => {
  const ws = {...workspace("ready"), repositories: []};
  const ui = await openPage([ws]);
  const el = id=>ui.elements.get(id);
  const check = name=>{const box=ui.sourceElements("store-name").find(e=>e.dataset.storeName===name);box.checked=true;box.change(name);};
  el("workspace-tab-sources").click();
  await setImmediate();
  assert.match(el("workspace-monitor").innerHTML,/尚未配置共享日志源/);
  el("configure-source").click();
  const dialog = el("shared-source-editor");
  assert.equal(dialog.open, true);
  el("new-project-secret").input("discard");
  dialog.dispatch("cancel");
  assert.equal(dialog.open, false);
  assert.equal(el("new-project-secret").value, "");
  el("configure-source").click();
  el("new-project-name").input("shared-logs");
  el("new-project-endpoint").input("https://cn-shanghai.log.aliyuncs.com");
  el("new-project-key").input("test-key");
  el("new-project-secret").input("test-secret");
  await ui.tick();
  assert.equal(el("new-project-secret").value,"test-secret");
  el("save-project-connection").click();
  await setImmediate();
  assert.equal(el("new-project-secret").value,"");
  check("first");
  el("more-stores").click();
  await setImmediate();
  check("second");
  el("store-search").input("third");
  el("search-stores").click();
  await setImmediate();
  check("third");
  el("add-stores").click();
  await setImmediate();
  const save = ui.sourceRequests.find(c=>c.url.endsWith("/log-sources") && c.body);
  assert.deepEqual(save.body,{connectionId:"connection-ready",logstores:["first","second","third"]});
  assert.equal(dialog.open, false);
  assert.match(el("monitor-source").innerHTML,/third \/ shared-logs/);
  el("monitor-source").change("ready-third");
  assert.match(el("recent-logs").innerHTML,/live-third/);
  assert.equal(el("monitor-source").value,"ready-third");
  el("configure-source").click();
  await setImmediate();
  assert.equal(ui.sourceElements("store-name")[0].disabled,true);
  assert.equal(ui.sourceRequests.filter(c=>c.url.endsWith("/sls-connections")).length,1);
  el("store-search").input("unreadable");
  el("search-stores").click();
  await setImmediate();
  check("unreadable");
  el("add-stores").click();
  await setImmediate();
  assert.match(el("source-editor-status").textContent,/Logstore read denied/);
  assert.equal(el("add-stores").disabled,false);
  assert.doesNotMatch(el("monitor-source").innerHTML,/unreadable/);
});

test("shared source history is available immediately and scoped to the selected Workspace", async()=>{
  const old = {...source(), logsConsumed:91, recentLogs:[{msg:"previous batch"}]};
  const ui = await openPage([workspace("ready"),workspace("other")],[old,{...source(),id:"outside",workspaceId:"other",logstore:"foreign"}]);
  const el=id=>ui.elements.get(id);
  el("workspace-tab-sources").click();
  await setImmediate();
  assert.match(el("monitor-source").innerHTML,/custom-logstore \/ custom-project/);
  assert.doesNotMatch(el("monitor-source").innerHTML,/foreign/);
  assert.equal(el("show-history").disabled, false);
  assert.equal(el("monitor-source-picker").hidden,true);
  assert.equal(el("monitor-source-name").hidden,false);
  assert.equal(el("monitor-source-name").textContent,"custom-logstore / custom-project");
  assert.equal(el("monitor-endpoint").textContent,old.endpoint);
  assert.match(el("workspace-monitor").innerHTML,/91/);
  assert.match(el("recent-logs").innerHTML,/previous batch/);
  ui.workspaceChoices[1].click();
  await setImmediate();
  assert.match(el("monitor-source").innerHTML,/foreign/);
  assert.doesNotMatch(el("monitor-source").innerHTML,/custom-logstore/);
});

test("reopening the sources URL restores shared streams and reports fresh, stale and failed consumers",async()=>{
  const running={...source(),consumerStatus:"RUNNING", lastHeartbeatAt:new Date().toISOString()};
  const stale={...running,id:"stale",logstore:"stale-store",endpoint:"https://stale.example",lastHeartbeatAt:new Date(Date.now()-120_000).toISOString()};
  const failed={...running,id:"failed",logstore:"failed-store",consumerStatus:"FAILED",consumerErrorCode:"READ_DENIED"};
  const ui=await openPage([workspace("ready")],[running,stale,failed],[], "#sources");
  const el=id=>ui.elements.get(id);
  assert.equal(el("workspace-sources").hidden,false);
  assert.match(el("monitor-source").innerHTML,/custom-logstore/);
  assert.match(el("workspace-monitor").innerHTML,/正在检测.*已追平/);
  assert.equal(el("monitor-source-picker").hidden,false);
  assert.equal(el("monitor-source-name").hidden,true);
  el("monitor-source").change("stale");
  assert.equal(el("monitor-endpoint").textContent,stale.endpoint);
  assert.match(el("workspace-monitor").innerHTML,/心跳已过期/);
  el("monitor-source").change("failed");
  assert.match(el("workspace-monitor").innerHTML,/检测失败.*READ_DENIED/);
  el("view-sls-tasks").click();
  assert.equal(el("workspace-activity").hidden,false);
  assert.equal(ui.location.hash,"#tasks");
});

test("task detail names the triggering stream, reporting repo, evidence trail and independently supported root", async () => {
  const task = {
    id: "origin-task", workspaceId: "ready", title: "Request error", status: "AWAITING_APPROVAL",
    occurrenceCount: 2, requestCount: 1, triggerSourceId: "source-1", triggerSourceName: "checkout-errors / telemetry",
    reportingRepository: { pathWithNamespace: "g/checkout" }, repositories: ["g/payments"],
    investigation: {
      summary: "Failure", confidence: "high", rootCause: "Invalid response", proposedFix: "Check client",
      rootRepository: { projectId: "payments", evidenceId: "log-2", location: "client.ts:18" },
      evidence: { repositoryVersions: [{ projectId: "payments", projectPath: "g/payments", branch: "stable", commitSha: "a".repeat(40), reason: "仓内引用 g/checkout@abc docs/routing.md:3" }] },
    },
  };
  const ui = await openPage([workspace("ready")], [], [task]);
  assert.match(ui.elements.get("task-list").innerHTML, /触发日志源：checkout-errors \/ telemetry · 报错仓库：g\/checkout/);
  ui.taskRows[0].click();
  await setImmediate();
  assert.match(ui.elements.get("task-detail-meta").textContent, /checkout-errors \/ telemetry.*source-1.*报错仓库：g\/checkout/);
  const detail = ui.elements.get("task-detail-content").innerHTML;
  const records = ui.elements.get("conclusion-version-list").innerHTML;
  assert.match(records, /g\/payments[\s\S]*stable[\s\S]*a{40}/);
  assert.match(records, /docs\/routing.md:3/);
  assert.doesNotMatch(detail, /a{40}/);
  assert.match(detail, /根因仓库[\s\S]*g\/payments · client.ts:18 · 日志 log-2/);
  const disclosure=ui.elements.get("conclusion-versions");
  assert.equal(disclosure.open,false);
  disclosure.open=true;
  await ui.tick();
  assert.equal(disclosure.open,true);
});


test("task detail reports investigation state independently of log ingestion", async () => {
  for (const [status, automationEnabled, message] of [
    ["INVESTIGATION_PENDING", true, "已排队，等待调查进程领取。"],
    ["INVESTIGATING", true, "调查进程已领取任务，正在调查。"],
    ["INVESTIGATION_PENDING", false, "已排队，等待调查进程领取。"],
    ["CLOSED", true, "尚无调查结论。"],
  ]) {
    const task = {id:"state-task", workspaceId:"ready", title:"Request failed", status};
    const ui = await openPage([{...workspace("ready"), automationEnabled}], [], [task]);
    ui.taskRows[0].click();
    await setImmediate();
    assert.equal(ui.elements.get("task-detail-content").textContent, message);
  }
});

test("the same stream can report a confirmed repository and a separate pending task with no repair action", async () => {
  const base = {workspaceId:"ready", triggerSourceName:"checkout-errors / telemetry", triggerSourceId:"source-1",
    title:"Checkout failed", occurrenceCount:1, requestCount:1, project:"acme/api"};
  const confirmed = {...base, id:"confirmed", status:"INVESTIGATION_PENDING", statusLabel:"待调查", reportingRepository:{pathWithNamespace:"acme/checkout"}};
  const pending = {...base, id:"pending", status:"PENDING_IDENTIFICATION", statusLabel:"待识别", reportingRepository:null,
    identificationReason:"多个仓库匹配该工作负载"};
  const ui = await openPage([workspace("ready")],[],[confirmed,pending]);
  const el = id=>ui.elements.get(id);
  const list = el("task-list").innerHTML;
  assert.match(list, /checkout-errors \/ telemetry · 报错仓库：acme\/checkout/);
  assert.match(list, /checkout-errors \/ telemetry · 报错仓库：待识别/);
  assert.doesNotMatch(el("approval-list").innerHTML,/data-approve/);
  ui.taskRows[1].click();
  await setImmediate();
  assert.match(el("task-detail-meta").textContent,/状态：待识别[\s\S]*触发日志源：checkout-errors \/ telemetry.*报错仓库：待识别/);
  assert.match(el("task-detail-content").textContent,/多个仓库匹配该工作负载/);
  assert.equal(el("retry-investigation").disabled,false);
  el("automation-toggle").click();
  await setImmediate();
  assert.equal(el("retry-investigation").disabled,false);
});

test("deleting the selected stream confirms its name, refreshes the monitor and handles the last stream", async () => {
  const second = { ...source(), id: "second", logstore: "billing" };
  let allow = false;
  const prompts = [];
  const ui = await openPage([workspace("ready")], [source(), second], [], "#sources", [], message => {
    prompts.push(message);
    return allow;
  });
  const el = id => ui.elements.get(id);
  const deletes = () => ui.sourceRequests.filter(r => r.url.endsWith("/log-sources/second"));
  el("monitor-source").change("second");
  el("delete-source").click();
  assert.match(prompts[0], /billing \/ custom-project/);
  assert.equal(deletes().length, 0);
  allow = true;
  el("show-history").click();
  el("delete-source").click();
  await setImmediate();
  assert.equal(deletes().length, 1);
  assert.equal(el("history-panel").hidden, true);
  assert.equal(el("monitor-source").value, source().id);
  assert.equal(el("monitor-source-picker").hidden, true);
  el("delete-source").click();
  await setImmediate();
  assert.equal(el("monitor-source-info").hidden, true);
  assert.match(el("workspace-monitor").innerHTML, /尚未配置共享日志源/);
});

test("paused and unverified shared streams require explicit enablement",async()=>{
  const statuses=["CONFIGURED","FAILED","VERIFIED","PAUSED"];
  const sources=statuses.map(status=>({...source(),id:status,status,logstore:status.toLowerCase()}));
  const ui=await openPage([workspace("ready")],sources,[],"#sources");
  const el=id=>ui.elements.get(id);
  for (const status of statuses) {
    el("monitor-source").change(status);
    assert.equal(el("enable-source").hidden,false);
  }
  assert.equal(ui.sourceRequests.filter(r=>r.url.endsWith("/enable")).length,0);
  assert.equal(el("monitor-source-status").textContent,"已暂停");
  el("enable-source").click();
  await setImmediate();
  assert.deepEqual(ui.sourceRequests.find(r=>r.url.endsWith("/enable")), {url:"/api/workspaces/ready/log-sources/PAUSED/enable",body:{}});
  assert.equal(el("monitor-source-status").textContent,"已启用");
  assert.equal(el("enable-source").hidden,true);
});

test("an existing project connection can renew expiring STS credentials without changing its saved identity",async()=>{
  const ui=await openPage([workspace("ready")],[],[],"#sources");
  const el=id=>ui.elements.get(id);
  const conn={id:"connection-ready",project:"logs",endpoint:"https://cn-shanghai.log.aliyuncs.com"};
  ui.connections.set("ready",[conn]);
  el("refresh").click();
  await setImmediate();
  el("configure-source").click();
  await setImmediate();
  assert.equal(el("renew-project-connection").hidden,false);
  el("renew-project-connection").click();
  assert.equal(el("new-project-name").value,conn.project);
  assert.equal(el("new-project-endpoint").value,conn.endpoint);
  assert.equal(el("new-project-secret").value,"");
  assert.match(el("credential-help").textContent,/STS.*Security Token/);
  el("new-project-key").input("renewed-key");
  el("new-project-secret").input("renewed-secret");
  el("new-project-token").input("renewed-token");
  el("save-project-connection").click();
  await setImmediate();
  assert.deepEqual(ui.sourceRequests.find(r=>r.url.endsWith("/sls-connections")).body,{project:conn.project,endpoint:conn.endpoint,accessKeyId:"renewed-key",accessKeySecret:"renewed-secret",securityToken:"renewed-token"});
  assert.equal(el("new-project-secret").value,"");
  assert.equal(el("new-project-token").value,"");
  assert.match(el("source-editor-status").textContent,/凭据已更新/);
});

test("the overview counts workspace streams independently from its repository list",async()=>{
  const first=workspace("first"), second=workspace("second");
  second.repositories=first.repositories;
  const shared={...source(),workspaceId:"second"};
  const ui=await openPage([first,second],[shared],[{id:"a",workspaceId:"first",title:"first-event"},{id:"b",workspaceId:"second",title:"second-event"}],"#overview",[{...first.repositories[0],name:"api"}]);
  const el=id=>ui.elements.get(id);
  assert.match(el("project-table").innerHTML,/api/);
  assert.equal(el("stat-sources").textContent,0);
  assert.equal(el("show-history").disabled,true);
  assert.equal(el("workspace-overview").hidden,false);
  assert.equal(el("workspace-rail").hidden,false);
  assert.equal(el("stat-errors").textContent,2);
  assert.doesNotMatch(el("activity").innerHTML,/second-event/);
  ui.workspaceChoices[1].click();
  assert.equal(el("stat-errors").textContent,"—");
  await setImmediate();
  assert.equal(el("stat-sources").textContent,1);
  assert.equal(el("show-history").disabled,false);
  assert.equal(el("stat-errors").textContent,17);
  assert.equal(el("stat-approvals").textContent,3);
  assert.match(el("activity").innerHTML,/second-event/);
  assert.doesNotMatch(el("activity").innerHTML,/first-event/);
  assert.doesNotMatch(el("project-table").innerHTML,/SLS|未配置/);
});

test("task detail exposes an evidenced repository omitted by the read budget", async () => {
  const task = { id: "budget", workspaceId: "ready", status: "AWAITING_APPROVAL", occurrenceCount: 1, requestCount: 1,
    investigation: { summary: "Partial", rootCause: "未知", codeContext: [], evidence: { codeEvidenceIncomplete: true, repositoryVersions: [
      { projectId: "missing", projectPath: "g/dependency", branch: "stable", status: "FAILED", commitSha: null, reason: "仓内引用 README.md:3", errorCode: "REPOSITORY_BUDGET_EXCEEDED" },
    ] } } };
  const ui = await openPage([workspace("ready")], [], [task]);
  ui.taskRows[0].click(); await setImmediate();
  assert.match(ui.elements.get("task-detail-content").innerHTML, /证据不完整/);
  assert.match(ui.elements.get("conclusion-version-list").innerHTML, /g\/dependency[\s\S]*stable[\s\S]*读取失败：REPOSITORY_BUDGET_EXCEEDED[\s\S]*README.md:3/);
});

test("the workbench toolbar and rail retain their active view after data refresh", async () => {
  const ui = await openPage([workspace("ready"), workspace("second")], [], [], "#tasks");
  assert.equal(ui.location.hash, "#tasks");
  assert.equal(ui.elements.get("workspace-activity").hidden,false);
  assert.equal(ui.nav.find(item => item.dataset.view === "projects")["aria-current"], "page");
  for (const [route, title] of [["projects","运行总览 · acme/ready"], ["approvals","审批与修复 · acme/ready"], ["sources","日志数据源 · acme/ready"]]) {
    const choice = ui.nav.find(item => item.dataset.view === route);
    choice.click();
    await ui.tick();
    assert.equal(choice["aria-current"], "page");
    assert.equal(ui.elements.get("page-title").textContent, title);
  }
  ui.workspaceChoices[1].click();
  assert.equal(ui.location.hash, "#sources");
  assert.equal(ui.elements.get("page-title").textContent, "日志数据源 · acme/second");
  ui.nav.find(item => item.dataset.view === "projects").click();
  assert.equal(ui.elements.get("workspace-overview").hidden, false);
  ui.elements.get("workspace-tab-designer").click();
  await ui.tick();
  assert.equal(ui.elements.get("page-title").textContent, "仓库设计器 · acme/second");
});

test("workspace rename preserves drafts across refresh and updates every workspace label", async () => {
  const ui = await openPage([workspace("first"), workspace("second")]);
  const el = id => ui.elements.get(id);
  el("edit-workspace-name").click();
  const input = el("workspace-name-input");
  assert.equal(input.value, "acme/first");
  input.input("新名称");
  await ui.tick();
  assert.equal(input.value, "新名称");
  input.dispatch("keydown", {key: "Escape"});
  assert.equal(el("workspace-name-form").hidden, true);
  assert.equal(el("workspace-detail-name").textContent, "acme/first");

  el("edit-workspace-name").click();
  input.input("交易平台");
  el("workspace-name-form").dispatch("submit");
  await ui.tick();
  assert.equal(el("workspace-detail-name").textContent, "交易平台");
  for (const id of ["workspace-choices", "active-workspace", "project-table"]) assert.match(el(id).innerHTML, /交易平台/);
  assert.match(el("page-title").textContent, /交易平台/);
  ui.workspaceChoices[1].click();
  assert.equal(el("workspace-detail-name").textContent, "acme/second");
});

test("source rules edit the selected Logstore and retain typed values across a telemetry refresh", async () => {
  const errorRules = {minLevel:50,minStatus:500,keywords:["error","failed"],ignorePhrases:[]};
  const stream = {...source(),errorRules};
  const ui = await openPage([workspace("ready")], [stream,{...stream,id:"other",logstore:"other"}], [], "#sources");
  const el = id => ui.elements.get(id);
  el("edit-error-rules").click();
  assert.equal(el("error-rules-editor").open,true);
  el("rule-ignore").input("failed=0");
  await ui.tick();
  assert.equal(el("rule-ignore").value,"failed=0");
  el("error-rules-form").dispatch("submit");
  await ui.tick();
  assert.equal(el("error-rules-editor").open,false);
  assert.deepEqual(ui.sourceRequests.find(r=>r.url.endsWith("/error-rules")), {
    url:"/api/workspaces/ready/log-sources/source-1/error-rules",body:{...errorRules,ignorePhrases:["failed=0"]},
  });
  el("monitor-source").change("other");
  el("edit-error-rules").click();
  assert.equal(el("rule-ignore").value,"");
});
