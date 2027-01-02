"use strict";
const http=require("node:http");
const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {loadRuntime,executeTask}=require("./runtime");
const {checkLocalMember}=require("./local-member");
const ASSETS=path.join(__dirname,"../dashboard");
const MAX_BODY=16000;

function body(req){
  return new Promise((resolve,reject)=>{
    const chunks=[];let size=0,failed=false;
    req.on("data",chunk=>{
      size+=chunk.length;
      if(size>MAX_BODY){failed=true;reject(new Error("Request too large."));}
      else if(!failed)chunks.push(chunk);
    });
    req.on("end",()=>{
      if(failed)return;
      try{resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));}catch{reject(new Error("Invalid JSON."));}
    });
    req.on("error",reject);
  });
}
function createDashboard(runtime,{approvalTimeoutMs=120000}={}){
  const token=crypto.randomBytes(32).toString("hex");
  let active=null;
  const makeView=()=>active?{
    id:active.id,status:active.status,steps:active.steps,events:active.events,
    approval:active.approval?{id:active.approval.id,request:active.approval.request}:null,
    progress:active.progress,result:active.result
  }:null;
  function approve(run,request){
    return new Promise(resolve=>{
      const id=crypto.randomUUID();
      let timer;
      const finish=allowed=>{
        clearTimeout(timer);
        if(run.approval?.id===id)run.approval=null;
        run.status="running";
        resolve(allowed===true);
      };
      run.approval={id,request,finish};
      run.status="awaiting_approval";
      timer=setTimeout(()=>finish(false),approvalTimeoutMs);
    });
  }
  function start(task,localMember){
    const run={id:crypto.randomUUID(),status:"running",steps:[],events:[],progress:null,result:null,approval:null,controller:new AbortController()};
    active=run;
    executeTask(runtime,{
      task,localMember,signal:run.controller.signal,
      approve:request=>approve(run,request),
      onEvent:event=>run.events.push(event),
      onPlan:steps=>{run.steps=steps;},
      onProgress:message=>{run.progress=message;}
    }).then(result=>{run.result=result;run.status=result.status;run.approval=null;})
      .catch(()=>{run.status="blocked";run.result={status:"blocked",answer:"Task failed.",events:run.events};run.approval=null;});
    return run.id;
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Frame-Options","DENY");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const json=(status,value)=>{res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(value));};
    const expectedHost="127.0.0.1:"+server.address().port;
    if(req.headers.host!==expectedHost||req.headers["sec-fetch-site"]==="cross-site")return json(403,{error:"Local dashboard only."});
    const url=new URL(req.url,"http://"+expectedHost);
    const pathname=url.pathname;
    try{
      if(req.method==="GET"&&pathname==="/"){
        const html=fs.readFileSync(path.join(ASSETS,"index.html"),"utf8").replace("__AGENT_TOKEN__",token);
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});return res.end(html);
      }
      if(req.method==="GET"&&["/app.js","/style.css"].includes(pathname)){
        const file=pathname.slice(1);
        res.writeHead(200,{"Content-Type":file.endsWith(".js")?"text/javascript; charset=utf-8":"text/css; charset=utf-8"});
        return res.end(fs.readFileSync(path.join(ASSETS,file)));
      }
      if(req.headers["x-agent-token"]!==token)return json(403,{error:"Missing dashboard session token."});
      if(req.method==="POST"&&req.headers.origin&&req.headers.origin!=="http://"+expectedHost)return json(403,{error:"Invalid origin."});
      if(req.method==="GET"&&pathname==="/api/state"){
        let memory={enabled:false};
        if(runtime.memory){
          try{memory=runtime.memory.summary();}catch{memory={enabled:true,error:"Memory database unavailable."};}
        }
        return json(200,{provider:runtime.provider,active:makeView(),tools:Object.keys(runtime.registry),memory,autoMemberSelectionEnabled:runtime.enableAutoMemberSelection===true,
          history:runtime.store.list("tasks",20),drafts:runtime.store.list("drafts",20),listings:runtime.store.list("listings",30)});
      }
      if(req.method==="POST"&&["/api/memory/preferences","/api/memory/clear"].includes(pathname)){
        if(!runtime.memory)return json(409,{error:"Experience memory is disabled."});
        if(active&&!active.result)return json(409,{error:"Wait for the current task to finish."});
        const input=await body(req);
        if(active&&!active.result)return json(409,{error:"Wait for the current task to finish."});
        if(pathname==="/api/memory/preferences"){
          const preferences=runtime.memory.savePreferences(input);
          return json(200,{ok:true,preferences});
        }
        if(!input||Object.keys(input).length!==1||input.confirm!==true)return json(400,{error:"Explicit memory deletion confirmation required."});
        runtime.memory.clear();
        return json(200,{ok:true});
      }
      if(req.method==="POST"&&pathname==="/api/tasks"){
        if(active&&!active.result)return json(409,{error:"A task is already running."});
        const input=await body(req);
        if(!input||typeof input.task!=="string"||!input.task.trim()||input.task.length>3000)return json(400,{error:"Task must be 1–3000 characters."});
        if(active&&!active.result)return json(409,{error:"A task is already running."});
        let localMember;
        try{localMember=checkLocalMember(input.localMember,runtime.enableAutoMemberSelection===true,input.task);}
        catch(error){return json(400,{error:error.message});}
        return json(202,{id:start(input.task.trim(),localMember)});
      }
      if(req.method==="POST"&&pathname==="/api/approval"){
        const input=await body(req);
        if(!input||typeof input.allow!=="boolean"||!active?.approval||input.taskId!==active.id||input.approvalId!==active.approval.id)return json(409,{error:"Approval expired or invalid."});
        active.approval.finish(input.allow);
        return json(200,{ok:true});
      }
      if(req.method==="POST"&&pathname==="/api/cancel"){
        const input=await body(req);
        if(!input||!active||active.result||input.taskId!==active.id)return json(409,{error:"No matching running task."});
        active.controller.abort();
        if(active.approval)active.approval.finish(false);
        active.status="cancelling";
        return json(200,{ok:true});
      }
      return json(404,{error:"Not found."});
    }catch{return json(400,{error:"Request failed. Check input and local state."});}
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  return server;
}
if(require.main===module){
  try{
    const runtime=loadRuntime();
    const port=Number(process.env.AGENT_PORT||8787);
    if(!Number.isInteger(port)||port<1024||port>65535)throw new Error("AGENT_PORT must be 1024–65535.");
    const server=createDashboard(runtime);
    server.on("error",()=>{console.error("Dashboard could not start. Check whether the port is in use.");process.exitCode=1;});
    server.listen(port,"127.0.0.1",()=>console.log("Combined Agent dashboard: http://127.0.0.1:"+port));
  }catch(error){console.error("[Startup Error] "+error.message);process.exitCode=1;}
}
module.exports={createDashboard};
