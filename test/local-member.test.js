"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {runAgent}=require("../src/agent/engine");
const {validateLocalMember}=require("../src/agent/local-member");
const {runMemberAddition,ADD_MEMBER}=require("../src/agent/whatsapp-members");
const {selectExactMember,tokenMatchesTarget}=require("../src/agent/member-selection");

const target="Fixture Person";
const groupName="Fixture Group";
const localMember={displayName:target,consentConfirmed:true};

test("local contact validation requires one display name and explicit consent",()=>{
  assert.deepEqual(validateLocalMember(localMember),localMember);
  for(const value of [{displayName:target},{...localMember,consentConfirmed:false},{...localMember,phone:"x"},...["","1234567","Name 03001234567","One, Two","One\nTwo","person@example.com","https://example.com","Add","Next","Create"].map(displayName=>({displayName,consentConfirmed:true}))]){
    assert.throws(()=>validateLocalMember(value));
  }
});

test("host-only exact contact never goes into provider messages or tool arguments",async()=>{
  let providerCalls=0,executions=0;const approvals=[];
  const registry={[ADD_MEMBER]:{schema:{groupName:"exact group"},description:"Add one consenting member",requiresApproval:true,terminal:true,
    validate:args=>args,execute:async(args,host)=>{
      executions++;assert.deepEqual(args,{groupName});assert.deepEqual(host.localMember,localMember);
      assert.equal(await host.requestApproval({name:ADD_MEMBER,arguments:{localContactName:target}}),true);
      return {status:"completed",message:"Count verified"};
    }}};
  const task='Add one consenting member to "Fixture Group" using the local contact.';
  const options={task,registry,localMember,localAutoSelectionEnabled:true,chat:async messages=>{
    providerCalls++;const serialized=JSON.stringify(messages);assert.ok(!serialized.includes(target));assert.match(serialized,/supplied privately/);
    return JSON.stringify({type:"tool",name:ADD_MEMBER,arguments:{groupName}});
  },approve:async request=>{approvals.push(request);return true;}};
  assert.equal((await runAgent(options)).status,"completed");
  assert.equal(providerCalls,1);assert.equal(executions,1);assert.equal(approvals.length,2);
  assert.equal(approvals[0].arguments.localContactName,target);
  await assert.rejects(runAgent({...options,localAutoSelectionEnabled:false}));
  await assert.rejects(runAgent({...options,task:task+" "+target}));
  assert.equal(providerCalls,1);
  assert.equal((await runAgent({...options,task:"Add a consenting member to a group"})).status,"needs_input");
  assert.equal(executions,1);
});

test("automatic member addition requires exact local selection evidence and a fresh final approval",async()=>{
  for(const mode of ["success","unverified-selection","denied","changed"]){
    let added=0,requests=0;
    const checkpoints=[];
    const ui={open:async()=>{},close:async()=>{},waitForGroup:async()=>{},
      prepareMember:async(_g,_s,_p,name)=>{assert.equal(name,target);return {ready:true,selected:1,before:3,control:"NAMED_ADD",autoSelected:mode!=="unverified-selection"};},
      checkMember:async()=>{if(mode==="changed")throw Error("changed");},
      addMember:async()=>{added++;},verifyMember:async()=>4};
    const result=await runMemberAddition({groupName,localMember,ui,onCheckpoint:s=>checkpoints.push(s),requestApproval:async request=>{
      requests++;assert.equal(request.arguments.localContactName,target);assert.equal(added,0);return mode!=="denied";
    }});
    assert.equal(result.status,mode==="success"?"completed":mode==="denied"?"denied":"tool_error");
    assert.equal(added,mode==="success"?1:0);assert.equal(requests,mode==="unverified-selection"?0:1);
    assert.equal(checkpoints.includes("exact_contact_selected_locally"),mode!=="unverified-selection");
    assert.ok(!result.message.includes(target));
  }
});

test("selection token verification requires exact name, not a partial match",async()=>{
  const token=(label,text="")=>({evaluate:async(fn,arg)=>fn({getAttribute:key=>key==="aria-label"?label:null,innerText:text},arg)});
  assert.equal(await tokenMatchesTarget(token("Remove selected "+target),target),true);
  assert.equal(await tokenMatchesTarget(token("Remove "+target+" Other"),target),false);
  assert.equal(await tokenMatchesTarget(token("Remove selected Someone Else"),target),false);
  assert.equal(await tokenMatchesTarget(token("",target),target),true);
});

test("auto picker searches locally, clicks one stable exact row, and rejects ambiguous or changed selections",async()=>{
  for(const mode of ["success","duplicate","missing","existing","wrong-chip","changed-search","replaced-row","disabled","cancelled"]){
    let value="",selected=false,clicks=0,fills=0,checks=0;
    const controller=new AbortController();
    const search={isConnected:true,value:""};
    const row={isConnected:true,closest:()=>null};
    const token={evaluate:async(fn,arg)=>fn({getAttribute:key=>key==="aria-label"?"Remove selected "+(mode==="wrong-chip"?"Other":target):null},arg)};
    const rowHandle={node:row,dispose:async()=>{},click:async()=>{clicks++;selected=true;}};
    const searchHandle={node:search,dispose:async()=>{},fill:async input=>{
      fills++;assert.equal(input,target);search.value=value=mode==="changed-search"?"Other":input;
    }};
    class Loc{
      constructor(kind){this.kind=kind;}
      filter(){return this;}
      and(){return this;}
      locator(selector){
        if(this.kind==="region")return new Loc("existing");
        if(this.kind==="text")return new Loc("row");
        if(this.kind==="panel"){
          if(selector.startsWith("input["))return new Loc("search");
          if(selector.startsWith('[aria-label="Selected members"'))return new Loc("region");
          if(selector.startsWith('[aria-label^="Remove selected '))return new Loc("existing");
          return new Loc("scope");
        }
        throw Error("Unexpected locator: "+this.kind);
      }
      getByText(text){return new Loc(typeof text==="string"?"text":"count");}
      async count(){
        if(this.kind==="row")return mode==="duplicate"?2:mode==="missing"?0:value===target?1:0;
        if(this.kind==="existing")return mode==="existing"?1:0;
        if(this.kind==="count")return 0;
        return 1;
      }
      async isEditable(){return true;}
      async isEnabled(){return mode!=="disabled";}
      async evaluate(fn,arg){
        if(this.kind==="search")return fn(search,arg?.node??arg);
        if(this.kind==="row"){
          const node=mode==="replaced-row"&&++checks>=4?{...row}:row;
          return fn(node,arg?.node??arg);
        }
        throw Error("Unexpected evaluate.");
      }
      async elementHandle(){return this.kind==="search"?searchHandle:rowHandle;}
    }
    const panel=new Loc("panel");
    const waitFor=async check=>{for(let i=0;i<4;i++){const found=await check();if(found)return found;}return null;};
    const args={picker:async()=>panel,preparedPicker:async()=>selected?{token,kind:"NAMED_ADD"}:null,
      oneVisible:async l=>await l.count()===1,waitFor,
      signal:controller.signal,groupName,target,sameGroup:async name=>assert.equal(name,groupName),checkOrigin:s=>{if(s.aborted)throw Error("Cancelled");}};
    if(mode==="cancelled")controller.abort();
    let ready=null;
    try{ready=await selectExactMember(args);}catch(error){assert.notEqual(mode,"success",error.message);}
    assert.equal(!!ready,mode==="success",mode);
    assert.equal(clicks,["success","wrong-chip"].includes(mode)?1:0,mode);
    assert.equal(fills,["existing","cancelled"].includes(mode)?0:1,mode);
  }
});

test("dashboard input remains ephemeral through two approvals and local task history", {timeout:10000}, async t=>{
  const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
  const {createDashboard}=require("../src/agent/dashboard");
  const {createStore}=require("../src/agent/store");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-local-contact-"));
  const store=createStore(root);
  let memory=null,server,added=0,calls=0;
  try{require("node:sqlite");memory=require("../src/agent/memory").createMemoryManager(root);}catch{}
  t.after(async()=>{
    try{if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
    finally{try{memory?.close();}finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});}}
  });
  const ui={open:async()=>{},close:async()=>{},waitForGroup:async()=>{},
    prepareMember:async(_g,_s,_p,name)=>{assert.equal(name,target);return {ready:true,selected:1,before:3,control:"NAMED_ADD",autoSelected:true};},
    checkMember:async()=>{},addMember:async()=>{added++;},verifyMember:async()=>4};
  const registry={[ADD_MEMBER]:{description:"Add one consenting member",schema:{groupName:"exact group"},requiresApproval:true,terminal:true,validate:args=>args,
    execute:(args,host)=>runMemberAddition({...args,...host,ui})}};
  const runtime={provider:"mock",store,memory,registry,enableAutoMemberSelection:false,chat:async messages=>{
    calls++;assert.ok(!JSON.stringify(messages).includes(target));
    return JSON.stringify({type:"tool",name:ADD_MEMBER,arguments:{groupName}});
  }};
  server=createDashboard(runtime,{approvalTimeoutMs:2000});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port;
  const html=await (await fetch(base)).text();
  const token=html.match(/name="agent-token" content="([a-f0-9]+)"/)[1];
  const api=(endpoint,payload)=>fetch(base+endpoint,{headers:{"x-agent-token":token,...(payload?{"Content-Type":"application/json"}:{})},...(payload?{method:"POST",body:JSON.stringify(payload)}:{})});
  const wait=async predicate=>{
    for(let i=0;i<100;i++){
      const state=await (await api("/api/state")).json();
      if(predicate(state))return state;
      await new Promise(resolve=>setTimeout(resolve,10));
    }throw Error("State unavailable");
  };
  const payload={task:'Add one consenting member to "Fixture Group" using the local contact.',localMember};
  assert.equal((await api("/api/tasks",payload)).status,400);
  runtime.enableAutoMemberSelection=true;
  assert.equal((await api("/api/state")).status,200);
  assert.equal((await api("/api/tasks",{...payload,localMember:{...localMember,consentConfirmed:false}})).status,400);
  assert.equal((await api("/api/tasks",{...payload,task:payload.task+" "+target})).status,400);
  assert.equal(calls,0);
  assert.equal((await api("/api/tasks",payload)).status,202);
  const first=(await wait(s=>s.active?.approval)).active;
  assert.equal(first.approval.request.arguments.localContactName,target);
  const approve=task=>api("/api/approval",{taskId:task.id,approvalId:task.approval.id,allow:true});
  assert.equal((await approve(first)).status,200);
  const second=(await wait(s=>s.active?.approval&&s.active.approval.id!==first.approval.id)).active;
  assert.equal(second.approval.request.arguments.localContactName,target);
  assert.equal(added,0);
  assert.equal((await approve(first)).status,409);
  assert.equal((await approve(second)).status,200);
  const finished=await wait(s=>s.active?.result);
  assert.equal(finished.active.status,"completed");assert.equal(added,1);assert.equal(calls,1);
  assert.ok(!JSON.stringify(finished).includes(target));
  assert.ok(!JSON.stringify(store.list("tasks")).includes(target));
  if(memory){
    assert.ok(!JSON.stringify(memory.summary()).includes(target));
    for(const file of fs.readdirSync(root).filter(name=>name.startsWith("memory.sqlite")))assert.ok(!fs.readFileSync(path.join(root,file)).includes(Buffer.from(target)));
  }
});
