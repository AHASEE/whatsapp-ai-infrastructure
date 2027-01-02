"use strict";
const token=document.querySelector('meta[name="agent-token"]').content;
const el=id=>document.getElementById(id);
let state=null, busy=false, memoryPrefsSignature=null;
async function api(path,data){
  const options={headers:{"x-agent-token":token}};
  if(data!==undefined){options.method="POST";options.headers["Content-Type"]="application/json";options.body=JSON.stringify(data);}
  const response=await fetch(path,options);
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||"Request failed");
  return result;
}
function showError(message){el("error").hidden=!message;el("error").textContent=message||"";}
function fillList(id,values,empty){
  const node=el(id);node.replaceChildren();
  for(const value of values.length?values:[empty]){const li=document.createElement("li");li.textContent=value;node.append(li);}
}
function fillRecords(id,records,render){
  const node=el(id);const signature=JSON.stringify(records);
  if(node.dataset.signature===signature)return;
  node.dataset.signature=signature;node.replaceChildren();
  if(!records.length){const empty=document.createElement("p");empty.className="muted";empty.textContent="Nothing saved yet.";node.append(empty);return;}
  for(const record of records){const item=document.createElement("article");item.className="record";render(item,record);node.append(item);}
}
function append(node,tag,text){const item=document.createElement(tag);item.textContent=text;node.append(item);return item;}
function details(node,title,content){const d=document.createElement("details");append(d,"summary",title);append(d,"pre",content);node.append(d);}
function renderMemory(memory,pending){
  const enabled=memory?.enabled===true;
  el("memory-status").textContent=enabled?(memory.error?"Unavailable":"Active"):"Off";
  el("memory-note").textContent=memory?.error||(enabled?
    "Local SQLite experience memory. Bounded context may guide the AI; raw prompts, answers, private chats and approvals are not saved.":
    "Set AGENT_ENABLE_MEMORY=true and restart the dashboard to enable local experience memory.");
  el("memory-content").hidden=!enabled||!!memory.error;
  if(!enabled||memory.error)return;
  const counts=memory.counts||{};
  const labels={tasks:"Tasks",turns:"Conversation turns",workflows:"Workflows",errors:"Error types",knowledge:"Knowledge"};
  const countsNode=el("memory-counts");
  const countsSignature=JSON.stringify(counts);
  if(countsNode.dataset.signature!==countsSignature){
    countsNode.dataset.signature=countsSignature;countsNode.replaceChildren();
    for(const [key,label] of Object.entries(labels)){
      const cell=document.createElement("div");cell.className="memory-metric";
      append(cell,"strong",String(counts[key]??0));append(cell,"span",label);countsNode.append(cell);
    }
  }
  fillRecords("memory-workflows",memory.workflows||[],(n,r)=>{
    append(n,"strong",r.steps.map(s=>s.tool.replaceAll("_"," ")).join(" → "));
    append(n,"p",r.successes+" successful run(s)");
    const milestones=r.steps.flatMap(s=>s.checkpoints).map(s=>s.replaceAll("_"," "));
    if(milestones.length)details(n,"Verified steps",milestones.join("\n"));
  });
  fillRecords("memory-errors",memory.errors||[],(n,r)=>{
    append(n,"strong",r.code+" · "+r.count+" occurrence(s)");
    append(n,"p",r.tool.replaceAll("_"," "));append(n,"p",r.hint);
    if(r.laterSuccess)append(n,"p","A later run of this tool succeeded.");
  });
  fillRecords("memory-knowledge",memory.toolKnowledge||[],(n,r)=>{
    append(n,"strong",r.tool.replaceAll("_"," "));
    append(n,"p",r.successes+" successful · "+r.failures+" other outcomes");
    append(n,"p","Last: "+r.lastOutcome.replaceAll("_"," "));
  });
  const prefs=memory.preferences;
  const signature=JSON.stringify(prefs);
  if(signature!==memoryPrefsSignature){
    memoryPrefsSignature=signature;
    el("memory-language").value=prefs.language;
    el("memory-remember-group").checked=prefs.rememberGroup;
    el("memory-last-group").textContent=prefs.lastVerifiedGroup?"Last verified group: "+prefs.lastVerifiedGroup:"No verified group name remembered.";
  }
  for(const id of ["memory-save","memory-clear","memory-language","memory-remember-group"])el(id).disabled=!!pending||busy;
}
function render(next){
  state=next;
  const active=next.active;
  const pending=active&&!active.result;
  el("provider").textContent=next.provider.toUpperCase()+" · local";
  el("run").disabled=!!pending||busy;
  el("local-member-fields").hidden=next.autoMemberSelectionEnabled!==true;
  for(const id of ["local-member-name","local-member-consent"])el(id).disabled=!!pending||busy;
  el("cancel").hidden=!pending;
  el("cancel").disabled=active?.status==="cancelling";
  el("task-status").textContent=(active?.status||"ready").replaceAll("_"," ");
  fillList("plan",active?.steps||[],"No active plan");
  fillList("events",(active?.events||[]).map(e=>e.name+" — "+e.status),"No tool calls");
  el("result").textContent=active?.result?active.result.answer+(active.result.historyError?"\n"+active.result.historyError:"")+(active.result.memoryError?"\n"+active.result.memoryError:""):pending?(active.progress||"Agent working…"):"Run a task to get started.";
  const approval=active?.approval;
  el("approval").hidden=!approval;
  if(approval){el("approval-description").textContent=approval.request.description;el("approval-data").textContent=JSON.stringify(approval.request.arguments,null,2);}
  else{el("approval-description").textContent="";el("approval-data").textContent="";}
  fillList("tools",next.tools,"No tools");
  renderMemory(next.memory,pending);
  fillRecords("history",next.history,(n,r)=>{
    append(n,"strong",r.payload.status.replaceAll("_"," "));
    append(n,"p",new Date(r.createdAt).toLocaleString());
    append(n,"p",r.payload.events.map(e=>e.name+" · "+e.status).join(" | ")||"No tool calls");
  });
  fillRecords("listings",next.listings,(n,r)=>{
    const p=r.payload;
    append(n,"strong",p.area+" · "+p.plot);
    append(n,"p",p.propertyType+(p.sizeGaz?" · "+p.sizeGaz+" sq yd":""));
    append(n,"p",p.pricePKR===null?"Price unknown":"PKR "+p.pricePKR.toLocaleString());
    if(p.street)append(n,"p",p.street);
    if(p.notes)append(n,"p",p.notes);
  });
  fillRecords("drafts",next.drafts,(n,r)=>{
    const p=r.payload;
    append(n,"strong",p.kind==="group_invitation"?p.groupName:p.file);
    append(n,"p",p.kind==="group_invitation"?p.purpose:p.summary);
    details(n,"Review draft",p.invitation||p.recommendation);
  });
}
async function refresh(){try{render(await api("/api/state"));}catch(e){showError(e.message);}}
el("task-form").addEventListener("submit",async e=>{
  e.preventDefault();if(busy)return;busy=true;el("run").disabled=true;showError("");
  try{
    const payload={task:el("task").value};
    if(state?.autoMemberSelectionEnabled&&(el("local-member-name").value.trim()||el("local-member-consent").checked)){
      if(!el("local-member-name").value.trim()||!el("local-member-consent").checked)throw Error("Enter one exact local contact name and confirm consent.");
      payload.localMember={displayName:el("local-member-name").value.trim(),consentConfirmed:true};
    }
    await api("/api/tasks",payload);el("task").value="";
    el("local-member-name").value="";el("local-member-consent").checked=false;
  }catch(e){showError(e.message);}
  finally{busy=false;await refresh();}
});
async function approval(allow){
  const a=state?.active;if(!a?.approval||busy)return;
  busy=true;
  try{await api("/api/approval",{taskId:a.id,approvalId:a.approval.id,allow});}catch(e){showError(e.message);}
  finally{busy=false;await refresh();}
}
el("approve").addEventListener("click",()=>approval(true));
el("deny").addEventListener("click",()=>approval(false));
el("cancel").addEventListener("click",async()=>{
  const a=state?.active;if(!a)return;
  try{await api("/api/cancel",{taskId:a.id});}catch(e){showError(e.message);}
  await refresh();
});
el("memory-form").addEventListener("submit",async e=>{
  e.preventDefault();if(busy)return;busy=true;
  try{
    await api("/api/memory/preferences",{language:el("memory-language").value,rememberGroup:el("memory-remember-group").checked});
    el("memory-feedback").textContent="Preferences saved.";
  }catch(e){el("memory-feedback").textContent=e.message;}
  finally{busy=false;await refresh();}
});
el("memory-clear").addEventListener("click",async()=>{
  if(busy||!window.confirm("Delete stored experience memory and preferences? Selector memory and legacy task history are not deleted."))return;
  busy=true;
  try{
    await api("/api/memory/clear",{confirm:true});
    el("memory-feedback").textContent="Experience memory cleared.";
  }catch(e){el("memory-feedback").textContent=e.message;}
  finally{busy=false;await refresh();}
});
(async function loop(){await refresh();setTimeout(loop,1500);})();
