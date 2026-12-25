"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {createStore}=require("../src/agent/store");
const {createRegistry}=require("../src/agent/tools");
const {runAgent}=require("../src/agent/engine");
const {executeTask}=require("../src/agent/runtime");

function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-workflows-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const assistantRoot=path.join(root,"assistant"),whatsappRoot=path.join(root,"wa");
  fs.mkdirSync(assistantRoot);fs.mkdirSync(whatsappRoot);
  fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
  fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// property API fixture");
  const store=createStore(path.join(root,"state"));
  return {root,whatsappRoot,store,registry:createRegistry({assistantRoot,whatsappRoot,store})};
}
const tool=(name,args={})=>JSON.stringify({type:"tool",name,arguments:args});
const done=answer=>JSON.stringify({type:"done",answer});
function chat(...values){let i=0;return async()=>values[i++];}
const listing={area:"Precinct 15A",plot:"1064",street:"Street 2",sizeGaz:125,propertyType:"plot",pricePKR:6500000,notes:"Example listing"};
const invitation={groupName:"Dealers Network",purpose:"Share authorized property listings",invitation:"You are welcome to join if interested; participation is optional."};

test("approved draft persists across store reopen and exact duplicate does not multiply records",async t=>{
  const {store,registry,root}=setup(t);
  for(let i=0;i<2;i++){
    const r=await runAgent({task:"Save invitation",registry,chat:chat(tool("save_group_invitation_draft",invitation),done("Saved draft")),approve:async()=>true});
    assert.equal(r.status,"completed");
  }
  const reopened=createStore(path.join(root,"state"));
  assert.equal(reopened.list("drafts").length,1);
  assert.equal(store.list("drafts")[0].payload.kind,"group_invitation");
});
test("denied invitation and private data are never saved",async t=>{
  const {store,registry}=setup(t);
  const denied=await runAgent({task:"Save",registry,chat:chat(tool("save_group_invitation_draft",invitation))});
  assert.equal(denied.status,"denied");
  const unsafe=await runAgent({task:"Save",registry,chat:chat(tool("save_group_invitation_draft",{...invitation,invitation:"Send to +92 300 1234567"})),approve:async()=>true});
  assert.equal(unsafe.status,"blocked");
  assert.equal(store.list("drafts").length,0);
});
test("approved property draft persists and search filters correctly; no publishing",async t=>{
  const {store,registry}=setup(t);
  const r=await runAgent({task:"Save listing",registry,chat:chat(tool("save_property_listing",listing),done("Saved draft")),approve:async()=>true});
  assert.equal(r.status,"completed");
  assert.equal(store.list("listings")[0].payload.status,"unverified_draft");
  assert.equal(registry.search_property_listings.execute({area:"15A",maxPricePKR:7000000}).length,1);
  assert.equal(registry.search_property_listings.execute({area:"15A",maxPricePKR:6000000}).length,0);
});
test("property search requires approval and invalid price/contact fields fail closed",async t=>{
  const {store,registry}=setup(t);
  assert.equal((await runAgent({task:"Search",registry,chat:chat(tool("search_property_listings",{area:"",maxPricePKR:null}))})).status,"denied");
  for(const args of [{...listing,pricePKR:-1},{...listing,dealerPhone:"03001234567"},{...listing,notes:"Call 03001234567"}]){
    assert.equal((await runAgent({task:"Save",registry,chat:chat(tool("save_property_listing",args)),approve:async()=>true})).status,"blocked");
  }
  assert.equal(store.list("listings").length,0);
});
test("code review draft never edits target and arbitrary path is blocked",async t=>{
  const {store,registry,whatsappRoot}=setup(t);
  const args={project:"whatsapp",file:"server.js",summary:"Add tests",recommendation:"Consider test fixtures for parser validation."};
  assert.equal((await runAgent({task:"Review",registry,chat:chat(tool("save_code_review",args),done("Draft saved")),approve:async()=>true})).status,"completed");
  assert.equal(fs.readFileSync(path.join(whatsappRoot,"server.js"),"utf8"),"// property API fixture");
  assert.equal(store.list("drafts").length,1);
  assert.equal((await runAgent({task:"Review",registry,chat:chat(tool("save_code_review",{...args,file:".env"})),approve:async()=>true})).status,"blocked");
});
test("runtime task history contains no prompts, answers, draft contents or approvals",async t=>{
  const {store,registry}=setup(t);
  const result=await executeTask({store,registry,chat:chat(done("private-example-output"))},{task:"private-example-input"});
  assert.ok(result.historyId);
  const saved=JSON.stringify(store.list("tasks"));
  assert.doesNotMatch(saved,/private-example/);
  assert.equal(registry.recent_task_history.execute({})[0].status,"completed");
});
test("plan and retry support are bounded",async t=>{
  const {registry}=setup(t);let count=0;const plans=[];
  const r=await runAgent({task:"Plan",registry,providerRetries:1,onPlan:steps=>plans.push(steps),chat:async()=>{
    count++;
    if(count===1)throw new Error("transient");
    if(count===2)return JSON.stringify({type:"plan",steps:["Check repo files","Report readiness"]});
    if(count===3)return tool("project_inventory");
    return done("Finished");
  }});
  assert.equal(r.status,"completed");assert.equal(plans.length,1);assert.equal(count,4);
  const repeated=await runAgent({task:"Plan",registry,chat:chat(JSON.stringify({type:"plan",steps:["a"]}),JSON.stringify({type:"plan",steps:["b"]}))});
  assert.equal(repeated.status,"blocked");
});
test("cancellation after approval cannot execute tool",async t=>{
  const {store,registry}=setup(t);
  const controller=new AbortController();
  const r=await runAgent({task:"Save",registry,signal:controller.signal,chat:chat(tool("save_group_invitation_draft",invitation)),approve:async()=>{controller.abort();return true;}});
  assert.equal(r.status,"cancelled");assert.equal(store.list("drafts").length,0);
});

test("legacy private-path filter protects new state, private exports and browser sessions",()=>{
  const {protectedRelative}=require("../src/private-paths");
  for(const name of ["data/agent/drafts/random.json","nested/data/agent/tasks/random.json","wa-session/Local Storage/data.json","Group-Members.json","nested/.env.local","messages.json","debug-example.json","data/backups/file.js"]){
    assert.equal(protectedRelative(name),true,name);
  }
  for(const name of ["src/server.js","server.js","package.json","README.md"]){
    assert.equal(protectedRelative(name),false,name);
  }
});
