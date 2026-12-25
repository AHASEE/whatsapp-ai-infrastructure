# Combined WhatsApp AI Agent

Local AI control layer for the separate
[whatsapp-AI](https://github.com/AHASEE/whatsapp-AI) automation repository.
The combined agent supports coding analysis, authorized workflow drafts,
property inventory drafts, local task history, bounded tool calling and
a localhost approval dashboard.

## Setup (Windows PowerShell)

Use Node.js 20 or newer. Keep the assistant and automation repositories
in separate directories (the assistant may be inside the automation
repository, as before).

```powershell
cd D:\code\data_sc\ai-assistant
npm ci
# Only run Copy-Item if .env does not already exist:
Copy-Item .env.example .env
notepad .env
```

Set the automation repository's actual local directory in `.env`.
For example, if `server.js` and `add-to-group.js` are in `D:\code\data_sc`:

```dotenv
PROJECT_ROOT=D:\code\data_sc
AI_PROVIDER=gemini
GEMINI_API_KEY=your_actual_key
GEMINI_MODEL=your_available_gemini_model
AGENT_PORT=8787
```

Alternatively set `AI_PROVIDER=groq` and configure `GROQ_API_KEY` and
`GROQ_MODEL`. Choose a model available in your provider account.
Never commit keys.

### Start the local dashboard

```powershell
npm run dashboard
```

Open **http://127.0.0.1:8787** (or the configured AGENT_PORT). The dashboard
binds only to loopback and requires its generated session token for API
calls. Do not expose or reverse-proxy it to the internet. It is a local
single-operator interface, not a multi-user SaaS.

### Or use the terminal

```powershell
npm run agent
```

Type `/tools` to see tools and `/exit` to quit.
For a single task, use `npm run agent -- "Check both projects"`.
Any approved read or write requires an interactive terminal and exact
`YES`, or a specific approval in the dashboard. Non-interactive commands
cannot grant external source disclosure or local draft write permission.

### Example tasks

- `Check both projects and report WhatsApp integration readiness.`
- `Review server.js and save a coding review draft.` Approve the source read
  only if safe to disclose, then approve the draft separately.
- `Create an opt-in invitation draft for a property discussion group called
  BTK Dealers, purpose: coordinate authorized listings.`
- `Save a property draft: Precinct 15A, plot 1064, 125 sq yd, price 6500000 PKR.`
  Missing numeric fields should be null, not invented. The user approves exact fields.
- `Search my saved Precinct 15A drafts under 7000000 PKR.`
- `Show recent task statuses.`

## Tool registry

| Tool | Effect | Approval |
| --- | --- | --- |
| project_inventory | Recognized source file names | No |
| whatsapp_readiness | Checks known script presence; not live connectivity | No |
| read_source | Bounded allowlisted source excerpt sent to AI provider | Yes |
| recent_task_history | Recent status, tool names and timestamps only | No |
| save_group_invitation_draft | Local opt-in invitation draft; no send or group creation | Yes |
| save_code_review | Local code recommendation; no source modification | Yes |
| save_property_listing | Local unverified property draft; no publishing | Yes |
| search_property_listings | Filter local property drafts, return at most ten to provider | Yes |
| list_local_drafts | Recent draft metadata only | No |

The agent may provide one concise plan, request structured JSON tool calls
and review tool results before answering. It stops at eight decisions,
unknown tools, invalid arguments, repeated calls, denied approvals, tool
errors, or cancellation. The runtime retries a failed provider request
once, not a local write. A network request already in flight may finish
after cancellation; subsequent tools are blocked. Dashboard approvals
expire after two minutes and cannot be replayed.

## Data and safety

- The new agent never launches WhatsApp, adds members, sends messages,
  reads private group messages or contact lists, invokes arbitrary shell
  commands, edits source files or publishes listings.
- The old automation code is not wired into live actions because browser
  session behavior, participant consent and exact results have not been
  independently verified. Group-management output is an invitation draft.
- Source files are fixed-allowlisted, read only with explicit per-file
  approval and bounded in size. Never approve disclosure of confidential
  source. Inline-secret detection is defense in depth, not comprehensive.
- Do not paste credentials, phone lists, private messages or other personal
  information into prompts or drafts. Provider requests leave the computer.
- History persists only tool names, statuses and timestamps. Raw prompt
  text and model answers are not written to task history.
- Local state: `data/agent/` (ignored by Git). Exact duplicate drafts are
  deduplicated. No external database is required. JSON files are suitable
  for this small local prototype; do not run multiple dashboard/CLI
  processes against the same state or expose it as a multi-user service.
- Listings require authorized data and human approval, remain unverified
  drafts, and contain no dealer contact field.

## Tests

```powershell
npm test
```

The tests use temporary local fixtures, mocked AI providers and an actual
localhost HTTP server. They require no keys or WhatsApp access. After
installation, test with your own provider using the example tasks above.
The live model/provider response quality and Windows WhatsApp session
behavior still require local testing.

## Legacy coding assistant (unchanged usage)

```powershell
npm start
```

Commands: `/scan`, `/ask your question`, `/propose path/to/file.js`,
`/apply proposal-id`, `/proposals`, `/help`, `/exit`.

The legacy CLI has its own broader scanner and existing local automation
behavior; it does not inherit the new agent's limitations. Known private
paths and the new agent state are excluded from legacy scanning/proposals;
this is not a comprehensive secret filter. Review its scanner and data
handling before supplying sensitive projects. Re-run /scan to replace old
indexes. Review full
diffs and run tests before applying source changes.

### Provider note

Groq points at its official OpenAI-compatible endpoint, not xAI.
If you previously used a real Groq key with the old misconfigured adapter,
consider revoking/rotating it in Groq's console; no keys are changed here.
