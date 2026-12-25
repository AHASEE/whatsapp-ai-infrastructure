"use strict";
const {exactKeys}=require("./engine");

function text(value,max,{optional=false}={}) {
  if(typeof value!=="string" || (!optional&&!value.trim()) || value.length>max || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)) throw new Error("Invalid text.");
  const s=value.trim();
  // Do not put phone numbers, private identifiers, link tokens or keys into workflow records.
  if(/(?:\+?\d[\s().-]*){10,}|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|\b(?:gsk_|sk-|ghp_|AIza)[A-Za-z0-9_-]{12,}/i.test(s)) throw new Error("Private contact or credential-like data not accepted.");
  return s;
}
function positive(value,max) {
  if(typeof value!=="number"||!Number.isFinite(value)||value<=0||value>max) throw new Error("Invalid positive number.");
  return value;
}
function optionalPositive(value,max) {return value===null?null:positive(value,max);}
function empty(args){if(!exactKeys(args,[]))throw new Error("No arguments expected.");return {};}
function requireKeys(args,keys){if(!exactKeys(args,keys))throw new Error("Invalid arguments.");}
function approved(description,schema,validate,execute,approvalMessage){
  return {description,schema,validate,execute,approvalMessage,requiresApproval:true};
}
function readOnly(description,schema,validate,execute){
  return {description,schema,validate,execute,requiresApproval:false};
}

function addWorkflows(registry,store) {
  registry.recent_task_history=readOnly("Read metadata for the last ten local agent tasks (status, time and tool names only).",{},empty,()=>
    store.list("tasks",10).map(({id,createdAt,payload})=>({id,createdAt,...payload})));
  registry.save_group_invitation_draft=approved(
    "Save a local, opt-in group invitation draft. Does not create groups, contact anyone or send anything.",
    {groupName:"string",purpose:"string",invitation:"string, no URLs, personal contacts or phone numbers"},
    args=>{
      requireKeys(args,["groupName","purpose","invitation"]);
      return {groupName:text(args.groupName,80),purpose:text(args.purpose,200),invitation:text(args.invitation,700)};
    },
    args=>{
      const {record,duplicate}=store.save("drafts",{kind:"group_invitation",...args},{deduplicate:true});
      return {id:record.id,saved:true,duplicate,externalAction:false};
    },
    "Save this invitation draft locally? It will not be sent. Invite only people who have expressly opted in."
  );
  registry.save_code_review=approved(
    "Save a local coding review or suggested patch as a draft for later human review. Does not modify source files or execute code.",
    {project:"assistant | whatsapp",file:"allowlisted file path",summary:"string",recommendation:"review or suggested patch; no private information"},
    args=>{
      requireKeys(args,["project","file","summary","recommendation"]);
      if(!["assistant","whatsapp"].includes(args.project))throw new Error("Invalid project.");
      const file=text(args.file,150);
      const candidate=registry.read_source.validate({project:args.project,file});
      return {...candidate,summary:text(args.summary,250),recommendation:text(args.recommendation,3500)};
    },
    args=>{
      const {record,duplicate}=store.save("drafts",{kind:"code_review",...args},{deduplicate:true});
      return {id:record.id,saved:true,duplicate,sourceModified:false};
    },
    "Save this coding review locally? Review any suggested changes yourself before applying them."
  );
  registry.save_property_listing=approved(
    "Save an unverified local listing draft extracted from property details explicitly supplied or confirmed by the user. Never collect contacts or read WhatsApp chats.",
    {area:"string",plot:"string",street:"string, or empty",sizeGaz:"number or null",propertyType:"plot | house | apartment | commercial | other",pricePKR:"number or null",notes:"string, or empty; no personal information"},
    args=>{
      requireKeys(args,["area","plot","street","sizeGaz","propertyType","pricePKR","notes"]);
      if(!["plot","house","apartment","commercial","other"].includes(args.propertyType))throw new Error("Invalid property type.");
      return {
        area:text(args.area,150),plot:text(args.plot,60),street:text(args.street,120,{optional:true}),
        sizeGaz:optionalPositive(args.sizeGaz,1000000),propertyType:args.propertyType,
        pricePKR:optionalPositive(args.pricePKR,1000000000000),notes:text(args.notes,500,{optional:true})
      };
    },
    args=>{
      const {record,duplicate}=store.save("listings",{...args,status:"unverified_draft"},{deduplicate:true});
      return {id:record.id,saved:true,duplicate,status:"unverified_draft",published:false};
    },
    "Save the shown property details as a local unverified draft? Confirm that the data is yours or authorized for this use."
  );
  registry.search_property_listings=approved(
    "Search saved local property drafts by area and optional maximum price. Return at most ten matching entries to the provider.",
    {area:"string or empty",maxPricePKR:"number or null"},
    args=>{
      requireKeys(args,["area","maxPricePKR"]);
      return {area:text(args.area,150,{optional:true}),maxPricePKR:optionalPositive(args.maxPricePKR,1000000000000)};
    },
    args=>store.list("listings",1000)
      .filter(({payload:p})=>p.area.toLowerCase().includes(args.area.toLowerCase())&&(args.maxPricePKR===null||(p.pricePKR!==null&&p.pricePKR<=args.maxPricePKR)))
      .slice(0,10).map(({id,payload:p})=>({id,...p})),
    "Return up to ten saved listing drafts to the configured external AI provider? Approve only if the listings are safe to share."
  );
  registry.list_local_drafts=readOnly(
    "List metadata of recent local drafts, without invitation or code content.",{},empty,
    ()=>store.list("drafts",10).map(({id,createdAt,payload:p})=>({id,createdAt,kind:p.kind})));
  return registry;
}

module.exports={addWorkflows};
