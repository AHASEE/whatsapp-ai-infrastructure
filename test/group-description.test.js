"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {executeTask}=require("../src/agent/runtime");
const {createRegistry}=require("../src/agent/tools");
const {createStore}=require("../src/agent/store");
const {createManagementRunner}=require("../src/agent/whatsapp-management");
const {DESCRIPTION,descriptionArgs,createDescriptionControls,runDescriptionUpdate}=require("../src/agent/whatsapp-description");

const groupName="BTK Group",description="Bahria Town Karachi property listings and updates.";
function setup(t,overrides={},enabled=true,management=true){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-description-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const assistantRoot=path.join(root,"assistant"),whatsappRoot=path.join(root,"wa");
  fs.mkdirSync(assistantRoot);fs.mkdirSync(whatsappRoot);
  fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
  fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
  const store=createStore(path.join(root,"state"));
  const steps=[];
  let opens=0,calls=0;
  const defaults={open:async()=>{},waitForGroup:async(name,_signal,_progress,action)=>{
    assert.equal(name,groupName);assert.equal(action,DESCRIPTION);
  },prepareDescription:async()=>({ready:true,control:"NAMED_SAVE"}),checkDescription:async()=>{},
  saveDescription:async()=>{},verifyDescription:async()=>true,close:async()=>{}};
  const ui=Object.fromEntries(Object.entries(defaults).map(([name,fn])=>[name,async(...args)=>{
    steps.push(name);return (overrides[name]||fn)(...args);
  }]));
  const managementRunner=management?createManagementRunner({whatsappRoot,profileDir:path.join(root,"profile"),
    uiFactory:()=>{opens++;return ui;}}):undefined;
  const registry=createRegistry({assistantRoot,whatsappRoot,store,managementRunner,enableGroupDescription:enabled});
  const run=(options={},args={groupName,description})=>executeTask({registry,store,chat:async()=>{
    if(++calls!==1)throw Error("Description action must be terminal");
    return JSON.stringify({type:"tool",name:DESCRIPTION,arguments:args});
  }},{task:"Update the authorized group description",...options});
  return {registry,run,store,steps,get opens(){return opens;},get calls(){return calls;}};
}

test("description write requires both opt-ins and strict short plain-text arguments",async t=>{
  for(const [enabled,management] of [[false,true],[true,false]]){
    const f=setup(t,{},enabled,management);
    assert.equal(f.registry[DESCRIPTION],undefined);
    assert.equal(f.registry.whatsapp_readiness.execute({}).groupDescriptionUpdateAvailable,false);
    assert.equal((await f.run({approve:async()=>true})).status,"blocked");
    assert.equal(f.opens,0);
  }
  assert.deepEqual(descriptionArgs({groupName,description}),{groupName,description});
  for(const args of [{groupName,description:""},{groupName,description:"a".repeat(257)},{groupName,description:"line\nbreak"},
    {groupName,description:"https://example.com"},{groupName,description:"call 03001234567"},{groupName,description:"name@example.com"},
    {groupName,description:"<script>"},{groupName,description:"password: sample"},{groupName,description,permissions:"everyone"},
    {groupName:"1234567890",description}]){
    const f=setup(t);
    let approvals=0;
    assert.equal((await f.run({approve:async()=>{approvals++;return true;}},args)).status,"blocked");
    assert.equal(approvals,0);assert.equal(f.opens,0);
  }
});

test("description save is terminal, requires exact second approval, and history excludes description",async t=>{
  const f=setup(t);
  const approvals=[];
  const r=await f.run({approve:async req=>{approvals.push(req);return true;}});
  assert.equal(r.status,"completed");assert.equal(f.calls,1);
  assert.equal(approvals.length,2);
  assert.deepEqual(approvals[1].arguments,{groupName,action:"save_group_description",description,control:"NAMED_SAVE"});
  assert.deepEqual(f.steps,["open","waitForGroup","prepareDescription","checkDescription","saveDescription","verifyDescription","close"]);
  assert.ok(r.answer.includes(description));
  assert.ok(!JSON.stringify(f.store.list("tasks")).includes(description));
  assert.ok(!JSON.stringify(f.store.list("tasks")).includes(groupName));
});

test("denial, cancellation and draft changes never click Save",async t=>{
  for(const scenario of ["first_denial","second_denial","cancelled","changed","editor_missing"]){
    const controller=new AbortController();
    const overrides=scenario==="changed"?{checkDescription:async()=>{throw Error("private DOM string");}}:
      scenario==="editor_missing"?{prepareDescription:async()=>({ready:false})}:{};
    const f=setup(t,overrides);
    let n=0;
    const r=await f.run({signal:controller.signal,approve:async()=>{
      n++;
      if(scenario==="cancelled"&&n===2)controller.abort();
      return !(scenario==="first_denial"||scenario==="second_denial"&&n===2);
    }});
    assert.equal(r.status,scenario==="cancelled"?"cancelled":scenario.endsWith("denial")?"denied":"tool_error");
    assert.ok(!f.steps.includes("saveDescription"));
    assert.ok(!r.answer.includes("private DOM string"));
    if(scenario==="first_denial")assert.equal(f.opens,0);
  }
});

test("already matching description never saves and uncertain submission is never retried",async t=>{
  const already=setup(t,{prepareDescription:async()=>({already:true})});
  const r=await already.run({approve:async()=>true});
  assert.equal(r.status,"completed");
  assert.ok(!already.steps.includes("saveDescription"));
  for(const scenario of ["save_timeout","verify_false","cancel_after_click"]){
    const controller=new AbortController();
    const overrides=scenario==="save_timeout"?{saveDescription:async()=>{throw Error("private browser data");}}:
      scenario==="verify_false"?{verifyDescription:async()=>false}:{saveDescription:async()=>controller.abort()};
    const f=setup(t,overrides);
    const result=await f.run({approve:async()=>true,signal:controller.signal});
    assert.equal(result.status,"unverified");
    assert.equal(f.steps.filter(x=>x==="saveDescription").length,1);
    assert.match(result.answer,/will not retry/);
    assert.doesNotMatch(result.answer,/private browser data/);
  }
});

test("description browser controls scope editing to a named dialog, recheck, save once, reopen and compare",async()=>{
  for(const scenario of ["named","icon","already","manual_open","changed_before_approval","duplicate_save","mismatch_after_save",
    "native","native_disabled","native_duplicate","native_wrong_icon"]){
    let stage="info",stored=scenario==="already"?description:"Previous fixture description",draft="",saveClicks=0,approved=false;
    const actions=[];
    const controller=new AbortController();
    class Locator{
      constructor(kind){this.kind=kind;}
      filter(){return this;}
      or(){return this;}
      and(){return this;}
      locator(selector){
        if(this.kind==="nativeOpener"){
          assert.match(selector,/local-name\(\)="title".*="ic-edit"/);
          return new Locator("editIcon");
        }
        if(this.kind==="infoPanel"){
          if(selector.startsWith("button["))return new Locator("missing");
          throw Error("Unexpected panel locator "+selector);
        }
        if(this.kind==="dialog"){
          if(selector.startsWith("textarea"))return new Locator("field");
          if(selector.startsWith("xpath=")){assert.match(selector,/ic-check/);return new Locator("icon");}
        }
        throw Error("Unexpected locator "+selector);
      }
      getByText(text){
        if(this.kind==="dialog")return new Locator(text==="Group info"?"missing":"editHeading");
        if(this.kind==="infoPanel")return new Locator("add");
        throw Error("Unexpected getByText");
      }
      getByRole(role,options){
        assert.equal(role,"button");
        return new Locator(this.kind==="infoPanel"?(scenario==="manual_open"&&stage==="info"?"missing":"opener"):
          this.kind==="dialog"?(scenario==="icon"?"missing":"save"):"missing");
      }
      async count(){
        if(this.kind==="save"&&scenario==="duplicate_save"&&approved)return 2;
        if(this.kind==="nativeOpener"&&stage==="info"&&scenario==="native_duplicate")return 2;
        if(this.kind==="nativeOpener")return Number(stage==="info"&&scenario.startsWith("native"));
        if(this.kind==="editIcon")return Number(scenario!=="native_wrong_icon");
        return Number(["infoHeading","infoPanel","opener"].includes(this.kind)&&stage==="info"||
          ["dialog","editHeading","field","save","icon"].includes(this.kind)&&stage==="editor");
      }
      async isVisible(){return (await this.count())===1;}
      async isEditable(){return this.kind==="field"&&stage==="editor";}
      async isEnabled(){return this.kind==="opener"||this.kind==="nativeOpener"&&scenario!=="native_disabled"||["save","icon"].includes(this.kind)&&draft!==stored;}
      async boundingBox(){return {width:400,height:600};}
      async fill(value){assert.equal(this.kind,"field");assert.equal(stage,"editor");actions.push("fill");draft=value;}
      async evaluate(fn,arg){
        assert.equal(this.kind,"field");
        return fn({isConnected:true,value:draft},arg);
      }
      async click(){
        if(this.kind==="opener"||this.kind==="nativeOpener"){actions.push(this.kind==="nativeOpener"?"nativeOpenEditor":"openEditor");stage="editor";draft=stored;return;}
        assert.ok(["save","icon"].includes(this.kind));assert.ok(approved);
        actions.push("save");saveClicks++;
        if(scenario!=="mismatch_after_save")stored=draft;
        stage="info";
      }
    }
    const page={
      locator:selector=>new Locator(selector.startsWith("dialog,")?"dialog":selector==='[data-testid="drawer-right"]'?"infoPanel":
        selector==='button[type="button"][aria-label="Edit group description"]'?"nativeOpener":"missing"),
      getByText:()=>new Locator("editHeading")
    };
    const checkOrigin=signal=>{if(signal?.aborted)throw Error("Cancelled");};
    const sameGroup=async name=>assert.equal(name,groupName);
    const checkGroup=async name=>{await sameGroup(name);assert.equal(stage,"info");};
    const oneVisible=async loc=>(await loc.count())===1&&await loc.isVisible();
    const controls=createDescriptionControls({getPage:()=>page,sameGroup,checkGroup,checkOrigin,infoHeading:()=>new Locator("infoHeading"),oneVisible});
    // For the manual case simulate user opening only the editor at the
    // navigation prompt, and make the opener available after saving.
    const original=page.locator;
    if(scenario==="manual_open"){
      page.locator=selector=>{
        const l=original(selector);
        if(l.kind==="infoPanel"&&saveClicks>0)l.getByRole=()=>new Locator("opener");
        return l;
      };
    }
    const ui={...controls,open:async()=>{},waitForGroup:async()=>{},close:async()=>{}};
    const r=await runDescriptionUpdate({groupName,description,ui,signal:controller.signal,onProgress:msg=>{
      if(scenario==="manual_open"&&msg.startsWith("In the exact group")){
        stage="editor";draft=stored;actions.push("manualOpen");
      }
      if(["native_disabled","native_duplicate","native_wrong_icon"].includes(scenario)&&msg.startsWith("In the exact group"))controller.abort();
    },requestApproval:async req=>{
      assert.equal(req.arguments.description,description);
      assert.equal(saveClicks,0);
      approved=true;
      if(scenario==="changed_before_approval")draft="Other draft";
      return true;
    }});
    const success=["named","icon","already","manual_open","native"].includes(scenario);
    const blocked=["native_disabled","native_duplicate","native_wrong_icon"].includes(scenario);
    assert.equal(r.status,success?"completed":blocked?"cancelled":scenario==="mismatch_after_save"?"unverified":"tool_error",scenario+": "+r.message);
    assert.equal(saveClicks,["named","icon","manual_open","mismatch_after_save","native"].includes(scenario)?1:0,scenario);
    if(["named","icon","manual_open"].includes(scenario))assert.equal(actions.at(-1),"openEditor",scenario);
    if(scenario==="native")assert.deepEqual(actions,["nativeOpenEditor","fill","save","nativeOpenEditor"]);
    if(blocked)assert.deepEqual(actions,[]);
  }
});
