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
const {ADD_MEMBER,runMemberAddition,createMemberControls}=require("../src/agent/whatsapp-members");

const groupName="BTK Group";
function setup(t,overrides={},enabled=true,management=true){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-members-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const assistantRoot=path.join(root,"assistant"),whatsappRoot=path.join(root,"wa");
  fs.mkdirSync(assistantRoot);fs.mkdirSync(whatsappRoot);
  fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
  fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
  const store=createStore(path.join(root,"state"));
  const steps=[];
  let opens=0,calls=0;
  const defaults={open:async()=>{},waitForGroup:async(name,_signal,_progress,action)=>{
    assert.equal(name,groupName);assert.equal(action,ADD_MEMBER);
  },prepareMember:async()=>({ready:true,selected:1,before:1,control:"NAMED_ADD"}),
  checkMember:async()=>{},addMember:async()=>{},verifyMember:async()=>2,close:async()=>{}};
  const ui=Object.fromEntries(Object.entries(defaults).map(([name,fn])=>[name,async(...args)=>{
    steps.push(name);return (overrides[name]||fn)(...args);
  }]));
  const managementRunner=management?createManagementRunner({whatsappRoot,profileDir:path.join(root,"profile"),uiFactory:()=>{opens++;return ui;}}):undefined;
  const registry=createRegistry({assistantRoot,whatsappRoot,store,managementRunner,enableGroupMembers:enabled});
  const run=(options={},args={groupName})=>executeTask({registry,store,chat:async()=>{
    if(++calls!==1)throw Error("Member addition must be terminal");
    return JSON.stringify({type:"tool",name:ADD_MEMBER,arguments:args});
  }},{task:"Add one consenting member to the authorized group",...options});
  return {registry,run,store,steps,get opens(){return opens;},get calls(){return calls;}};
}

test("member tool requires two opt-ins and accepts only the exact group name",async t=>{
  for(const [enabled,management] of [[false,true],[true,false]]){
    const f=setup(t,{},enabled,management);
    assert.equal(f.registry[ADD_MEMBER],undefined);
    assert.equal(f.registry.whatsapp_readiness.execute({}).groupMemberAdditionAvailable,false);
    assert.equal((await f.run({approve:async()=>true})).status,"blocked");
    assert.equal(f.opens,0);
  }
  for(const args of [{groupName,phone:"test"},{groupName,contacts:[]},{groupName,count:2},{groupName:"1234567890"},{groupName:""},{groupName:12}]){
    const f=setup(t);
    let approvals=0;
    assert.equal((await f.run({approve:async()=>{approvals++;return true;}},args)).status,"blocked");
    assert.equal(approvals,0);assert.equal(f.opens,0);
  }
});

test("one-member addition is terminal, approved twice, and stores no group or selection data",async t=>{
  const f=setup(t),approvals=[];
  const r=await f.run({approve:async req=>{approvals.push(req);return true;}});
  assert.equal(r.status,"completed");assert.equal(f.calls,1);
  assert.equal(approvals.length,2);
  assert.deepEqual(approvals[1].arguments,{groupName,action:"add_one_member",selectedCount:1,selection:"manually selected in WhatsApp",control:"NAMED_ADD"});
  assert.deepEqual(f.steps,["open","waitForGroup","prepareMember","checkMember","addMember","verifyMember","close"]);
  assert.match(r.answer,/increase from 1 to 2/);
  assert.match(r.answer,/identity was not independently checked/);
  assert.ok(!JSON.stringify(f.store.list("tasks")).includes(groupName));
  assert.ok(!JSON.stringify(f.store.list("tasks")).includes("manually selected"));
});

test("denial, cancellation, ambiguity or changed selection prevent Add",async t=>{
  for(const scenario of ["first_denial","second_denial","cancellation","changed","two_selected","no_count","unknown_control"]){
    const controller=new AbortController();
    let overrides={};
    if(scenario==="changed")overrides.checkMember=async()=>{throw Error("private browser data");};
    if(["two_selected","no_count","unknown_control"].includes(scenario)){
      overrides.prepareMember=async()=>({ready:true,selected:scenario==="two_selected"?2:1,before:scenario==="no_count"?null:1,control:scenario==="unknown_control"?"UNKNOWN":"NAMED_ADD"});
    }
    const f=setup(t,overrides);
    let n=0;
    const r=await f.run({signal:controller.signal,approve:async()=>{
      n++;
      if(scenario==="cancellation"&&n===2)controller.abort();
      return !(scenario==="first_denial"||scenario==="second_denial"&&n===2);
    }});
    assert.equal(r.status,scenario==="cancellation"?"cancelled":scenario.endsWith("denial")?"denied":"tool_error",scenario);
    assert.ok(!f.steps.includes("addMember"));
    assert.doesNotMatch(r.answer,/private browser data/);
    if(scenario==="first_denial")assert.equal(f.opens,0);
  }
});

test("uncertain submission, mismatched count and cancel after click never retry",async t=>{
  for(const scenario of ["timeout","no_increase","two_increase","cancel_after_click"]){
    const controller=new AbortController();
    const overrides=scenario==="timeout"?{addMember:async()=>{throw Error("private DOM");}}:
      scenario==="cancel_after_click"?{addMember:async()=>{controller.abort();}}:
      {verifyMember:async()=>scenario==="no_increase"?1:3};
    const f=setup(t,overrides);
    const r=await f.run({signal:controller.signal,approve:async()=>true});
    assert.equal(r.status,"unverified",scenario);
    assert.equal(f.steps.filter(x=>x==="addMember").length,1);
    assert.match(r.answer,/will not retry/);assert.doesNotMatch(r.answer,/private DOM/);
  }
});

test("UI adapter pins a single selection and clicks only approved unique Add",async()=>{
  for(const scenario of ["success","changed_token","changed_text","changed_button","two_selected","duplicate_add","no_selection_evidence"]){
    let stage="info",approved=false,adds=0,memberTotal=1;
    const controller=new AbortController();
    const makeNode=(label="",innerText="")=>({
      innerText,isConnected:true,parentElement:{innerText},getAttribute:key=>key==="aria-label"?label:null
    });
    let token=makeNode("Remove selected Person A","Person A"),button=makeNode("Add");
    class Locator{
      constructor(kind){this.kind=kind;}
      filter(){return this;}
      and(){return this;}
      last(){return this;}
      getByText(text){
        if(this.kind==="panel")return new Locator(text===groupName?"title":"memberCount");
        if(this.kind==="picker"){
          if(text==="Group info")return new Locator("missing");
          return new Locator(String(text).includes("selected")?"selectedCount":"pickerHeading");
        }
        throw Error("Unexpected text locator.");
      }
      getByRole(){return new Locator(this.kind==="panel"?"opener":"add");}
      locator(selector){
        if(this.kind==="infoHeading")return new Locator("panel");
        if(this.kind==="picker"){
          if(selector.startsWith("input"))return new Locator("search");
          if(selector.startsWith("[aria-label="))return new Locator("missing");
          if(selector.includes("Remove selected"))return new Locator("token");
          if(selector.includes("aria-checked"))return new Locator("missing");
        }
        throw Error("Unexpected locator.");
      }
      async count(){
        if(this.kind==="missing")return 0;
        if(this.kind==="add"&&scenario==="duplicate_add")return 2;
        if(this.kind==="selectedCount"&&scenario==="no_selection_evidence")return 0;
        if(["picker","pickerHeading","search","selectedCount","token","add","modal"].includes(this.kind))return Number(stage==="picker");
        return Number(stage==="info");
      }
      async isVisible(){return await this.count()===1;}
      async isEnabled(){return true;}
      async isEditable(){return true;}
      async boundingBox(){return {width:400,height:600};}
      async evaluate(fn,arg){
        if(this.kind==="memberCount")return fn({innerText:memberTotal+" member"});
        if(this.kind==="selectedCount")return fn({innerText:scenario==="two_selected"?"2 selected":"1 selected"});
        if(this.kind==="add")return fn(button,arg.node);
        throw Error("Unexpected evaluation.");
      }
      async evaluateHandle(fn){
        assert.equal(this.kind,"token");
        const value=fn(token);
        return {evaluate:async(compare,arg)=>compare(value,arg.node)};
      }
      async elementHandle(){
        const node=this.kind==="token"?token:button;
        return {node,dispose:async()=>{},click:async()=>{
          assert.equal(node,button);assert.ok(approved);adds++;memberTotal++;stage="info";
        }};
      }
      async click(){
        assert.equal(this.kind,"opener");assert.equal(stage,"info");stage="picker";
      }
    }
    const page={
      locator:selector=>new Locator(selector.startsWith("dialog,")?(stage==="picker"?"picker":"missing"):"missing"),
      getByText:text=>new Locator(text===groupName?"title":"pickerHeading")
    };
    const controls=createMemberControls({getPage:()=>page,
      sameGroup:async name=>assert.equal(name,groupName),
      checkGroup:async name=>{assert.equal(name,groupName);assert.equal(stage,"info");},
      checkOrigin:signal=>{if(signal?.aborted)throw Error("Cancelled");},
      infoHeading:()=>new Locator("infoHeading"),
      oneVisible:async loc=>await loc.count()===1&&await loc.isVisible()
    });
    const ui={...controls,open:async()=>{},waitForGroup:async()=>{},close:async()=>{}};
    const invalid=["two_selected","duplicate_add","no_selection_evidence"].includes(scenario);
    const r=await runMemberAddition({groupName,ui,signal:controller.signal,
      onProgress:msg=>{
        if(invalid&&msg.startsWith("In WhatsApp"))setTimeout(()=>controller.abort(),20);
      },
      requestApproval:async()=>{
        assert.equal(adds,0);
        approved=true;
        if(scenario==="changed_token")token=makeNode("Remove selected Person B","Person B");
        if(scenario==="changed_text")token.innerText="Person B";
        if(scenario==="changed_button")button=makeNode("Add");
        return true;
      }
    });
    assert.equal(r.status,scenario==="success"?"completed":invalid?"cancelled":"tool_error",scenario+": "+r.message);
    assert.equal(adds,scenario==="success"?1:0);
    assert.doesNotMatch(r.message,/Person [AB]/);
  }
});
