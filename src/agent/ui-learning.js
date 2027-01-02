"use strict";

// Phase 4A: deterministic local observation and recovery for navigation.
// Only declarative, bounded action descriptors are accepted. No arbitrary
// selectors, script generation, private page snapshots, or write actions.
const fs=require("node:fs");
const path=require("node:path");

const RULES=Object.freeze({
  chat_search:{
    type:"editor",labels:["search","search chats","search input textbox","search or start a new chat","search chats or start a new chat","search your chats"],
    ids:/^(?:(?:chat|chats|sidebar|side|main|global|conversation)-)*(?:search)(?:-(?:chat|chats|input|textbox|box|field|control|editor|bar|container)){0,3}$/
  },
  group_info:{
    type:"button",labels:["group info","open group info","view group info","group information","view group information"],
    ids:/^(?:(?:conversation|chat|group)-)*(?:group-info|conversation-info|chat-info|group-information)(?:-(?:header|button|control|open|trigger|action)){0,4}$/
  },
  member_picker:{
    type:"button",labels:["add","add member","add members","add group member","add group members","add participant","add participants","add people"],
    ids:/^(?:(?:group|member|members|participant|participants|drawer|info)-)*add-(?:group-)?(?:member|members|participant|participants|people)(?:-(?:button|control|action|trigger|row)){0,3}$/
  },
  description_editor:{
    type:"button",labels:["add group description","edit group description","change group description","update group description","add description","edit description"],
    ids:/^(?:group-)?(?:(?:add|edit|change|update)-(?:group-)?description|description-(?:add|edit|change|update))(?:-(?:button|control|action|trigger|row)){0,3}$/
  }
});
const MAX_PER_ACTION=8,MAX_FILE=16384,VERSION=1;
const own=(o,k)=>Object.hasOwn(o,k);
function ruleFor(action){return own(RULES,action)?RULES[action]:null;}
function validDescriptor(action,d){
  const rule=ruleFor(action);
  if(!rule||!d||typeof d!=="object"||Object.keys(d).sort().join(",")!=="kind,value"||typeof d.value!=="string"||d.value.length>96)return false;
  if(d.kind==="testid")return rule.ids.test(d.value);
  return ["aria","title","placeholder","text"].includes(d.kind)&&rule.labels.includes(d.value)&&
    (rule.type==="editor"?d.kind!=="text":d.kind!=="placeholder");
}
const key=d=>d.kind+":"+d.value;
function createLearningMemory(file){
  function read(){
    try{
      const stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.size>MAX_FILE)return {};
      const parsed=JSON.parse(fs.readFileSync(file,"utf8"));
      if(parsed?.version!==VERSION||!parsed.actions||typeof parsed.actions!=="object")return {};
      const clean={};
      for(const action of Object.keys(RULES)){
        if(!Array.isArray(parsed.actions[action]))continue;
        clean[action]=parsed.actions[action].filter(x=>validDescriptor(action,x?.descriptor)&&
          Number.isInteger(x.successes)&&x.successes>0&&x.successes<=100000&&Number.isInteger(x.failures)&&x.failures>=0&&x.failures<=100000)
          .slice(0,MAX_PER_ACTION).map(x=>({descriptor:x.descriptor,successes:x.successes,failures:x.failures}));
      }
      return clean;
    }catch{return {};}
  }
  function save(actions){
    let tmp;
    try{
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
      tmp=path.join(path.dirname(file),".ui-memory-"+process.pid+"-"+require("node:crypto").randomUUID()+".tmp");
      fs.writeFileSync(tmp,JSON.stringify({version:VERSION,actions},null,2)+"\n",{flag:"wx",mode:0o600});
      fs.renameSync(tmp,file);
      return true;
    }catch{return false;}
    finally{if(tmp)try{fs.unlinkSync(tmp);}catch{}}
  }
  return {
    list(action){
      if(!ruleFor(action))return [];
      return (read()[action]||[]).sort((a,b)=>(b.successes-b.failures)-(a.successes-a.failures));
    },
    record(action,descriptor,success){
      if(!validDescriptor(action,descriptor)||typeof success!=="boolean")return false;
      const actions=read(),items=actions[action]||[];
      const existing=items.find(x=>key(x.descriptor)===key(descriptor));
      if(existing){
        if(success)existing.successes=Math.min(100000,existing.successes+1);
        else existing.failures=Math.min(100000,existing.failures+1);
      }else if(success){
        items.unshift({descriptor:{kind:descriptor.kind,value:descriptor.value},successes:1,failures:0});
      }else return false;
      actions[action]=items.sort((a,b)=>(b.successes-b.failures)-(a.successes-a.failures)).slice(0,MAX_PER_ACTION);
      return save(actions);
    }
  };
}

// Runs entirely in the browser's authorized, narrow scope. Only approved
// semantic words or action-specific test IDs can leave the browser.
// Do not read editors' values, list text, contacts, URLs or HTML.
function observeDOM(root,{type,labels,idPattern,mode}){
  const acceptId=new RegExp(idPattern);
  const normalize=s=>String(s||"").trim().replace(/\s+/g," ").toLowerCase();
  const selector=type==="editor"?'input:not([type]),input[type="text"],input[type="search"],[contenteditable="true"]':'button,[role="button"]';
  function describe(el){
    if(!el?.isConnected||!root.contains(el)||!el.matches(selector)||
      el.closest('[hidden],[inert],[aria-hidden="true"],[disabled],[aria-disabled="true"]'))return [];
    const style=el.ownerDocument.defaultView.getComputedStyle(el),r=el.getBoundingClientRect();
    if(style.display==="none"||style.visibility!=="visible"||!r.width||!r.height)return [];
    if(type==="editor"&&(el.readOnly||el.getAttribute("aria-readonly")==="true"||el.closest("#pane-side,#main, [role=dialog],[aria-modal=true]")))return [];
    const attr=[["aria",el.getAttribute("aria-label")],["title",el.getAttribute("title")]];
    if(type==="editor")attr.push(["placeholder",el.getAttribute("placeholder")]);
    const approved=attr.map(([kind,value])=>({kind,value:normalize(value)})).filter(d=>labels.includes(d.value));
    // Text is considered only on the candidate button itself; never expose
    // any non-allowlisted content. Do not override a conflicting ARIA label.
    if(type==="button"&&!el.getAttribute("aria-label")){
      const value=normalize(el.innerText);
      if(labels.includes(value))approved.push({kind:"text",value});
    }
    const id=el.getAttribute("data-testid");
    // A meaningful structural ID can recover a relabeled/unnamed control,
    // but must not override an explicitly conflicting label or title.
    const conflicting=attr.some(([,value])=>normalize(value)&&!labels.includes(normalize(value)));
    if(conflicting)return [];
    if(id&&acceptId.test(id))approved.unshift({kind:"testid",value:id});
    if(type==="editor"&&approved.length&&approved.every(d=>d.value==="search")&&!root.querySelector("#pane-side"))return [];
    return approved;
  }
  if(mode==="teach"){
    // Capture only a trusted click in a currently verified navigation
    // scope. No keyboard, input values, screenshots, or contact data.
    const state={descriptor:null,clicks:0};
    const listener=e=>{
      if(!e.isTrusted)return;
      state.clicks++;
      const el=e.target?.closest?.(selector);
      const ds=describe(el);
      state.descriptor=state.clicks===1&&ds.length?ds[0]:null;
    };
    root.addEventListener("click",listener,true);
    state.stop=()=>root.removeEventListener("click",listener,true);
    return state;
  }
  const found=[];
  // Bounded traversal prevents arbitrary large/private DOM scans.
  const candidates=root.querySelectorAll(selector);
  if(candidates.length>250)return {ambiguous:true,descriptors:[]};
  for(const el of candidates){
    const descriptors=describe(el);
    if(!descriptors.length)continue;
    found.push(descriptors);
    if(found.length>1)return {ambiguous:true,descriptors:[]};
  }
  return {ambiguous:false,descriptors:found[0]||[]};
}

function locatorFor(scope,action,d){
  if(!validDescriptor(action,d))return null;
  const base=ruleFor(action).type==="editor"?'input:not([type]),input[type="text"],input[type="search"],[contenteditable="true"]':'button,[role="button"]';
  let loc=scope.locator(base);
  if(d.kind==="text"){
    const escaped=d.value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    loc=loc.filter({hasText:new RegExp("^\\s*"+escaped.replace(/ /g,"\\s+")+"\\s*$","i")});
  }else{
    const attr={aria:"aria-label",title:"title",placeholder:"placeholder",testid:"data-testid"}[d.kind];
    loc=loc.and(scope.locator('['+attr+'='+JSON.stringify(d.value)+(d.kind==="testid"?'':' i')+']'));
  }
  return loc.filter({visible:true});
}

function createUIRecovery({memory,checkOrigin}){
  function params(action,mode){
    const rule=ruleFor(action);
    return rule?{type:rule.type,labels:rule.labels,idPattern:rule.ids.source,mode}:null;
  }
  async function uniqueScope(scope){
    return !!scope&&await scope.count()===1&&await scope.isVisible();
  }
  async function discover(action,scope,signal){
    checkOrigin(signal);
    const p=params(action,"observe");
    if(!p||!await uniqueScope(scope))return null;
    const observation=await scope.evaluate(observeDOM,p,{timeout:1500});
    checkOrigin(signal);
    if(observation?.ambiguous)return {ambiguous:true};
    if(!Array.isArray(observation?.descriptors)||!observation.descriptors.length||
      !observation.descriptors.every(d=>validDescriptor(action,d)))return null;
    const observed=observation.descriptors;
    // Memory prioritizes an already verified descriptor, but never
    // bypasses current observation or resolves ambiguous controls.
    const remembered=memory.list(action).find(x=>observed.some(d=>key(d)===key(x.descriptor)));
    const ordered=remembered?[remembered.descriptor,...observed.filter(d=>key(d)!==key(remembered.descriptor))]:observed;
    for(const descriptor of ordered){
      const locator=locatorFor(scope,action,descriptor);
      if(!locator||await locator.count()!==1||!await locator.isVisible()||!await locator.isEnabled({timeout:1000}))continue;
      if(ruleFor(action).type==="editor"&&!await locator.isEditable({timeout:1000}))continue;
      return {locator,descriptor,source:remembered&&key(remembered.descriptor)===key(descriptor)?"memory":"observation"};
    }
    return null;
  }
  async function clickNavigation(action,scope,candidate,signal,guard){
    if(ruleFor(action)?.type!=="button"||!validDescriptor(action,candidate?.descriptor))throw Error("Unsafe navigation.");
    checkOrigin(signal);
    await guard();
    const pinned=await candidate.locator.elementHandle({timeout:1500});
    try{
      await guard();
      const current=await discover(action,scope,signal);
      if(!current?.locator||key(current.descriptor)!==key(candidate.descriptor)||
        !await current.locator.evaluate((el,handle)=>el===handle&&el.isConnected,pinned,{timeout:1500}))throw Error("Navigation changed.");
      checkOrigin(signal);
      await pinned.click({timeout:4000});
    }finally{await pinned.dispose().catch(()=>{});}
  }
  async function teach(action,scope,signal){
    checkOrigin(signal);
    const p=params(action,"teach");
    if(!p||ruleFor(action).type!=="button"||!await uniqueScope(scope))return null;
    const handle=await scope.evaluateHandle(observeDOM,p,{timeout:1500});
    let finished=false;
    return {
      async finish(verified){
        if(finished)return false;
        finished=true;
        try{
          const descriptor=await handle.evaluate(s=>{s.stop();return s.descriptor;});
          return verified===true&&!signal?.aborted&&validDescriptor(action,descriptor)&&memory.record(action,descriptor,true);
        }catch{return false;}
        finally{await handle.dispose().catch(()=>{});}
      }
    };
  }
  return {
    discover,teach,clickNavigation,
    // Caller must perform the action-specific postcondition. Nothing is
    // learned simply because a candidate was found or click was dispatched.
    verified(action,descriptor){return memory.record(action,descriptor,true);},
    failed(action,descriptor){return memory.record(action,descriptor,false);}
  };
}

module.exports={createLearningMemory,createUIRecovery,validDescriptor};
