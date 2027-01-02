"use strict";
const path=require("node:path");
const {runAgent}=require("./engine");
const {createRegistry}=require("./tools");
const {createStore}=require("./store");
const {createGroupRunner}=require("./whatsapp-group");
const {createManagementRunner}=require("./whatsapp-management");
const {createLearningMemory}=require("./ui-learning");

function loadRuntime(){
  const root=path.join(__dirname,"../..");
  require("dotenv").config({path:path.join(root,".env")});
  const provider=(process.env.AI_PROVIDER||"gemini").toLowerCase();
  if(!["gemini","groq"].includes(provider))throw new Error("AI_PROVIDER must be gemini or groq.");
  const key=provider==="gemini"?process.env.GEMINI_API_KEY:process.env.GROQ_API_KEY;
  if(!key||/^put_your_/i.test(key))throw new Error("Configure the selected provider API key in .env.");
  const store=createStore(path.join(root,"data","agent"));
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
  return {provider,store,registry,chat};
}

async function executeTask(runtime,options){
  let result;
  try{
    result=await runAgent({...options,chat:runtime.chat,registry:runtime.registry,providerRetries:1});
  }catch{
    result={status:"blocked",answer:"Task could not be started or completed.",events:[]};
  }
  try{result.historyId=runtime.store.recordTask(result).id;}
  catch{result.historyError="Local task history could not be saved.";}
  return result;
}
module.exports={loadRuntime,executeTask};
