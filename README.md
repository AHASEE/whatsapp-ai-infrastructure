# WhatsApp Project AI Coding Assistant

A local terminal coding assistant powered by Groq. It reads the existing project, answers questions about it, and creates file-change proposals. **It never writes source changes until you explicitly approve a proposal.**

## Install in your existing project without replacing it

1. Extract this folder as `D:\code\data_sc\ai-assistant`.
2. Open PowerShell:
   ```powershell
   cd D:\code\data_sc\ai-assistant
   npm install
   Copy-Item .env.example .env
   notepad .env
   ```
3. Put your Groq API key in `.env`. Never paste the key into chat or commit `.env`.
4. Start:
   ```powershell
   npm start
   ```

The project root defaults to `D:\code\data_sc` because the assistant is inside that folder. You can override it with `PROJECT_ROOT` in `.env`.

## Commands inside the assistant

- `/scan` — re-index readable project source files.
- `/ask your question` — ask about the indexed project.
- `/propose path/to/file.js` — ask Groq to propose a complete replacement for one existing file.
- `/apply proposal-id` — show the proposal and ask for explicit `APPLY` confirmation; then back up and write the file.
- `/proposals` — list pending proposals.
- `/help` — show commands.
- `/exit` — exit.

For safety, V1 proposals are limited to **one existing file at a time**. New files, deletions, shell commands, dependency installation and multi-file changes are not automated. Make a Git commit before approving significant edits.

## Notes

- Uses Groq's OpenAI-compatible Chat Completions endpoint.
- Default model is configurable with `GROQ_MODEL`. If Groq retires or changes model availability, set a currently available chat model in `.env`.
- The scanner skips `.env`, credentials, browser profiles, WhatsApp sessions, `node_modules`, build folders and binary files.
- The assistant does not train a new model. It builds project context from your files and sends relevant excerpts to Groq per request.
