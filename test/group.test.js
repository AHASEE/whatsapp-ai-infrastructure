"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runAgent } = require("../src/agent/engine");
const { createRegistry } = require("../src/agent/tools");
const { createGroupRunner, TOOL } = require("../src/agent/whatsapp-group");

const groupName = "BTK Test Group";
function fixture(t, overrides = {}, enabled = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-group-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const assistantRoot = path.join(root, "assistant");
  const whatsappRoot = path.join(root, "whatsapp");
  fs.mkdirSync(assistantRoot);
  fs.mkdirSync(whatsappRoot);
  fs.writeFileSync(path.join(whatsappRoot, "package.json"), "{}");
  fs.writeFileSync(path.join(whatsappRoot, "server.js"), "// fixture");
  const steps = [];
  const ui = Object.fromEntries(["open", "openWizard", "prepareName", "checkReady", "submit", "verify", "close"].map(method =>
    [method, async (...args) => {
      steps.push(method);
      if (overrides[method]) return overrides[method](...args);
      return method === "verify" ? true : undefined;
    }]));
  let created = 0;
  const groupRunner = enabled ? createGroupRunner({
    whatsappRoot, profileDir: path.join(root, "profile"),
    uiFactory: () => { created++; return ui; }
  }) : undefined;
  const registry = createRegistry({ assistantRoot, whatsappRoot, groupRunner });
  const run = async (options = {}, args = { groupName }) => {
    let calls = 0;
    const result = await runAgent({
      task: "Create a test group", registry,
      chat: async () => {
        calls++;
        if (calls > 1) throw new Error("Group action must be terminal");
        return JSON.stringify({ type: "tool", name: TOOL, arguments: args });
      },
      ...options
    });
    assert.equal(calls, 1);
    return result;
  };
  return { registry, run, steps, get created() { return created; } };
}

test("group creation is unavailable by default", async t => {
  const f = fixture(t, {}, false);
  assert.equal(f.registry.whatsapp_readiness.execute({}).liveActionsAvailable, false);
  assert.equal((await f.run()).status, "blocked");
  assert.equal(f.created, 0);
});

test("reject group contacts, extra arguments, links, control characters and empty or oversized names", async t => {
  const f = fixture(t);
  let approvals = 0;
  for (const args of [{groupName, contacts: ["fake"]}, {groupName: " "}, {groupName: "x".repeat(81)},
    {groupName: "https://example.com"}, {groupName: "Name\nOther"}, {groupName: "+12345678901"}, {groupName: "foo@bar"}]) {
    assert.equal((await f.run({ approve: async () => { approvals++; return true; } }, args)).status, "blocked");
  }
  assert.equal(f.created, 0);
  assert.equal(approvals, 0);
});

test("denial of first approval never opens browser", async t => {
  const f = fixture(t);
  assert.equal((await f.run({ approve: async () => false })).status, "denied");
  assert.equal(f.created, 0);
});

test("group wizard opens, awaits manual selection, requires two exact approvals, submits once and returns local result", async t => {
  const f = fixture(t);
  const approvals = [], progress = [];
  assert.equal(f.registry.whatsapp_readiness.execute({}).liveActionsAvailable, true);
  const result = await f.run({
    approve: async req => {
      approvals.push(req);
      f.steps.push("approval");
      return true;
    },
    onProgress: msg => progress.push(msg)
  });
  assert.equal(result.status, "completed");
  assert.equal(approvals.length, 2);
  assert.equal(approvals[0].arguments.groupName, groupName);
  assert.equal(approvals[1].arguments.action, "create_group");
  assert.match(approvals[1].description, /opted in/);
  assert.deepEqual(f.steps, ["approval", "open", "openWizard", "prepareName", "approval", "checkReady", "submit", "verify", "close"]);
  assert.match(progress.join(" "), /manually select/);
  assert.match(result.answer, /membership was not independently verified/);
});

test("denied or non-boolean final approval closes without submitting", async t => {
  for (const final of [false, "YES", undefined]) {
    const f = fixture(t);
    let n = 0;
    assert.equal((await f.run({ approve: async () => ++n === 1 ? true : final })).status, "denied");
    assert.equal(f.steps.includes("submit"), false);
    assert.equal(f.steps.at(-1), "close");
  }
});

test("cancellation during manual selection or final approval never submits", async t => {
  for (const phase of ["selection", "approval"]) {
    const controller = new AbortController();
    const f = fixture(t, { prepareName: async () => { if (phase === "selection") controller.abort(); } });
    let n = 0;
    const result = await f.run({ signal: controller.signal, approve: async () => {
      if (++n === 2 && phase === "approval") controller.abort();
      return true;
    } });
    assert.equal(result.status, "cancelled");
    assert.equal(f.steps.includes("submit"), false);
    assert.equal(f.steps.at(-1), "close");
  }
});

test("changed group form before submission fails closed", async t => {
  const f = fixture(t, { checkReady: async () => { throw new Error("Changed form"); } });
  assert.equal((await f.run({ approve: async () => true })).status, "tool_error");
  assert.equal(f.steps.includes("submit"), false);
});

test("missing verification or a click error is uncertain and is never retried", async t => {
  for (const overrides of [
    { verify: async () => false },
    { submit: async () => { throw new Error("click timeout"); } }
  ]) {
    const f = fixture(t, overrides);
    const r = await f.run({ approve: async () => true });
    assert.equal(r.status, "unverified");
    assert.equal(f.steps.filter(s => s === "submit").length, 1);
    assert.match(r.answer, /Check WhatsApp manually/);
    assert.equal(f.steps.at(-1), "close");
  }
});

test("cancellation after possible submission returns uncertain, not cancelled", async t => {
  const controller = new AbortController();
  const f = fixture(t, { submit: async () => controller.abort() });
  const r = await f.run({ signal: controller.signal, approve: async () => true });
  assert.equal(r.status, "unverified");
  assert.equal(f.steps.filter(s => s === "submit").length, 1);
  assert.equal(f.steps.includes("verify"), false);
});

test("browser-stage failures provide a safe diagnostic without exposing raw private strings", async t => {
  const stages = { open: "OPEN", openWizard: "WIZARD", prepareName: "PREPARE", checkReady: "FORM_CHANGED" };
  for (const [method, code] of Object.entries(stages)) {
    const f = fixture(t, { [method]: async () => { throw new Error("private-browser-content"); } });
    const r = await f.run({ approve: async () => true });
    assert.equal(r.status, "tool_error");
    assert.ok(r.answer.includes("[" + code + "]"));
    assert.doesNotMatch(r.answer, /private-browser-content/);
    assert.equal(f.steps.includes("submit"), false);
    assert.equal(f.steps.at(-1), "close");
  }
});

test("real adapter reports dependency, profile, launch and navigation errors through fixed codes", async t => {
  const scenarios = [
    ["PLAYWRIGHT_MISSING", "throw new Error('private dependency info')"],
    ["PROFILE_ERROR", "module.exports={chromium:{launchPersistentContext:async()=>{throw new Error('should not launch')}}}"],
    ["CHROME_START", "module.exports={chromium:{launchPersistentContext:async()=>{throw new Error('private profile path')}}}"],
    ["WHATSAPP_LOAD", "module.exports={chromium:{launchPersistentContext:async()=>({pages:()=>[{goto:async()=>{throw new Error('private navigation info')}}],close:async()=>{}})}}"]
  ];
  for (const [code, source] of scenarios) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-group-startup-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const whatsappRoot = path.join(root, "wa");
    const assistantRoot = path.join(root, "assistant");
    const profileDir = path.join(root, "profile");
    const pkg = path.join(whatsappRoot, "node_modules", "playwright");
    fs.mkdirSync(pkg, { recursive: true });
    fs.mkdirSync(assistantRoot);
    fs.writeFileSync(path.join(whatsappRoot, "package.json"), "{}");
    fs.writeFileSync(path.join(whatsappRoot, "server.js"), "// fixture");
    fs.writeFileSync(path.join(pkg, "index.js"), source);
    if (code === "PROFILE_ERROR") fs.writeFileSync(profileDir, "not a directory");
    const registry = createRegistry({ assistantRoot, whatsappRoot, groupRunner: createGroupRunner({ whatsappRoot, profileDir }) });
    const r = await runAgent({task:"Create test group", registry, approve:async()=>true,
      chat:async()=>JSON.stringify({type:"tool",name:TOOL,arguments:{groupName}})});
    assert.equal(r.status, "tool_error");
    assert.ok(r.answer.includes("[" + code + "]"), r.answer);
    assert.doesNotMatch(r.answer, /private (dependency|profile|navigation)/);
  }
});

test("manual wizard navigation keeps the task running and still requires the second approval", async t => {
  for (const allow of [true, false]) {
    const progress = [];
    const f = fixture(t, {openWizard:async()=>"manual"});
    let n = 0;
    const r = await f.run({
      approve:async()=>++n===1||allow,
      onProgress:msg=>progress.push(msg)
    });
    assert.equal(r.status, allow?"completed":"denied");
    assert.equal(n, 2);
    assert.ok(progress.some(msg=>msg.includes("Manual navigation needed")&&msg.includes("click Next")));
    assert.equal(f.steps.filter(step=>step==="submit").length, allow?1:0);
  }
});

test("browser adapter recovers from either navigation click failing without closing or repeating the click", async t => {
  for (const failAt of ["newChat", "newGroup"]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-group-navigation-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const whatsappRoot = path.join(root, "wa");
    const assistantRoot = path.join(root, "assistant");
    const pkg = path.join(whatsappRoot, "node_modules", "playwright");
    fs.mkdirSync(pkg, {recursive:true});
    fs.mkdirSync(assistantRoot);
    fs.writeFileSync(path.join(whatsappRoot, "package.json"), "{}");
    fs.writeFileSync(path.join(whatsappRoot, "server.js"), "// fixture");
    fs.writeFileSync(path.join(pkg, "index.js"), `
      const state = { stage:"chat", clicks:[], closed:false, name:"" };
      class Locator {
        constructor(kind){this.kind=kind;}
        or(){return this;}
        filter(){return this;}
        getByText(){return new Locator("header");}
        async count(){
          return Number((this.kind==="newChat"&&state.stage==="chat")||
            (this.kind==="newGroup"&&state.stage==="menu")||
            (["subject","create"].includes(this.kind)&&state.stage==="form")||
            (this.kind==="header"&&state.stage==="created"));
        }
        async isVisible(){return (await this.count())===1;}
        async isEnabled(){return true;}
        async fill(name){state.name=name;}
        async evaluate(){return state.name;}
        async click(options={}){
          if(options.trial)return;
          state.clicks.push(this.kind);
          if(this.kind===${JSON.stringify(failAt)})throw new Error("mock navigation click failed");
          if(this.kind==="newChat")state.stage="menu";
          if(this.kind==="create")state.stage="created";
        }
      }
      const page={
        goto:async()=>{},url:()=>"https://web.whatsapp.com/",isClosed:()=>state.closed,
        getByRole:(role,opts)=>new Locator(role==="textbox"?"subject":opts.name.test("New chat")?"newChat":"create"),
        getByText:(text)=>new Locator(text instanceof RegExp?"popupTitle":"newGroup"),
        locator:()=>new Locator("unused")
      };
      module.exports={state,chromium:{launchPersistentContext:async()=>({
        pages:()=>[page],close:async()=>{state.closed=true;}
      })}};
    `);
    const {state}=require(path.join(pkg,"index.js"));
    const registry=createRegistry({assistantRoot,whatsappRoot,groupRunner:createGroupRunner({
      whatsappRoot,profileDir:path.join(root,"profile")
    })});
    let approvals=0;
    const result=await runAgent({
      task:"Create test group",registry,
      chat:async()=>JSON.stringify({type:"tool",name:TOOL,arguments:{groupName}}),
      onProgress:message=>{
        if(message.includes("Manual navigation needed")){
          assert.equal(state.closed,false);
          // Simulate user navigating to group subject after selecting participants.
          state.stage="form";
        }
      },
      approve:async()=>{
        if(++approvals===2){
          assert.equal(state.name, groupName);
          assert.equal(state.clicks.includes("create"),false);
        }
        return true;
      }
    });
    assert.equal(result.status,"completed",result.answer);
    assert.equal(approvals,2);
    assert.equal(state.clicks.filter(x=>x===failAt).length,1);
    assert.equal(state.clicks.filter(x=>x==="create").length,1);
    assert.equal(state.closed,true);
  }
});

test("known release-notes popup is dismissed once; late, unlabelled, ambiguous and unrelated prompts are handled safely", async t => {
  for (const scenario of ["known", "late", "unlabelled", "ambiguous", "unrelated"]) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-whatsapp-popup-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const whatsappRoot=path.join(root,"wa"),assistantRoot=path.join(root,"assistant");
    const pkg=path.join(whatsappRoot,"node_modules","playwright");
    fs.mkdirSync(pkg,{recursive:true});fs.mkdirSync(assistantRoot);
    fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
    fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
    fs.writeFileSync(path.join(pkg,"index.js"),`
      const scenario=${JSON.stringify(scenario)};
      const state={popup:scenario!=="late",lateAppeared:false,stage:"chat",clicks:[],closed:false,name:""};
      class Locator {
        constructor(kind){this.kind=kind;}
        or(){return this;}
        filter(){return this;}
        locator(){return new Locator("container");}
        getByRole(){return new Locator("continue");}
        getByText(){return new Locator(this.kind==="headerContainer"?"header":"continue");}
        async boundingBox(){return {width:420,height:480};}
        async count(){
          if(this.kind==="title")return Number(state.popup&&scenario!=="unrelated");
          if(this.kind==="dialog")return Number(state.popup&&scenario!=="unlabelled"&&scenario!=="unrelated");
          if(this.kind==="container")return Number(state.popup&&scenario==="unlabelled");
          if(this.kind==="continue")return state.popup?(scenario==="ambiguous"?2:1):0;
          return Number((this.kind==="newChat"&&state.stage==="chat")||
            (this.kind==="newGroup"&&state.stage==="menu")||
            (["subject","create"].includes(this.kind)&&state.stage==="form")||
            (this.kind==="header"&&state.stage==="created"));
        }
        async isVisible(){return (await this.count())===1;}
        async isEnabled(){return true;}
        async fill(name){state.name=name;}
        async evaluate(){return state.name;}
        async click(opts={}){
          if(opts.trial){
            if(scenario==="late"&&!state.lateAppeared){state.popup=true;state.lateAppeared=true;}
            if(state.popup)throw new Error("popup blocking click");
            return;
          }
          state.clicks.push(this.kind);
          if(this.kind==="continue")state.popup=false;
          if(this.kind==="newChat"){if(state.popup)throw new Error("blocked");state.stage="menu";}
          if(this.kind==="newGroup")state.stage="selection";
          if(this.kind==="create")state.stage="created";
        }
      }
      const page={goto:async()=>{},url:()=>"https://web.whatsapp.com/",isClosed:()=>state.closed,
        getByRole:(role,opts)=>new Locator(role==="textbox"?"subject":opts.name.test("New chat")?"newChat":"create"),
        getByText:text=>new Locator(text instanceof RegExp?"title":"newGroup"),
        locator:selector=>new Locator(selector.startsWith("dialog")?"dialog":selector==="#main header"?"headerContainer":"unused")};
      module.exports={state,chromium:{launchPersistentContext:async()=>({pages:()=>[page],close:async()=>{state.closed=true;}})}};
    `);
    const {state}=require(path.join(pkg,"index.js"));
    const registry=createRegistry({assistantRoot,whatsappRoot,groupRunner:createGroupRunner({whatsappRoot,profileDir:path.join(root,"profile")})});
    let approvals=0;
    const result=await runAgent({
      task:"Create test group",registry,
      chat:async()=>JSON.stringify({type:"tool",name:TOOL,arguments:{groupName}}),
      onProgress:message=>{
        if(message.startsWith("If the What's new"))state.popup=false;
        if(message.includes("manually select")||message.includes("Manual navigation needed")) {
          state.popup=false;
          state.stage="form";
        }
      },
      approve:async()=>{approvals++;return true;}
    });
    assert.equal(result.status,"completed",scenario+": "+result.answer);
    const automatic=["known","late","unlabelled"].includes(scenario);
    assert.equal(state.clicks.filter(x=>x==="continue").length,automatic?1:0,scenario);
    if(automatic)assert.ok(state.clicks.indexOf("continue")<state.clicks.indexOf("newChat"));
    assert.equal(state.clicks.filter(x=>x==="create").length,1);
    assert.equal(approvals,2);
  }
});

test("manual Create fallback uses a distinct approval, never clicks Create, and verifies the result", async t => {
  for (const allow of [true,false]) {
    const f=fixture(t,{prepareName:async()=>"manual",verify:async(_name,_signal,manual)=>manual===true});
    const requests=[],progress=[];
    const r=await f.run({
      approve:async req=>{requests.push(req);return requests.length===1||allow;},
      onProgress:msg=>progress.push(msg)
    });
    assert.equal(requests.length,2);
    assert.equal(requests[1].arguments.action,"manual_create_group");
    assert.equal(f.steps.includes("submit"),false);
    assert.equal(f.steps.includes("verify"),allow);
    assert.equal(r.status,allow?"completed":"denied");
    assert.equal(progress.some(msg=>msg.startsWith("Final approval received.")),allow);
    if(allow)assert.match(r.answer,/after manual creation/);
  }
});

test("browser adapter accepts a scoped icon-only Create button and rechecks normalized subject", async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-group-icon-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const whatsappRoot=path.join(root,"wa"),assistantRoot=path.join(root,"assistant");
  const pkg=path.join(whatsappRoot,"node_modules","playwright");
  fs.mkdirSync(pkg,{recursive:true});fs.mkdirSync(assistantRoot);
  fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
  fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
  fs.writeFileSync(path.join(pkg,"index.js"),`
    const state={stage:"chat",name:"",clicks:[],closed:false};
    class Locator{
      constructor(kind){this.kind=kind;}
      or(){return this;}filter(){return this;}
      locator(){return new Locator(this.kind==="subject"?"panel":"icon");}
      getByText(){return new Locator(this.kind==="panel"?"heading":"header");}
      async boundingBox(){return {width:465,height:600};}
      async count(){return Number(
        this.kind==="newChat"&&state.stage==="chat"||
        this.kind==="newGroup"&&state.stage==="menu"||
        ["subject","panel","heading","icon"].includes(this.kind)&&state.stage==="form"||
        this.kind==="header"&&state.stage==="created");}
      async isVisible(){return (await this.count())===1;}
      async isEnabled(){return true;}
      async fill(name){state.name=name;}
      async evaluate(){return "\\u200b"+state.name+"\\u200b";}
      async click(opts={}){
        if(opts.trial)return;
        state.clicks.push(this.kind);
        if(this.kind==="newChat")state.stage="menu";
        if(this.kind==="newGroup")state.stage="selection";
        if(this.kind==="icon")state.stage="created";
      }
    }
    const page={goto:async()=>{},url:()=>"https://web.whatsapp.com/",isClosed:()=>state.closed,
      getByRole:(role,opts)=>new Locator(role==="textbox"?"subject":opts.name.test("New chat")?"newChat":"missingNamedButton"),
      getByText:text=>new Locator(text instanceof RegExp?"popupTitle":"newGroup"),
      locator:()=>new Locator("unused")};
    module.exports={state,chromium:{launchPersistentContext:async()=>({pages:()=>[page],close:async()=>{state.closed=true;}})}};
  `);
  const {state}=require(path.join(pkg,"index.js"));
  const registry=createRegistry({assistantRoot,whatsappRoot,groupRunner:createGroupRunner({whatsappRoot,profileDir:path.join(root,"profile")})});
  const requests=[];
  const result=await runAgent({
    task:"Create test group",registry,
    chat:async()=>JSON.stringify({type:"tool",name:TOOL,arguments:{groupName}}),
    onProgress:message=>{if(message.includes("manually select"))state.stage="form";},
    approve:async req=>{requests.push(req);if(requests.length===2){assert.equal(state.name,groupName);assert.equal(state.clicks.includes("icon"),false);}return true;}
  });
  assert.equal(result.status,"completed",result.answer);
  assert.equal(requests[1].arguments.action,"create_group");
  assert.deepEqual(state.clicks,["newChat","newGroup","icon"]);
  assert.equal(state.closed,true);
});

test("user-supplied ic-check SVG is scoped to the group form and uses automatic approval", async t => {
  for(const wrapper of ["button","unlabelled","sibling_header","named_ambiguous","named_disabled","nested_svg_button","disabled_scoped"]) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"agent-group-svg-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const whatsappRoot=path.join(root,"wa"),assistantRoot=path.join(root,"assistant");
    const pkg=path.join(whatsappRoot,"node_modules","playwright");
    fs.mkdirSync(pkg,{recursive:true});fs.mkdirSync(assistantRoot);
    fs.writeFileSync(path.join(whatsappRoot,"package.json"),"{}");
    fs.writeFileSync(path.join(whatsappRoot,"server.js"),"// fixture");
    fs.writeFileSync(path.join(pkg,"index.js"),`
      const wrapper=${JSON.stringify(wrapper)};
      const state={stage:"chat",name:"",clicks:[],closed:false,selectors:[]};
      class Locator{
        constructor(kind){this.kind=kind;}
        or(){return this;}filter(){return this;}and(){return this;}
        locator(selector){
          state.selectors.push(selector);
          if(this.kind==="subject")return new Locator(selector.includes("ic-check")&&!(wrapper==="sibling_header"&&selector.includes('"New group"'))?"panel":"missing");
          if(this.kind==="panel"&&selector.includes("ic-check"))return new Locator(selector.includes("self::button")?"svgButton":"svg");
          if(this.kind==="svg"&&selector.includes("ancestor"))return new Locator("nearestButton");
          return new Locator("missing");
        }
        getByText(text){return new Locator(this.kind==="panel"?(text==="Group permissions"?"permissions":"heading"):"header");}
        async boundingBox(){return this.kind==="svg"?{width:24,height:24}:{width:465,height:600};}
        async count(){
          if(state.stage==="form"&&this.kind==="namedCreate"){
            return wrapper==="named_ambiguous"||wrapper==="nested_svg_button"?2:["named_disabled","disabled_scoped"].includes(wrapper)?1:0;
          }
          if(state.stage==="form"&&this.kind==="svgButton"){
            return wrapper==="nested_svg_button"?2:["button","named_ambiguous","named_disabled","disabled_scoped"].includes(wrapper)?1:0;
          }
          return Number(
          this.kind==="newChat"&&state.stage==="chat"||
          this.kind==="newGroup"&&(state.stage==="menu"||(wrapper==="sibling_header"&&state.stage==="form"))||
          ["subject","panel","heading","permissions","svg"].includes(this.kind)&&state.stage==="form"||
          this.kind==="nearestButton"&&wrapper==="nested_svg_button"&&state.stage==="form"||
          this.kind==="header"&&state.stage==="created");}
        async isVisible(){return (await this.count())===1;}
        async isEnabled(){return !(this.kind==="namedCreate"&&["named_disabled","disabled_scoped"].includes(wrapper)||this.kind==="svgButton"&&wrapper==="disabled_scoped");}
        async fill(name){state.name=name;}
        async evaluate(){return state.name;}
        async click(opts={}){
          if(opts.trial)return;
          state.clicks.push(this.kind);
          if(this.kind==="newChat")state.stage="menu";
          if(this.kind==="newGroup")state.stage="selection";
          if(["svg","svgButton","nearestButton"].includes(this.kind))state.stage="created";
        }
      }
      const page={goto:async()=>{},url:()=>"https://web.whatsapp.com/",isClosed:()=>state.closed,
        getByRole:(role,opts)=>new Locator(role==="textbox"?"subject":opts.name.test("New chat")?"newChat":"namedCreate"),
        getByText:text=>new Locator(text instanceof RegExp?"popupTitle":"newGroup"),
        locator:()=>new Locator("unused")};
      module.exports={state,chromium:{launchPersistentContext:async()=>({pages:()=>[page],close:async()=>{state.closed=true;}})}};
    `);
    const {state}=require(path.join(pkg,"index.js"));
    const registry=createRegistry({assistantRoot,whatsappRoot,groupRunner:createGroupRunner({whatsappRoot,profileDir:path.join(root,"profile")})});
    const requests=[];
    let clock;
    const result=await runAgent({
      task:"Create test group",registry,
      chat:async()=>JSON.stringify({type:"tool",name:TOOL,arguments:{groupName}}),
      onProgress:message=>{
        if(message.includes("manually select"))state.stage="form";
        if(wrapper==="disabled_scoped"&&message.startsWith("Group name confirmed. Looking")){
          let now=Date.now();
          clock=t.mock.method(Date,"now",()=>now+=8000);
        }
      },
      approve:async req=>{
        requests.push(req);
        if(requests.length===2){
          assert.equal(state.name,groupName);assert.ok(!state.clicks.some(x=>x.startsWith("svg")));
          if(wrapper==="disabled_scoped")return false;
        }
        return true;
      }
    });
    if(clock)clock.mock.restore();
    if(wrapper==="disabled_scoped"){
      assert.equal(result.status,"denied",result.answer);
      assert.equal(requests[1].arguments.action,"manual_create_group");
      assert.equal(requests[1].arguments.control,"SVG_BUTTON_DISABLED");
      assert.deepEqual(state.clicks,["newChat","newGroup"]);
      assert.equal(state.closed,true);
      continue;
    }
    assert.equal(result.status,"completed",result.answer);
    assert.equal(requests[1].arguments.action,"create_group");
    const hasWrapper=["button","named_ambiguous","named_disabled"].includes(wrapper);
    assert.equal(requests[1].arguments.control,wrapper==="nested_svg_button"?"SVG_NEAREST_BUTTON":hasWrapper?"SVG_BUTTON":"SVG_ICON");
    assert.deepEqual(state.clicks,["newChat","newGroup",wrapper==="nested_svg_button"?"nearestButton":hasWrapper?"svgButton":"svg"]);
    assert.ok(state.selectors.some(s=>s.includes('normalize-space(.)="ic-check"')));
    assert.equal(state.closed,true);
  }
});

test("unverified result identifies automatic click, automatic verification and manual waiting separately", async t => {
  for (const [overrides, code] of [
    [{submit:async()=>{throw new Error("private browser info");}},"AUTO_CLICK_UNCONFIRMED"],
    [{verify:async()=>{throw new Error("private browser info");}},"AUTO_VERIFY_UNCONFIRMED"],
    [{prepareName:async()=>"manual",verify:async()=>false},"MANUAL_VERIFY_UNCONFIRMED"]
  ]) {
    const f=fixture(t,overrides);
    const result=await f.run({approve:async()=>true});
    assert.equal(result.status,"unverified");
    assert.match(result.answer,new RegExp(code));
    assert.doesNotMatch(result.answer,/private browser info/);
    assert.equal(f.steps.filter(step=>step==="submit").length,code.startsWith("MANUAL")?0:1);
  }
});
