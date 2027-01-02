
require("dotenv").config({
  path: require("path").join(__dirname, "..", ".env")
});

const readline = require("readline");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const { PROJECT_ROOT, MODEL, PROVIDER } = require("./config");
const { scanProject, loadContext } = require("./scanner");
const { saveProposal, listProposals, applyProposal, safeTarget } = require("./proposals");

// Select AI provider
const { chat } = PROVIDER === "gemini"
  ? require("./gemini")
  : require("./groq");

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const ask = q => new Promise(resolve => rl.question(q, resolve));

const SYSTEM = `You are the senior coding assistant for the user's existing WhatsApp automation project.

Use only the supplied project context as evidence about existing code.
Do not invent files, functions, dependencies or test results.
Explain uncertainty.
Prefer minimal focused changes.
The user uses Windows, PowerShell, Node.js and Playwright.

Never suggest bypassing WhatsApp privacy controls, extracting hidden phone numbers, or evading platform restrictions.

Do not claim you edited or ran anything.
File changes require a proposal and explicit user approval.`;


// AGENTIC_GROUP_ACTIONS
function isGroupCreationRequest(input) {
  return /\bgroup\b/i.test(input) &&
    /\b(bana|banao|banaye|banana|create|make)\w*\b/i.test(input);
}

async function detectAction(input) {
  const answer = await chat([
    {
      role: "system",
      content:
        "Identify the user's requested action. Return ONLY JSON: " +
        '{"action":"create_group","groupName":"name"} or ' +
        '{"action":"chat"}. Only classify explicit group creation requests. ' +
        'Never invent a group name.'
    },
    {
      role: "user",
      content: input
    }
  ], { maxTokens: 300 });

  const match = answer.match(/\{[\s\S]*\}/);
  if (!match) return null;

  try {
    const result = JSON.parse(match[0]);

    if (result.action !== "create_group") return null;

    if (
      typeof result.groupName !== "string" ||
      !result.groupName.trim() ||
      result.groupName.trim().length > 80 ||
      /[\x00-\x1F\x7F]/.test(result.groupName)
    ) {
      return null;
    }

    return {
      action: "create_group",
      groupName: result.groupName.trim()
    };
  } catch {
    return null;
  }
}

function countApprovedMembers() {
  const consentPath = path.join(PROJECT_ROOT, "group-consent.json");
  const membersPath = path.join(PROJECT_ROOT, "group-members.json");

  if (!fs.existsSync(consentPath) || !fs.existsSync(membersPath)) {
    throw new Error("Consent ya group-members file nahi mili.");
  }

  const readJson = file =>
    JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

  const consent = readJson(consentPath);
  const memberData = readJson(membersPath);

  if (!Array.isArray(consent.approved)) {
    throw new Error("group-consent.json ka format ghalat hai.");
  }

  const items = Array.isArray(memberData)
    ? memberData
    : memberData.members || Object.values(memberData);

  const memberNumbers = new Set(
    items.map(item => {
      if (typeof item === "string") return item.replace(/\D/g, "");
      return String(
        item.phone || item.number || item.id || item.jid || ""
      ).replace(/\D/g, "");
    }).filter(Boolean)
  );

  const approved = new Set(
    consent.approved
      .map(number => String(number).replace(/\D/g, ""))
      .filter(number => number && memberNumbers.has(number))
  );

  return approved.size;
}

function executeGroupCreation(groupName) {
  return new Promise(resolve => {
    const scriptPath = path.join(PROJECT_ROOT, "add-to-group.js");

    if (!fs.existsSync(scriptPath)) {
      resolve({ code: null, error: "add-to-group.js nahi mili." });
      return;
    }

    const child = spawn(
      process.execPath,
      [scriptPath, "--create", groupName, "--limit", "30"],
      {
        cwd: PROJECT_ROOT,
        shell: false,
        stdio: "inherit"
      }
    );

    child.once("error", error => {
      resolve({ code: null, error: error.message });
    });

    child.once("close", code => {
      resolve({ code });
    });
  });
}
async function main() {
  console.log("\n========================================");
  console.log(" WhatsApp Project AI Coding Assistant");
  console.log(` Provider: ${PROVIDER.toUpperCase()} | Approval mode: ON`);
  console.log("========================================");

  console.log(`Project: ${PROJECT_ROOT}`);
  console.log(`Model: ${MODEL}`);

  if (PROVIDER === "gemini" && !process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY missing. Check your .env file.");
  }

  if (PROVIDER !== "gemini" && !process.env.GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY missing for legacy provider. Check .env.");
  }

  const indexPath = path.join(__dirname, "..", "data", "index.json");

  if (!fs.existsSync(indexPath)) {
    console.log("\nFirst project scan...");
    const index = scanProject();
    console.log(`Indexed ${index.fileCount} files.`);
  }

  console.log(
    "\nCommands: /scan, /ask <question>, /propose <existing-file>, /proposals, /apply <id>, /help, /exit"
  );

  while (true) {
    const input = (await ask("\nYou > ")).trim();

    if (!input) continue;
    if (input === "/exit") break;

    try {
      if (isGroupCreationRequest(input)) {
        console.log("\nGemini is understanding your instruction...");

        const intent = await detectAction(input);

        if (intent && intent.action === "create_group") {
          const approvedCount = countApprovedMembers();

          console.log("\nAction: Create WhatsApp group");
          console.log("Group name: " + intent.groupName);
          console.log("Matching consent-approved contacts: " + approvedCount);

          if (approvedCount < 2) {
            console.log(
              "\nAction stopped: Group creation needs at least 2 matching approved contacts."
            );
            console.log(
              "Only add people to the consent list after they have genuinely agreed."
            );
            continue;
          }

          const confirm = (
            await ask('\nProceed? Type YES exactly: ')
          ).trim();

          if (confirm !== "YES") {
            console.log("Action cancelled.");
            continue;
          }

          console.log("\nStarting WhatsApp automation...");
          rl.pause();

          const result = await executeGroupCreation(intent.groupName);

          rl.resume();

          if (result.code === 0) {
            console.log("\nAutomation script finished successfully.");
          } else {
            console.log(
              "\nAutomation failed. Exit code: " +
              result.code +
              (result.error ? " | " + result.error : "")
            );
          }

          continue;
        }
      }
      if (input === "/help") {
        console.log(
          "/scan | /ask question | /propose relative/path.js | /proposals | /apply id | /exit"
        );
        continue;
      }

      if (input === "/scan") {
        const index = scanProject();
        console.log(`Scanned ${index.fileCount} files at ${index.scannedAt}`);
        continue;
      }

      if (input === "/proposals") {
        const proposals = listProposals();

        if (!proposals.length) {
          console.log("No proposals yet.");
        }

        for (const p of proposals) {
          console.log(
            `${p.id} | ${p.status} | ${p.relativePath} | ${p.explanation}`
          );
        }
        continue;
      }

      if (input.startsWith("/apply ")) {
        const id = input.slice(7).trim();
        if (!/^[a-f0-9]{8}$/i.test(id)) throw new Error("Invalid proposal ID.");

        const proposalPath = path.join(
          __dirname,
          "..",
          "data",
          "proposals",
          `${id}.json`
        );

        if (!fs.existsSync(proposalPath)) {
          throw new Error("Proposal not found.");
        }

        const p = JSON.parse(fs.readFileSync(proposalPath, "utf8"));

        console.log(`\nFile: ${p.relativePath}\nReason: ${p.explanation}\n`);
        console.log("----- PROPOSED FILE CONTENT (first 100 lines) -----");

        console.log(p.content.split("\n").slice(0, 100).join("\n"));

        if (p.content.split("\n").length > 100) {
          console.log("... [preview truncated]");
        }

        const confirm = (
          await ask('\nType APPLY exactly to back up and replace this file: ')
        ).trim();

        if (confirm !== "APPLY") {
          console.log("Not applied.");
          continue;
        }

        const result = applyProposal(id);

        console.log(`Applied. Backup: data/backups/${result.backupName}`);
        console.log("Run your tests and inspect the change.");
        continue;
      }

      if (input.startsWith("/propose ")) {
        const relative = input.slice(9).trim();
        const full = safeTarget(relative);
        const rel = path.relative(PROJECT_ROOT, full);

        if (
          !relative ||
          rel.startsWith("..") ||
          path.isAbsolute(rel) ||
          !fs.existsSync(full)
        ) {
          throw new Error(
            "Give a path to an existing project file, relative to project root."
          );
        }

        const stat = fs.statSync(full);

        if (!stat.isFile() || stat.size > 100000) {
          throw new Error(
            "File must be an existing file under 100 KB."
          );
        }

        const current = fs.readFileSync(full, "utf8");
        const context = loadContext().slice(0, 25000);

        console.log(`${PROVIDER} is preparing a proposed replacement...`);

        const answer = await chat([
          {
            role: "system",
            content:
              SYSTEM +
              "\nReturn ONLY valid JSON with keys: explanation (string), content (string containing the complete replacement file). No markdown fences."
          },
          {
            role: "user",
            content:
              `Project context:\n${context}\n\n` +
              `Target file: ${relative}\n` +
              `Current complete file:\n${current}\n\n` +
              "Requested improvement: Improve this file safely and minimally. " +
              "Preserve existing behavior unless a fix requires changing it. " +
              "If the requested change is unclear, explain that in explanation " +
              "and return the current content unchanged."
          }
        ], { maxTokens: 7000 });

        let parsed;

        try {
          const cleaned = answer
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/, "");

          parsed = JSON.parse(cleaned);
        } catch {
          console.log("AI did not return valid proposal JSON. No files changed.");
          console.log(answer);
          continue;
        }

        if (
          typeof parsed.content !== "string" ||
          typeof parsed.explanation !== "string"
        ) {
          throw new Error("AI proposal format invalid. No files changed.");
        }

        const proposal = saveProposal(
          relative,
          parsed.content,
          parsed.explanation
        );

        console.log(`\nProposal created: ${proposal.id}`);
        console.log(`File: ${proposal.relativePath}`);
        console.log(`Reason: ${proposal.explanation}`);
        console.log(
          `Review with /apply ${proposal.id} (it will ask for APPLY confirmation).`
        );

        continue;
      }

      const question = input.startsWith("/ask ")
        ? input.slice(5)
        : input;

      const context = loadContext();

      if (!context) {
        console.log("No project context. Run /scan first.");
        continue;
      }

      console.log("\nAI > thinking...");

      const answer = await chat([
        {
          role: "system",
          content:
            SYSTEM +
            "\nAnswer in clear Roman Urdu or English depending on the user's question. Use file paths and code references from context."
        },
        {
          role: "user",
          content:
            `PROJECT CONTEXT:\n${context.slice(0, 40000)}\n\n` +
            `USER QUESTION:\n${question}`
        }
      ]);

      console.log(`\nAI >\n${answer}`);

    } catch (error) {
      console.log(`\n[Error] ${error.message}`);
    }
  }

  rl.close();
  console.log("Assistant closed.");
}

main().catch(error => {
  console.error("\n[Startup Error]", error.message);
  rl.close();
  process.exitCode = 1;
});
