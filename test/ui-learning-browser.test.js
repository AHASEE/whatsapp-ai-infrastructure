"use strict";
// Optional local Chrome test against a synthetic, intercepted page.
// No live WhatsApp login, account, contact, request, or real action.
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {createRequire}=require("node:module");
const {createLearningMemory}=require("../src/agent/ui-learning");
const {createManagementUI,runManagement}=require("../src/agent/whatsapp-management");
const {ADD_MEMBER}=require("../src/agent/whatsapp-members");

function loadPlaywright(){
  try{require("dotenv").config({path:path.join(__dirname,"..",".env")});}catch{}
  if(process.env.PROJECT_ROOT)return createRequire(path.join(path.resolve(process.env.PROJECT_ROOT),"package.json"))("playwright");
  return require("playwright");
}
const fixture=`<!doctype html><html><body style="font-family:sans-serif">
<div id="side" style="width:250px">
  <input data-testid="chat-search-field" placeholder="Search chats" />
  <div id="pane-side"></div>
</div>
<main id="main"><header></header></main>
<script>
const name="Fixture Group",header=document.querySelector("#main header"), side=document.querySelector("#pane-side");
document.querySelector("input").addEventListener("input",e=>{
  side.innerHTML=e.target.value===name?'<button id="result"><span title="Fixture Group">Fixture Group</span></button>':"";
  document.querySelector("#result")?.addEventListener("click",()=>{
    header.innerHTML='<span>Fixture Group</span><button data-testid="group-info-trigger" title="Open group info">Details</button>';
    header.querySelector("button").onclick=()=>{
      document.querySelector("#info")?.remove();
      const info=document.createElement("aside");
      info.id="info";info.style.width="330px";
      info.innerHTML='<h2>Group info</h2><h3>Fixture Group</h3><p id="memberCount">Group · 1 member</p><button data-testid="add-members-trigger" aria-label="Add people">Add people</button>';
      document.body.append(info);
      info.querySelector("button").onclick=()=>{
        const picker=document.createElement("section");
        picker.setAttribute("role","dialog");picker.style.width="330px";
        picker.innerHTML='<h2>Add group members</h2><input type="text" placeholder="Find a participant"><button id="choose">Fixture person</button><div aria-label="Selected members"></div><p id="selected">0 selected</p><button id="submit" disabled>Add</button>';
        document.body.append(picker);
        picker.querySelector("input").addEventListener("input",e=>{
          picker.querySelector("#choose").hidden=e.target.value!=="Fixture person";
        });
        picker.querySelector("#choose").onclick=()=>{
          picker.querySelector("#selected").innerText="1 selected";
          picker.querySelector('[aria-label="Selected members"]').innerHTML='<button aria-label="Remove selected Fixture person">Remove</button>';
          picker.querySelector("#submit").disabled=false;
        };
        picker.querySelector("#submit").onclick=()=>{
          document.querySelector("#memberCount").innerText="Group · 2 members";
          picker.remove();
        };
      };
    };
  });
});
</script></body></html>`;

for(const automatic of [false,true])test("real local Chrome fixture: "+(automatic?"automatic exact selection":"manual selection")+" and one approved member submission verifies", {timeout:45000},async t=>{
  const {chromium}=loadPlaywright();
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-ui-browser-"));

  const browser=await chromium.launch(process.env.AGENT_UI_TEST_BROWSER?
    {executablePath:process.env.AGENT_UI_TEST_BROWSER,headless:true}:{channel:"chrome",headless:true});
  t.after(async()=>{try{await browser.close();}finally{fs.rmSync(root,{recursive:true,force:true});}});
  const page=await browser.newPage({viewport:{width:1100,height:800}});
  // Intercept every request before navigation; nothing reaches WhatsApp.
  await page.route("**/*",route=>route.request().url()==="https://web.whatsapp.com/"&&route.request().resourceType()==="document"
    ?route.fulfill({status:200,contentType:"text/html",body:fixture}):route.abort());
  const file=path.join(root,"ui-memory.json");
  const memory=createLearningMemory(file);
  const ui=createManagementUI({learningMemory:memory},()=>({
    open:async()=>page.goto("https://web.whatsapp.com/"),
    page:()=>page,close:async()=>{},dismissReleaseNotes:async()=>{}
  }));
  let selecting=false,approvals=0;
  const controller=new AbortController();
  const result=await runManagement({action:ADD_MEMBER,groupName:"Fixture Group",ui,signal:controller.signal,localMember:automatic?{displayName:"Fixture person",consentConfirmed:true}:null,
    onProgress:message=>{
      if(!automatic&&message.startsWith("In WhatsApp, open Add members")&&!selecting){
        selecting=true;
        page.getByRole("button",{name:"Fixture person",exact:true}).click({timeout:5000}).catch(()=>controller.abort());
      }
    },
    requestApproval:async approval=>{
      approvals++;
      assert.equal(approval.arguments.selectedCount,1);
      if(automatic)assert.equal(approval.arguments.localContactName,"Fixture person");
      assert.equal(await page.locator("#memberCount").innerText(),"Group · 1 member");
      return true;
    }
  });
  assert.equal(result.status,"completed",result.message);
  assert.equal(approvals,1); // Initial registry approval is outside this host fixture.
  assert.equal(await page.locator("#memberCount").innerText(),"Group · 2 members");
  for(const action of ["chat_search","group_info","member_picker"])assert.ok(createLearningMemory(file).list(action).length,action);
  assert.doesNotMatch(fs.readFileSync(file,"utf8"),/Fixture (?:Group|person)/);
});
