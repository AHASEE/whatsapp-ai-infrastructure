"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {createMemoryManager}=require("../src/agent/memory");
const {createRegistry}=require("../src/agent/tools");
const {createStore}=require("../src/agent/store");
const {createManagementRunner}=require("../src/agent/whatsapp-management");
const {executeTask}=require("../src/agent/runtime");
const {createDashboard}=require("../src/agent/dashboard");
const {ADD_MEMBER}=require("../src/agent/whatsapp-members");

let supported=true;
try{require("node:sqlite");}catch{supported=false;}
const mt=(name,fn)=>test(name,{skip:supported?false:"Memory requires Node.js 22.13+",timeout:10000},fn);
const groupName="Fixture Group";
const privateText="PRIVATE_CONTACT_1234567890";
const memberTrace=["browser_opened","exact_group_context_confirmed","single_selection_prepared","selection_rechecked_after_approval","member_count_increase_verified"];
// Register ONE teardown hook so resource disposal order is explicit.
// Separate test.after hooks execute in registration order: on Windows
// removing a directory before closing SQLite fails with EBUSY/EPERM.
// Always close HTTP server -> SQLite -> remove fixture directory, even
// when an earlier disposer or an assertion fails.
async function drainCleanup(stack){
  const errors=[];
  while(stack.length){
    try{await stack.pop()();}catch(error){errors.push(error);}
  }
  if(errors.length)throw new AggregateError(errors,"Memory fixture cleanup failed.");
}
function temp(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-memory-"));
  const stack=[];
  const defer=fn=>stack.push(fn);
  defer(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  t.after(()=>drainCleanup(stack));
  return {root,defer};
}
function openFixtureMemory(root,defer){
  const memory=createMemoryManager(root);
  let closed=false;
  const close=()=>{if(!closed){memory.close();closed=true;}};
  defer(close);
  return {memory,close};
}
function directResult(status="completed",tool=ADD_MEMBER){
  return {status,answer:privateText,events:[{name:tool,status:status==="completed"?"succeeded":status}]};
}
function memoryFixture(t){
  const {root,defer}=temp(t);
  const {memory}=openFixtureMemory(root,defer);
  return {root,memory};
}
function runtimeFixture(t){
  const {root,defer}=temp(t),assistantRoot=path.join(root,"assistant"),whatsappRoot=path.join(root,"wa");
  fs.mkdirSync(assistantRoot);fs.mkdirSync(whatsappRoot);
  fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
  fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
  const store=createStore(path.join(root,"legacy"));
  const {memory}=openFixtureMemory(path.join(root,"memory"),defer);
  let adds=0;
  const uiFactory=()=>({
    open:async()=>{},waitForGroup:async()=>{},prepareMember:async()=>({ready:true,selected:1,before:1,control:"NAMED_ADD"}),
    checkMember:async()=>{},addMember:async()=>{adds++;},verifyMember:async()=>2,close:async()=>{}
  });
  const managementRunner=createManagementRunner({whatsappRoot,profileDir:path.join(root,"profile"),uiFactory});
  const registry=createRegistry({assistantRoot,whatsappRoot,store,managementRunner,enableGroupMembers:true});
  const seen=[];
  const chat=async(messages)=>{
    seen.push(messages[0].content);
    return JSON.stringify({type:"tool",name:ADD_MEMBER,arguments:{groupName}});
  };
  return {runtime:{provider:"mock",store,memory,registry,chat},memory,seen,defer,get adds(){return adds;}};
}

test("memory fixture teardown closes HTTP and SQLite before deleting files, even on disposal failure",async()=>{
  const order=[],stack=[
    ()=>{order.push("remove files");},
    ()=>{order.push("close SQLite");},
    ()=>{order.push("close HTTP");throw Error("synthetic cleanup failure");}
  ];
  await assert.rejects(()=>drainCleanup(stack),AggregateError);
  assert.deepEqual(order,["close HTTP","close SQLite","remove files"]);
});
mt("SQLite persists structured task, conversation, workflow and tool knowledge across reopen", t=>{
  const {root,defer}=temp(t);
  const first=openFixtureMemory(root,defer);
  let m=first.memory;
  const result=directResult();
  const trace=memberTrace.map(step=>({tool:ADD_MEMBER,step}));
  m.recordTask({result,trace,task:groupName+" "+privateText,verifiedGroup:{tool:ADD_MEMBER,groupName}});
  m.recordTask({result,trace});
  first.close();
  m=openFixtureMemory(root,defer).memory;
  const view=m.summary();
  assert.deepEqual(view.counts,{tasks:2,turns:2,workflows:1,errors:0,knowledge:1});
  assert.equal(view.workflows[0].successes,2);
  assert.deepEqual(view.workflows[0].steps,[{tool:ADD_MEMBER,checkpoints:memberTrace}]);
  assert.equal(view.toolKnowledge[0].successes,2);
  const data=fs.readFileSync(path.join(root,"memory.sqlite"));
  assert.equal(data.includes(Buffer.from(privateText)),false);
  assert.equal(data.includes(Buffer.from(groupName)),false);
});

mt("memory stores only recognized events/checkpoints; failures, denials and unverified tasks never become workflows", t=>{
  const {memory:m,root}=memoryFixture(t);
  for(const status of ["unverified","denied","tool_error","provider_error","cancelled","needs_input"]){
    m.recordTask({result:{status,answer:"WhatsApp [MEMBER_PICKER]: "+privateText,events:[
      {name:ADD_MEMBER,status:status==="provider_error"?"failed":status},
      {name:privateText,status:"succeeded"}
    ]},trace:[{tool:ADD_MEMBER,step:privateText}]});
  }
  const s=m.summary();
  assert.equal(s.counts.tasks,6);assert.equal(s.counts.workflows,0);
  assert.ok(s.errors.some(e=>e.code==="MEMBER_PICKER"));
  assert.ok(s.errors.some(e=>e.code==="UNVERIFIED"&&e.hint.includes("never retry")));
  assert.doesNotMatch(JSON.stringify(s),/PRIVATE_CONTACT/);
  assert.equal(fs.readFileSync(path.join(root,"memory.sqlite")).includes(Buffer.from(privateText)),false);
  m.recordTask({result:directResult()});
  assert.ok(m.summary().errors.some(x=>x.tool===ADD_MEMBER&&x.laterSuccess));
  m.recordTask({result:directResult("unverified")});
  assert.equal(m.summary().errors.find(x=>x.tool===ADD_MEMBER&&x.code==="UNVERIFIED").laterSuccess,false);
});

mt("explicit preference controls remembered group, context uses it only on reference, and opt-out forgets it", t=>{
  const {memory:m}=memoryFixture(t);
  const registry={[ADD_MEMBER]:{}};
  const record=(status="completed",name=groupName,task="Add to "+name)=>m.recordTask({result:directResult(status),task,verifiedGroup:{tool:ADD_MEMBER,groupName:name},registry});
  record();assert.equal(m.preferences().lastVerifiedGroup,null);
  assert.throws(()=>m.savePreferences({language:"secret",rememberGroup:true}));
  m.savePreferences({language:"roman_urdu",rememberGroup:true});
  record("denied");assert.equal(m.preferences().lastVerifiedGroup,null);
  record("completed",privateText);assert.equal(m.preferences().lastVerifiedGroup,null);
  record("completed",groupName,"Add somewhere else");assert.equal(m.preferences().lastVerifiedGroup,null);
  record();assert.equal(m.preferences().lastVerifiedGroup,groupName);
  assert.equal(m.buildContext("Add member to same group",registry).rememberedGroup,groupName);
  assert.equal(m.buildContext("Read project",registry).rememberedGroup,null);
  assert.equal(m.buildContext("Same group",registry).preferredLanguage,"roman_urdu");
  m.savePreferences({language:"auto",rememberGroup:false});
  assert.equal(m.preferences().lastVerifiedGroup,null);
  assert.equal(m.buildContext("Same group",registry).rememberedGroup,null);
  m.clear();
  assert.deepEqual(m.summary().counts,{tasks:0,turns:0,workflows:0,errors:0,knowledge:0});
});

mt("runtime injects sanitized workflow context into next task but still requires each approval and current target",async t=>{
  const f=runtimeFixture(t);
  f.memory.savePreferences({language:"roman_urdu",rememberGroup:true});
  let approvals=0;
  const approve=async()=>{approvals++;return true;};
  let r=await executeTask(f.runtime,{task:'Add one consenting member to "'+groupName+'".',approve});
  assert.equal(r.status,"completed");assert.equal(approvals,2);assert.equal(f.adds,1);
  assert.deepEqual(f.memory.summary().workflows[0].steps[0].checkpoints,memberTrace);
  r=await executeTask(f.runtime,{task:"Add another consenting member to the same group",approve:async()=>false});
  assert.equal(r.status,"denied");assert.equal(f.adds,1);
  assert.match(f.seen[1],/"rememberedGroup":"Fixture Group"/);
  assert.match(f.seen[1],/member_count_increase_verified/);
  assert.match(f.seen[1],/Never replay approvals/);
  r=await executeTask(f.runtime,{task:"Add one member",approve});
  assert.equal(r.status,"needs_input");
  assert.equal(approvals,2);assert.equal(f.adds,1);
  assert.match(f.seen[2],/"rememberedGroup":null/);
  assert.equal(f.memory.summary().counts.workflows,1);
  r=await executeTask(f.runtime,{task:"Add one consenting member to the same group",approve});
  assert.equal(r.status,"completed");assert.equal(approvals,4);assert.equal(f.adds,2);
  assert.equal(f.memory.summary().workflows[0].successes,2);
});

mt("memory context never includes raw prompts, provider answers, disabled tools or poisoned unknown names", async t=>{
  const {memory:m}=memoryFixture(t),registry={project_inventory:{}};
  m.recordTask({result:{status:"completed",answer:privateText,events:[{name:"project_inventory",status:"succeeded"}]},task:privateText});
  m.recordTask({result:directResult()});
  m.recordTask({result:{status:"blocked",answer:privateText,events:[{name:privateText,status:"blocked"}]}});
  const context=JSON.stringify(m.buildContext("Check project",registry));
  assert.doesNotMatch(context,/PRIVATE_CONTACT|add_whatsapp_group_member|Fixture Group/);
  assert.match(context,/project_inventory/);
});

mt("dashboard memory endpoints require token, same origin, explicit confirmation and no running task",async t=>{
  const f=runtimeFixture(t);
  // A failed assertion must not leave a two-minute approval timer or
  // HTTP listener alive and stall the entire npm test command.
  const server=createDashboard(f.runtime,{approvalTimeoutMs:3000});
  f.defer(()=>new Promise((resolve,reject)=>{
    if(!server.listening)return resolve();
    server.close(error=>error?reject(error):resolve());
    server.closeAllConnections();
  }));
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(0,"127.0.0.1",()=>{server.removeListener("error",reject);resolve();});
  });
  const base="http://127.0.0.1:"+server.address().port;
  const html=await (await fetch(base)).text();
  const token=html.match(/name="agent-token" content="([a-f0-9]+)"/)[1];
  const api=(endpoint,payload,headers={})=>fetch(base+endpoint,{headers:{"x-agent-token":token,...headers,...(payload===undefined?{}:{"Content-Type":"application/json"})},...(payload===undefined?{}:{method:"POST",body:JSON.stringify(payload)})});
  f.defer(async()=>{
    if(!server.listening)return;
    const state=await (await api("/api/state")).json();
    if(!state.active||state.active.result)return;
    await api("/api/cancel",{taskId:state.active.id});
    for(let n=0;n<100;n++){
      const current=await (await api("/api/state")).json();
      if(current.active?.result)return;
      await new Promise(r=>setTimeout(r,15));
    }
    throw Error("Pending dashboard fixture did not finish after cancellation.");
  });
  assert.equal((await fetch(base+"/api/state")).status,403);
  assert.equal((await api("/api/memory/preferences",{language:"english",rememberGroup:true},{origin:"https://example.com"})).status,403);
  assert.equal((await api("/api/memory/preferences",{language:"english",rememberGroup:true})).status,200);
  assert.equal((await api("/api/memory/clear",{confirm:false})).status,400);
  assert.equal((await api("/api/tasks",{task:"Add member to "+groupName})).status,202);
  assert.equal((await api("/api/memory/clear",{confirm:true})).status,409);
  let active;
  for(let i=0;i<100;i++){
    active=(await (await api("/api/state")).json()).active;
    if(active.approval)break;
    await new Promise(r=>setTimeout(r,15));
  }
  assert.ok(active.approval);
  await api("/api/approval",{taskId:active.id,approvalId:active.approval.id,allow:false});
  for(let i=0;i<100;i++){
    const state=await (await api("/api/state")).json();
    if(state.active.result){assert.equal(state.memory.counts.tasks,1);break;}
    await new Promise(r=>setTimeout(r,15));
  }
  assert.equal((await api("/api/memory/clear",{confirm:true})).status,200);
  const s=await (await api("/api/state")).json();
  assert.deepEqual(s.memory.counts,{tasks:0,turns:0,workflows:0,errors:0,knowledge:0});
});
