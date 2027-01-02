"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {runAgent}=require("../src/agent/engine");
const {executeTask}=require("../src/agent/runtime");
const {createStore}=require("../src/agent/store");
const {createRegistry}=require("../src/agent/tools");
const {INSPECT,INVITE,normalizeInvite,runManagement,createManagementRunner,createManagementUI}=require("../src/agent/whatsapp-management");
const {DESCRIPTION}=require("../src/agent/whatsapp-description");

const groupName="Agent Test 03", link="https://chat.whatsapp.com/FixtureOnlyInviteToken123";
function setup(t,overrides={},enabled=true) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-management-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const assistantRoot=path.join(root,"assistant"),whatsappRoot=path.join(root,"wa");
  fs.mkdirSync(assistantRoot);fs.mkdirSync(whatsappRoot);
  fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
  fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
  const store=createStore(path.join(root,"state"));
  const steps=[];
  let opened=0, calls=0;
  const defaults={open:async()=>{},waitForGroup:async()=>({inviteAvailable:true}),checkGroup:async()=>{},
    openInvite:async()=>true,readInvite:async()=>link,close:async()=>{}};
  const ui=Object.fromEntries(Object.entries(defaults).map(([name,fn])=>[name,async(...args)=>{
    steps.push(name);return (overrides[name]||fn)(...args);
  }]));
  const managementRunner=enabled ? createManagementRunner({whatsappRoot,profileDir:path.join(root,"profile"),
    uiFactory:()=>{opened++;return ui;}}) : undefined;
  const registry=createRegistry({assistantRoot,whatsappRoot,store,managementRunner});
  const run=(name,options={},args={groupName})=>executeTask({registry,store,chat:async()=>{
    if(++calls!==1)throw new Error("Management must be terminal");
    return JSON.stringify({type:"tool",name,arguments:args});
  }},{task:"Inspect or obtain authorized invite",...options});
  return {registry,store,run,steps,get opened(){return opened;},get calls(){return calls;}};
}
test("management disabled by default and extra arguments are blocked",async t=>{
  const disabled=setup(t,{},false);
  assert.equal(disabled.registry[INVITE],undefined);
  assert.equal((await disabled.run(INVITE)).status,"blocked");
  for(const args of [{groupName,contacts:["fixture"]},{groupName,link},{groupName:"https://example.com"},{groupName:"1234567890"}]){
    const f=setup(t);
    let approvals=0;
    assert.equal((await f.run(INVITE,{approve:async()=>{approvals++;return true;}},args)).status,"blocked");
    assert.equal(approvals,0);assert.equal(f.opened,0);
  }
});
test("inspect confirms only named group and invite control, never reads invite link",async t=>{
  const f=setup(t);
  let approvals=0;
  const r=await f.run(INSPECT,{approve:async()=>{approvals++;return true;}});
  assert.equal(r.status,"completed");
  assert.equal(approvals,1);
  assert.match(r.answer,/Invite via link control was visible/);
  assert.deepEqual(f.steps,["open","waitForGroup","close"]);
  assert.equal(f.calls,1);
});

test("invite link is returned locally after two approvals, never in task history or another model call",async t=>{
  const f=setup(t);
  const approvals=[];
  const r=await f.run(INVITE,{approve:async req=>{approvals.push(req);return true;}});
  assert.equal(r.status,"completed");
  assert.equal(f.calls,1);
  assert.equal(approvals.length,2);
  assert.equal(approvals[1].arguments.action,"view_group_invite_link");
  assert.equal(approvals[1].arguments.groupName,groupName);
  assert.equal(approvals[1].arguments.output,"local_only");
  assert.match(r.answer,new RegExp(link));
  assert.doesNotMatch(JSON.stringify(approvals),/FixtureOnlyInviteToken123/);
  assert.doesNotMatch(JSON.stringify(f.store.list("tasks")),/FixtureOnlyInviteToken123|Agent Test 03/);
  assert.deepEqual(f.steps,["open","waitForGroup","checkGroup","openInvite","readInvite","close"]);
});

test("denial of first or second approval prevents reading the invite",async t=>{
  for(const allowFirst of [false,true]){
    const f=setup(t);
    let n=0;
    const r=await f.run(INVITE,{approve:async()=>++n===1&&allowFirst});
    assert.equal(r.status,"denied");
    assert.equal(f.steps.includes("readInvite"),false);
    assert.equal(f.steps.includes("openInvite"),false);
    assert.equal(f.opened,allowFirst?1:0);
  }
});
test("changed group, cancellation and unsafe URL stop safely",async t=>{
  const changed=setup(t,{checkGroup:async()=>{throw new Error("private chat details");}});
  const r=await changed.run(INVITE,{approve:async()=>true});
  assert.equal(r.status,"tool_error");
  assert.doesNotMatch(r.answer,/private chat details/);
  assert.equal(changed.steps.includes("openInvite"),false);
  const controller=new AbortController();
  const cancelled=setup(t);
  let n=0;
  const cancelledResult=await cancelled.run(INVITE,{signal:controller.signal,approve:async()=>{if(++n===2)controller.abort();return true;}});
  assert.equal(cancelledResult.status,"cancelled");
  assert.equal(cancelled.steps.includes("readInvite"),false);
  const bad=setup(t,{readInvite:async()=>"https://chat.whatsapp.com.evil.example/FixtureOnlyInviteToken"});
  const badResult=await bad.run(INVITE,{approve:async()=>true});
  assert.equal(badResult.status,"tool_error");
  assert.doesNotMatch(badResult.answer,/evil.example/);
});
test("manual opening fallback is explicit and still reads only the approved invite",async t=>{
  const f=setup(t,{openInvite:async()=>false});
  const progress=[];
  const r=await f.run(INVITE,{approve:async()=>true,onProgress:msg=>progress.push(msg)});
  assert.equal(r.status,"completed");
  assert.ok(progress.some(msg=>msg.includes("click Invite via link yourself")));
  assert.ok(progress.some(msg=>msg.includes("Do not click Send, Share or Reset link")));
});

test("invite URL validation accepts canonical official links and rejects non-invite URL forms",()=>{
  assert.equal(normalizeInvite(link+"?mode=ac_t"),link);
  for(const invalid of ["http://chat.whatsapp.com/FixtureOnlyInviteToken123",
    "https://chat.whatsapp.com.evil.example/FixtureOnlyInviteToken123",
    "https://chat.whatsapp.com/short",
    link+"?x=private",link+"#fragment",link+"/other",link+" "+link,null]){
    assert.equal(normalizeInvite(invalid),null);
  }
});

test("browser adapter confines invite read to matching group info and scoped invite panel",async t=>{
  let stage="info",group=groupName,closed=false;
  const actions=[];
  class Locator {
    constructor(kind){this.kind=kind;}
    filter(){return this;}
    locator(selector){
      if(this.kind==="heading")return new Locator("infoPanel");
      if(this.kind==="invitePanel"&&selector.startsWith("a["))return new Locator("inviteAnchor");
      throw new Error("Unexpected unscoped selector");
    }
    getByText(text){
      if(this.kind==="header")return new Locator(text===group?"group":"missing");
      if(this.kind==="infoPanel")return new Locator("inviteControl");
      if(this.kind==="invitePanel")return new Locator(text==="Copy link"?"copy":"inviteHeading");
      throw new Error("Unexpected locator");
    }
    async count(){return Number(this.kind==="group"||
      ["heading","infoPanel","inviteControl"].includes(this.kind)&&stage==="info"||
      ["invitePanel","inviteHeading","copy","inviteAnchor"].includes(this.kind)&&stage==="invite");}
    async isVisible(){return (await this.count())===1;}
    async boundingBox(){return {width:420,height:600};}
    async click(){actions.push(this.kind);assert.equal(this.kind,"inviteControl");stage="invite";}
    async getAttribute(attr){assert.equal(this.kind,"inviteAnchor");assert.equal(attr,"href");actions.push("readInviteAnchor");return link;}
  }
  const page={
    url:()=>"https://web.whatsapp.com/",isClosed:()=>closed,
    locator:sel=>new Locator(sel==="#main header"?"header":sel.startsWith("dialog")?"invitePanel":"missing"),
    getByText:text=>new Locator(text==="Group info"?"heading":text==="Copy link"?"copy":"inviteHeading")
  };
  const ui=createManagementUI({},()=>({open:async()=>{},page:()=>page,dismissReleaseNotes:async()=>{},close:async()=>{closed=true;}}));
  await ui.open();
  assert.deepEqual(await ui.waitForGroup(groupName,undefined,()=>{}),{inviteAvailable:true});
  assert.equal(await ui.openInvite(groupName),true);
  assert.equal(await ui.readInvite(groupName),link);
  assert.deepEqual(actions,["inviteControl","readInviteAnchor"]);
  group="Different group";
  await assert.rejects(()=>ui.readInvite(groupName),/GROUP_CHANGED/);
  await ui.close();
  assert.equal(closed,true);
});

test("browser adapter searches the exact group, auto-opens unique match and Group info; ambiguous results never clicked",async t=>{
  for(const scenario of ["unique","duplicate","changed_search","header_failure","header_button","already_open",
    "rerender","label_removed","focused_replacement","unrelated_focus","nbsp",
    "keyboard_retry","keyboard_ignored","cleared_after_match","description_header","description_header_blocked"]) {
    const name='Agent "Test" Group';
    let stage=scenario==="already_open"?"chat":"home",query="",closed=false;
    const events=[],progress=[];
    let generation=0,reads=0;
    class Locator{
      constructor(kind){this.kind=kind;this.generation=generation;}
      filter(){return this;}
      or(){return this;}
      locator(selector){
        if(this.kind==="side")return new Locator("search");
        if(this.kind==="pane"){
          assert.equal(selector,"span[title="+JSON.stringify(name)+"]");
          return new Locator("match");
        }
        if(this.kind==="heading")return new Locator("infoPanel");
        if(this.kind==="active"){
          assert.match(selector,/ancestor::header/);
          return new Locator("titleButton");
        }
        throw new Error("Unexpected locator");
      }
      getByRole(role){
        assert.equal(this.kind,"side");
        assert.ok(["textbox","searchbox"].includes(role));
        return new Locator("search");
      }
      getByText(text){
        if(this.kind==="header")return new Locator(text===name?"active":"missing");
        if(this.kind==="infoPanel")return new Locator("inviteControl");
        throw new Error("Unexpected text search");
      }
      async count(){
        if(this.kind==="match"&&stage==="results")return scenario==="duplicate"?2:1;
        if(this.kind==="search"&&scenario==="rerender"&&this.generation!==generation)return 0;
        if(this.kind==="search"&&stage==="results"&&["label_removed","focused_replacement","unrelated_focus"].includes(scenario))return 0;
        if(this.kind==="focused")return Number(stage==="results"&&["focused_replacement","unrelated_focus"].includes(scenario));
        return Number(this.kind==="header"&&scenario.startsWith("description_header")&&stage==="chat"||
          this.kind==="titleButton"&&scenario==="header_button"&&stage==="chat"||
          this.kind==="search"&&["home","results"].includes(stage)||
          this.kind==="active"&&["chat","info"].includes(stage)||
          ["heading","infoPanel","inviteControl"].includes(this.kind)&&stage==="info");
      }
      async isVisible(){return (await this.count())>0;}
      async boundingBox(){
        if(this.kind==="search"||this.kind==="focused")
          return {x:65,y:this.kind==="focused"&&scenario==="unrelated_focus"?300:95,width:380,height:40};
        return {width:420,height:600};
      }
      async elementHandle(){
        assert.equal(this.kind,"search");
        const locator=this;
        return {
          fill:async text=>locator.fill(text),
          evaluate:async()=>{
            if(["rerender","focused_replacement","unrelated_focus"].includes(scenario)&&stage==="results")return null;
            return locator.evaluate();
          },
          dispose:async()=>{}
        };
      }
      async fill(text){
        assert.equal(this.kind,"search");assert.equal(text,name);
        events.push("fillExactSearch");
        query=scenario==="changed_search"?"different group":
          ["keyboard_retry","keyboard_ignored"].includes(scenario)?"":text;
        if(scenario==="rerender")generation++;
        stage="results";
      }
      async pressSequentially(text){
        assert.equal(this.kind,"search");assert.equal(query,"");assert.equal(text,name);
        events.push("keyboardRetry");
        if(scenario==="keyboard_retry")query=text;
      }
      async evaluate(fn){
        if(this.kind==="active"&&scenario.startsWith("description_header")){
          const header={clientLeft:0,clientTop:0,getBoundingClientRect:()=>({left:400,top:50,right:1000,bottom:100,width:600,height:50}),contains:x=>x===title||x===header};
          const title={isConnected:true,closest:()=>header,getBoundingClientRect:()=>({left:450,top:60,width:100,height:20}),contains:x=>x===title,
            ownerDocument:{elementFromPoint:()=>scenario==="description_header"?header:{contains:()=>false}}};
          return fn(title);
        }
        assert.ok(["search","focused"].includes(this.kind));
        assert.ok(!(scenario==="unrelated_focus"&&this.kind==="focused"),"Never read a different focused field");
        if(scenario==="cleared_after_match"&&++reads>2)query="";
        if(scenario==="nbsp")return query.replace(/ /g,"\u00a0");
        return query;
      }
      async click(options={}){
        if(options.trial){assert.equal(this.kind,"active");throw Error("Title span has pointer-events:none");}
        events.push(this.kind);
        if(this.kind==="match"){
          assert.notEqual(scenario,"duplicate");assert.equal(query,name);stage="chat";
        }else if(this.kind==="active"||this.kind==="titleButton"){
          if(scenario==="header_failure")throw new Error("mock header click blocked");
          stage="info";
        }else if(this.kind==="header"){
          assert.equal(scenario,"description_header");assert.deepEqual(options.position,{x:100,y:20});stage="info";
        }else throw new Error("Unexpected click");
      }
    }
    const page={
      url:()=>"https://web.whatsapp.com/",isClosed:()=>closed,
      locator:sel=>new Locator(sel==="#main header"?"header":sel==="#side"?"side":sel==="#pane-side"?"pane":sel.startsWith("#side :is(")?"focused":"missing"),
      getByRole:()=>new Locator("search"),
      getByText:text=>new Locator(text==="Group info"?"heading":"missing")
    };
    const ui=createManagementUI({},()=>({open:async()=>{},page:()=>page,dismissReleaseNotes:async()=>{},close:async()=>{closed=true;}}));
    await ui.open();
    const info=await ui.waitForGroup(name,undefined,msg=>{
      progress.push(msg);
      if(msg.startsWith("Automatic group navigation paused")) stage="info"; // user resolves it
    },scenario.startsWith("description_header")?DESCRIPTION:INSPECT);
    assert.equal(info.inviteAvailable,!scenario.startsWith("description_header"),scenario);
    if(["unique","rerender","label_removed","focused_replacement","nbsp"].includes(scenario))assert.deepEqual(events,["fillExactSearch","match","active"]);
    if(scenario==="unrelated_focus")assert.deepEqual(events,["fillExactSearch"]);
    if(scenario==="keyboard_retry")assert.deepEqual(events,["fillExactSearch","keyboardRetry","match","active"]);
    if(scenario==="keyboard_ignored")assert.deepEqual(events,["fillExactSearch","keyboardRetry"]);
    if(scenario==="cleared_after_match")assert.deepEqual(events,["fillExactSearch"]);
    if(scenario==="already_open")assert.deepEqual(events,["active"]);
    if(scenario==="duplicate"||scenario==="changed_search")assert.deepEqual(events,["fillExactSearch"]);
    if(scenario==="header_failure")assert.deepEqual(events,["fillExactSearch","match","active"]);
    if(scenario==="header_button")assert.deepEqual(events,["fillExactSearch","match","titleButton"]);
    if(scenario==="description_header")assert.deepEqual(events,["fillExactSearch","match","header"]);
    if(scenario==="description_header_blocked")assert.deepEqual(events,["fillExactSearch","match"]);
    assert.equal(progress.some(msg=>msg.startsWith("Automatic group navigation paused")),
      ["duplicate","changed_search","header_failure","keyboard_ignored","cleared_after_match","unrelated_focus","description_header_blocked"].includes(scenario));
    if(scenario==="duplicate")assert.ok(progress.some(msg=>msg.includes("SEARCH_AMBIGUOUS")));
    if(["keyboard_ignored","cleared_after_match"].includes(scenario))assert.ok(progress.some(msg=>msg.includes("SEARCH_EMPTY")));
    if(scenario==="unrelated_focus")assert.ok(progress.some(msg=>msg.includes("SEARCH_REPLACED")));
    if(scenario==="header_failure")assert.ok(progress.some(msg=>msg.includes("GROUP_INFO_CLICK")));
    await ui.close();
    assert.equal(closed,true);
  }
});

test("new group welcome card opens its own invite control only after approval and never clicks the title",async()=>{
  for(const scenario of ["approved","nested_labels","explanation_only","delayed_card","denied","changed","duplicate_after_approval","disabled_after_approval"]){
    let stage="welcome",activeName=groupName,approved=false;
    const actions=[];
    let markersRead=0;
    class Locator{
      constructor(kind){this.kind=kind;}
      filter(){return this;}
      locator(selector){
        if(this.kind==="main"){
          // The actual native button contains duplicate nested spans and
          // the user-supplied ic-link icon; select the outer button once.
          assert.match(selector,/\.\/\/button\[@type="button" and @aria-disabled="false" and not\(@disabled\)/);
          assert.match(selector,/span\[normalize-space\(\.\)="Invite to group via link"\]/);
          assert.match(selector,/local-name\(\)="svg".*local-name\(\)="title".*="ic-link"/);
          return new Locator("directInvite");
        }
        if(this.kind==="invitePanel"&&selector.startsWith("a["))return new Locator("inviteAnchor");
        throw Error("Unexpected unscoped selector");
      }
      getByText(value){
        if(this.kind==="header")return new Locator(value===activeName?"active":"missing");
        if(this.kind==="main")return new Locator(value==="You created this group"?"welcomeHeading":value==="Members can add people or invite them using a link."?"explanation":"missing");
        if(this.kind==="invitePanel")return new Locator(value==="Copy link"?"copy":"inviteHeading");
        throw Error("Unexpected text selector");
      }
      async count(){
        if(this.kind==="welcomeHeading"&&scenario==="explanation_only")return 0;
        if(["welcomeHeading","explanation"].includes(this.kind)&&scenario==="delayed_card"&&markersRead++<4)return 0;
        if(this.kind==="directInvite"&&scenario==="duplicate_after_approval"&&approved)return 2;
        return Number(this.kind==="active"||
          ["welcomeHeading","explanation","directInvite"].includes(this.kind)&&stage==="welcome"||
          ["copy","inviteHeading","invitePanel","inviteAnchor"].includes(this.kind)&&stage==="invite");
      }
      async isVisible(){return (await this.count())===1;}
      async isEnabled(){assert.equal(this.kind,"directInvite");return !(scenario==="disabled_after_approval"&&approved);}
      async boundingBox(){return {width:400,height:430};}
      async click(){
        assert.equal(this.kind,"directInvite");
        assert.equal(approved,true);actions.push("openInvite");stage="invite";
      }
      async getAttribute(attr){
        assert.equal(this.kind,"inviteAnchor");assert.equal(attr,"href");
        actions.push("readInvite");return link;
      }
    }
    const page={
      url:()=>"https://web.whatsapp.com/",isClosed:()=>false,
      locator:sel=>new Locator(sel==="#main header"?"header":sel==="#main"?"main":sel.startsWith("dialog")?"invitePanel":"missing"),
      getByText:tex=>new Locator(tex==="Group info"?"missing":tex==="Copy link"?"copy":"inviteHeading")
    };
    const ui=createManagementUI({},()=>({open:async()=>{},page:()=>page,dismissReleaseNotes:async()=>{},close:async()=>{}}));
    const r=await runManagement({action:INVITE,groupName,ui,requestApproval:async req=>{
      assert.equal(req.arguments.action,"view_group_invite_link");
      assert.deepEqual(actions,[]);
      if(scenario==="changed")activeName="Different group";
      approved=scenario!=="denied";return approved;
    }});
    const success=["approved","nested_labels","explanation_only","delayed_card"].includes(scenario);
    assert.equal(r.status,success?"completed":scenario==="denied"?"denied":"tool_error");
    assert.deepEqual(actions,success?["openInvite","readInvite"]:[]);
    if(success)assert.ok(r.message.includes(link));
  }
});

test("actual conversation-info-header-button is a sibling of the title and is clicked only for the exact group",async()=>{
  for(const scenario of ["description","inspect","disabled","duplicate","wrong_title","missing_button"]){
    let stage="chat";
    const clicks=[],progress=[];
    class Locator{
      constructor(kind){this.kind=kind;}
      filter(){return this;}
      and(other){assert.equal(this.kind,"scopedTitle");assert.equal(other.kind,scenario==="wrong_title"?"missing":"scopedTitle");return other;}
      locator(selector){
        if(this.kind==="infoContainer"&&selector==='[data-testid="conversation-info-header-chat-title"]')return new Locator("scopedTitle");
        if(this.kind==="infoContainer"){
          assert.match(selector,/button\[data-testid="conversation-info-header-button"\]/);
          assert.match(selector,/\[aria-label="Group info"\]/);
          assert.match(selector,/\[title="Group info"\]/);
          return new Locator("dedicatedButton");
        }
        if(this.kind==="heading")return new Locator("infoPanel");
        throw Error("Never use the title ancestor or other header controls on this layout");
      }
      getByText(value){
        if(this.kind==="header")return new Locator(value===groupName?"active":"missing");
        if(this.kind==="infoContainer")return new Locator(value===groupName&&scenario!=="wrong_title"?"scopedTitle":"missing");
        if(this.kind==="infoPanel")return new Locator("inviteControl");
        throw Error("Unexpected text locator");
      }
      async count(){
        if(this.kind==="dedicatedButton"&&scenario==="duplicate")return 2;
        if(this.kind==="dedicatedButton"&&scenario==="missing_button")return 0;
        return Number(["active","infoContainer","scopedTitle","dedicatedButton"].includes(this.kind)||
          ["heading","infoPanel","inviteControl"].includes(this.kind)&&stage==="info");
      }
      async isVisible(){return (await this.count())===1;}
      async isEnabled(){return scenario!=="disabled";}
      async boundingBox(){return {width:420,height:600};}
      async click(){
        assert.equal(this.kind,"dedicatedButton");
        assert.ok(["description","inspect"].includes(scenario));
        clicks.push(this.kind);stage="info";
      }
    }
    const page={
      url:()=>"https://web.whatsapp.com/",isClosed:()=>false,
      locator:sel=>new Locator(sel==="#main header"?"header":sel.includes('header[data-testid="conversation-header"]')&&sel.includes('[data-testid="conversation-info-header"]')?"infoContainer":"missing"),
      getByText:text=>new Locator(text==="Group info"?"heading":"missing")
    };
    const ui=createManagementUI({},()=>({open:async()=>{},page:()=>page,dismissReleaseNotes:async()=>{},close:async()=>{}}));
    await ui.open();
    const info=await ui.waitForGroup(groupName,undefined,msg=>{
      progress.push(msg);
      if(msg.startsWith("Automatic group navigation paused"))stage="info"; // authorized manual navigation
    },scenario==="inspect"?INSPECT:DESCRIPTION);
    assert.equal(info.inviteAvailable,scenario==="inspect");
    const automatic=["description","inspect"].includes(scenario);
    assert.deepEqual(clicks,automatic?["dedicatedButton"]:[]);
    assert.equal(progress.some(msg=>msg.startsWith("Automatic group navigation paused")),!automatic,scenario);
    await ui.close();
  }
});
