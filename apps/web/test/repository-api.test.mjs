import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {isolatedDatabase} from '../../control-plane/test/database-fixture.ts';

test('workspace HTTP API forwards pagination, persists configuration, and rejects malformed or unauthorized saves', {skip:!process.env.DATABASE_URL}, async(t)=>{
 const db=await isolatedDatabase(process.env.DATABASE_URL);const oldUrl=process.env.DATABASE_URL;process.env.DATABASE_URL=db.connectionString;process.env.PORT='0';
 const {getWebRuntime}=await import('../dist/control-plane.js');const runtime=await getWebRuntime();
 runtime.prisma=db.prisma;runtime.userId=(await db.prisma.user.create({data:{authSubject:'http-fixture-user'}})).id;
 const connection=await runtime.prisma.gitLabConnection.create({data:{userId:runtime.userId,instanceUrl:'http://git.example',authType:'PAT',accessTokenCiphertext:'fixture',credentialKeyVersion:'v1'}});
 const group=await runtime.prisma.gitLabGroup.create({data:{connectionId:connection.id,externalGroupId:'g',fullPath:'group'}});
 const workspace=await runtime.prisma.groupWorkspace.create({data:{groupId:group.id,relativePath:'w',status:'READY',automationEnabled:false}});
 runtime.gitlab.getAccessToken=async()=>"fixture";
 runtime.checkout={prepare:async({branch})=>({branch,headSha:"a".repeat(40),status:"READY"})};
 let groupPage=0,catalogPage=0,branchPage=0;
 runtime.gitlab.listGroups=async(_u,_c,page)=>{groupPage=page;return {items:[],nextPage:null,nextCursor:null}};
 runtime.gitlab.getGroup=async()=>({id:'g',fullPath:'group',name:'group',role:'DEVELOPER',roleCheckedAt:null});
 const project={id:'p',groupId:'g',name:'api',pathWithNamespace:'group/api',defaultBranch:'main',webUrl:'http://git.example/group/api',remoteUrl:'http://git.example/group/api.git'};
 runtime.gitlab.listWorkspaceProjects=async()=>[project];
 runtime.gitlab.listProjects=async(_u,_c,_g,page)=>{catalogPage=page;return {items:[project],nextPage:null,nextCursor:null}};
 runtime.gitlab.listBranches=async(_u,_c,_p,page)=>{branchPage=page;return {items:[{name:'main',commitSha:'a'.repeat(40)}],nextPage:null,nextCursor:null}};
 runtime.gitlab.getBranch=async(_u,_c,_p,branch)=>({name:branch,commitSha:'a'.repeat(40)});
 const {server}=await import('../dist/index.js');if(!server.listening)await once(server,'listening');const port=server.address().port;const base=`http://127.0.0.1:${port}`;
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await runtime.close();await db.close();process.env.DATABASE_URL=oldUrl});
 assert.equal((await fetch(`${base}/api/gitlab/connections/${connection.id}/groups?page=2`)).status,200);assert.equal(groupPage,2);
 const endpoint=`${base}/api/workspaces/${workspace.id}`;
 assert.equal((await fetch(endpoint+'/repository-catalog?groupId=g&page=3')).status,200);assert.equal(catalogPage,3);
 assert.equal((await fetch(endpoint+'/repository-branches?projectId=p&page=4')).status,200);assert.equal(branchPage,4);
 const put=(id,body)=>fetch(`${base}/api/workspaces/${id}/repository-groups`,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const config={expectedVersion:0,nodes:[{externalGroupId:'g',x:80,y:80,repositories:[{externalProjectId:'p',branch:'main'}]}]};
 assert.equal((await put(workspace.id,config)).status,200);
 assert.equal((await (await fetch(endpoint+'/repository-groups')).json()).nodes[0].repositories[0].branch,'main');
 assert.equal((await put(workspace.id,{nodes:'invalid'})).status,400);
 assert.equal((await put('00000000-0000-0000-0000-000000000000',config)).status,404);
 assert.equal((await runtime.prisma.groupWorkspace.findUniqueOrThrow({where:{id:workspace.id}})).automationEnabled,false);
 const repo = await runtime.prisma.project.findFirstOrThrow({where:{externalProjectId:'p',connectionId:connection.id}});
 const source = await runtime.prisma.dataSourceConnection.create({data:{
   workspaceId:workspace.id, type:'ALIYUN_SLS', configJson:{project:'logs', logstore:'api'},
   streamKey:'logs/api', status:'ENABLED', credentialsCiphertext:'fixture', credentialKeyVersion:'v1'
 }});
 const otherGroup=await db.prisma.gitLabGroup.create({data:{connectionId:connection.id,externalGroupId:'other',fullPath:'other'}});
 const otherWorkspace=await db.prisma.groupWorkspace.create({data:{groupId:otherGroup.id,relativePath:'other',status:'READY'}});
 await db.prisma.workspaceRepository.create({data:{workspaceId:otherWorkspace.id,projectId:repo.id,investigationBranch:'main'}});

 async function state(id, filter = '') {
   const response=await fetch(base+'/api/state?workspaceId='+id+'&taskFilter='+filter);
   assert.equal(response.status,200);
   return response.json();
 }
 const rename=(name)=>fetch(endpoint+'/name',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({displayName:name})});
 for(const name of [null,'  ','a'.repeat(101),'a\nb']) assert.equal((await rename(name)).status,400);
 assert.equal((await rename('  交易平台  ')).status,200);
 const owner=runtime.userId;
 try {
   runtime.userId=(await db.prisma.user.create({data:{authSubject:'rename-outsider'}})).id;
   assert.equal((await rename('越权改名')).status,404);
 } finally { runtime.userId=owner; }
 const firstState=await state(workspace.id);
 const renamed=firstState.workspaces.find(w=>w.id===workspace.id);
 assert.equal(renamed.displayName,'交易平台');
 assert.equal(renamed.group,'group');
 assert.equal(renamed.relativePath,'w');
 assert.equal(firstState.workspaces.find(w=>w.id===otherWorkspace.id).displayName,null);
 assert.equal(firstState.workspaces.find(w=>w.id===workspace.id).repositories[0].status,"READY");
 assert.equal(firstState.workspaces.find(w=>w.id===otherWorkspace.id).repositories[0].checkoutPath,null);
 assert.deepEqual(firstState.sources.map(item=>item.id),[source.id]);
 assert.deepEqual((await state(otherWorkspace.id)).sources,[]);
 assert.equal(firstState.sources[0].credentialsCiphertext,undefined);
 assert.equal(firstState.projects.find(item=>item.id===repo.id).detection,undefined);

 const now=new Date();
 async function createTask(position,originProjectId,status) {
   const event=await db.prisma.errorEvent.create({data:{dataSourceConnectionId:source.id,sourcePositionKey:position,
     sourceTimestamp:now,logEvidenceJson:{msg:'error '+position},fingerprint:position,originProjectId}});
   return db.prisma.investigationTask.create({data:{errorEventId:event.id,workspaceId:workspace.id,status,
     investigationResultJson:status==='PENDING_IDENTIFICATION'?{identificationReason:'同名工作负载匹配多个仓库'}:{}}});
 }
 const pending=await createTask('pending',null,'PENDING_IDENTIFICATION');
 const confirmed=await createTask('confirmed',repo.id,'INVESTIGATION_PENDING');
 const tasks=(await state(workspace.id)).tasks;
 assert.equal(tasks.length,2);
 for(const [task,reportingRepository] of [[pending,null],[confirmed,{id:repo.id,pathWithNamespace:'group/api'}]]) {
   const summary=tasks.find(item=>item.id===task.id);
   const response=await fetch(base+'/api/tasks/'+task.id);
   assert.equal(response.status,200);
   for(const payload of [summary,await response.json()]) {
     assert.deepEqual(payload.reportingRepository,reportingRepository);
     assert.equal(payload.triggerSourceId,source.id);
     assert.equal(payload.triggerSourceName,'api / logs');
     assert.equal(payload.identificationReason,task.id===pending.id?'同名工作负载匹配多个仓库':null);
   }
 }
 assert.equal(tasks.find(item=>item.id===pending.id).statusLabel,'待识别');
 assert.deepEqual((await state(otherWorkspace.id)).tasks,[]);
 assert.equal((await fetch(base+'/api/sls/verify',{method:'POST'})).status,404);

 // A completed task can predate the entire unfiltered page.
 const verified = await createTask('old-verified',repo.id,'VERIFIED');
 const closed = await createTask('old-closed',repo.id,'CLOSED');
 await db.prisma.investigationTask.update({where:{id:verified.id},data:{lastSeenAt:new Date(1000)}});
 await db.prisma.investigationTask.update({where:{id:closed.id},data:{lastSeenAt:new Date(2000)}});
 await createTask('failed',repo.id,'FAILED');
 const approval = await createTask('needs-approval',repo.id,'AWAITING_APPROVAL');
 const running = await createTask('investigating',repo.id,'INVESTIGATING');
 const repairing = await createTask('repairing',repo.id,'REPAIRING');
 await db.prisma.investigationTask.updateMany({where:{id:{in:[approval.id,running.id,repairing.id]}},data:{lastSeenAt:new Date(3000)}});
 const events = Array.from({length:100},(_,i)=>({id:randomUUID(),dataSourceConnectionId:source.id,
   sourcePositionKey:'new-'+i,sourceTimestamp:now,logEvidenceJson:{},fingerprint:'new-'+i}));
 await db.prisma.errorEvent.createMany({data:events});
 await db.prisma.investigationTask.createMany({data:events.map(event=>({errorEventId:event.id,workspaceId:workspace.id}))});
 const filtered = await state(workspace.id,'completed');
 assert.equal(filtered.overview.pendingApprovals,1);
 assert.equal(filtered.overview.workspaceId,workspace.id);
 assert.ok(filtered.overview.errorCount>=100);
 assert.deepEqual((await state(otherWorkspace.id)).overview,{workspaceId:otherWorkspace.id,errorCount:0,pendingApprovals:0});
 assert.equal(filtered.tasks.length,100);
 assert.ok(filtered.tasks.every(t=>t.id!==closed.id && t.id!==verified.id));
 assert.deepEqual(filtered.completedTasks.map(t=>t.id),[closed.id,verified.id]);
 assert.deepEqual((await state(otherWorkspace.id,'completed')).completedTasks,[]);
 const queued = (await state(workspace.id,'pending')).pendingTasks;
 assert.equal(queued.length,100);
 assert.ok(queued.every(t=>t.status==='INVESTIGATION_PENDING'));
 assert.deepEqual(new Set((await state(workspace.id,'open')).openTasks.map(t=>t.id)),new Set([running.id,repairing.id]));
 assert.deepEqual((await state(workspace.id,'approval')).approvalTasks.map(t=>t.id),[approval.id]);
 assert.deepEqual((await state(otherWorkspace.id,'approval')).approvalTasks,[]);

 await runtime.prisma.groupWorkspace.update({where:{id:workspace.id},data:{automationEnabled:true}});
 const {PrismaSlsDetectionStore} = await import('@qolmesgpt/control-plane');
 const consumer = new PrismaSlsDetectionStore(db.prisma,{getKey:()=>Buffer.alloc(32)});
 assert.equal(await consumer.claim(source.id,'test','worker'),true);
 assert.equal((await put(workspace.id,{expectedVersion:1,nodes:[]})).status,200);
 assert.equal(await consumer.renew(source.id,'worker'),true);
 assert.deepEqual((await state(workspace.id)).sources.map(item=>item.id),[source.id]);
 assert.equal((await put(workspace.id,{...config,expectedVersion:2})).status,200);
 assert.equal(await consumer.renew(source.id,'worker'),true);
});
