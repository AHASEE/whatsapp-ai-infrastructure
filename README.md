# Combined WhatsApp AI Agent

Local AI control layer for the separate
[whatsapp-AI](https://github.com/AHASEE/whatsapp-AI) automation repository.
The combined agent supports coding analysis, authorized workflow drafts,
property inventory drafts, local task history, bounded tool calling and
a localhost approval dashboard, and optional interactive WhatsApp group creation.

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

## Phase 2: create a real WhatsApp group (opt-in)

This action is disabled by default. Install Google Chrome and make sure
the trusted local `whatsapp-AI` repository has its dependencies installed
(`npm ci` there, or `npm install` if there is no lockfile). The assistant
loads that repository's Playwright package; it does not launch its
existing bulk member-addition scripts.

Add this setting to the assistant's existing `.env` (keep your other settings):

```dotenv
AGENT_ENABLE_WHATSAPP_GROUPS=true
```

Restart the dashboard. Confirm `create_whatsapp_group` is listed under tools.
Run a small test with explicitly consenting participants:

```
Create a WhatsApp group named "BTK Test Group" with members I manually select who have opted in.
```

1. Approve the exact group name to open WhatsApp Web in a dedicated local Chrome profile.
2. Scan the QR code if prompted, using your own authorized account. If the
   uniquely identified "What's new on WhatsApp Web" informational popup
   appears, the agent clicks its scoped Continue button once and waits for
   the popup to disappear. If it cannot safely identify the popup's button,
   dismiss it manually. Other prompts and permissions are not accepted.
3. The agent attempts to open the New group wizard. If the automatic New chat
   or New group click fails, the browser stays open and the dashboard displays
   manual navigation instructions. Click New chat > New group yourself (or
   New group if the menu is already open). Manually select only people who
   have opted in to this specific group, then click Next. Do not click Create
   yourself. The agent waits up to five minutes for the group subject field.
4. The agent fills the group name. Review the selected participants and name
   in WhatsApp. Return to the dashboard and grant the separate final approval.
5. Usually the agent clicks Create once. On an icon-only interface it
   attempts a unique checkmark button scoped to the exact group subject
   panel, including the `ic-check` SVG title observed on the user's live
   WhatsApp Web interface. Ambiguous named Create controls no longer prevent
   checking the exact scoped SVG; nested wrappers are narrowed to the closest
   enabled button for that SVG. If it cannot safely identify that button after confirming the
   subject, the dashboard asks for a distinct manual-creation approval.
   Only after granting that approval, click Create/the green checkmark once
   yourself. The agent then waits up to two minutes to verify the group.
   In both modes it checks that the group wizard closes and the exact group
   header appears, then closes its browser. Verify the membership yourself.

If login or wizard preparation times out (five minutes per stage), or the
group subject cannot be confirmed, the agent stops. If only the final Create
control is missing or ambiguous, it switches to the explicit manual approval path. The dashboard
reports a fixed diagnostic code, not a raw browser error:
`PLAYWRIGHT_MISSING` (install dependencies in PROJECT_ROOT),
`PROFILE_ERROR` (local profile permissions),
`CHROME_START` (Chrome installation or another running instance),
`WHATSAPP_LOAD` (network/page loading),
`LOGIN_OR_NEW_CHAT` (QR/login or New chat),
`GROUP_FORM` (participant selection/Next or group subject),
`GROUP_NAME` (subject fill or confirmation), or
`FORM_CHANGED` (final form no longer matches). If submission cannot be confirmed,
the result is **unverified**; inspect WhatsApp manually before retrying.
The dashboard distinguishes `AUTO_CLICK_UNCONFIRMED` (automatic click did
not return), `AUTO_VERIFY_UNCONFIRMED` (click returned, no matching header),
and `MANUAL_VERIFY_UNCONFIRMED` (manual submission not observed). The
approval and result show a fixed control-identification diagnostic code.
Cancellation before submission prevents the agent clicking Create.
Cancellation after submission cannot undo the group. Do not change the
wizard after final approval. No contact lists, browser contents, QR codes
or participant details are returned to the external AI provider; only the
requested group name is supplied as the tool argument. The terminal result
is generated locally and ends the task with no model-driven retries.

The dedicated Chrome profile is stored in ignored local
`data/agent/whatsapp-browser/`. It contains sensitive login data: do not share
it, copy it to Git or use multiple agent processes with the same profile.
The actual WhatsApp Web UI may change; this deliberately uses narrow English
accessible labels and a scoped icon fallback, with manual assistance when
the final Create control cannot be identified safely. The live path
requires a local Windows/browser test; unit tests use mocked browser steps.

## Phase 3A: existing group inspection and local invite link

Group creation remains unchanged. To enable the separate management tools,
add the following setting to the existing assistant `.env` file and restart
the dashboard:

```dotenv
AGENT_ENABLE_WHATSAPP_MANAGEMENT=true
```

The tools reuse the same dedicated local WhatsApp browser profile. They do
not search or collect chat contents, contacts, member names or phone numbers.

First test using a small test group you own:

```
Check the existing WhatsApp group named "Agent Test 03".
```

Approve opening WhatsApp Web. The agent searches for the exact group name,
opens the unique matching chat and clicks its name/header to open **Group
info**. If search results are missing or ambiguous or the UI has changed,
it asks you to select the intended group manually. It confirms the exact
group name and reports whether a unique Invite via link control is visible.
It does not change settings or read any member list.

The search adapter retains the actual search editor while WhatsApp changes
its labels, re-detects replaced editors (a focused replacement must be
in the same main-sidebar search location), allows the input to settle,
and retries keyboard input once if
the field remains empty. A different nonempty query, missing search field,
or duplicate exact result stops automatic navigation. No fuzzy match is
clicked. Search diagnostics distinguish empty, changed and missing fields
without exposing the contents of the search box.

Next test (only for a group whose invite link you are authorized to manage):

```
Get the invite link for WhatsApp group "Agent Test 03".
```

1. Approve the initial action. The agent opens the unique exact matching
   group's **Group info** automatically (or asks for manual navigation if needed).
   For a newly created group with WhatsApp's verified "You created this group"
   welcome card, the agent can use the card's dedicated invite button instead.
   The direct button is matched by its actual native button, exact nested
   label and link icon; duplicate or disabled controls are rejected.
2. Review the exact group name and grant the separate invite-link approval.
3. The agent attempts to open the scoped **Invite via link** screen. If that
   control cannot be located safely, follow the dashboard's manual navigation
   instructions. Do not click Send, Share, Copy link or Reset link.
4. It reads a single valid `https://chat.whatsapp.com/...` URL only from the
   confirmed invite screen and displays it in the local task result.

The link is sensitive: anyone with a valid invite may be able to request
or obtain access, depending on the group's settings. Do not paste the
link into prompts, screenshots shared with others, or source code. The
result is terminal, not sent to the model, and not persisted in task history.
It is retained in the current local dashboard result until the next task
or dashboard restart. Opening an invite screen can expose or generate a
link, so the extra approval is intentional. No reset, distribution or
member addition occurs in this invite-link workflow.

## Phase 3B: approved group description update

Description edits are separately disabled by default. To enable this tool,
set both values in the existing assistant `.env` and restart the dashboard:

```dotenv
AGENT_ENABLE_WHATSAPP_MANAGEMENT=true
AGENT_ENABLE_WHATSAPP_GROUP_DESCRIPTION=true
```

Use a test group you own and an exact, short, non-sensitive description:

```
Update the description of my existing WhatsApp group "BTK Group" to "Bahria Town Karachi property listings and updates."
```

1. Approve the initial navigation and draft preparation. The agent opens
   the exact group and its Group info, then locates the description editor.
   On the verified current layout it uses the dedicated Group info header
   button (rather than clicking non-interactive group-title text).
   It then targets the native `Edit group description` button with its
   own accessible label and edit icon, not the identically drawn subject edit.
   If the live layout is not recognized, open **Group info > Add/Edit group
   description** yourself when instructed. Do not type or click Save.
2. Review the unsaved description and exact group. Approve the separate
   `save_group_description` action only if both are correct.
3. The agent checks the draft again and clicks its scoped Save control once,
   then waits for the editor to close and reopens it to confirm the stored
   description. A failed verification is reported as `unverified` and is
   never retried automatically. An already-matching description is not saved again.

The MVP supports a single line of 1–256 characters without links, phone
numbers, contact details, or credentials. Existing description text is
compared locally, not returned to the provider or task history. Group name,
permissions, membership changes and message sending are not part of the description tool.
The live description editor has not yet been validated on WhatsApp Web;
the adapter intentionally stops if the control or editor is ambiguous.

## Phase 3C: add one consenting member to an existing group

Keep both flags enabled in the local dashboard process (PowerShell):

```powershell
$env:AGENT_ENABLE_WHATSAPP_MANAGEMENT="true"
$env:AGENT_ENABLE_WHATSAPP_GROUP_MEMBERS="true"
npm run dashboard
```

Example task: `Add one consenting member to my existing WhatsApp group "BTK Group". I will select the person in WhatsApp.`

Approve opening the exact group. The agent searches for the group, opens
Group info, checks its numeric member count and attempts to open the
Add members picker. Select **exactly one person who explicitly opted into
that group** in the local WhatsApp window. Do not paste contact names,
numbers or lists into the dashboard, and do not click Add yourself.
Review the selection and approve the separate final action in the dashboard.

The host requires a uniquely identified picker, evidence of a single
selection (explicit selected count plus a selected token, or a dedicated
selected-members region), and a unique enabled Add control. It rechecks the
pinned selection and control, clicks once and checks for a one-member
increase in the exact group's count. The specific identity is not
independently verified. If the picker cannot be recognized, the task stops
without submission. If WhatsApp presents an additional confirmation or
the count is not verified, the result is unverified: review WhatsApp
manually before initiating another task. No automatic retry or bulk-add.
This UI adapter requires live testing against your current WhatsApp layout.

### Optional: automatically select one consenting contact

Stop the dashboard, enable management and member addition, then set
`AGENT_ENABLE_WHATSAPP_AUTO_SELECT_MEMBER=true` (environment or local .env)
and restart it. In **New task**, fill the separate local exact saved contact
display-name field and confirm that this person opted into the intended group.
Keep the contact name out of the AI task prompt. Example:

`Add one consenting member to my existing WhatsApp group "BTK Group" using the local contact I entered.`

Approve opening/searching the group. The agent searches in the verified
Add members picker, selects only a unique exact enabled match, then verifies
one selected chip with the exact name. Review the actual selection and approve
the separate Add action. A missing, duplicate, replaced, disabled or unverifiable
contact safely stops before Add. No automatic fallback to an arbitrary contact
or retry after possible submission. If a native second confirmation appears,
review it manually. This option uses local in-memory contact input only
(and local approval UI), never tool arguments sent to the provider,
persistent memory, history, or learned selector data. This is not a bulk
import or contact extraction feature. The count check does not independently
prove the identity of the newly added member.

## Phase 4A: local UI learning and bounded recovery

Existing group navigation, the Add members picker opener and the group
description editor opener can opt into the local UI recovery engine:

```powershell
$env:AGENT_ENABLE_WHATSAPP_MANAGEMENT="true"
$env:AGENT_ENABLE_WHATSAPP_GROUP_MEMBERS="true"
$env:AGENT_ENABLE_WHATSAPP_SELF_HEALING="true"
npm run dashboard
```

Use the same exact-group task as Phase 3C. The dashboard reports waiting
for login/search, observation versus memory, Group info, picker
navigation, and selection. The agent learns only a verified **navigation**
control; it never learns to select contacts or bypass approval.

- The local observer examines only the relevant sidebar, exact active
  conversation header or verified Group info panel. It recognizes
  action-specific UI semantics (ARIA/title/placeholder, exact button text,
  and constrained test IDs), not generated CSS classes or raw HTML.
- Memory is written atomically to `data/agent/ui-memory.json` (ignored by
  Git). It contains approved UI descriptors and bounded success/failure
  counters, never group names, contact identities, input values, chats,
  images, invitation links, or model-generated JavaScript/selectors.
- On later runs the agent prefers a remembered descriptor **only if** it
  still matches a unique live control; it can discover a changed semantic
  descriptor. It records success only after verifying the destination.
- If navigation cannot be verified, the dashboard asks for a manual click
  in the exact verified scope. A single recognized trusted click is
  remembered only after the expected screen opens. Arbitrary controls,
  duplicate matches, unknown layouts and unverified actions are never
  learned automatically.
- Add/Save/Create submissions retain the existing action-specific
  verification and separate approvals. A potentially dispatched action
  is never retried. A new semantic UI layout may still require a code
  change. This is local selector learning, not model training, a contact
  crawler, vision inference or a self-modifying coding agent.

Stop the dashboard before resetting memory (optional):

```powershell
Remove-Item .\data\agent\ui-memory.json -ErrorAction SilentlyContinue
```

`npm test` includes deterministic DOM-observer and memory tests.
`npm run test:ui` is an optional real-Chrome fixture test that uses
Playwright from PROJECT_ROOT and an intercepted synthetic HTML page
(no WhatsApp account or external requests). It requires installed Chrome
or a browser executable at `AGENT_UI_TEST_BROWSER`. Live WhatsApp layout
testing is separate.

## Phase 4B: multi-layer experience memory

Enable the opt-in local SQLite memory manager. Node.js **22.13+** is
required for this optional feature (Node.js 24 LTS recommended). The
existing agent without memory retains its earlier Node.js requirement.
No additional npm package or hosted database is required.

```powershell
node -v
$env:AGENT_ENABLE_MEMORY="true"
$env:AGENT_ENABLE_WHATSAPP_SELF_HEALING="true"
$env:AGENT_ENABLE_WHATSAPP_MANAGEMENT="true"
$env:AGENT_ENABLE_WHATSAPP_GROUP_MEMBERS="true"
npm run dashboard
```

Open the **Agent memory** panel to inspect task counts, learned workflows
with verified checkpoints, recent error categories and learned tool
experience. Save a preferred answer language if desired.

| Layer | Stored experience |
| --- | --- |
| Selector | The existing separate local UI descriptor memory (`ui-memory.json`) |
| Task | Bounded task outcomes, recognized tools, and verified host checkpoints |
| Conversation | Latest structured turn summaries, not full conversation transcripts |
| Workflow | Actual successful tool sequences and host-confirmed navigation/verification checkpoints, with success counts |
| Error | Allowlisted failure categories, occurrence counts, fixed recovery hints, and whether a later run succeeded |
| Knowledge | Observed tool outcomes and explicitly chosen language/group-context preferences |

The new records are kept in `data/agent/memory.sqlite` (private local
state, ignored by Git). Retention is bounded to 250 task records, 30 turn
summaries, and 100 distinct successful recipes. Error and tool experience
are limited to known tools/categories. Each new task retrieves a bounded
summary of relevant prior experience and supplies it as **data** to the
configured AI provider. Historical workflow entries guide planning but
are never executed or treated as permission. Failed/unverified/denied
runs do not become successful workflows; later successes are observations,
not proof that a particular fix caused them.

Conversation continuity: the **Remember the name of the last verified
group** setting is off by default. If explicitly enabled, the exact
non-sensitive group name from a successfully verified, user-requested
group action can be retained. On a later explicit request such as
“Add one consenting member to the same group”, the remembered name is
included in provider context; initial and final action approvals still
apply. If there is no supplied or remembered target, the host asks for
the exact group name. Disable the setting to forget that name. Names with
contact-like data or unsupported punctuation are not memorized. Do not use
the setting for confidential group names.

The memory never stores raw prompts, AI replies, chats, phone numbers,
contacts, invite URLs, approval contents, group descriptions or private
source excerpts. Legacy local draft storage and selector memory remain
separate. **Clear experience memory** in the dashboard deletes SQLite
experience and preferences after confirmation (it does not delete legacy
task history, drafts or the separate selector file). Settings and deletion
are local dashboard actions, not model-accessible tools.

`npm test` includes SQLite persistence, privacy, workflow checkpoints,
fresh authorization, memory retrieval and dashboard access tests. On
older Node versions only the optional memory tests are skipped; the
memory feature itself refuses to start if SQLite support is unavailable.

## Tool registry

| Tool | Effect | Approval |
| --- | --- | --- |
| project_inventory | Recognized source file names | No |
| whatsapp_readiness | Checks known script presence; not live connectivity | No |
| create_whatsapp_group (opt-in) | Interactive group creation; user selects consenting participants | Twice |
| inspect_whatsapp_group (opt-in) | Exact selected group and invite control availability | Yes |
| get_whatsapp_group_invite_link (opt-in) | Local-only invite URL for an authorized existing group; no reset or send | Twice |
| update_whatsapp_group_description (separate opt-in) | Exact authorized replacement description; save once and verify | Twice |
| add_whatsapp_group_member (separate opt-in) | One opted-in member selected manually or by exact local input; click once and verify count | Twice |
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

- By default the agent is limited to planning and local workflows. With
  explicit opt-in it can open the interactive group wizard and group info
  or authorized invite-link screen described above; a separate opt-in enables
  the single, approved description edit workflow or one-member addition.
  It never automatically selects or extracts contacts, reads private group
  messages, bulk-adds members, sends messages, invokes arbitrary shell
  commands, edits source files or publishes listings.
- The old bulk automation code remains disconnected from live actions.
  Participant selection and opt-in confirmation remain the user's responsibility.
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
