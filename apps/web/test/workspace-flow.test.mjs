import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { page } from "../dist/ui.js";

// Run the served page script against a small DOM/HTTP fixture without adding a browser dependency.
async function openPage(workspaces, sources = [], tasks = [], hash = "#projects", projects = []) {
  const intervals = [];
  const storage = new Map();
  let stateCalls = 0;
  const elements = new Map();
  let taskCards = [];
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
        if (["repository-source-rows","legacy-source-rows","store-options"].includes(id)) {
          for (const attr of ["data-configure-repo","data-monitor-id","data-adopt-id","data-enable-id","data-adopt-repository","data-store-name"]) {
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
        if (id === "task-list") taskCards = [...value.matchAll(/<article[^>]*data-task="([^"]+)"/g)].map(([, task]) => element(`card-${task}`, { task }));
        if (id === "workspace-choices") workspaceChoices = [...value.matchAll(/<button class="workspace-choice" data-workspace-choice="([^"]+)" aria-current="([^"]+)">/g)].map(([, workspaceId, selected]) => element(`workspace-choice-${workspaceId}`, { workspaceChoice: workspaceId, selected }));
      },
    };
  }
  for (const match of page.matchAll(/<[^>]*id="([^"]+)"[^>]*>/g)) { const item=element(match[1]); item.hidden=/\shidden(?:\s|>)/.test(match[0]); elements.set(match[1],item); }
  elements.get("close-task-detail").parent = elements.get("task-detail");
  elements.get("retry-investigation").parent = elements.get("task-detail");
  elements.get("gitlab-auth-method") && (elements.get("gitlab-auth-method").value = "pat");
  const nav = ["overview", "projects", "sources", "approvals"].map((view) => element(`nav-${view}`, { view }));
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
      if (selector === "#task-list [data-task]") return taskCards;
      if (selector === "[data-workspace-choice]") return workspaceChoices;
      if (/^\[data-(configure-repo|monitor-id|adopt-id|enable-id|adopt-repository|store-name)\]$/.test(selector)) {
        const attr = selector.slice(1, -1);
        return [...sourceElements].filter(([k])=>k.endsWith(attr)).flatMap(([, list])=>list);
      }
      if (selector === "[data-task]") return [...taskCards, ...(elements.get("task-detail").dataset.task ? [elements.get("task-detail")] : [])];
      return [];
    },
  };
  const response = (data) => ({ ok: true, json: async () => data });
  runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document, location, URLSearchParams, history: { replaceState: (_state, _title, hash) => { location.hash = hash; } },
    setTimeout() {}, setInterval(callback) { intervals.push(callback); },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async (url, options) => {
      if (url.startsWith("/api/state")) { stateCalls++; return response(state); }
      if (url === "/api/gitlab/connections") return response({ connections: [{ id: "connection", status: "ACTIVE", instanceUrl: "http://git.example" }] });
      if (url.includes("/groups")) return response({ items: [{ id: "group", fullPath: "acme/platform", role: "MAINTAINER" }] });
      if (/^\/api\/workspaces\/[^/]+\/automation$/.test(url)) {
        const id = url.split("/")[3]; const enabled = JSON.parse(options.body).enabled;
        state = { ...state, workspaces: state.workspaces.map((workspace) => workspace.id === id ? { ...workspace, automationEnabled: enabled } : workspace) };
        return response({ automationEnabled: enabled, message: enabled ? "已开启" : "已暂停" });
      }
      if (url.endsWith("/repository-groups")) return response({ version: 0, connectionId: "connection", nodes: [] });
      if (url === "/api/workspaces") { createCalls++; return new Promise((resolve) => { pendingCreate = resolve; }); }
      if (url.includes("/log-sources") || url.includes("/sls-connections") || url.endsWith("/log-source-bindings")) {
        const id = url.split("/")[3];
        const body = options && JSON.parse(options.body);
        sourceRequests.push({url, body});
        const ws = state.workspaces.find(w=>w.id===id);
        if (url.endsWith("/log-sources")) {
          const owned = state.sources.filter(s=>s.workspaceId===id);
          return response({connections:connections.get(id)||[], repositories:ws.repositories.map(r=>({
            projectId:r.id,pathWithNamespace:r.pathWithNamespace,investigationBranch:"main",
            sources:owned.filter(s=>s.boundProjectId===r.id)
          })),legacySources:owned.filter(s=>!s.boundProjectId)});
        }
        if (url.endsWith("/sls-connections")) {
          const connection = {id:"connection-"+id,project:body.project,endpoint:body.endpoint};
          connections.set(id,[connection]);
          return response(connection);
        }
        if (url.includes("/logstores?")) {
          const params = new URLSearchParams(url.split("?")[1]);
          const name = params.get("search") || (params.get("offset")==="0"?"first":"second");
          const bound = state.sources.find(s=>s.workspaceId===id && s.logstore===name);
          return response({items:[{name, boundProjectId:bound?.boundProjectId||null, legacySourceId:null}],
            nextOffset:params.get("search")||params.get("offset")!=="0"?null:1});
        }
        if (url.endsWith("/adopt") || url.endsWith("/enable")) {
          const old = state.sources.find(s=>s.id===url.split("/")[5]);
          old.boundProjectId = body.projectId;
          if (url.endsWith("/enable") || old.status!=="PAUSED") old.status="ENABLED";
          return response(old);
        }
        if (body.logstores.includes("unreadable")) return {ok:false,json:async()=>({message:"Logstore read denied"})};
        const saved = body.logstores.map(logstore=>({ id:id+"-"+logstore, workspaceId:id, boundProjectId:body.projectId,
          project:connections.get(id)[0].project, logstore, status:"ENABLED", recentLogs:[{msg:"live-"+logstore}] }));
        state.sources.push(...saved);
        return response({sources:saved});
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
    sourceElements: attr=>document.querySelectorAll("[data-"+attr+"]"), sourceRequests, nav, connections, get taskCards() { return taskCards; }, get taskDetailCalls() { return taskDetailCalls; },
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
  assert.match(ui.elements.get("repository-source-rows").innerHTML, /acme\/second\/api/);
  assert.equal(ui.elements.get("repository-sources-panel").parentElement.id, "wizard-source-slot");
  assert.equal(ui.elements.get("workspace-sources").hidden, true);
  assert.equal(ui.elements.get("workspace-log-step").hidden, false);
  ui.elements.get("finish-workspace").click();
  assert.equal(ui.elements.get("workspace-create-page").hidden, true);
  assert.equal(ui.elements.get("close-workspace-setup").hidden, true);
  assert.equal(ui.elements.get("workspace-activity").hidden, false);
  assert.equal(ui.location.hash, "#projects");
  assert.equal(ui.elements.get("active-workspace").value, second.id);
  assert.match(ui.elements.get("page-title").textContent, /Workspace 详情/);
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
  assert.equal(ui.elements.get("workspace-activity").hidden, true);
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
  assert.equal(ui.elements.get("workspace-activity").hidden, false);
  assert.equal(ui.elements.get("gitlab-pat").value, "");
  assert.equal(ui.focused, "rail-new-workspace");
});

function source() { return { id: "source-1", workspaceId: "ready", project: "custom-project", logstore: "custom-logstore", endpoint: "https://cn-shanghai.log.aliyuncs.com", consumerGroup: "custom-consumer", status: "ENABLED" }; }

test("sidebar data sources opens repository configuration for the selected ready Workspace", async () => {
  const ui = await openPage([workspace("ready"), workspace("failed","FAILED")]);
  ui.nav.find(n=>n.dataset.view==="sources").click();
  await setImmediate();
  assert.equal(ui.elements.get("workspace-sources").hidden,false);
  assert.match(ui.elements.get("repository-source-rows").innerHTML,/acme\/ready\/api/);
  assert.equal(ui.location.hash,"#sources");
  assert.doesNotMatch(ui.elements.get("active-workspace").innerHTML,/acme\/failed/);
});

test("workspace switching scopes task cards, the open filter works, and polling discovers new tasks", async () => {
  const task = (id, workspaceId, status = "INVESTIGATION_PENDING") => ({ id, workspaceId, project: "acme/api", title: id, status, statusLabel: status, updatedAt: new Date().toISOString() });
  const ui = await openPage([workspace("first"), workspace("second")], [], [task("first-error", "first"), task("second-error", "second"), task("second-closed", "second", "CLOSED")]);
  assert.match(ui.elements.get("task-list").innerHTML, /first-error/);
  assert.doesNotMatch(ui.elements.get("task-list").innerHTML, /second-error/);
  ui.elements.get("active-workspace").change("second");
  await setImmediate();
  assert.match(ui.elements.get("task-list").innerHTML, /second-error/);
  assert.doesNotMatch(ui.elements.get("task-list").innerHTML, /first-error/);
  ui.elements.get("filter-open").click();
  assert.doesNotMatch(ui.elements.get("task-list").innerHTML, /second-closed/);
  ui.update({ tasks: [task("new-error", "second")] });
  await ui.tick();
  assert.match(ui.elements.get("task-list").innerHTML, /new-error/);
  assert.ok(ui.stateCalls >= 3);
  assert.doesNotMatch(page, /data-view="tasks"/);
  assert.doesNotMatch(page, /id="workspace-list"/);
});

test("task detail stays closed after polling and can be reopened without dialog click or keyboard handlers", async () => {
  const task = { id: "task-1", workspaceId: "ready", title: "Request error", status: "AWAITING_APPROVAL", occurrenceCount: 4, requestCount: 2 };
  const ui = await openPage([workspace("ready")], [], [task]);
  const dialog = ui.elements.get("task-detail");
  const close = ui.elements.get("close-task-detail");
  for (let cycle = 0; cycle < 2; cycle++) {
    ui.taskCards[0].click();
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

test("log sources are the final Workspace tab and the monitor is outside the global topbar", () => {
  const topbar = page.slice(page.indexOf('<div class="topbar">'), page.indexOf('<section class="view active"'));
  assert.doesNotMatch(topbar, /monitor-source|<label[^>]*>日志数据源/);
  const tabs = page.slice(page.indexOf('id="workspace-tabs"'), page.indexOf('id="workspace-designer"'));
  assert.match(tabs, /workspace-tab-tasks[\s\S]*workspace-tab-designer[\s\S]*workspace-tab-sources/);
  const sources = page.slice(page.indexOf('<section id="workspace-sources"'), page.indexOf('<div id="workspace-activity"'));
  assert.match(sources, /id="repository-sources-panel"/);
  assert.match(page, /id="workspace-log-step" hidden>[\s\S]*?id="wizard-source-slot"[\s\S]*?id="finish-workspace"/);
  assert.match(sources, /id="monitor-source" aria-label="切换日志数据源"/);
  assert.match(sources, /当前日志实时详情/);
  assert.match(sources, /原始日志保留在阿里云 SLS；错误日志与调查结果保存到系统数据库/);
});


test("task detail displays the full task ID and separates error evidence from investigation conclusions", async () => {
  const task = { id: "351c324a-4034-4384-9ee9-a311b2a1c666", workspaceId: "ready", title: "Request error", status: "AWAITING_APPROVAL", occurrenceCount: 5, requestCount: 5,
    groupedLogs: [{ logEvidenceJson: { msg: "raw-error-evidence", status: "502" } }],
    investigation: { summary: "investigation-summary", rootCause: "root-cause", proposedFix: "fix-proposal", confidence: "low", codeContext: ["handler.ts:12"], evidence: { relatedLogs: [{ msg: "request-context" }], summary: { totalLogs: 66, totalRequests: 48 }, selection: { omittedLogs: 2 } } } };
  const ui = await openPage([workspace("ready")], [], [task]);
  ui.taskCards[0].click();
  await setImmediate();
  assert.equal(ui.elements.get("task-detail-id").textContent, `任务 ID：${task.id}`);
  assert.match(ui.elements.get("task-detail-logs").textContent, /raw-error-evidence/);
  assert.match(ui.elements.get("task-context-logs").textContent, /request-context/);
  assert.match(ui.elements.get("task-context-logs").textContent, /totalLogs[\s\S]*66[\s\S]*omittedLogs[\s\S]*2/);
  assert.match(ui.elements.get("task-detail-content").textContent, /investigation-summary[\s\S]*root-cause[\s\S]*fix-proposal/);
  assert.doesNotMatch(ui.elements.get("task-detail-content").textContent, /raw-error-evidence|request-context/);
  assert.match(ui.elements.get("task-detail-content").textContent, /旧调查未记录实际读取 SHA[\s\S]*根因仓库：证据不足，尚未确定/);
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
 assert.equal(ui.elements.get("workspace-activity").hidden,false);
 assert.match(ui.elements.get("page-title").textContent,/acme\/first/);
 ui.workspaceChoices[0].click();
 assert.match(ui.elements.get("workspace-opened-feedback").textContent,/已打开 Workspace 详情：acme\/first/);
 ui.workspaceChoices[1].click();
 assert.equal(ui.elements.get("active-workspace").value,"second");
 assert.equal(ui.storage.get("qolmesgpt-workspace"),"second");
 assert.match(ui.elements.get("page-title").textContent,/Workspace 详情 · acme\/second/);
 assert.match(ui.elements.get("workspace-opened-feedback").textContent,/已打开 Workspace 详情/);
});

test("new Workspace opens an inline right-side creation page and closes back to selected detail",async()=>{
 const ui=await openPage([workspace("ready")]);
 ui.elements.get("rail-new-workspace").click();
 assert.equal(ui.elements.get("workspace-create-page").hidden,false);
 assert.equal(ui.elements.get("workspace-dialog"),undefined);
 assert.equal(ui.elements.get("workspace-activity").hidden,true);
 ui.elements.get("close-workspace-setup").click();
 assert.equal(ui.elements.get("workspace-create-page").hidden,true);
 assert.equal(ui.elements.get("workspace-activity").hidden,false);
});


test("repositories share a saved SLS connection, bind checked stores across pages and searches, and display live data", async () => {
  const ws = workspace("ready");
  ws.repositories.push({id:"web",pathWithNamespace:"acme/web"});
  const ui = await openPage([ws]);
  const el = id=>ui.elements.get(id);
  const repo = id=>ui.sourceElements("configure-repo").find(e=>e.dataset.configureRepo===id);
  const check = name=>{const box=ui.sourceElements("store-name").find(e=>e.dataset.storeName===name);box.checked=true;box.change(name);};
  el("workspace-tab-sources").click();
  await setImmediate();
  assert.match(el("repository-source-rows").innerHTML,/acme\/ready\/api/);
  assert.match(el("repository-source-rows").innerHTML,/acme\/web/);
  assert.match(el("repository-source-rows").innerHTML,/尚未绑定/);
  repo("ready-api").click();
  const dialog = el("repository-source-editor");
  assert.equal(dialog.open, true);
  assert.match(el("source-editor-heading").textContent, /acme\/ready\/api/);
  el("new-project-secret").input("discard");
  dialog.dispatch("cancel");
  assert.equal(dialog.open, false);
  assert.equal(el("new-project-secret").value, "");
  repo("web").click();
  assert.match(el("source-editor-heading").textContent, /acme\/web/);
  el("close-source-editor").click();
  assert.equal(dialog.open, false);
  repo("ready-api").click();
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
  el("bind-stores").click();
  await setImmediate();
  const save = ui.sourceRequests.find(c=>c.url.endsWith("/log-source-bindings"));
  assert.deepEqual(save.body,{projectId:"ready-api",connectionId:"connection-ready",logstores:["first","second","third"]});
  assert.equal(dialog.open, false);
  assert.match(el("repository-source-rows").innerHTML,/acme\/ready\/api · third \/ shared-logs/);
  ui.sourceElements("monitor-id").find(e=>e.dataset.monitorId==="ready-third").click();
  assert.match(el("recent-logs").innerHTML,/live-third/);
  assert.match(el("workspace-monitor").innerHTML,/归属仓库 acme\/ready\/api/);
  repo("web").click();
  await setImmediate();
  assert.equal(ui.sourceElements("store-name")[0].disabled,true);
  assert.equal(ui.sourceRequests.filter(c=>c.url.endsWith("/sls-connections")).length,1);
  el("store-search").input("unreadable");
  el("search-stores").click();
  await setImmediate();
  check("unreadable");
  el("bind-stores").click();
  await setImmediate();
  assert.match(el("source-editor-status").textContent,/Logstore read denied/);
  assert.equal(el("bind-stores").disabled,false);
  assert.doesNotMatch(el("repository-source-rows").innerHTML,/unreadable/);
});

test("legacy source adoption selects an explicit repository, retains live history and excludes foreign sources",async()=>{
  const old = {...source(), logsConsumed:91, recentLogs:[{msg:"previous batch"}]};
  const ui = await openPage([workspace("ready"),workspace("other")],[old,{...source(),id:"outside",workspaceId:"other",logstore:"foreign"}]);
  const el=id=>ui.elements.get(id);
  el("workspace-tab-sources").click();
  await setImmediate();
  assert.match(el("legacy-source-rows").innerHTML,/custom-logstore \/ custom-project/);
  assert.match(el("workspace-monitor").innerHTML,/历史数据源待认领/);
  assert.doesNotMatch(el("legacy-source-rows").innerHTML,/foreign/);
  const select=ui.sourceElements("adopt-repository")[0];
  select.change("ready-api");
  ui.sourceElements("adopt-id")[0].click();
  await setImmediate();
  assert.deepEqual(ui.sourceRequests.find(c=>c.url.endsWith("/adopt")).body,{projectId:"ready-api"});
  assert.doesNotMatch(el("legacy-source-rows").innerHTML,/custom-logstore/);
  ui.sourceElements("monitor-id").find(e=>e.dataset.monitorId==="source-1").click();
  assert.match(el("workspace-monitor").innerHTML,/91/);
  assert.match(el("recent-logs").innerHTML,/previous batch/);
  ui.workspaceChoices[1].click();
  await setImmediate();
  assert.match(el("legacy-source-rows").innerHTML,/foreign/);
  assert.doesNotMatch(el("repository-source-rows").innerHTML,/custom-logstore/);
});

test("reopening the sources URL restores bound repositories and reports fresh, stale and failed consumers",async()=>{
  const running={...source(),boundProjectId:"ready-api",consumerStatus:"RUNNING", lastHeartbeatAt:new Date().toISOString()};
  const stale={...running,id:"stale",logstore:"stale-store",lastHeartbeatAt:new Date(Date.now()-120_000).toISOString()};
  const failed={...running,id:"failed",logstore:"failed-store",consumerStatus:"FAILED",consumerErrorCode:"READ_DENIED"};
  const ui=await openPage([workspace("ready")],[running,stale,failed],[], "#sources");
  const el=id=>ui.elements.get(id);
  assert.equal(el("workspace-sources").hidden,false);
  assert.match(el("repository-source-rows").innerHTML,/custom-logstore/);
  assert.match(el("workspace-monitor").innerHTML,/正在检测.*已追平/);
  el("monitor-source").change("stale");
  assert.match(el("workspace-monitor").innerHTML,/心跳已过期/);
  el("monitor-source").change("failed");
  assert.match(el("workspace-monitor").innerHTML,/检测失败.*READ_DENIED/);
  el("view-sls-tasks").click();
  assert.equal(el("workspace-activity").hidden,false);
  assert.equal(ui.location.hash,"#projects");
});

test("task detail names the triggering stream, reporting repo, evidence trail and independently supported root", async () => {
  const task = {
    id: "origin-task", workspaceId: "ready", title: "Request error", status: "AWAITING_APPROVAL",
    occurrenceCount: 2, requestCount: 1, triggerSourceId: "source-1", triggerSourceName: "telemetry/checkout-errors",
    reportingRepository: { pathWithNamespace: "g/checkout" }, repositories: ["g/payments"],
    investigation: {
      summary: "Failure", confidence: "high", rootCause: "Invalid response", proposedFix: "Check client",
      rootRepository: { projectId: "payments", evidenceId: "log-2", location: "client.ts:18" },
      evidence: { repositoryVersions: [{ projectId: "payments", projectPath: "g/payments", branch: "stable", commitSha: "a".repeat(40), reason: "仓内引用 g/checkout@abc docs/routing.md:3" }] },
    },
  };
  const ui = await openPage([workspace("ready")], [], [task]);
  ui.taskCards[0].click();
  await setImmediate();
  assert.match(ui.elements.get("task-detail-meta").textContent, /telemetry\/checkout-errors.*source-1.*报错仓库：g\/checkout/);
  const detail = ui.elements.get("task-detail-content").textContent;
  assert.match(detail, /g\/payments · stable · a{40}/);
  assert.match(detail, /docs\/routing.md:3/);
  assert.match(detail, /根因仓库：g\/payments · client.ts:18 · 日志 log-2/);
});


test("adoption explicitly enables unpaused legacy sources and preserves pause until the operator enables",async()=>{
  const statuses=["CONFIGURED","FAILED","VERIFIED","PAUSED"];
  const sources=statuses.map(status=>({...source(),id:status,status}));
  const ui=await openPage([workspace("ready")],sources,[],"#sources");
  const el=id=>ui.elements.get(id);
  const markup=el("legacy-source-rows").innerHTML;
  for(const status of statuses.slice(0,3)) assert.match(markup,new RegExp('data-adopt-id="'+status+'"[^>]*>验证、启用并认领'));
  assert.match(markup,/data-adopt-id="PAUSED"[^>]*>验证并认领（保持暂停）/);
  ui.sourceElements("adopt-repository").find(e=>e.dataset.adoptRepository==="PAUSED").change("ready-api");
  ui.sourceElements("adopt-id").find(e=>e.dataset.adoptId==="PAUSED").click();
  await setImmediate();
  assert.match(el("source-list-status").textContent,/保持暂停/);
  assert.match(el("repository-source-rows").innerHTML,/已暂停/);
  assert.equal(ui.sourceRequests.filter(r=>r.url.endsWith("/enable")).length,0);
  ui.sourceElements("enable-id")[0].click();
  await setImmediate();
  assert.deepEqual(ui.sourceRequests.find(r=>r.url.endsWith("/enable")), {url:"/api/workspaces/ready/log-sources/PAUSED/enable",body:{projectId:"ready-api"}});
  assert.match(el("repository-source-rows").innerHTML,/已启用/);
  assert.equal(ui.sourceElements("enable-id").length,0);
});

test("duplicate legacy streams identify the selectable source and retain read-only history after adoption",async()=>{
  const historical = {...source(),id:"duplicate-id",status:"PAUSED",ownedByProjectId:"ready-api"};
  const first = await openPage([workspace("ready")],[source(),{...source(),id:"another-id"}],[],"#sources");
  const choices = first.elements.get("legacy-source-rows").innerHTML;
  assert.match(choices,/认领此源将暂停同一日志流的其他历史源/);
  assert.match(choices,/源 ID another-id/);
  const claimed = await openPage([workspace("ready")],[historical,{...source(),boundProjectId:"ready-api"}],[],"#sources");
  const remaining = claimed.elements.get("legacy-source-rows").innerHTML;
  assert.match(remaining,/data-monitor-id="duplicate-id"/);
  assert.match(remaining,/接管，可查看本条历史记录/);
  assert.doesNotMatch(remaining,/data-adopt-id=/);
});

test("an existing project connection can renew expiring STS credentials without changing its saved identity",async()=>{
  const ui=await openPage([workspace("ready")],[],[],"#sources");
  const el=id=>ui.elements.get(id);
  const conn={id:"connection-ready",project:"logs",endpoint:"https://cn-shanghai.log.aliyuncs.com"};
  ui.connections.set("ready",[conn]);
  el("reload-source-rows").click();
  await setImmediate();
  ui.sourceElements("configure-repo")[0].click();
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

test("overview reports only bindings for this workspace on initial load and after switching",async()=>{
  const first=workspace("first"),second=workspace("second");
  second.repositories=[...first.repositories];
  const shared=first.repositories[0];
  const current={...source(),workspaceId:"second",boundProjectId:shared.id};
  const removed={...source(),id:"removed",workspaceId:"first",boundProjectId:"inactive",logstore:"retired"};
  const ui=await openPage([first,second],[removed,current],[],"#overview",[{...shared,name:"api",detection:"SLS 已接入"}]);
  const el=id=>ui.elements.get(id);
  assert.match(el("project-table").innerHTML,/未配置/);
  assert.doesNotMatch(el("project-table").innerHTML,/SLS 已接入/);
  assert.match(el("workspace-monitor").innerHTML,/仓库已移出/);
  assert.equal(el("show-history").disabled,true);
  ui.workspaceChoices[1].click();
  await setImmediate();
  assert.match(el("project-table").innerHTML,/SLS 已接入/);
});

test("task detail exposes an evidenced repository omitted by the read budget", async () => {
  const task = { id: "budget", workspaceId: "ready", status: "AWAITING_APPROVAL", occurrenceCount: 1, requestCount: 1,
    investigation: { summary: "Partial", rootCause: "未知", codeContext: [], evidence: { codeEvidenceIncomplete: true, repositoryVersions: [
      { projectId: "missing", projectPath: "g/dependency", branch: "stable", status: "FAILED", commitSha: null, reason: "仓内引用 README.md:3", errorCode: "REPOSITORY_BUDGET_EXCEEDED" },
    ] } } };
  const ui = await openPage([workspace("ready")], [], [task]);
  ui.taskCards[0].click(); await setImmediate();
  assert.match(ui.elements.get("task-detail-content").textContent, /证据不完整[\s\S]*g\/dependency · stable · 读取失败：REPOSITORY_BUDGET_EXCEEDED[\s\S]*README.md:3/);
});

test("the workbench toolbar and rail retain their active view after data refresh", async () => {
  const ui = await openPage([workspace("ready"), workspace("second")], [], [], "#tasks");
  assert.equal(ui.location.hash, "#projects");
  assert.equal(ui.nav.find(item => item.dataset.view === "projects")["aria-current"], "page");
  for (const [route, title] of [["overview","运行总览 · acme/ready"], ["approvals","审批与修复 · acme/ready"], ["sources","日志数据源 · acme/ready"]]) {
    const choice = ui.nav.find(item => item.dataset.view === route);
    choice.click();
    await ui.tick();
    assert.equal(choice["aria-current"], "page");
    assert.equal(ui.elements.get("page-title").textContent, title);
  }
  ui.workspaceChoices[1].click();
  assert.equal(ui.location.hash, "#sources");
  assert.equal(ui.elements.get("page-title").textContent, "日志数据源 · acme/second");
  ui.nav.find(item => item.dataset.view === "overview").click();
  ui.nav.find(item => item.dataset.view === "projects").click();
  assert.equal(ui.elements.get("workspace-activity").hidden, false);
  ui.elements.get("workspace-tab-designer").click();
  await ui.tick();
  assert.equal(ui.elements.get("page-title").textContent, "仓库设计器 · acme/second");
});
