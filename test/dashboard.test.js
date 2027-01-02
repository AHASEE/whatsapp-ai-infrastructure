"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {createStore}=require("../src/agent/store");
const {createRegistry}=require("../src/agent/tools");
const {createDashboard}=require("../src/agent/dashboard");
const {createGroupRunner,TOOL}=require("../src/agent/whatsapp-group");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function setup(t,chat,settings={},groupRunner){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-dashboard-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const assistantRoot=path.join(root,"assistant"),whatsappRoot=path.join(root,"wa");
  fs.mkdirSync(assistantRoot);fs.mkdirSync(whatsappRoot);fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
  const store=createStore(path.join(root,"state"));
  const registry=createRegistry({assistantRoot,whatsappRoot,store,groupRunner});
  const server=createDashboard({provider:"mock",store,registry,chat},settings);
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base="http://127.0.0.1:"+server.address().port;
  const html=await (await fetch(base)).text();
  const token=html.match(/name="agent-token" content="([a-f0-9]+)"/)[1];
  const api=async(endpoint,data,headers={})=>fetch(base+endpoint,{headers:{"x-agent-token":token,...headers,...(data===undefined?{}:{"Content-Type":"application/json"})},...(data===undefined?{}:{method:"POST",body:JSON.stringify(data)})});
  const wait=async predicate=>{
    for(let i=0;i<100;i++){const s=await (await api("/api/state")).json();if(predicate(s))return s;await sleep(15);}
    throw new Error("Dashboard state did not arrive.");
  };
  return {base,api,wait,store};
}
const draft={groupName:"Authorized Group",purpose:"Local team coordination",invitation:"Join if you wish."};
function mock(){let i=0;return async()=>++i===1?JSON.stringify({type:"tool",name:"save_group_invitation_draft",arguments:draft}):JSON.stringify({type:"done",answer:"Saved draft"});}
test("dashboard requires token, rejects cross-origin writes, approves only matching pending action",async t=>{
  const {base,api,wait,store}=await setup(t,mock());
  assert.equal((await fetch(base+"/api/state")).status,403);
  assert.equal((await api("/api/tasks",{task:"Draft invitation"},{origin:"https://example.com"})).status,403);
  assert.equal((await api("/api/tasks",{task:"Draft invitation"})).status,202);
  const pending=await wait(s=>s.active?.approval);
  assert.equal((await api("/api/tasks",{task:"Another"})).status,409);
  assert.equal((await api("/api/approval",{taskId:pending.active.id,approvalId:"wrong",allow:true})).status,409);
  const approval={taskId:pending.active.id,approvalId:pending.active.approval.id,allow:true};
  assert.equal((await api("/api/approval",approval)).status,200);
  const completed=await wait(s=>s.active?.result);
  assert.equal(completed.active.status,"completed");
  assert.equal(store.list("drafts").length,1);
  assert.equal((await api("/api/approval",approval)).status,409);
});
test("cancelling pending task prevents local write",async t=>{
  const {api,wait,store}=await setup(t,mock());
  await api("/api/tasks",{task:"Draft invitation"});
  const pending=await wait(s=>s.active?.approval);
  assert.equal((await api("/api/cancel",{taskId:pending.active.id})).status,200);
  const finished=await wait(s=>s.active?.result);
  assert.equal(finished.active.status,"cancelled");
  assert.equal(store.list("drafts").length,0);
});
test("approval expires without writing",async t=>{
  const {api,wait,store}=await setup(t,mock(),{approvalTimeoutMs:40});
  await api("/api/tasks",{task:"Draft invitation"});
  const finished=await wait(s=>s.active?.result);
  assert.equal(finished.active.status,"denied");
  assert.equal(store.list("drafts").length,0);
});

test("group wizard requires a new final approval ID; first approval cannot be replayed",async t=>{
  let submissions=0;
  const groupRunner=createGroupRunner({uiFactory:()=>({
    open:async()=>{},openWizard:async()=>{},prepareName:async()=>{},checkReady:async()=>{},
    submit:async()=>{submissions++;},verify:async()=>true,close:async()=>{}
  })});
  const chat=async()=>JSON.stringify({type:"tool",name:TOOL,arguments:{groupName:"Test Group"}});
  const {api,wait}=await setup(t,chat,{},groupRunner);
  await api("/api/tasks",{task:"Create a test group"});
  const first=(await wait(s=>s.active?.approval)).active;
  const approval1={taskId:first.id,approvalId:first.approval.id,allow:true};
  assert.equal((await api("/api/approval",approval1)).status,200);
  const second=(await wait(s=>s.active?.approval&&s.active.approval.id!==first.approval.id)).active;
  assert.equal(second.approval.request.arguments.action,"create_group");
  assert.match(second.progress,/final approval/);
  assert.equal(submissions,0);
  assert.equal((await api("/api/approval",approval1)).status,409);
  assert.equal((await api("/api/approval",{taskId:second.id,approvalId:second.approval.id,allow:true})).status,200);
  const finished=await wait(s=>s.active?.result);
  assert.equal(finished.active.status,"completed");
  assert.equal(submissions,1);
});
