"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const TYPES = new Set(["tasks", "drafts", "listings"]);
const MAX_RECORDS = 1000;

function createStore(root) {
  const base = path.resolve(root);
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(base) !== base) throw new Error("State directory must not be a symlink.");
  for (const type of TYPES) {
    const dir = path.join(base,type);
    fs.mkdirSync(dir,{mode:0o700,recursive:true});
    if (fs.realpathSync(dir) !== dir) throw new Error("State directory must not be a symlink.");
  }
  function directory(type) {
    if (!TYPES.has(type)) throw new Error("Unsupported record type.");
    return path.join(base,type);
  }
  function list(type, limit=100) {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RECORDS) throw new Error("Invalid record limit.");
    const dir=directory(type);
    const files=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile() && /^[a-f0-9]{32}\.json$/.test(e.name));
    if(files.length > MAX_RECORDS) throw new Error("Local record limit exceeded; archive old records manually.");
    return files.map(e=>{
      const target=path.join(dir,e.name);
      if(fs.statSync(target).size>60000) throw new Error("Oversized local record.");
      return JSON.parse(fs.readFileSync(target,"utf8"));
    }).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,limit);
  }
  function save(type, payload, {deduplicate=false}={}) {
    const dir=directory(type);
    const data=JSON.stringify(payload);
    if(data.length>50000) throw new Error("Record too large.");
    const id=deduplicate?crypto.createHash("sha256").update(data).digest("hex").slice(0,32):crypto.randomBytes(16).toString("hex");
    const target=path.join(dir,id+".json");
    if (fs.existsSync(target)) {
      const stat=fs.lstatSync(target);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>60000) throw new Error("Invalid existing record.");
      return {record:JSON.parse(fs.readFileSync(target,"utf8")),duplicate:true};
    }
    if (fs.readdirSync(dir).filter(n=>/^[a-f0-9]{32}\.json$/.test(n)).length>=MAX_RECORDS) throw new Error("Local record limit reached.");
    const record={id,createdAt:new Date().toISOString(),payload};
    const tmp=path.join(dir,"."+crypto.randomBytes(16).toString("hex")+".tmp");
    try{
      fs.writeFileSync(tmp,JSON.stringify(record,null,2),{encoding:"utf8",mode:0o600,flag:"wx"});
      fs.renameSync(tmp,target);
    }finally{if(fs.existsSync(tmp)) fs.unlinkSync(tmp);}
    return {record,duplicate:false};
  }
  // History intentionally omits raw prompts, AI outputs and approval contents.
  function recordTask(result) {
    return save("tasks",{
      status:String(result.status).slice(0,40),
      events:(result.events||[]).slice(0,8).map(e=>({name:String(e.name).replace(/[^a-z_]/gi,"").slice(0,64),status:String(e.status).slice(0,40)}))
    }).record;
  }
  return Object.freeze({list,save,recordTask});
}

module.exports={createStore};
