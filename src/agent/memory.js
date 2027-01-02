"use strict";

// Opt-in, local, structured experience memory. Nothing here trains a
// model, executes workflows, remembers permissions or stores raw chats.
const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");

const TOOL_NAMES=new Set([
  "project_inventory","read_source","whatsapp_readiness","create_whatsapp_group",
  "inspect_whatsapp_group","get_whatsapp_group_invite_link","update_whatsapp_group_description",
  "add_whatsapp_group_member","recent_task_history","save_group_invitation_draft","save_code_review",
  "save_property_listing","search_property_listings","list_local_drafts"
]);
const GROUP_TOOLS=new Set(["create_whatsapp_group","inspect_whatsapp_group","get_whatsapp_group_invite_link","update_whatsapp_group_description","add_whatsapp_group_member"]);
const OUTCOMES=new Set(["completed","needs_input","blocked","denied","cancelled","unverified","tool_error","provider_error","step_limit"]);
const EVENT_STATES=new Set(["succeeded","blocked","denied","cancelled","unverified","tool_error","failed"]);
const CHECKPOINTS={
  create_whatsapp_group:["browser_opened","group_form_prepared","form_rechecked_after_approval","group_header_verified"],
  inspect_whatsapp_group:["browser_opened","exact_group_context_confirmed"],
  get_whatsapp_group_invite_link:["browser_opened","exact_group_context_confirmed","invite_access_approved","invite_link_verified_locally"],
  add_whatsapp_group_member:["browser_opened","exact_group_context_confirmed","single_selection_prepared","exact_contact_selected_locally","selection_rechecked_after_approval","member_count_increase_verified"],
  update_whatsapp_group_description:["browser_opened","exact_group_context_confirmed","description_draft_prepared","description_already_matches","description_rechecked_after_approval","stored_description_verified"]
};
const ERROR_CODES=new Set(("OPEN GROUP_SELECTION SEARCH_FIELD SEARCH_RESULTS SEARCH_AMBIGUOUS SEARCH_CHANGED SEARCH_EMPTY SEARCH_REPLACED GROUP_HEADER GROUP_INFO_CONTROL GROUP_INFO_CLICK GROUP_INFO GROUP_CHANGED INVITE_PANEL INVITE_LINK APPROVAL DESCRIPTION_EDITOR DESCRIPTION_INPUT DESCRIPTION_CHANGED MEMBER_PICKER SELECTION_CHANGED PLAYWRIGHT_MISSING PROFILE_ERROR CHROME_START WHATSAPP_LOAD PAGE_CHANGED WHATS_NEW_POPUP LOGIN_OR_NEW_CHAT GROUP_ALREADY_ACTIVE NEW_CHAT_CONTROL NEW_GROUP_CONTROL GROUP_FORM GROUP_NAME CREATE_CONTROL FORM_CHANGED WIZARD PREPARE PRECLICK_FORM_CHANGED PRECLICK_CREATE_CONTROL").split(" "));
const LANGUAGES=new Set(["auto","english","roman_urdu","urdu"]);
const LIMITS={tasks:250,turns:30,workflows:100};
const isObj=v=>v&&typeof v==="object"&&!Array.isArray(v);
const validTool=(name,allowed=TOOL_NAMES)=>TOOL_NAMES.has(name)&&allowed.has(name);
function checkpointAllowed(tool,step){return Object.hasOwn(CHECKPOINTS,tool)&&CHECKPOINTS[tool].includes(step);}
function cleanEvents(raw,allowed=TOOL_NAMES){
  if(!Array.isArray(raw))return [];
  return raw.slice(0,8).filter(e=>isObj(e)&&validTool(e.name,allowed)&&EVENT_STATES.has(e.status))
    .map(e=>({name:e.name,status:e.status}));
}
function cleanTrace(raw,allowed=TOOL_NAMES){
  if(!Array.isArray(raw))return [];
  return raw.slice(0,48).filter(e=>isObj(e)&&validTool(e.tool,allowed)&&checkpointAllowed(e.tool,e.step))
    .map(e=>({tool:e.tool,step:e.step}));
}
function parse(s,fallback){try{return JSON.parse(s);}catch{return fallback;}}
function safeGroup(value){
  if(typeof value!=="string")return null;
  const name=value.trim();
  // No free-form instructions, contacts, URLs, credentials or phone-like values.
  return name.length>=2&&name.length<=80&&/^[\p{L}\p{N} ._()&-]+$/u.test(name)&&
    !/(?:\d[\s()+.-]*){7,}|\b(?:password|token|secret|api[_ -]?key|www\.|gsk_|ghp_|sk-|AIza)/i.test(name)?name:null;
}
function referenceToGroup(task){
  return typeof task==="string"&&/\b(?:same group|last group|previous group|remembered group|saved group|default group|that group|usi group|isi group|wahi group|wohi group|pichl[ae] group|us group|uss group)\b/i.test(task);
}
function taskContainsName(task,name){
  if(typeof task!=="string"||typeof name!=="string"||!name.trim()||name.length>80||/[\p{C}]/u.test(name))return false;
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  return new RegExp("(?:^|[^\\p{L}\\p{N}_])"+escaped+"(?:$|[^\\p{L}\\p{N}_])","iu").test(task);
}
function errorCode(result){
  if(result.status==="provider_error")return "PROVIDER_ERROR";
  if(result.status==="unverified")return "UNVERIFIED";
  if(result.status==="denied")return "DENIED";
  if(result.status==="blocked")return "BLOCKED";
  if(result.status==="step_limit")return "STEP_LIMIT";
  if(result.status==="cancelled")return "CANCELLED";
  if(result.status==="tool_error"){
    const m=typeof result.answer==="string"?result.answer.match(/^WhatsApp \[([A-Z_]{1,50})\]:/):null;
    return m&&ERROR_CODES.has(m[1])?m[1]:"TOOL_ERROR";
  }
  return null;
}
const knownCode=c=>ERROR_CODES.has(c)||["PROVIDER_ERROR","UNVERIFIED","DENIED","BLOCKED","STEP_LIMIT","CANCELLED","TOOL_ERROR"].includes(c);
function hint(code){
  if(code==="UNVERIFIED")return "Check the external result manually; never retry a possibly submitted action.";
  if(code==="DENIED")return "A fresh, explicit user approval is required; do not work around denial.";
  if(code==="PROVIDER_ERROR")return "Check the selected AI provider configuration and availability.";
  if(code==="MEMBER_PICKER")return "Verify the exact picker, one selected consenting member and unique Add control locally.";
  if(code==="DESCRIPTION_EDITOR")return "Verify the group's actual description editor and Save control.";
  if(code.startsWith("SEARCH_")||code.startsWith("GROUP_INFO")||code==="GROUP_SELECTION")return "Verify the exact intended group and unique navigation control; request local help if ambiguous.";
  return "Review the current failure and tool preconditions before a new task.";
}
function relevantTools(task){
  const s=String(task||"").toLowerCase();
  const names=new Set();
  if(/member|participant|add .*group|group .*add/.test(s))names.add("add_whatsapp_group_member");
  if(/invite|link/.test(s))names.add("get_whatsapp_group_invite_link");
  if(/description|about group/.test(s))names.add("update_whatsapp_group_description");
  if(/create|new group|group bana/.test(s))names.add("create_whatsapp_group");
  if(/group|whatsapp/.test(s))names.add("inspect_whatsapp_group");
  if(/property|listing|plot|villa/.test(s)){names.add("save_property_listing");names.add("search_property_listings");}
  if(/code|source|review|project/.test(s)){names.add("project_inventory");names.add("read_source");names.add("save_code_review");}
  return names;
}

function createMemoryManager(root){
  let DatabaseSync;
  try{({DatabaseSync}=require("node:sqlite"));}catch{throw Error("Memory requires Node.js 22.13+ (Node.js 24 LTS recommended). Disable AGENT_ENABLE_MEMORY or update Node.");}
  const base=path.resolve(root);
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  if(fs.realpathSync(base)!==base)throw Error("Memory directory must not be a symlink.");
  const file=path.join(base,"memory.sqlite");
  for(const f of [file,file+"-journal",file+"-wal",file+"-shm"]){
    try{const st=fs.lstatSync(f);if(!st.isFile()||st.isSymbolicLink())throw Error("Invalid memory database path.");}
    catch(e){if(e.code!=="ENOENT")throw Error("Invalid memory database path.");}
  }
  if(!fs.existsSync(file)){const fd=fs.openSync(file,"wx",0o600);fs.closeSync(fd);}
  const db=new DatabaseSync(file);
  try{
    db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF;");
    const v=db.prepare("PRAGMA user_version").get().user_version;
    if(v!==0&&v!==1)throw Error("Unsupported memory schema.");
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_memory(id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, outcome TEXT NOT NULL, events TEXT NOT NULL, checkpoints TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_memory(id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, tool TEXT, outcome TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_memory(id TEXT PRIMARY KEY, steps TEXT NOT NULL, successes INTEGER NOT NULL, last_used INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS error_memory(tool TEXT NOT NULL, code TEXT NOT NULL, occurrences INTEGER NOT NULL, last_seen INTEGER NOT NULL, last_success INTEGER, PRIMARY KEY(tool,code));
      CREATE TABLE IF NOT EXISTS knowledge_memory(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tool_knowledge(tool TEXT PRIMARY KEY, successes INTEGER NOT NULL, failures INTEGER NOT NULL, last_outcome TEXT NOT NULL, last_seen INTEGER NOT NULL);
      PRAGMA user_version=1;
    `);
  }catch(e){db.close();throw e;}
  const getKey=k=>db.prepare("SELECT value FROM knowledge_memory WHERE key=?").get(k)?.value;
  function setKey(k,v){db.prepare("INSERT INTO knowledge_memory(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k,v);}
  function tx(fn){
    db.exec("BEGIN IMMEDIATE");
    try{const result=fn();db.exec("COMMIT");return result;}
    catch(e){db.exec("ROLLBACK");throw e;}
  }
  function preferences(){
    const language=getKey("language");
    const rememberGroup=getKey("remember_group")==="true";
    return {language:LANGUAGES.has(language)?language:"auto",rememberGroup,lastVerifiedGroup:rememberGroup?safeGroup(getKey("last_group")):null};
  }
  function savePreferences(input){
    if(!isObj(input)||Object.keys(input).sort().join(",")!=="language,rememberGroup"||
      !LANGUAGES.has(input.language)||typeof input.rememberGroup!=="boolean")throw Error("Invalid memory preferences.");
    return tx(()=>{
      setKey("language",input.language);setKey("remember_group",String(input.rememberGroup));
      if(!input.rememberGroup)db.prepare("DELETE FROM knowledge_memory WHERE key='last_group'").run();
      return preferences();
    });
  }
  function prune(table,limit,sortColumn){
    // All table/column identifiers supplied by fixed host callsites.
    db.exec("DELETE FROM "+table+" WHERE id NOT IN (SELECT id FROM "+table+" ORDER BY "+sortColumn+" DESC, rowid DESC LIMIT "+limit+")");
  }
  function recordTask({result,trace=[],task="",verifiedGroup=null,registry}){
    if(!isObj(result)||!OUTCOMES.has(result.status))return false;
    const allowed=registry?new Set(Object.keys(registry)):TOOL_NAMES;
    const events=cleanEvents(result.events,allowed);
    const checkpoints=cleanTrace(trace,allowed).filter(c=>events.some(e=>e.name===c.tool));
    const id=crypto.randomUUID(),now=Date.now(),last=events.at(-1)?.name??null;
    return tx(()=>{
      db.prepare("INSERT INTO task_memory VALUES(?,?,?,?,?)").run(id,now,result.status,JSON.stringify(events),JSON.stringify(checkpoints));
      db.prepare("INSERT INTO conversation_memory VALUES(?,?,?,?)").run(id,now,last,result.status);
      const code=errorCode(result);
      if(code){
        db.prepare("INSERT INTO error_memory(tool,code,occurrences,last_seen,last_success) VALUES(?,?,1,?,NULL) ON CONFLICT(tool,code) DO UPDATE SET occurrences=MIN(100000,error_memory.occurrences+1),last_seen=excluded.last_seen,last_success=NULL")
          .run(last??"agent",code,now);
      }
      for(const event of events){
        const success=Number(event.status==="succeeded");
        db.prepare("INSERT INTO tool_knowledge VALUES(?,?,?,?,?) ON CONFLICT(tool) DO UPDATE SET successes=MIN(100000,tool_knowledge.successes+excluded.successes),failures=MIN(100000,tool_knowledge.failures+excluded.failures),last_outcome=excluded.last_outcome,last_seen=excluded.last_seen")
          .run(event.name,success,1-success,event.status,now);
      }
      // Only a completed task with all recognized executed tools succeeded
      // is reusable experience; unverified/denied/failed runs never become recipes.
      if(result.status==="completed"&&events.length&&events.length===result.events?.length&&events.every(e=>e.status==="succeeded")){
        const steps=events.map(e=>({tool:e.name,checkpoints:[...new Set(checkpoints.filter(c=>c.tool===e.name).map(c=>c.step))]}));
        const encoded=JSON.stringify(steps),wid=crypto.createHash("sha256").update(encoded).digest("hex");
        db.prepare("INSERT INTO workflow_memory VALUES(?,?,1,?) ON CONFLICT(id) DO UPDATE SET successes=MIN(100000,workflow_memory.successes+1),last_used=excluded.last_used")
          .run(wid,encoded,now);
        for(const e of events)db.prepare("UPDATE error_memory SET last_success=? WHERE tool=?").run(now,e.name);
      }
      const prefs=preferences();
      if(prefs.rememberGroup&&result.status==="completed"&&verifiedGroup&&GROUP_TOOLS.has(verifiedGroup.tool)&&
        validTool(verifiedGroup.tool,allowed)&&events.some(e=>e.name===verifiedGroup.tool&&e.status==="succeeded")){
        const name=safeGroup(verifiedGroup.groupName);
        if(name&&(taskContainsName(task,name)||(referenceToGroup(task)&&name===prefs.lastVerifiedGroup)))setKey("last_group",name);
      }
      prune("task_memory",LIMITS.tasks,"created_at");
      prune("conversation_memory",LIMITS.turns,"created_at");
      prune("workflow_memory",LIMITS.workflows,"last_used");
      return true;
    });
  }
  function workflows(allowed=TOOL_NAMES){
    return db.prepare("SELECT steps,successes,last_used FROM workflow_memory ORDER BY last_used DESC,rowid DESC LIMIT 100").all().flatMap(r=>{
      const raw=parse(r.steps,[]);
      if(!Array.isArray(raw)||!raw.length||raw.length>8||!raw.every(x=>isObj(x)&&validTool(x.tool,allowed)&&Array.isArray(x.checkpoints)&&x.checkpoints.every(c=>checkpointAllowed(x.tool,c))))return [];
      return [{steps:raw.map(x=>({tool:x.tool,checkpoints:[...new Set(x.checkpoints)].slice(0,8)})),successes:Number(r.successes),lastUsed:Number(r.last_used)}];
    });
  }
  function errors(allowed=TOOL_NAMES){
    return db.prepare("SELECT * FROM error_memory ORDER BY last_seen DESC LIMIT 25").all().flatMap(r=>{
      if((r.tool!=="agent"&&!validTool(r.tool,allowed))||!knownCode(r.code))return [];
      return [{tool:r.tool,code:r.code,count:Number(r.occurrences),lastSeen:Number(r.last_seen),
        laterSuccess:r.last_success!==null,hint:hint(r.code)}];
    });
  }
  function turns(allowed=TOOL_NAMES,limit=10){
    return db.prepare("SELECT tool,outcome,created_at FROM conversation_memory ORDER BY created_at DESC,rowid DESC LIMIT ?").all(limit)
      .filter(r=>OUTCOMES.has(r.outcome)&&(r.tool===null||validTool(r.tool,allowed)))
      .map(r=>({tool:r.tool,outcome:r.outcome,createdAt:Number(r.created_at)}));
  }
  function toolKnowledge(allowed=TOOL_NAMES){
    return db.prepare("SELECT * FROM tool_knowledge ORDER BY last_seen DESC, rowid DESC LIMIT 30").all()
      .filter(r=>validTool(r.tool,allowed)&&EVENT_STATES.has(r.last_outcome)).map(r=>({tool:r.tool,successes:Number(r.successes),failures:Number(r.failures),lastOutcome:r.last_outcome}));
  }
  function recentTasks(){
    return db.prepare("SELECT created_at,outcome,events,checkpoints FROM task_memory ORDER BY created_at DESC,rowid DESC LIMIT 8").all()
      .filter(r=>OUTCOMES.has(r.outcome)).map(r=>({createdAt:Number(r.created_at),outcome:r.outcome,events:cleanEvents(parse(r.events,[])),checkpoints:cleanTrace(parse(r.checkpoints,[]))}));
  }
  function summary(){
    const count=table=>db.prepare("SELECT COUNT(*) AS n FROM "+table).get().n;
    const prefs=preferences();
    return {enabled:true,counts:{tasks:count("task_memory"),turns:count("conversation_memory"),workflows:count("workflow_memory"),errors:count("error_memory"),knowledge:count("tool_knowledge")+(prefs.language!=="auto"?1:0)+(prefs.rememberGroup?1:0)+(prefs.lastVerifiedGroup?1:0)},
      preferences:prefs,recentTasks:recentTasks(),workflows:workflows().slice(0,6),errors:errors().slice(0,6),toolKnowledge:toolKnowledge().slice(0,8)};
  }
  function buildContext(task,registry){
    const allowed=new Set(Object.keys(registry)),relevant=relevantTools(task),prefs=preferences();
    const recipes=workflows(allowed).sort((a,b)=>Number(b.steps.some(x=>relevant.has(x.tool)))-Number(a.steps.some(x=>relevant.has(x.tool)))).slice(0,3);
    const warnings=errors(allowed).filter(x=>x.tool==="agent"||relevant.size===0||relevant.has(x.tool)).slice(0,3);
    const rememberedGroup=prefs.rememberGroup&&referenceToGroup(task)?prefs.lastVerifiedGroup:null;
    // Include only bounded, validated structured records. No raw task text,
    // arguments, model outputs, links, timestamps, credentials or approval data.
    return {preferredLanguage:prefs.language,rememberedGroup,
      recentTurns:turns(allowed,4).map(({tool,outcome})=>({tool,outcome})),
      previousTasks:recentTasks().filter(r=>r.events.length&&r.events.every(e=>validTool(e.name,allowed))&&
        (relevant.size===0||r.events.some(e=>relevant.has(e.name)))).slice(0,3).map(({outcome,events})=>({outcome,events})),
      toolKnowledge:toolKnowledge(allowed).filter(r=>relevant.size===0||relevant.has(r.tool)).slice(0,4),
      successfulWorkflows:recipes.map(({steps,successes})=>({steps,successes})),
      previousErrors:warnings.map(({tool,code,count,laterSuccess,hint})=>({tool,code,count,laterSuccess,hint}))};
  }
  function clear(){
    tx(()=>{db.exec("DELETE FROM task_memory; DELETE FROM conversation_memory; DELETE FROM workflow_memory; DELETE FROM error_memory; DELETE FROM knowledge_memory; DELETE FROM tool_knowledge;");});
    // Compact pages after deletion. This does not delete backups or the
    // separate selector-memory/legacy history files.
    db.exec("VACUUM");
    return summary();
  }
  return Object.freeze({recordTask,preferences,savePreferences,summary,buildContext,clear,close:()=>db.close()});
}
module.exports={createMemoryManager,checkpointAllowed,referenceToGroup,taskContainsName,GROUP_TOOLS,safeGroup};
