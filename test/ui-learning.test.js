"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {createLearningMemory,createUIRecovery,validDescriptor}=require("../src/agent/ui-learning");
function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"ui-memory-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,"memory.json");
}

test("verified semantic navigation descriptors persist across process-like reopen; failures do not create entries",t=>{
  const file=temp(t),memory=createLearningMemory(file);
  const d={kind:"testid",value:"conversation-info-header-button"};
  assert.equal(memory.record("group_info",d,false),false);
  assert.deepEqual(memory.list("group_info"),[]);
  assert.equal(memory.record("group_info",d,true),true);
  assert.equal(memory.record("group_info",d,true),true);
  assert.equal(memory.record("group_info",d,false),true);
  assert.deepEqual(createLearningMemory(file).list("group_info"),[{descriptor:d,successes:2,failures:1}]);
  assert.equal(memory.record("save",d,true),false);
  assert.equal(memory.record("__proto__",d,true),false);
  for(const invalid of [
    {kind:"aria",value:"Person A +123456789"},
    {kind:"testid",value:"conversation-info-header-secretperson"},
    {kind:"selector",value:"*"},
    {kind:"testid",value:"conversation-info-header-button",extra:"secret"},
    {kind:"aria",value:"Create"},
    {kind:"aria",value:"Group info"}
  ])assert.equal(validDescriptor("group_info",invalid),false);
  assert.doesNotMatch(fs.readFileSync(file,"utf8"),/secret|Person A|123456789/);
});

test("corrupt, poisoned and oversized memory fail closed",t=>{
  const file=temp(t),memory=createLearningMemory(file);
  const good={descriptor:{kind:"aria",value:"group info"},successes:1,failures:0};
  fs.writeFileSync(file,JSON.stringify({version:1,actions:{
    group_info:[good,{descriptor:{kind:"testid",value:"contact-private-123456789"},successes:999,failures:0},{...good,successes:-1}],
    submit:[{descriptor:{kind:"aria",value:"add"},successes:1,failures:0}]
  }}));
  assert.deepEqual(memory.list("group_info"),[good]);
  assert.deepEqual(memory.list("submit"),[]);
  fs.writeFileSync(file,"not json");
  assert.deepEqual(memory.list("group_info"),[]);
  fs.writeFileSync(file,"x".repeat(17000));
  assert.deepEqual(memory.list("group_info"),[]);
});

// Playwright-shaped deterministic fixture exercises the very same
// browser-side observer callback, not a canned list of descriptors.
function fixture(nodes,{pane=false}={}){
  let listeners=[],clicks=0;
  const document={defaultView:{getComputedStyle:el=>({display:el.hidden?"none":"block",visibility:"visible"})}};
  const root={
    nodes,contains:el=>root.nodes.includes(el),
    querySelectorAll:()=>root.nodes,
    querySelector:()=>pane?{}:null,
    addEventListener:(_name,fn)=>listeners.push(fn),
    removeEventListener:(_name,fn)=>listeners=listeners.filter(x=>x!==fn)
  };
  function node(spec){
    const el={attrs:spec.attrs||{},innerText:spec.text||"",isConnected:true,hidden:!!spec.hidden,ownerDocument:document,
      matches:()=>true,closest:s=>spec.blocked&&s.includes("aria-disabled")?el:spec.privateEditor&&s.includes("#pane-side")?el:null,
      getAttribute:a=>el.attrs[a]??null,getBoundingClientRect:()=>({width:100,height:30})};
    return el;
  }
  root.nodes=nodes.map(node);
  const find=(sel,items)=>{
    if(sel.startsWith("[")){
      const m=sel.match(/^\[([^=]+)="([^"]+)"(?: i)?\]$/);
      if(m)return items.filter(el=>String(el.getAttribute(m[1])||"").toLowerCase()===m[2].toLowerCase());
    }
    return items;
  };
  class Loc{
    constructor(items,scope=false){this.items=items;this.scope=scope;}
    async count(){return this.scope?1:this.items.length;}
    async isVisible(){return true;}
    async isEnabled(){return true;}
    async isEditable(){return true;}
    locator(sel){return new Loc(find(sel,root.nodes));}
    and(other){return new Loc(this.items.filter(x=>other.items.includes(x)));}
    filter({hasText,visible}={}){return new Loc(this.items.filter(x=>(!hasText||hasText.test(x.innerText))&&(!visible||!x.hidden)),this.scope);}
    async evaluate(fn,arg){return fn(this.scope?root:this.items[0],arg?.node??arg);}
    async evaluateHandle(fn,arg){
      const value=fn(root,arg);
      return {evaluate:async fn=>fn(value),dispose:async()=>{}};
    }
    async elementHandle(){
      const el=this.items[0];
      return {node:el,dispose:async()=>{},click:async()=>{clicks++;}};
    }
  }
  return {
    scope:new Loc(root.nodes,true),
    replace(specs){root.nodes=specs.map(node);},
    fire(index,trusted=true){for(const fn of [...listeners])fn({isTrusted:trusted,target:{closest:()=>root.nodes[index]}});},
    get clicks(){return clicks;},
    get listeners(){return listeners.length;}
  };
}
const info={attrs:{"aria-label":"Group info","data-testid":"conversation-info-header-button"}};
const infoV2={attrs:{"title":"Open group info","data-testid":"group-info-trigger"}};
const cancelGuard=signal=>{if(signal?.aborted)throw Error("Cancelled");};

test("local observer learns successful navigation, reuses memory, discovers changed control, refuses ambiguous controls",async t=>{
  const file=temp(t),memory=createLearningMemory(file),f=fixture([info]);
  let recovery=createUIRecovery({memory,checkOrigin:cancelGuard});
  const first=await recovery.discover("group_info",f.scope);
  assert.deepEqual(first.descriptor,{kind:"testid",value:"conversation-info-header-button"});
  assert.equal(first.source,"observation");
  assert.deepEqual(memory.list("group_info"),[]); // Finding a selector is not learning.
  await recovery.clickNavigation("group_info",f.scope,first,undefined,async()=>{});
  assert.equal(f.clicks,1);assert.deepEqual(memory.list("group_info"),[]);
  recovery.verified("group_info",first.descriptor);
  recovery=createUIRecovery({memory:createLearningMemory(file),checkOrigin:cancelGuard});
  assert.equal((await recovery.discover("group_info",f.scope)).source,"memory");
  f.replace([infoV2]);
  const changed=await recovery.discover("group_info",f.scope);
  assert.equal(changed.source,"observation");
  assert.equal(changed.descriptor.value,"group-info-trigger");
  f.replace([info,infoV2]); // Even previously learned candidates are ambiguous.
  assert.deepEqual(await recovery.discover("group_info",f.scope),{ambiguous:true});
  assert.equal(f.clicks,1);
});

test("observer filters unrelated buttons, private values, hidden/disabled controls and stale proof",async t=>{
  const memory=createLearningMemory(temp(t)),recovery=createUIRecovery({memory,checkOrigin:cancelGuard});
  for(const spec of [
    {attrs:{"aria-label":"Delete group","data-testid":"group-info-trigger"}},
    {attrs:{"aria-label":"Person A 123456789"}},
    {...info,hidden:true},
    {...info,blocked:true}
  ])assert.equal(await recovery.discover("group_info",fixture([spec]).scope),null);
  const f=fixture([info]),candidate=await recovery.discover("group_info",f.scope);
  let guards=0;
  await assert.rejects(()=>recovery.clickNavigation("group_info",f.scope,candidate,undefined,async()=>{
    if(++guards===1)f.replace([infoV2]);
  }),/changed/);
  assert.equal(f.clicks,0);
  const controller=new AbortController();controller.abort();
  await assert.rejects(()=>recovery.discover("group_info",f.scope,controller.signal),/Cancelled/);
  assert.equal(await recovery.discover("final_add",f.scope),null);
});

test("chat search observer limits generic search and never reads typed contents or private editors",async t=>{
  const memory=createLearningMemory(temp(t)),recovery=createUIRecovery({memory,checkOrigin:cancelGuard});
  let f=fixture([{attrs:{"aria-label":"Search"},text:"private editor text"}]);
  assert.equal(await recovery.discover("chat_search",f.scope),null);
  f=fixture([{attrs:{"aria-label":"Search"},text:"private editor text"}],{pane:true});
  const found=await recovery.discover("chat_search",f.scope);
  assert.deepEqual(found.descriptor,{kind:"aria",value:"search"});
  f=fixture([{attrs:{"placeholder":"Search chats"},privateEditor:true}]);
  assert.equal(await recovery.discover("chat_search",f.scope),null);
});

test("teaching captures trusted navigation only and persists only on verified postcondition",async t=>{
  const file=temp(t),memory=createLearningMemory(file),recovery=createUIRecovery({memory,checkOrigin:cancelGuard});
  for(const mode of ["no_click","untrusted","two_clicks","not_verified","verified"]){
    const f=fixture([infoV2]);
    const teaching=await recovery.teach("group_info",f.scope);
    assert.equal(f.listeners,1);
    if(mode!=="no_click")f.fire(0,mode!=="untrusted");
    if(mode==="two_clicks")f.fire(0);
    assert.equal(await teaching.finish(mode!=="not_verified"),mode==="verified");
    assert.equal(f.listeners,0);
    assert.equal(await teaching.finish(true),false);
    assert.equal(memory.list("group_info").length,mode==="verified"?1:0);
  }
  assert.equal(await recovery.teach("chat_search",fixture([]).scope),null);
});
