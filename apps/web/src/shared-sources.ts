type ProjectConnection = { id: string; project: string; endpoint: string };
type LogSource = { id: string; project: string; endpoint: string; logstore: string; status: string };
type SourceList = { connections: ProjectConnection[]; sources: LogSource[] };
type DirectoryItem = { name: string; configured: boolean };
type DirectoryPage = { items: DirectoryItem[]; nextOffset: number | null };

export const sharedSourcesMarkup = `<section class="card" id="shared-sources-panel" aria-label="Workspace 共享日志数据源">
<div class="section-title"><h3>共享日志数据源</h3><div class="toolbar"><button class="button ghost" id="reload-source-rows">刷新配置</button><button class="button primary" id="configure-source" aria-haspopup="dialog" aria-controls="shared-source-editor" disabled>添加日志源</button></div></div>
<p class="muted" id="source-list-status" role="status"></p><div id="shared-source-rows"></div>
<dialog class="workspace-dialog shared-source-editor" id="shared-source-editor" aria-labelledby="source-editor-heading">
<div class="section-title"><h4 id="source-editor-heading" tabindex="-1">添加共享日志源</h4><button class="button ghost" id="close-source-editor">关闭配置</button></div>
<div class="field"><label for="project-connection">SLS Project 连接</label><select id="project-connection"></select></div>
<button class="button ghost" id="renew-project-connection" hidden>更新连接凭据</button>
<div id="project-connection-fields" hidden><div class="form-grid">
<div class="field"><label for="new-project-name">SLS Project 名称</label><input id="new-project-name" autocomplete="off"></div>
<div class="field"><label for="new-project-endpoint">Endpoint</label><input id="new-project-endpoint" type="url" placeholder="https://cn-shanghai.log.aliyuncs.com"></div>
<div class="field"><label for="new-project-key">AccessKey ID</label><input id="new-project-key" type="password" autocomplete="off"></div>
<div class="field"><label for="new-project-secret">AccessKey Secret</label><input id="new-project-secret" type="password" autocomplete="new-password"></div>
<div class="field"><label for="new-project-token">临时 Security Token（可选）</label><input id="new-project-token" type="password" autocomplete="off"></div></div>
<p id="credential-help" class="muted"></p>
<button class="button primary" id="save-project-connection">验证并保存连接</button></div>
<div id="logstore-directory" hidden><div class="field"><label for="store-search">搜索 Logstore</label><div class="toolbar"><input type="search" id="store-search"><button class="button" id="search-stores">搜索</button></div></div>
<div id="store-options"></div><div class="toolbar"><button class="button ghost" id="more-stores" hidden>加载更多</button><button class="button primary" id="add-stores" disabled>添加所选 Logstore</button></div></div>
<p id="source-editor-status" role="status" aria-live="polite"></p></dialog></section>`;

export const sharedSourcesStyles = `
#shared-sources-panel{margin-bottom:16px}#shared-sources-panel h4{margin:0}
#shared-sources-panel .workspace{gap:12px;align-items:flex-start}
.source-monitor-link{display:block;border:0;background:transparent;text-align:left;text-decoration:underline;text-underline-offset:3px;padding:6px 0;overflow-wrap:anywhere;color:inherit;cursor:pointer}
.shared-source-editor h4{font-size:18px;overflow-wrap:anywhere}.shared-source-editor .field{margin-bottom:12px}.shared-source-editor .toolbar input{flex:1;min-width:140px}
#store-options{display:grid;gap:8px;margin:16px 0;max-height:320px;overflow:auto}
#store-options label{display:flex;align-items:baseline;gap:8px;overflow-wrap:anywhere}
#source-list-status:empty,#source-editor-status:empty{display:none}
`;

export function logSourceName(source: Pick<LogSource, "logstore" | "project">) {
  return source.logstore + " / " + source.project;
}

// Embedded in the served page. Keep runtime dependencies inside the function or pass them in.
export function createSharedSources(escape: (value: string) => string, sourceName: typeof logSourceName, monitor: (sourceId: string) => void, refreshState: () => Promise<void>) {
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => el<HTMLButtonElement>(id);
  const input = (id: string) => el<HTMLInputElement>(id);
  const connectionSelect = el<HTMLSelectElement>("project-connection");
  const editor = el<HTMLDialogElement>("shared-source-editor");
  const fields = ["new-project-name", "new-project-endpoint", "new-project-key", "new-project-secret", "new-project-token"];
  let workspaceId = "";
  let ready = false;
  let snapshot: SourceList = { connections: [], sources: [] };
  let connectionId = "";
  let workspaceVersion = 0;
  let listVersion = 0;
  let directoryVersion = 0;
  let mutating = false;
  let reading = false;
  let renewing = false;
  let items: DirectoryItem[] = [];
  let nextOffset: number | null = null;
  let query = "";
  const checked = new Set<string>();

  async function api<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch("/api/workspaces/" + encodeURIComponent(workspaceId) + "/" + path, body === undefined ? undefined : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "日志数据源请求失败");
    return data;
  }

  function clearForm() {
    for (const id of fields) input(id).value = "";
  }

  function updateControls() {
    const blocked = mutating || !ready;
    connectionSelect.disabled = blocked;
    for (const id of fields) input(id).disabled = blocked;
    for (const id of ["save-project-connection", "close-source-editor", "search-stores", "renew-project-connection"]) button(id).disabled = blocked;
    button("reload-source-rows").disabled = mutating || !workspaceId;
    button("more-stores").disabled = blocked || reading;
    button("add-stores").disabled = blocked || reading || !checked.size;
    button("add-stores").textContent = checked.size ? "添加所选 Logstore（" + checked.size + "）" : "添加所选 Logstore";
    button("configure-source").disabled = blocked;
    document.querySelectorAll<HTMLButtonElement>("[data-enable-id]").forEach(b => { b.disabled = blocked; });
  }

  const statusLabels: Record<string, string> = { CONFIGURED: "已配置", FAILED: "验证失败", VERIFIED: "已验证", ENABLED: "已启用", PAUSED: "已暂停" };
  function renderRows() {
    el("shared-source-rows").innerHTML = snapshot.sources.map(source => {
      const enable = source.status === "ENABLED" ? "" :
        '<button class="button" data-enable-id="'+escape(source.id)+'">验证并启用</button>';
      return '<div class="workspace"><div><button class="source-monitor-link" data-monitor-id="'+escape(source.id)+'">'+
        escape(sourceName(source))+'</button><small>'+escape(source.endpoint)+'</small></div><div class="toolbar"><span class="status">'+
        escape(statusLabels[source.status] || source.status)+'</span>'+enable+'</div></div>';
    }).join("");
    document.querySelectorAll<HTMLButtonElement>("[data-monitor-id]").forEach(b => b.addEventListener("click", () => monitor(b.dataset.monitorId!)));
    document.querySelectorAll<HTMLButtonElement>("[data-enable-id]").forEach(b => b.addEventListener("click", () => {
      const sourceId = b.dataset.enableId!;
      void mutate("source-list-status", async current => {
        await api("log-sources/"+encodeURIComponent(sourceId)+"/enable", {});
        if (current()) await reloadAfterSave("source-list-status", "验证通过，日志源已启用。", current);
      });
    }));
    updateControls();
  }

  async function load(): Promise<boolean> {
    if (!workspaceId) return false;
    const request = ++listVersion;
    try {
      const data = await api<SourceList>("log-sources");
      if (request !== listVersion) return false;
      snapshot = data;
      renderRows();
      el("source-list-status").textContent = data.sources.length ? "" : "当前 Workspace 尚未配置共享日志源。";
      return true;
    } catch (error) {
      if (request === listVersion) el("source-list-status").textContent = "读取配置失败：" + (error as Error).message;
      return false;
    }
  }

  function renderConnections() {
    connectionSelect.innerHTML = snapshot.connections.map(c =>
      '<option value="'+escape(c.id)+'">'+escape(c.project)+' · '+escape(c.endpoint)+'</option>').join("")+'<option value="">新建 SLS Project 连接…</option>';
    connectionSelect.value = connectionId;
  }

  function resetDirectory() {
    directoryVersion++;
    checked.clear();
    items = [];
    nextOffset = null;
    reading = false;
    query = "";
    input("store-search").value = "";
  }

  function renderDirectory() {
    el("store-options").innerHTML = items.map(item => {
      const label = item.configured ? " · 已配置" : "";
      return '<label><input type="checkbox" data-store-name="'+escape(item.name)+'"'+(item.configured ? " disabled" : "")+
        (checked.has(item.name) ? " checked" : "")+'>'+escape(item.name)+escape(label)+'</label>';
    }).join("") || (reading ? "正在读取目录…" : "没有匹配的 Logstore");
    document.querySelectorAll<HTMLInputElement>("[data-store-name]").forEach(box => box.addEventListener("change", () => {
      if (mutating || box.disabled) return;
      if (box.checked) checked.add(box.dataset.storeName!);
      else checked.delete(box.dataset.storeName!);
      updateControls();
    }));
    button("more-stores").hidden = nextOffset === null;
    updateControls();
  }

  async function browse(offset = 0) {
    if (!editor.open || !connectionId) return;
    if (!offset) { items = []; nextOffset = null; query = input("store-search").value.trim(); }
    const request = ++directoryVersion;
    reading = true;
    renderDirectory();
    el("source-editor-status").textContent = "";
    try {
      const params = new URLSearchParams({ search: query, offset: String(offset), limit: "25" });
      const data = await api<DirectoryPage>("sls-connections/"+encodeURIComponent(connectionId)+"/logstores?"+params);
      if (request !== directoryVersion) return;
      for (const row of data.items) if (row.configured) checked.delete(row.name);
      items = items.concat(data.items);
      nextOffset = data.nextOffset;
    } catch (error) {
      if (request === directoryVersion) el("source-editor-status").textContent = "读取 Logstore 目录失败：" + (error as Error).message + "。若凭据已过期，请点击“更新连接凭据”。";
    } finally {
      if (request === directoryVersion) { reading = false; renderDirectory(); }
    }
  }

  function selectConnection() {
    resetDirectory();
    el("source-editor-status").textContent = "";
    renewing = false;
    button("renew-project-connection").hidden = !connectionId;
    input("new-project-name").readOnly = false;
    input("new-project-endpoint").readOnly = false;
    button("save-project-connection").textContent = "验证并保存连接";
    el("credential-help").textContent = "凭据留空时使用服务端环境变量。临时 STS 凭据需填写对应的 Security Token。";
    el("project-connection-fields").hidden = Boolean(connectionId);
    el("logstore-directory").hidden = !connectionId;
    if (connectionId) void browse();
    else updateControls();
  }

  function closeEditor() {
    clearForm();
    resetDirectory();
    if (editor.open) editor.close();
    el("source-editor-status").textContent = "";
  }

  async function mutate(statusId: string, action: (current: () => boolean) => Promise<void>) {
    if (mutating || !ready) return;
    const version = workspaceVersion;
    const current = () => version === workspaceVersion;
    mutating = true;
    updateControls();
    el(statusId).textContent = "正在验证并保存…";
    try { await action(current); }
    catch (error) { if (current()) el(statusId).textContent = (error as Error).message; }
    finally { if (current()) { mutating = false; updateControls(); } }
  }

  async function reloadAfterSave(statusId: string, message: string, current: () => boolean) {
    const loaded = await load();
    if (!current()) return;
    el(statusId).textContent = loaded ? message : "已保存。配置列表刷新失败，请点击“刷新配置”。";
    await refreshState();
  }

  button("configure-source").addEventListener("click", () => {
    if (mutating || !ready) return;
    clearForm();
    editor.showModal();
    el("source-editor-heading").focus();
    connectionId = snapshot.connections.some(c => c.id === connectionId) ? connectionId : snapshot.connections[0]?.id || "";
    renderConnections();
    selectConnection();
  });
  button("reload-source-rows").addEventListener("click", () => { if (!mutating) void load(); });
  editor.addEventListener("cancel", event => {
    event.preventDefault();
    if (!mutating) closeEditor();
  });
  button("close-source-editor").addEventListener("click", () => { if (!mutating) closeEditor(); });
  connectionSelect.addEventListener("change", () => { connectionId = connectionSelect.value; clearForm(); selectConnection(); });
  button("search-stores").addEventListener("click", () => { if (!mutating) void browse(); });
  input("store-search").addEventListener("keydown", e => { if (e.key === "Enter" && !mutating) { e.preventDefault(); void browse(); } });
  button("more-stores").addEventListener("click", () => { if (nextOffset !== null && !reading && !mutating) void browse(nextOffset); });
  button("renew-project-connection").addEventListener("click", () => {
    const connection = snapshot.connections.find(c => c.id === connectionId);
    if (!connection || mutating || !ready) return;
    resetDirectory();
    clearForm();
    renewing = true;
    input("new-project-name").value = connection.project;
    input("new-project-endpoint").value = connection.endpoint;
    input("new-project-name").readOnly = true;
    input("new-project-endpoint").readOnly = true;
    el("project-connection-fields").hidden = false;
    el("logstore-directory").hidden = true;
    button("renew-project-connection").hidden = true;
    button("save-project-connection").textContent = "验证并更新凭据";
    el("credential-help").textContent = "输入新凭据，或全部留空以读取服务端环境变量。更新过期的 STS 凭据时，请同时提供新的 AccessKey ID、AccessKey Secret 和 Security Token。该连接的所有已配置 Logstore 验证通过后将共用新凭据。";
    el("source-editor-status").textContent = "";
    input("new-project-key").focus();
  });
  button("save-project-connection").addEventListener("click", () => void mutate("source-editor-status", async current => {
    const project = input("new-project-name").value.trim();
    const endpoint = input("new-project-endpoint").value.trim();
    if (!project || !endpoint) throw new Error("请输入 SLS Project 名称和 Endpoint。");
    const wasRenewing = renewing;
    const connection = await api<ProjectConnection>("sls-connections", { project, endpoint, accessKeyId: input("new-project-key").value || undefined,
      accessKeySecret: input("new-project-secret").value || undefined, securityToken: input("new-project-token").value || undefined });
    if (!current()) return;
    clearForm();
    snapshot.connections = [...snapshot.connections.filter(c => c.id !== connection.id), connection];
    connectionId = connection.id;
    renderConnections();
    selectConnection();
    el("source-editor-status").textContent = wasRenewing ? "凭据已更新。" : "连接已保存。";
  }));
  button("add-stores").addEventListener("click", () => void mutate("source-editor-status", async current => {
    if (!checked.size || !editor.open || !connectionId) return;
    await api("log-sources", { connectionId, logstores: Array.from(checked) });
    if (!current()) return;
    closeEditor();
    await reloadAfterSave("source-list-status", "所选 Logstore 已添加。", current);
  }));

  return {
    setWorkspace(id: string, canEdit: boolean) {
      if (id === workspaceId && ready === canEdit) return;
      workspaceVersion++; listVersion++;
      workspaceId = id; ready = canEdit; mutating = false; connectionId = "";
      snapshot = { connections: [], sources: [] };
      closeEditor(); renderRows();
      el("source-list-status").textContent = id ? "正在加载共享日志源…" : "请先选择 Workspace。";
      if (id) void load();
    },
    reload() { if (!mutating) void load(); }
  };
}
