"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { exactKeys } = require("./engine");
const { TOOL, groupArgs } = require("./whatsapp-group");
const { addManagementTools } = require("./whatsapp-management");
const { addWorkflows } = require("./workflows");

// Deliberately fixed source allowlists: never expose JSON data, sessions,
// credentials, chat exports, contact lists or arbitrary paths to the model.
const SOURCES = Object.freeze({
  assistant: Object.freeze(["package.json", "src/cli.js", "src/config.js",
    "src/scanner.js", "src/proposals.js", "src/gemini.js", "src/groq.js",
    "src/agent-cli.js", "src/agent/engine.js", "src/agent/tools.js", "src/agent/store.js", "src/agent/workflows.js", "src/agent/runtime.js", "src/agent/dashboard.js"]),
  whatsapp: Object.freeze(["package.json", "server.js", "wa-login.js",
    "group-members.js", "wa-group-scraper.js", "add-to-group.js",
    "add-contacts.js", "push-google-contacts.js"])
});
const MAX_SOURCE_BYTES = 100000;
const MAX_EXCERPT = 12000;

function checkedRoot(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Project root must be set explicitly.");
  const root = fs.realpathSync(path.resolve(value));
  if (!fs.statSync(root).isDirectory() || root === path.parse(root).root) {
    throw new Error("Invalid project root.");
  }
  return root;
}

function checkedFile(root, relative) {
  // All relative paths are fixed, pre-validated identifiers.
  const target = path.join(root, relative);
  let current = root;
  for (const segment of relative.split("/")) {
    current = path.join(current, segment);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error("Symlinks are not permitted.");
  }
  const real = fs.realpathSync(target);
  const rel = path.relative(root, real);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw new Error("Path outside project.");
  }
  const stat = fs.statSync(real);
  if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) throw new Error("Unsupported source file.");
  return real;
}

function existsSource(roots, scope, file) {
  try { checkedFile(roots[scope], file); return true; }
  catch { return false; }
}

function empty(args) {
  if (!exactKeys(args, [])) throw new Error("No arguments expected.");
  return {};
}

function sourceArgs(args) {
  if (!exactKeys(args, ["project", "file"]) ||
      typeof args.project !== "string" || !Object.hasOwn(SOURCES, args.project) ||
      typeof args.file !== "string" || !SOURCES[args.project].includes(args.file)) {
    throw new Error("File is outside the source allowlist.");
  }
  return { project: args.project, file: args.file };
}

function createRegistry({ assistantRoot, whatsappRoot, store, groupRunner, managementRunner, enableGroupDescription=false, enableGroupMembers=false, enableUIRecovery=false }) {
  const roots = { assistant: checkedRoot(assistantRoot), whatsapp: checkedRoot(whatsappRoot) };
  if (roots.assistant === roots.whatsapp) throw new Error("Assistant and automation roots must be different.");
  // Confirm the configured directory resembles the expected automation project.
  if (!existsSource(roots, "whatsapp", "package.json") || !existsSource(roots, "whatsapp", "server.js")) {
    throw new Error("PROJECT_ROOT does not look like the WhatsApp automation repository.");
  }
  const registry = Object.create(null);
  registry.project_inventory = {
    description: "List only recognized source files that are present in both project repositories.",
    schema: {}, requiresApproval: false, validate: empty,
    execute: () => Object.fromEntries(Object.keys(SOURCES).map(scope =>
      [scope, SOURCES[scope].filter(file => existsSource(roots, scope, file))]))
  };
  registry.read_source = {
    description: "Read a bounded excerpt of an allowlisted source file for coding analysis. Explicit approval required because the excerpt is sent to the configured AI provider.",
    schema: { project: "assistant | whatsapp", file: "exact path returned by project_inventory" },
    requiresApproval: true,
    approvalMessage: "The source excerpt will be sent to the configured external AI provider. Approve only if the file contains no secrets or private information.",
    validate: sourceArgs,
    execute: ({ project, file }) => {
      const target = checkedFile(roots[project], file);
      const bytes = fs.readFileSync(target);
      if (bytes.length > MAX_SOURCE_BYTES || bytes.includes(0)) throw new Error("Unsupported source.");
      const text = bytes.toString("utf8");
      // Defense in depth for obvious inline secrets; not a complete secret scanner.
      if (/(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]\s*["'][^"'\r\n]{8,}["']|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gsk_|sk-|ghp_|AIza)[A-Za-z0-9_-]{16,}/i.test(text)) {
        throw new Error("Potential inline secret detected.");
      }
      // JSON escaping can expand the output. Limit both the source and serialized size.
      let excerpt = text.slice(0, MAX_EXCERPT);
      while (JSON.stringify(excerpt).length > 14000) excerpt = excerpt.slice(0, -1000);
      return { project, file, excerpt, truncated: excerpt.length < text.length };
    }
  };
  registry.whatsapp_readiness = {
    description: "Check which local WhatsApp tools exist and report the supported integration boundary. No browser, contact or message access.",
    schema: {}, requiresApproval: false, validate: empty,
    execute: () => ({
      automationScripts: ["wa-login.js", "add-to-group.js", "server.js"].map(file =>
        ({ file, present: existsSource(roots, "whatsapp", file) })),
      propertyApiSourcePresent: existsSource(roots, "whatsapp", "server.js"),
      allowedMode: typeof managementRunner === "function"
        ? (groupRunner ? "interactive_group_creation_and_management" : "interactive_group_management")
        : (groupRunner ? "interactive_group_creation" : "readiness_and_planning_only"),
      liveActionsAvailable: typeof groupRunner === "function" || typeof managementRunner === "function",
      localUIRecoveryAvailable: typeof managementRunner==="function" && enableUIRecovery===true,
      groupMemberAdditionAvailable: typeof managementRunner==="function" && enableGroupMembers===true,
      groupDescriptionUpdateAvailable: typeof managementRunner==="function" && enableGroupDescription===true,
      requirementsForFutureActions: ["authorized account", "specific action approval",
        "participant opt-in where applicable", "verified result"]
    })
  };
  if (typeof groupRunner === "function") {
    registry[TOOL] = {
      description: "Open a visible local WhatsApp group wizard, wait for the user to manually select opted-in participants, and create the named group only after a second approval. This is a terminal action; no automatic retries or other tools after it.",
      schema: { groupName: "exact user-requested group name, 1–80 characters; no contact details" },
      requiresApproval: true,
      approvalMessage: "Open WhatsApp Web with a dedicated local browser profile for this exact group. You must manually select opted-in participants and approve the final creation separately.",
      validate: groupArgs,
      terminal: true,
      execute: groupRunner
    };
  }
  addManagementTools(registry, managementRunner,enableGroupDescription,enableGroupMembers);
  if (store) addWorkflows(registry, store);
  for (const tool of Object.values(registry)) Object.freeze(tool);
  return Object.freeze(registry);
}

module.exports = { createRegistry };
