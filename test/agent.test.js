"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runAgent, parseDecision } = require("../src/agent/engine");
const { createRegistry } = require("../src/agent/tools");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "combined-agent-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const assistantRoot = path.join(root, "assistant");
  const whatsappRoot = path.join(root, "whatsapp");
  fs.mkdirSync(path.join(assistantRoot,"src"), { recursive: true });
  fs.mkdirSync(whatsappRoot);
  fs.writeFileSync(path.join(assistantRoot, "src", "cli.js"), "// harmless assistant source");
  fs.writeFileSync(path.join(whatsappRoot, "package.json"), '{"name":"fixture"}');
  fs.writeFileSync(path.join(whatsappRoot, "server.js"), "// harmless property API source");
  fs.writeFileSync(path.join(whatsappRoot, "group-members.json"), '{"private":"not for AI"}');
  fs.writeFileSync(path.join(whatsappRoot, ".env"), 'KEY=not-for-ai');
  return { root, assistantRoot, whatsappRoot, registry: createRegistry({assistantRoot, whatsappRoot}) };
}

const call = (name, args = {}) => ({ type:"tool", name, arguments: args });
const done = answer => ({ type:"done", answer });
function mock(...responses) {
  let index = 0;
  const fn = async messages => {
    fn.messages.push(structuredClone(messages));
    if (index >= responses.length) throw new Error("unexpected call");
    const value = responses[index++];
    return typeof value === "string" ? value : JSON.stringify(value);
  };
  fn.messages = [];
  return fn;
}

test("agent plans and executes multiple read-only tools using actual results", async t => {
  const {registry} = fixture(t);
  const chat = mock(call("project_inventory"), call("whatsapp_readiness"), done("Reviewed readiness."));
  const result = await runAgent({task:"Check both projects", chat, registry});
  assert.equal(result.status, "completed");
  assert.deepEqual(result.events.map(e=>e.name), ["project_inventory","whatsapp_readiness"]);
  const sent = JSON.stringify(chat.messages);
  assert.match(sent,/server\.js/);
  assert.match(sent,/readiness_and_planning_only/);
  assert.doesNotMatch(sent,/not for AI|not-for-ai/);
});

test("source read requires explicit approval; denial stops before data disclosure", async t => {
  const {registry} = fixture(t);
  const chat = mock(call("read_source", {project:"whatsapp",file:"server.js"}),done("bad"));
  const result = await runAgent({task:"Review server", chat, registry});
  assert.equal(result.status,"denied");
  assert.equal(chat.messages.length,1);
  assert.doesNotMatch(JSON.stringify(chat.messages),/harmless property API source/);
});

test("approved source read returns bounded excerpt to the model", async t => {
  const {registry} = fixture(t);
  const chat = mock(call("read_source", {project:"whatsapp",file:"server.js"}),done("Reviewed."));
  const approvals = [];
  const result = await runAgent({task:"Review server", chat, registry, approve: async req => {
    approvals.push(req); return true;
  }});
  assert.equal(result.status,"completed");
  assert.equal(approvals.length,1);
  assert.match(JSON.stringify(chat.messages[1]),/harmless property API source/);
});

test("a non-boolean approval is rejected", async t => {
  const {registry} = fixture(t);
  const result = await runAgent({task:"Review source",registry,
    chat:mock(call("read_source",{project:"whatsapp",file:"server.js"})),approve:async()=> "YES"});
  assert.equal(result.status,"denied");
});

test("unknown tool and prototype names fail closed", async t => {
  const {registry} = fixture(t);
  for (const name of ["run_shell","create_group","__proto__","constructor"]) {
    const output = await runAgent({task:"execute", registry, chat:mock(call(name))});
    assert.equal(output.status,"blocked");
  }
});

test("arbitrary paths, secrets and private data filenames are rejected before approval", async t => {
  const {registry} = fixture(t);
  let approvals = 0;
  for (const file of ["../server.js","/etc/passwd",".env","group-members.json","messages.json"]) {
    const result = await runAgent({task:"Read file", registry, chat:mock(call("read_source",{project:"whatsapp",file})),
      approve:async()=>{approvals++;return true;}});
    assert.equal(result.status,"blocked");
  }
  assert.equal(approvals,0);
});

test("invalid argument shapes and extra keys are rejected", async t => {
  const {registry} = fixture(t);
  for (const args of [{project:"whatsapp",file:"server.js",extra:true},{project:"__proto__",file:"server.js"},{project:"whatsapp",file:42}]) {
    const result = await runAgent({task:"Review",registry,chat:mock(call("read_source",args))});
    assert.equal(result.status,"blocked");
  }
});

test("symlink file is neither listed nor disclosed", async t => {
  const {registry,root,whatsappRoot} = fixture(t);
  const secret = path.join(root,"outside");
  fs.writeFileSync(secret,"outside private data");
  try { fs.symlinkSync(secret,path.join(whatsappRoot,"wa-login.js")); }
  catch (error) {
    if (["EPERM","EACCES"].includes(error.code)) { t.skip("Symlink creation unavailable on this host"); return; }
    throw error;
  }
  assert.ok(!registry.project_inventory.execute({}).whatsapp.includes("wa-login.js"));
  const result = await runAgent({task:"Review",registry,chat:mock(call("read_source",{project:"whatsapp",file:"wa-login.js"})),approve:async()=>true});
  assert.equal(result.status,"tool_error");
});

test("obvious inline credentials are not returned to the model",async t=>{
  const {registry,whatsappRoot}=fixture(t);
  fs.writeFileSync(path.join(whatsappRoot,"server.js"), 'const api_key = "dummy-credential-123";');
  const chat=mock(call("read_source",{project:"whatsapp",file:"server.js"}));
  const result=await runAgent({task:"Review",registry,chat,approve:async()=>true});
  assert.equal(result.status,"tool_error");
  assert.equal(chat.messages.length,1);
});

test("malformed model output stops; clarification does not execute any tool",async t=>{
  const {registry}=fixture(t);
  const invalid=await runAgent({task:"a",registry,chat:mock("not JSON")});
  assert.equal(invalid.status,"blocked");
  assert.equal(invalid.events.length,0);
  const clarify=await runAgent({task:"a",registry,chat:mock({type:"clarify",question:"Which project?"})});
  assert.equal(clarify.status,"needs_input");
});

test("provider failure and timeout stop safely",async t=>{
  const {registry}=fixture(t);
  const failure=await runAgent({task:"a",registry,chat:async()=>{throw new Error("secret should not leak");}});
  assert.equal(failure.status,"provider_error");
  assert.doesNotMatch(failure.answer,/secret/);
  const timeout=await runAgent({task:"a",registry,chat:async()=>new Promise(()=>{}),timeoutMs:10});
  assert.equal(timeout.status,"provider_error");
});

test("repeated tool calls and step limit are bounded",async t=>{
  const {registry}=fixture(t);
  const repeat=await runAgent({task:"a",registry,chat:mock(call("project_inventory"),call("project_inventory"))});
  assert.equal(repeat.status,"blocked");
  assert.deepEqual(repeat.events.map(e=>e.status),["succeeded","blocked"]);
  const limit=await runAgent({task:"a",registry,chat:mock(call("project_inventory")),maxSteps:1});
  assert.equal(limit.status,"step_limit");
});

test("model output parser only accepts one strict schema",()=>{
  assert.deepEqual(parseDecision('```json\n{"type":"done","answer":"ok"}\n```'),done("ok"));
  assert.throws(()=>parseDecision('{"type":"done","answer":"ok","extra":true}'));
  assert.throws(()=>parseDecision('{"type":"tool","name":"x","arguments":[]}'));
});

test("explicit automation root is mandatory and checked",t=>{
  const {assistantRoot,root}=fixture(t);
  assert.throws(()=>createRegistry({assistantRoot}),/explicitly/);
  assert.throws(()=>createRegistry({assistantRoot,whatsappRoot:root}),/does not look/);
});

test("large source excerpts are bounded and identified as partial",async t=>{
  const {registry,whatsappRoot}=fixture(t);
  fs.writeFileSync(path.join(whatsappRoot,"server.js"), "a".repeat(20000));
  const chat=mock(call("read_source",{project:"whatsapp",file:"server.js"}),done("partial"));
  const result=await runAgent({task:"Review",registry,chat,approve:async()=>true});
  assert.equal(result.status,"completed");
  assert.match(JSON.stringify(chat.messages[1]),/truncated/);
  assert.ok(chat.messages[1].at(-1).content.length < 16000);
});
