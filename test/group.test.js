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
