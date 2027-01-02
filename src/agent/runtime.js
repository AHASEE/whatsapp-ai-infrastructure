"use strict";
const path=require("node:path");
const {runAgent}=require("./engine");
const {createRegistry}=require("./tools");
const {createStore}=require("./store");
const {createGroupRunner}=require("./whatsapp-group");
const {createManagementRunner}=require("./whatsapp-management");
const {createLearningMemory}=require("./ui-learning");
const {createMemoryManager,checkpointAllowed}=require("./memory");

function loadRuntime(){
  const root=path.join(__dirname,"../..");
  require("dotenv").config({path:path.join(root,".env")});
  const provider=(process.env.AI_PROVIDER||"gemini").toLowerCase();
  if(!["gemini","groq"].includes(provider))throw new Error("AI_PROVIDER must be gemini or groq.");
  const key=provider==="gemini"?process.env.GEMINI_API_KEY:process.env.GROQ_API_KEY;
  if(!key||/^put_your_/i.test(key))throw new Error("Configure the selected provider API key in .env.");
  const store=createStore(path.join(root,"data","agent"));
  const memory=process.env.AGENT_ENABLE_MEMORY==="true"?createMemoryManager(path.join(root,"data","agent")):null;
  const groupRunner=process.env.AGENT_ENABLE_WHATSAPP_GROUPS==="true"
    ? createGroupRunner({whatsappRoot:process.env.PROJECT_ROOT,profileDir:path.join(root,"data","agent","whatsapp-browser")})
    : undefined;
  const enableUIRecovery=process.env.AGENT_ENABLE_WHATSAPP_SELF_HEALING==="true";
  const learningMemory=enableUIRecovery?createLearningMemory(path.join(root,"data","agent","ui-memory.json")):undefined;
  const managementRunner=process.env.AGENT_ENABLE_WHATSAPP_MANAGEMENT==="true"
    ? createManagementRunner({whatsappRoot:process.env.PROJECT_ROOT,profileDir:path.join(root,"data","agent","whatsapp-browser"),learningMemory})
    : undefined;
  const enableGroupDescription=process.env.AGENT_ENABLE_WHATSAPP_GROUP_DESCRIPTION==="true";
  const enableGroupMembers=process.env.AGENT_ENABLE_WHATSAPP_GROUP_MEMBERS==="true";
  const registry=createRegistry({assistantRoot:root,whatsappRoot:process.env.PROJECT_ROOT,store,groupRunner,managementRunner,enableGroupDescription,enableGroupMembers,enableUIRecovery});
  const {chat}=provider==="gemini"?require("../gemini"):require("../groq");
  const enableAutoMemberSelection=!!registry.add_whatsapp_group_member&&process.env.AGENT_ENABLE_WHATSAPP_AUTO_SELECT_MEMBER==="true";
  return {provider,store,registry,chat,memory,enableAutoMemberSelection};
}

async function executeTask(runtime,options){
  let result,memoryContext=null,memoryError=null,verifiedGroup=null;
  const trace=[];
  if(runtime.memory){
    try{memoryContext=runtime.memory.buildContext(options.task,runtime.registry);}
    catch{memoryError="Experience memory could not be read; task continued without remembered context.";}
  }
  try{
    result=await runAgent({...options,chat:runtime.chat,registry:runtime.registry,providerRetries:1,memoryContext,localAutoSelectionEnabled:runtime.enableAutoMemberSelection===true,
      onCheckpoint:(tool,step)=>{
        if(runtime.memory&&trace.length<48&&checkpointAllowed(tool,step))trace.push({tool,step});
      },
      onVerifiedAction:event=>{if(runtime.memory)verifiedGroup=event;}
    });
  }catch{
    result={status:"blocked",answer:"Task could not be started or completed.",events:[]};
  }
  try{result.historyId=runtime.store.recordTask(result).id;}
  catch{result.historyError="Local task history could not be saved.";}
  if(runtime.memory){
    try{runtime.memory.recordTask({result,trace,task:options.task,verifiedGroup,registry:runtime.registry});}
    catch{memoryError="Experience memory could not be saved.";}
  }
  if(memoryError)result.memoryError=memoryError;
  return result;
}
module.exports={loadRuntime,executeTask};
