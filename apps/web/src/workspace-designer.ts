export const designerStyles = String.raw`
@media(min-width:901px){.shell.workspace-rail-open{grid-template-columns:var(--nav-width,64px) 214px minmax(0,1fr)}}
.workspace-rail{min-width:0;height:100dvh;position:sticky;top:0;overflow:auto;padding:18px 12px;background:#fbfcfe;border-right:1px solid var(--border)}
.workspace-rail-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 4px 16px}
.workspace-rail h2{margin:0;color:var(--text);font-size:14px;letter-spacing:-.015em}
.workspace-rail .workspace-add{width:30px;height:30px;min-height:30px;padding:0;color:var(--accent,#495de0);font-size:20px;line-height:1}
.workspace-choice{display:block;position:relative;width:100%;max-width:100%;margin:3px 0;padding:10px 10px 10px 13px;overflow-wrap:anywhere;color:var(--muted);border:1px solid transparent;border-radius:7px;background:transparent;text-align:left}
.workspace-choice:hover{background:#f2f4fb}.workspace-choice[aria-current=true]{background:#eef1ff;border-color:#d6ddff}
.workspace-choice[aria-current=true]::before{position:absolute;content:"";background:var(--accent,#495de0);width:3px;border-radius:2px;top:10px;bottom:10px;left:0}
.workspace-choice strong,.workspace-choice small{display:block}.workspace-choice strong{font-size:13px;color:var(--text);font-weight:600}.workspace-choice[aria-current=true] strong{color:#364ab6}
.workspace-choice small{margin-top:4px;color:var(--muted);font-size:11px}.workspace-choice small::before{display:inline-block;content:"";width:6px;height:6px;margin:0 5px 1px 0;border-radius:50%;background:#929aaf}
.workspace-choice small[data-state=READY]::before{background:#198772}.workspace-choice small[data-state=FAILED]::before{background:#cb424c}
.workspace-open-feedback{margin:0 0 12px}.workspace-detail-heading{display:flex;align-items:center;gap:10px;min-width:0;margin:0 0 14px}.workspace-detail-heading span{font-size:12px;color:var(--muted)}
.workspace-detail-heading strong{min-width:0;font-size:18px;font-weight:650;line-height:1.4;letter-spacing:-.025em;overflow-wrap:anywhere}
.workspace-detail-heading{flex-wrap:wrap}.workspace-detail-heading form:not([hidden]){display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.workspace-detail-heading input{width:min(32ch,100%);padding:6px 9px;border:1px solid var(--border);border-radius:6px;font:inherit;color:var(--text)}
.workspace-create-page{max-width:760px;margin:0 auto 24px;padding:24px}.workspace-create-page .dialog-footer{align-items:flex-end}.workspace-create-page .dialog-footer small{max-width:48ch}
.workspace-tabs{display:flex;align-items:center;gap:6px;margin-bottom:18px;padding-bottom:8px;border-bottom:1px solid var(--border)}
.workspace-tabs button{min-height:34px;padding:6px 13px;color:var(--muted);border:1px solid transparent;border-radius:6px;background:transparent;font-size:13px;white-space:nowrap}
.workspace-tabs button:hover{background:#f4f6fb}.workspace-tabs button[aria-selected=true]{color:#394fc1;background:#edf0ff;border-color:#dce2fd;font-weight:600}
.source-monitor-select{margin-bottom:16px}.workspace-source-list .workspace-name{overflow-wrap:anywhere}
#workspace-designer{min-width:0;overflow:hidden;border:1px solid var(--border);border-radius:10px;background:var(--surface);box-shadow:0 2px 7px #25335408}
.designer-header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:13px 16px;background:var(--surface);border-bottom:1px solid var(--border)}
.designer-header h3{display:flex;align-items:center;gap:9px;margin:0;font-size:15px}
.designer-badge{padding:2px 7px;color:#4c5ab1;background:#eef0ff;border-radius:5px;font-size:11px;font-weight:600;white-space:nowrap}
.designer-message{margin:3px 0 0;min-height:16px;font-size:11px;line-height:1.5;color:var(--muted)}
.designer-layout{display:grid;grid-template-columns:minmax(0,1fr);min-height:0}
.designer-layout.editing{grid-template-columns:minmax(0,1fr) clamp(250px,23vw,320px)}
.repository-canvas{position:relative;min-width:0;height:clamp(370px,58dvh,680px);overflow:auto;overscroll-behavior:contain;background-color:#f5f6fa;background-image:radial-gradient(circle,#cdd1e1 .85px,transparent 1px);background-size:12px 12px}
.canvas-world{position:relative;min-width:100%;min-height:100%}
.canvas-empty{position:relative;text-align:center;margin:0 auto;padding:clamp(65px,18vh,155px) 20px 24px;max-width:400px;font-size:13px;color:var(--muted);line-height:1.65}
.canvas-empty strong{display:block;font-size:16px;margin-bottom:5px;color:var(--text)}
.group-node{position:absolute;width:233px;max-width:none;text-align:left;color:var(--text);border:1px solid #cfd5e0;border-radius:8px;background:var(--surface);padding:11px 13px 10px 15px;box-shadow:0 2px 5px #1c2e4b0c;cursor:grab;touch-action:none}
.group-node::before{content:"";position:absolute;left:0;top:13px;bottom:13px;width:3px;border-radius:0 3px 3px 0;background:#8596ef}
.group-node:hover{border-color:#a6afda;box-shadow:0 3px 9px #24335e15}
.group-node.selected{border-color:#687af7;box-shadow:0 0 0 2px #6476fb32,0 4px 12px #364caa14}
.group-node.selected::before{background:#5268ef}.group-node:active{cursor:grabbing}
.node-type{display:flex;align-items:center;gap:6px;margin-bottom:7px;color:#53618c;font-size:11px;font-weight:600}
.group-mark{position:relative;display:inline-grid;place-items:center;flex:none;width:23px;height:23px;border-radius:5px;background:#ebefff;color:#5066d7}
.group-mark::before{content:"";width:9px;height:8px;border:1.5px solid currentColor;border-top-width:3px;border-radius:2px}
.group-node strong{display:block;overflow-wrap:anywhere;font-size:13px;font-weight:650;line-height:1.35}
.node-footer{display:flex;gap:7px;align-items:center;justify-content:space-between;min-width:0;margin-top:9px;padding-top:8px;border-top:1px solid #ecedf3;font-size:10px;line-height:1.4;color:var(--muted)}
.node-footer small{flex:none;font-size:11px}.node-branches{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 6px;border-radius:4px;background:#f1f3f8;color:#465574;font-size:10px}
.repository-editor{min-width:0;max-height:clamp(370px,58dvh,680px);overflow:auto;overscroll-behavior:contain;padding:16px;background:var(--surface);border-left:1px solid var(--border)}
.editor-head{display:flex;gap:8px;align-items:center;margin:-16px -16px 16px;padding:12px 16px;border-bottom:1px solid var(--border)}
.editor-head h4{margin:0;flex:1;font-size:14px}.editor-head .button{min-height:32px;width:32px;padding:0;font-size:18px}
.repository-editor select{width:100%;min-height:34px;padding:5px 8px;max-width:100%;color:var(--text);background:var(--surface);border:1px solid #cdd3df;border-radius:5px}
.repository-editor .field label{display:block;margin-bottom:5px;font-size:12px;font-weight:600}
.editor-help{font-size:12px;line-height:1.55;color:var(--muted);margin:12px 0 16px}
#repository-projects h5{margin:14px 0 4px;font-size:12px;font-weight:650}
.editor-project{padding:9px 0;border-bottom:1px solid #e7eaf1}
.editor-project label{display:flex;align-items:flex-start;gap:6px;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.editor-project input[type=checkbox]{margin:3px 0 0;flex:none;accent-color:var(--accent,#495de0)}
.editor-project select{margin:6px 0 0;font-size:12px}
.editor-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:16px}
.repository-versions{margin:12px 0;padding:12px;background:#f8f9fd;border:1px solid var(--border);border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
.topbar .workspace-switcher:first-child{display:none}.topbar .context-selectors{grid-template-columns:minmax(0,1fr)}
@media(max-width:900px){
 .workspace-rail{position:static;height:auto;overflow:visible;min-width:0;padding:9px 14px;background:#fbfcfe;border-right:0;border-bottom:1px solid var(--border)}
 .workspace-rail-head{margin:0 0 6px}.workspace-rail h2{font-size:13px}
 #workspace-choices{display:flex;align-items:stretch;gap:6px;max-width:100%;overflow-x:auto}
 .workspace-choice{width:auto;min-width:135px;max-width:min(100%,260px);flex:none;padding:6px 9px 6px 13px}
}
@media(max-width:740px){
 .workspace-rail .workspace-add{min-height:34px;width:34px}.workspace-tabs{gap:2px;max-width:100%;overflow-x:auto}
 .workspace-tabs button{padding:7px 9px}.workspace-detail-heading{flex-wrap:wrap;gap:3px 9px}
 .designer-header{padding:11px 12px;flex-wrap:wrap}.designer-header .toolbar{gap:6px}.designer-layout.editing{grid-template-columns:minmax(0,1fr)}
 .repository-canvas{height:clamp(285px,46dvh,420px)}.group-node{width:212px}.designer-layout.editing .repository-canvas{height:clamp(180px,29dvh,270px)}
 .repository-editor{border-left:0;border-top:1px solid var(--border);max-height:none;overflow:visible}
 .workspace-create-page{padding:16px}
}
`;

export const workspaceRail = `<aside class="workspace-rail" id="workspace-rail" aria-label="Workspace 列表" hidden>
<div class="workspace-rail-head"><h2>Workspaces</h2><button class="button ghost workspace-add" id="rail-new-workspace" aria-label="新建 Workspace" title="新建 Workspace">＋</button></div><div id="workspace-choices"></div></aside>`;

export const designerMarkup = `<div class="workspace-detail-heading" id="workspace-detail-heading"><span>Workspace 详情</span><strong id="workspace-detail-name"></strong>
<button class="button ghost" id="edit-workspace-name" aria-label="编辑 Workspace 名称" hidden>编辑名称</button>
<form id="workspace-name-form" hidden><input id="workspace-name-input" aria-label="Workspace 名称" required maxlength="100"><button class="button primary" type="submit" id="save-workspace-name">保存</button><button class="button ghost" type="button" id="cancel-workspace-name">取消</button><span id="workspace-name-error" role="alert"></span></form></div>
<div class="workspace-open-feedback notice" id="workspace-opened-feedback" role="status" aria-live="polite" hidden></div>
<div class="workspace-tabs" id="workspace-tabs" role="tablist" aria-label="Workspace 内容"><button role="tab" id="workspace-tab-overview" aria-controls="workspace-overview" aria-selected="true">总览</button><button role="tab" id="workspace-tab-designer" aria-controls="workspace-designer" aria-selected="false">仓库设计器</button><button role="tab" id="workspace-tab-sources" aria-controls="workspace-sources" aria-selected="false">日志数据源</button><button role="tab" id="workspace-tab-tasks" aria-controls="workspace-activity" aria-selected="false">调查任务</button></div>
<section id="workspace-designer" hidden aria-label="Workspace 仓库设计器">
<div class="designer-header"><div><h3>仓库设计器 <span class="designer-badge" id="designer-count">Group 仓库</span></h3><div class="designer-message" id="designer-message" role="status" aria-live="polite"></div></div><div class="toolbar"><button class="button" id="add-group-node">＋ Group 仓库</button><button class="button primary" id="save-repository-canvas">保存配置</button></div></div>
<div class="designer-layout" id="designer-layout"><div class="repository-canvas" id="repository-canvas"><div class="canvas-world" id="repository-nodes"></div></div>
<aside class="repository-editor" id="repository-editor" aria-label="编辑 Group 仓库" hidden><div class="editor-head"><span class="group-mark" aria-hidden="true"></span><h4>Group 仓库</h4><button class="button ghost" id="close-repository-editor" aria-label="关闭仓库编辑">×</button></div><div class="field"><label for="repository-group-select">GitLab Group</label><select id="repository-group-select"><option value="">选择 Group…</option></select></div><p class="editor-help">选择用于调查的仓库，并分别指定分支。每次调查读取分支最新提交，结论记录实际 SHA。</p><div id="repository-projects"></div><div class="editor-actions"><button class="button ghost" id="remove-group-node">移除此节点</button><button class="button ghost" id="cancel-repository-changes">取消修改</button></div></aside></div></section>`;
export const designerScript = String.raw`
function workspaceLabel(w){return w.displayName||w.group}
function createWorkspaceDesigner(actions){
var workspaceId='',connectionId='',version=0,nodes=[],selected=-1,dirty=false,busy=false,generation=0,groups=[],catalog=[],branchOptions={},tab='overview',catalogGeneration=0,loaded=false,createMode=false,workspaceState={workspaces:[],sources:[]};
var el=function(id){return document.getElementById(id)};
function lockEditing(){el('repository-group-select').disabled=busy||!loaded;['remove-group-node','cancel-repository-changes','close-repository-editor','add-group-node'].forEach(function(id){el(id).disabled=busy||!loaded});document.querySelectorAll('[data-project], [data-project-branch]').forEach(function(input){input.disabled=busy||!loaded})}
var activeView='projects';
function updateWorkspaceTitle(){
  if(activeView!=='projects')return;
  var active=(workspaceState.workspaces||[]).find(function(w){return w.id===workspaceId});
  var label=tab==='designer'?'仓库设计器':tab==='sources'?'日志数据源':tab==='overview'?'运行总览':'调查任务';
  el('page-title').textContent=createMode?'新建 Workspace':active?label+' · '+workspaceLabel(active):label;
}
function message(text){el('designer-message').textContent=text}
async function request(url,options){var r=await fetch(url,options);var data=await r.json();if(!r.ok)throw new Error(data.message||'请求失败');return data}
function endpoint(path){return '/api/workspaces/'+encodeURIComponent(workspaceId)+'/'+path}
function markDirty(){dirty=true;message('有未保存的修改');el('save-repository-canvas').disabled=busy||!workspaceId}
function renderNodes(){
 el('designer-count').textContent=nodes.length+' 个 Group';
 el('repository-nodes').innerHTML=nodes.length?nodes.map(function(n,i){
   var branches=Array.from(new Set(n.repositories.map(function(r){return r.branch}).filter(Boolean)));
   var badge=branches.length?'<span class="node-branches" title="'+esc(branches.join(' · '))+'">'+esc(branches.join(' · '))+'</span>':'';
   return '<button class="group-node '+(selected===i?'selected':'')+'" data-node="'+i+'" style="left:'+Number(n.x)+'px;top:'+Number(n.y)+'px" aria-label="编辑 Group 仓库：'+esc(n.fullPath||'选择 Group')+'" aria-expanded="'+String(i===selected)+'" aria-controls="repository-editor"><span class="node-type"><span class="group-mark" aria-hidden="true"></span>GitLab Group</span><strong>'+esc(n.fullPath||'选择 GitLab Group')+'</strong><span class="node-footer"><small>'+n.repositories.length+' 个调查仓库</small>'+badge+'</span></button>';
 }).join(''):'<div class="canvas-empty"><strong>建立你的调查代码范围</strong>添加 Group 仓库节点，关联多个项目并选择调查分支。</div>';
document.querySelectorAll('[data-node]').forEach(function(button){button.addEventListener('click',function(){selectNode(Number(button.dataset.node))});button.addEventListener('pointerdown',function(event){if(event.button!==0||busy||!loaded)return;var i=Number(button.dataset.node),x=event.clientX,y=event.clientY,baseX=nodes[i].x,baseY=nodes[i].y,moved=false;button.setPointerCapture(event.pointerId);var move=function(e){if(busy||!loaded)return;if(Math.abs(e.clientX-x)+Math.abs(e.clientY-y)>5)moved=true;if(!moved)return;nodes[i].x=Math.round(Math.max(0,Math.min(5000,baseX+e.clientX-x)));nodes[i].y=Math.round(Math.max(0,Math.min(5000,baseY+e.clientY-y)));button.style.left=nodes[i].x+'px';button.style.top=nodes[i].y+'px';markDirty()};var up=function(){button.removeEventListener('pointermove',move);button.removeEventListener('pointerup',up)};button.addEventListener('pointermove',move);button.addEventListener('pointerup',up)})});
el('repository-editor').hidden=selected<0;el('designer-layout').classList.toggle('editing',selected>=0);lockEditing()}
async function loadGroups(ownGeneration){var page=1,items=[];for(var n=0;n<1000;n++){var result=await request('/api/gitlab/connections/'+encodeURIComponent(connectionId)+'/groups?page='+page);items=items.concat(result.items||[]);if(!result.nextPage)break;if(n===999)throw new Error('Group 目录超过 1000 页，无法完整加载');page=result.nextPage}if(ownGeneration!==generation)return;groups=items;if(selected>=0)groupSelect()}
function groupSelect(){
  var node=nodes[selected];
  if(!node)return;
  var usedGroups=new Set(nodes.filter(other=>other!==node).map(other=>other.externalGroupId));
  var options=groups.filter(group=>!usedGroups.has(group.id));
  if(node.externalGroupId&&!options.some(group=>group.id===node.externalGroupId)){
    options.push({id:node.externalGroupId,fullPath:node.fullPath});
  }
  var collator=new Intl.Collator('en',{sensitivity:'base'});
  options.sort((left,right)=>collator.compare(left.fullPath,right.fullPath));
  var select=el('repository-group-select');
  select.innerHTML='<option value="">选择 Group…</option>'+options.map(group=>'<option value="'+esc(group.id)+'">'+esc(group.fullPath)+'</option>').join('');
  select.value=node.externalGroupId||'';
}
async function loadCatalog(){var index=selected,n=nodes[index],ownGeneration=generation,ownCatalog=++catalogGeneration;if(!n)return;catalog=[];el('repository-projects').innerHTML=n.externalGroupId?'正在读取仓库…':'先选择 GitLab Group';if(!n.externalGroupId)return;try{var items=[],page=1,data;for(var count=0;count<1000;count++){data=await request(endpoint('repository-catalog?groupId='+encodeURIComponent(n.externalGroupId)+'&page='+page));if(ownGeneration!==generation||ownCatalog!==catalogGeneration)return;items=items.concat(data.items||[]);if(!data.nextPage)break;if(data.nextPage<=page)throw new Error('仓库分页无效');page=data.nextPage}if(ownGeneration!==generation||ownCatalog!==catalogGeneration||selected!==index)return;catalog=items;renderProjects();if(data.nextPage)message('目录达到 100000 个仓库上限，结果不完整')}catch(error){if(ownGeneration===generation&&ownCatalog===catalogGeneration)el('repository-projects').textContent=error.message}}
function renderProjects(){
  var node=nodes[selected];
  if(!node)return;
  var usedProjects=new Set(nodes.flatMap(other=>other.repositories.map(repo=>repo.externalProjectId)));
  var byId=new Map(catalog.map(project=>[project.id,project]));
  var selectedRows=node.repositories.map(function(repo){
    var id=repo.externalProjectId;
    var branches=new Set([repo.branch,...(branchOptions[id]||[])]);
    var project=byId.get(id);
    if(project)branches.add(project.defaultBranch);
    var options=Array.from(branches,branch=>'<option value="'+esc(branch)+'" '+(branch===repo.branch?'selected':'')+'>'+esc(branch)+'</option>').join('');
    return '<div class="editor-project"><label><input type="checkbox" data-project="'+esc(id)+'" checked />'+esc(repo.pathWithNamespace)+'</label><select data-project-branch="'+esc(id)+'" aria-label="'+esc(repo.pathWithNamespace)+' 调查分支">'+options+'</select></div>';
  });
  var availableRows=Array.from(byId.values()).filter(project=>!usedProjects.has(project.id)).map(function(project){
    return '<div class="editor-project"><label><input type="checkbox" data-project="'+esc(project.id)+'" />'+esc(project.pathWithNamespace)+'</label></div>';
  });
  el('repository-projects').innerHTML=(selectedRows.length?'<h5>已选仓库</h5>'+selectedRows.join(''):'')+
    '<h5>可选仓库</h5>'+(availableRows.join('')||'<p class="muted">该 Group 暂无可选仓库。</p>');
  document.querySelectorAll('[data-project]').forEach(function(box){
    box.addEventListener('change',function(){
      if(busy||!loaded)return;
      var id=box.dataset.project;
      if(box.checked){
        var project=byId.get(id);
        if(!project||usedProjects.has(id))return;
        node.repositories.push({externalProjectId:id,pathWithNamespace:project.pathWithNamespace,branch:project.defaultBranch});
        loadBranches(id);
      }else{
        node.repositories=node.repositories.filter(repo=>repo.externalProjectId!==id);
      }
      markDirty();renderProjects();renderNodes();
    });
  });
document.querySelectorAll('[data-project-branch]').forEach(function(select){select.addEventListener('focus',function(){loadBranches(select.dataset.projectBranch)});select.addEventListener('change',function(){if(busy||!loaded)return;var r=node.repositories.find(function(r){return r.externalProjectId===select.dataset.projectBranch});if(r){r.branch=select.value;markDirty();renderNodes()}})});lockEditing()}
async function loadBranches(id){if(branchOptions[id])return;var ownGeneration=generation,index=selected;try{var page=1,items=[];for(var n=0;n<1000;n++){var data=await request(endpoint('repository-branches?projectId='+encodeURIComponent(id)+'&page='+page));items=items.concat((data.items||[]).map(function(b){return b.name}));if(!data.nextPage)break;if(n===999)throw new Error('分支目录超过 1000 页，无法完整加载');page=data.nextPage}if(ownGeneration!==generation||index!==selected)return;branchOptions[id]=items;renderProjects()}catch(error){if(ownGeneration===generation)message('分支列表读取失败：'+error.message)}}
function selectNode(index){if(busy||!loaded)return;selected=index;renderNodes();groupSelect();loadCatalog();}
async function load(){var ownGeneration=++generation;selected=-1;nodes=[];dirty=false;busy=false;loaded=false;branchOptions={};lockEditing();renderNodes();el('save-repository-canvas').disabled=true;if(!workspaceId){message('请先选择或新建 Workspace');return}message('正在加载仓库配置…');try{var data=await request(endpoint('repository-groups'));if(ownGeneration!==generation)return;version=data.version;connectionId=data.connectionId;nodes=data.nodes||[];loaded=true;el('save-repository-canvas').disabled=false;renderNodes();message(nodes.length?'点击 Group 节点编辑仓库与调查分支':'点击“＋ Group 仓库”开始配置');await loadGroups(ownGeneration)}catch(error){if(ownGeneration===generation){message(error.message);el('save-repository-canvas').disabled=true}}}
var panels={overview:'workspace-overview',designer:'workspace-designer',sources:'workspace-sources',tasks:'workspace-activity'};
function updatePanels(){
  Object.keys(panels).forEach(function(key){
    el(panels[key]).hidden=createMode||tab!==key;
    el('workspace-tab-'+key).setAttribute('aria-selected',String(tab===key));
  });
}
function setTab(next){tab=next;updateWorkspaceTitle();updatePanels();if(actions.onTab)actions.onTab(next);if(next==='designer'&&workspaceId&&nodes.length===0&&!dirty)load()}
Object.keys(panels).forEach(function(key){el('workspace-tab-'+key).addEventListener('click',function(){setTab(key)})});
el('rail-new-workspace').addEventListener('click',actions.onNew);
el('add-group-node').addEventListener('click',async function(){if(!workspaceId||busy||!loaded)return;var ownGeneration=generation;if(!groups.length){try{await loadGroups(ownGeneration)}catch(error){message(error.message);return}}if(ownGeneration!==generation)return;nodes.push({externalGroupId:'',fullPath:'',x:80+(nodes.length%2)*290,y:80+Math.floor(nodes.length/2)*180,repositories:[]});markDirty();selectNode(nodes.length-1)});
el('repository-group-select').addEventListener('change',function(){if(busy||!loaded)return;var node=nodes[selected];if(!node)return;var group=groups.find(function(g){return g.id===el('repository-group-select').value});node.externalGroupId=group?group.id:'';node.fullPath=group?group.fullPath:'';node.repositories=[];catalog=[];markDirty();renderNodes();loadCatalog()});
el('close-repository-editor').addEventListener('click',function(){if(busy||!loaded)return;selected=-1;catalogGeneration++;renderNodes()});el('remove-group-node').addEventListener('click',function(){if(busy||!loaded||selected<0)return;nodes.splice(selected,1);selected=-1;catalogGeneration++;markDirty();renderNodes()});el('cancel-repository-changes').addEventListener('click',function(){if(!busy)load()});
el('save-repository-canvas').addEventListener('click',async function(){if(!workspaceId||busy||!loaded)return;var ownGeneration=generation,id=workspaceId;if(nodes.some(function(n){return !n.externalGroupId||n.repositories.some(function(r){return !r.branch})})){message('请选择每个节点的 Group 和各仓库调查分支');return}busy=true;el('save-repository-canvas').disabled=true;lockEditing();message('正在验证 Group、仓库与分支并保存…');try{var data=await request(endpoint('repository-groups'),{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({expectedVersion:version,nodes:nodes.map(function(n){return {externalGroupId:n.externalGroupId,x:n.x,y:n.y,repositories:n.repositories.map(function(r){return {externalProjectId:r.externalProjectId,branch:r.branch}})}})})});if(ownGeneration!==generation||id!==workspaceId)return;nodes=data.nodes;version=data.version;dirty=false;selected=-1;renderNodes();message('已保存 · '+nodes.length+' 个 Group，调查将使用所选分支最新代码')}catch(error){if(ownGeneration===generation)message('保存失败，修改已保留：'+error.message)}finally{if(ownGeneration===generation){busy=false;lockEditing();el('save-repository-canvas').disabled=false}}});
return {render:function(state,activeId){workspaceState=state;el('workspace-choices').innerHTML=(state.workspaces||[]).map(function(w){return '<button class="workspace-choice" data-workspace-choice="'+esc(w.id)+'" aria-current="'+String(w.id===activeId)+'"><strong>'+esc(workspaceLabel(w))+'</strong><small data-state="'+esc(w.status||'')+'">'+esc(w.status==='READY'?'已就绪':w.status==='FAILED'?'需要检查':w.status)+' · '+(w.repositories||[]).length+' 个仓库</small></button>'}).join('')||'<p class="muted">暂无 Workspace，请先新建。</p>';document.querySelectorAll('[data-workspace-choice]').forEach(function(button){button.addEventListener('click',function(){actions.onSelect(button.dataset.workspaceChoice)})});var w=(state.workspaces||[]).find(function(w){return w.id===activeId});el('workspace-detail-name').textContent=w?workspaceLabel(w):'';if(workspaceId!==activeId){workspaceId=activeId;load()}updateWorkspaceTitle()},show:function(name){activeView=name;el('workspace-rail').hidden=name!=='projects';el('app-shell').classList.toggle('workspace-rail-open',name==='projects');updateWorkspaceTitle()},showCreate:function(open){createMode=open;updateWorkspaceTitle();el('workspace-create-page').hidden=!open;el('close-workspace-setup').hidden=!open;el('workspace-detail-heading').hidden=open;el('workspace-tabs').hidden=open;updatePanels();el('workspace-opened-feedback').hidden=true},isDirty:function(){return dirty},showTab:function(next){setTab(next)},inspect:function(){return {workspaceId:workspaceId,version:version,nodes:nodes,dirty:dirty,selected:selected,tab:tab,loaded:loaded}}};
}
`;
