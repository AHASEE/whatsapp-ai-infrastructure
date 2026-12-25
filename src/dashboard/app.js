"use strict";
const token=document.querySelector('meta[name="agent-token"]').content;
const el=id=>document.getElementById(id);
let state=null, busy=false;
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
function render(next){
  state=next;
  const active=next.active;
  const pending=active&&!active.result;
  el("provider").textContent=next.provider.toUpperCase()+" · local";
  el("run").disabled=!!pending||busy;
  el("cancel").hidden=!pending;
  el("cancel").disabled=active?.status==="cancelling";
  el("task-status").textContent=(active?.status||"ready").replaceAll("_"," ");
  fillList("plan",active?.steps||[],"No active plan");
  fillList("events",(active?.events||[]).map(e=>e.name+" — "+e.status),"No tool calls");
  el("result").textContent=active?.result?active.result.answer+(active.result.historyError?"\n"+active.result.historyError:""):pending?(active.progress||"Agent working…"):"Run a task to get started.";
  const approval=active?.approval;
  el("approval").hidden=!approval;
  if(approval){el("approval-description").textContent=approval.request.description;el("approval-data").textContent=JSON.stringify(approval.request.arguments,null,2);}
  fillList("tools",next.tools,"No tools");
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
  try{await api("/api/tasks",{task:el("task").value});el("task").value="";}catch(e){showError(e.message);}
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
(async function loop(){await refresh();setTimeout(loop,1500);})();
