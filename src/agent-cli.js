"use strict";
const path = require("node:path");
const readline = require("node:readline/promises");
const { runAgent } = require("./agent/engine");
const { createRegistry } = require("./agent/tools");

// Strip terminal control characters from untrusted model output.
function safeText(value) {
  return String(value).replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, "");
}

async function main() {
  require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
  const provider = (process.env.AI_PROVIDER || "gemini").toLowerCase();
  if (!["gemini", "groq"].includes(provider)) throw new Error("AI_PROVIDER must be gemini or groq.");
  const key = provider === "gemini" ? process.env.GEMINI_API_KEY : process.env.GROQ_API_KEY;
  if (!key || /^put_your_/i.test(key)) throw new Error("Configure the selected provider API key in .env.");
  const registry = createRegistry({
    assistantRoot: path.join(__dirname, ".."),
    whatsappRoot: process.env.PROJECT_ROOT
  });
  const { chat } = provider === "gemini" ? require("./gemini") : require("./groq");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("Combined Agent | Phase 1 | read-only / planning");
    console.log("Provider: " + provider + " | Type /exit to quit.");
    console.log("Never paste credentials, phone lists or private messages into a task.");
    async function execute(task) {
      const result = await runAgent({
        task, chat, registry,
        approve: async request => {
          // Non-interactive commands cannot grant file disclosure permission.
          if (!process.stdin.isTTY) return false;
          console.log("\nApproval required: " + request.name);
          console.log(JSON.stringify(request.arguments));
          console.log(request.description);
          return (await rl.question("Type YES to approve this specific read: ")).trim() === "YES";
        },
        onEvent: event => console.log("[tool] " + safeText(event.name) + ": " + event.status)
      });
      console.log("\n[" + result.status + " | read-only answer] " + safeText(result.answer) + "\n");
      if (!["completed", "needs_input"].includes(result.status)) process.exitCode = 1;
    }
    const task = process.argv.slice(2).join(" ").trim();
    if (task) { await execute(task); return; }
    if (!process.stdin.isTTY) throw new Error("Interactive mode requires a terminal; pass a task as an argument.");
    while (true) {
      const input = (await rl.question("Agent > ")).trim();
      if (input === "/exit") break;
      if (input) await execute(input);
    }
  } finally { rl.close(); }
}

if (require.main === module) main().catch(error => {
  console.error("[Startup Error] " + error.message);
  process.exitCode = 1;
});
module.exports = { main };
