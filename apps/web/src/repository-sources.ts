type ProjectConnection = { id: string; project: string; endpoint: string };
type LogSource = { id: string; project: string; endpoint: string; logstore: string; status: string; ownedByProjectId?: string | null };
type SourceRepository = { projectId: string; pathWithNamespace: string; investigationBranch: string; sources: LogSource[] };
type SourceList = { connections: ProjectConnection[]; repositories: SourceRepository[]; legacySources: LogSource[] };
type DirectoryItem = { name: string; boundProjectId: string | null; legacySourceId: string | null };
type DirectoryPage = { items: DirectoryItem[]; nextOffset: number | null };

export const repositorySourcesMarkup = `<section class="card" id="repository-sources-panel" aria-label="逐仓配置日志数据源">
<div class="section-title"><h3>仓库日志数据源</h3><button class="button ghost" id="reload-source-rows">刷新配置</button></div>
<p class="muted" id="source-list-status" role="status"></p><div id="repository-source-rows"></div>
<section id="legacy-source-section" hidden><h4>历史数据源</h4><p class="muted">选择归属仓库后，原数据源的消费进度与任务历史将保留。</p><div id="legacy-source-rows"></div></section>
<dialog class="workspace-dialog repository-source-editor" id="repository-source-editor" aria-labelledby="source-editor-heading">
<div class="section-title"><h4 id="source-editor-heading" tabindex="-1"></h4><button class="button ghost" id="close-source-editor">关闭配置</button></div>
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
<div id="store-options"></div><div class="toolbar"><button class="button ghost" id="more-stores" hidden>加载更多</button><button class="button primary" id="bind-stores" disabled>绑定所选 Logstore</button></div></div>
<p id="source-editor-status" role="status" aria-live="polite"></p></dialog></section>`;

export const repositorySourcesStyles = `
#repository-sources-panel{margin-bottom:16px}#repository-sources-panel h4{margin:0}
#repository-sources-panel .workspace{gap:12px;align-items:flex-start}
.repo-source-meta{font-size:12px;color:var(--muted);margin-top:4px}
.source-monitor-link{display:block;border:0;background:transparent;text-align:left;text-decoration:underline;text-underline-offset:3px;padding:6px 0;overflow-wrap:anywhere;color:inherit;cursor:pointer}
#legacy-source-section{margin-top:20px;padding-top:18px;border-top:1px solid var(--border)}
.repository-source-editor h4{font-size:18px;overflow-wrap:anywhere}.repository-source-editor .field{margin-bottom:12px}.repository-source-editor .toolbar input{flex:1;min-width:140px}
#store-options{display:grid;gap:8px;margin:16px 0;max-height:320px;overflow:auto}
#store-options label{display:flex;align-items:baseline;gap:8px;overflow-wrap:anywhere}
#source-list-status:empty,#source-editor-status:empty{display:none}
#legacy-source-rows select{max-width:100%;padding:6px}
`;

export function logSourceName(source: Pick<LogSource, "logstore" | "project">, repositoryPath?: string) {
  const stream = source.logstore + " / " + source.project;
  return repositoryPath ? repositoryPath + " · " + stream : stream;
}

// Embedded in the served page. Keep runtime dependencies inside the function or pass them in.
export function createRepositorySources(escape: (value: string) => string, sourceName: typeof logSourceName, monitor: (sourceId: string) => void, refreshState: () => Promise<void>) {
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => el<HTMLButtonElement>(id);
  const input = (id: string) => el<HTMLInputElement>(id);
  const connectionSelect = el<HTMLSelectElement>("project-connection");
  const editor = el<HTMLDialogElement>("repository-source-editor");
  const fields = ["new-project-name", "new-project-endpoint", "new-project-key", "new-project-secret", "new-project-token"];
  let workspaceId = "";
  let ready = false;
  let snapshot: SourceList = { connections: [], repositories: [], legacySources: [] };
  let projectId = "";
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
    button("bind-stores").disabled = blocked || reading || !checked.size;
    button("bind-stores").textContent = checked.size ? "绑定所选 Logstore（" + checked.size + "）" : "绑定所选 Logstore";
    document.querySelectorAll<HTMLButtonElement>("[data-configure-repo]").forEach(b => { b.disabled = blocked; });
    document.querySelectorAll<HTMLButtonElement>("[data-enable-id]").forEach(b => { b.disabled = blocked; });
    const selectors = Array.from(document.querySelectorAll<HTMLSelectElement>("[data-adopt-repository]"));
    for (const select of selectors) select.disabled = blocked;
    document.querySelectorAll<HTMLButtonElement>("[data-adopt-id]").forEach(b => {
      b.disabled = blocked || !selectors.find(s => s.dataset.adoptRepository === b.dataset.adoptId)?.value;
    });
  }

  const statusLabels: Record<string, string> = { CONFIGURED: "已配置", FAILED: "验证失败", VERIFIED: "已验证", ENABLED: "已启用", PAUSED: "已暂停" };
  function adoptLabel(source: LogSource) {
    if (source.status === "PAUSED") return "验证并认领（保持暂停）";
    return source.status === "ENABLED" ? "验证并认领" : "验证、启用并认领";
  }

  function boundSourceRow(source: LogSource, repositoryPath: string) {
    const enable = source.status === "PAUSED" ? '<button class="button" data-enable-id="'+escape(source.id)+'">验证并启用</button>' : "";
    return '<div class="toolbar">'+monitorLink(source, repositoryPath)+'<small>'+escape(statusLabels[source.status] || source.status)+'</small>'+enable+'</div>';
  }

  function monitorLink(source: LogSource, repositoryPath?: string) {
    return '<button class="source-monitor-link" data-monitor-id="'+escape(source.id)+'">'+escape(sourceName(source, repositoryPath))+'</button>';
  }

  function renderRows() {
    el("repository-source-rows").innerHTML = snapshot.repositories.map(repo =>
      '<div class="workspace"><div><strong class="workspace-name">'+escape(repo.pathWithNamespace)+'</strong><div class="repo-source-meta">'+
      escape(repo.investigationBranch || "")+' · '+(repo.sources.length ? repo.sources.length+" 个日志源" : "尚未绑定 Logstore")+'</div>'+
      repo.sources.map(source => boundSourceRow(source, repo.pathWithNamespace)).join("")+'</div><button class="button" aria-haspopup="dialog" aria-controls="repository-source-editor" data-configure-repo="'+escape(repo.projectId)+'">配置日志源</button></div>'
    ).join("");
    el("legacy-source-section").hidden = !snapshot.legacySources.length;
    const options = '<option value="">选择归属仓库…</option>'+snapshot.repositories.map(repo =>
      '<option value="'+escape(repo.projectId)+'">'+escape(repo.pathWithNamespace)+'</option>').join("");
    const streamCounts = new Map<string, number>();
    for (const source of snapshot.legacySources) {
      const key = JSON.stringify([source.project, source.logstore]);
      streamCounts.set(key, (streamCounts.get(key) ?? 0) + 1);
    }
    el("legacy-source-rows").innerHTML = snapshot.legacySources.map(source => {
      const duplicate = (streamCounts.get(JSON.stringify([source.project, source.logstore])) ?? 0) > 1;
      const id = duplicate || source.ownedByProjectId ? '<small>源 ID '+escape(source.id)+'</small>' : '';
      const owner = source.ownedByProjectId ? snapshot.repositories.find(repo => repo.projectId === source.ownedByProjectId) : undefined;
      const details = '<div>'+monitorLink(source, owner?.pathWithNamespace)+'<small>'+escape(source.endpoint)+' · '+escape(statusLabels[source.status] || source.status)+'</small>'+id+'</div>';
      if (source.ownedByProjectId) {
        return '<div class="workspace">'+details+'<small>此日志流已由'+escape(owner?.pathWithNamespace || "已移出的仓库")+'接管，可查看本条历史记录。</small></div>';
      }
      const notice = duplicate ? '<small>认领此源将暂停同一日志流的其他历史源，保留各自的检查点。</small>' : '';
      return '<div class="workspace">'+details+'<div>'+notice+'<div class="toolbar">'+
        '<select aria-label="为 '+escape(source.logstore)+' 选择归属仓库" data-adopt-repository="'+escape(source.id)+'">'+options+'</select>'+
        '<button class="button" data-adopt-id="'+escape(source.id)+'" disabled>'+adoptLabel(source)+'</button></div></div></div>';
    }).join("");
    document.querySelectorAll<HTMLButtonElement>("[data-configure-repo]").forEach(b => b.addEventListener("click", () => {
      if (mutating || !ready) return;
      const repo = snapshot.repositories.find(r => r.projectId === b.dataset.configureRepo);
      if (!repo) return;
      projectId = repo.projectId;
      clearForm();
      el("source-editor-heading").textContent = "配置日志源 · " + repo.pathWithNamespace;
      editor.showModal();
      el("source-editor-heading").focus();
      connectionId = snapshot.connections.some(c => c.id === connectionId) ? connectionId : snapshot.connections[0]?.id || "";
      renderConnections();
      selectConnection();
    }));
    document.querySelectorAll<HTMLButtonElement>("[data-monitor-id]").forEach(b => b.addEventListener("click", () => monitor(b.dataset.monitorId!)));
    document.querySelectorAll<HTMLSelectElement>("[data-adopt-repository]").forEach(s => s.addEventListener("change", updateControls));
    document.querySelectorAll<HTMLButtonElement>("[data-adopt-id]").forEach(b => b.addEventListener("click", () => {
      const sourceId = b.dataset.adoptId!;
      const target = Array.from(document.querySelectorAll<HTMLSelectElement>("[data-adopt-repository]")).find(s => s.dataset.adoptRepository === sourceId)?.value;
      if (!target) return;
      void mutate("source-list-status", async current => {
        const result = await api<LogSource>("log-sources/" + encodeURIComponent(sourceId) + "/adopt", { projectId: target });
        if (!current()) return;
        const notice = result.status === "PAUSED" ? "已认领，保持暂停。" : "已认领并启用。";
        await reloadAfterSave("source-list-status", notice+"消费进度与历史已保留。", current);
      });
    }));
    document.querySelectorAll<HTMLButtonElement>("[data-enable-id]").forEach(b => b.addEventListener("click", () => {
      const sourceId = b.dataset.enableId!;
      const repo = snapshot.repositories.find(r => r.sources.some(source => source.id === sourceId && source.status === "PAUSED"));
      if (!repo) return;
      void mutate("source-list-status", async current => {
        await api("log-sources/"+encodeURIComponent(sourceId)+"/enable", { projectId: repo.projectId });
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
      if (projectId && !data.repositories.some(r => r.projectId === projectId)) closeEditor();
      el("source-list-status").textContent = data.repositories.length ? "" : "暂无已保存仓库，请在仓库设计器中选择仓库并保存。";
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
      const owner = snapshot.repositories.find(r => r.projectId === item.boundProjectId);
      const label = item.legacySourceId ? " · 待认领历史数据源" : item.boundProjectId ? " · 已绑定 "+(owner?.pathWithNamespace || "已移出此 Workspace 的仓库") : "";
      return '<label><input type="checkbox" data-store-name="'+escape(item.name)+'"'+(label ? " disabled" : "")+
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
    if (!projectId || !connectionId) return;
    if (!offset) { items = []; nextOffset = null; query = input("store-search").value.trim(); }
    const request = ++directoryVersion;
    reading = true;
    renderDirectory();
    el("source-editor-status").textContent = "";
    try {
      const params = new URLSearchParams({ search: query, offset: String(offset), limit: "25" });
      const data = await api<DirectoryPage>("sls-connections/"+encodeURIComponent(connectionId)+"/logstores?"+params);
      if (request !== directoryVersion) return;
      for (const row of data.items) if (row.boundProjectId || row.legacySourceId) checked.delete(row.name);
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
    el("credential-help").textContent = "凭据留空时使用服务端环境变量。临时 STS 凭据需填写对应的 Security Token。保存后当前 Workspace 的仓库可复用此连接。";
    el("project-connection-fields").hidden = Boolean(connectionId);
    el("logstore-directory").hidden = !connectionId;
    if (connectionId) void browse();
    else updateControls();
  }

  function closeEditor() {
    projectId = "";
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
    el("credential-help").textContent = "输入新凭据，或全部留空以读取服务端环境变量。更新过期的 STS 凭据时，请同时提供新的 AccessKey ID、AccessKey Secret 和 Security Token。所有已绑定 Logstore 验证通过后将共用新凭据。";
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
    el("source-editor-status").textContent = wasRenewing ? "凭据已更新。绑定和消费进度已保留。" : "连接已保存。";
  }));
  button("bind-stores").addEventListener("click", () => void mutate("source-editor-status", async current => {
    if (!checked.size || !projectId || !connectionId) return;
    await api("log-source-bindings", { projectId, connectionId, logstores: Array.from(checked) });
    if (!current()) return;
    closeEditor();
    await reloadAfterSave("source-list-status", "所选 Logstore 已绑定。", current);
  }));

  return {
    setWorkspace(id: string, canEdit: boolean) {
      if (id === workspaceId && ready === canEdit) return;
      workspaceVersion++; listVersion++;
      workspaceId = id; ready = canEdit; mutating = false; connectionId = "";
      snapshot = { connections: [], repositories: [], legacySources: [] };
      closeEditor(); renderRows();
      el("source-list-status").textContent = id ? "正在加载仓库日志源…" : "请先选择 Workspace。";
      if (id) void load();
    },
    reload() { if (!mutating) void load(); }
  };
}
