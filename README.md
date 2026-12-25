# Combined WhatsApp AI Agent

This repository is the AI control layer for the separate
[whatsapp-AI](https://github.com/AHASEE/whatsapp-AI) automation project.
It supports Gemini and Groq through the existing provider adapters.

## Phase 1 — bounded tool-using agent

The new agent decides which approved tool to request, validates the request,
executes it, receives its result and can choose another tool. It stops on
invalid tool calls, denial, errors, duplicate calls, or the six-step limit.
A completion status means the agent produced an answer, not that a WhatsApp
action or source edit took place.

### Install (Windows PowerShell)

Keep the automation repository and this assistant in separate directories
(or keep the assistant inside the existing automation project, as before).
Use Node.js 20 or newer.

```powershell
cd D:\code\data_sc\ai-assistant
npm ci
Copy-Item .env.example .env
notepad .env
```

Set the automation repository's real local directory explicitly in `.env`.
For example, if `server.js` and `add-to-group.js` are in `D:\code\data_sc`:

```dotenv
PROJECT_ROOT=D:\code\data_sc
AI_PROVIDER=gemini
GEMINI_API_KEY=your_actual_key
GEMINI_MODEL=your_available_gemini_model
```

Or set `AI_PROVIDER=groq` and configure `GROQ_API_KEY` and `GROQ_MODEL`.
Choose a model available in your provider account. Never commit real keys.

### Run

```powershell
npm run agent
```

Example tasks:

- `Dono projects ke available source files check karo.`
- `WhatsApp integration ready hai ya nahi?`
- `server.js review karo aur property API ke improvements suggest karo.`

For a single task: `npm run agent -- "Check both projects"`. Source reading
requires an interactive terminal and exact `YES` confirmation for each file.

### Tools and permissions

| Tool | Effect | Approval |
| --- | --- | --- |
| project_inventory | Recognized source filenames from both local repositories | No |
| whatsapp_readiness | Checks known script files and reports planning-only status | No |
| read_source | Sends a bounded excerpt from a fixed source allowlist to the configured AI provider | Yes, per file |

The new mode cannot create groups, add contacts, send messages, read group
member lists, scrape chats, run shell commands or change source files.
It provides planning and coding analysis only. Real operations belong
in a later phase with independently verified consent, scoped approval,
execution and verified outcomes.

Do not provide secrets, phone numbers, messages or private information in
task prompts. Only approve source reads when that file is safe to disclose
to the selected external AI provider. Basic inline-secret detection is
defense in depth, not comprehensive. File existence is not proof that a
live service works. The current tools expose no WhatsApp session or contact data.

### Tests

```powershell
npm test
```

The Phase 1 tests use temporary fixtures and mocked providers, require no API
keys, and never open WhatsApp or send contact data to a provider.

## Legacy coding assistant (unchanged usage)

```powershell
npm start
```

The original CLI supports:

- `/scan` — re-index project source.
- `/ask your question` — ask about the index.
- `/propose path/to/file.js` — prepare a replacement for one existing file.
- `/apply proposal-id` — review, confirm with exact `APPLY`, back up, replace.
- `/proposals` — list proposals.
- `/help` — list commands.
- `/exit` — exit.

The legacy CLI has its own broader scanner and existing local automation
behavior; it does **not** inherit the new agent's read-only restrictions.
Review the legacy scanner and data handling before supplying sensitive projects.
V1 proposals are limited to existing files. Review full diffs and run tests
before applying source changes.

### Provider note

Groq now points at its official OpenAI-compatible endpoint, not xAI.
If you previously used a real Groq key with the prior misconfigured adapter,
consider revoking/rotating it in Groq's console; no keys are changed here.
