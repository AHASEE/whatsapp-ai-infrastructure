"use strict";
const readline=require("node:readline/promises");
const {loadRuntime,executeTask}=require("./agent/runtime");
function safeText(value){return String(value).replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g,"");}

async function main(){
  const runtime=loadRuntime();
  const rl=readline.createInterface({input:process.stdin,output:process.stdout});
  try{
    console.log("Combined Agent | local workflows, review and approved actions");
    console.log("Provider: "+runtime.provider+" | /exit to quit | /tools to list tools");
    console.log("Experience memory: "+(runtime.memory?"enabled":"disabled"));
    console.log("Never paste credentials, phone lists or private messages into a task.");
    async function execute(task){
      const result=await executeTask(runtime,{
        task,
        approve:async request=>{
          if(!process.stdin.isTTY)return false;
          console.log("\nApproval required: "+request.name);
          console.log(safeText(JSON.stringify(request.arguments,null,2)));
          console.log(request.description);
          return (await rl.question("Type YES to approve this specific action: ")).trim()==="YES";
        },
        onProgress:message=>console.log("[progress] "+safeText(message)),
        onEvent:event=>console.log("[tool] "+safeText(event.name)+": "+event.status),
        onPlan:steps=>console.log("[plan]\n"+steps.map((s,i)=>(i+1)+". "+safeText(s)).join("\n"))
      });
      console.log("\n["+result.status+"] "+safeText(result.answer)+"\n");
      if(result.historyError)console.log(result.historyError);
      if(result.memoryError)console.log(result.memoryError);
      if(!["completed","needs_input"].includes(result.status))process.exitCode=1;
    }
    const task=process.argv.slice(2).join(" ").trim();
    if(task){await execute(task);return;}
    if(!process.stdin.isTTY)throw new Error("Interactive mode requires a terminal; pass a task as an argument.");
    while(true){
      const input=(await rl.question("Agent > ")).trim();
      if(input==="/exit")break;
      if(input==="/tools"){console.log(Object.keys(runtime.registry).join("\n"));continue;}
      if(input)await execute(input);
    }
  }finally{rl.close();runtime.memory?.close();}
}
if(require.main===module)main().catch(error=>{console.error("[Startup Error] "+safeText(error.message));process.exitCode=1;});
module.exports={main};
