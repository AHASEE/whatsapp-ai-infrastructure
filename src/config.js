
const path = require("path");
const fs = require("fs");

const ASSISTANT_DIR = path.resolve(__dirname, "..");

const PROJECT_ROOT = path.resolve(
  process.env.PROJECT_ROOT || path.dirname(ASSISTANT_DIR)
);

const DATA_DIR = path.join(ASSISTANT_DIR, "data");
const PROPOSALS_DIR = path.join(DATA_DIR, "proposals");
const BACKUPS_DIR = path.join(DATA_DIR, "backups");
const LOGS_DIR = path.join(DATA_DIR, "logs");

for (const dir of [DATA_DIR, PROPOSALS_DIR, BACKUPS_DIR, LOGS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

const PROVIDER = (process.env.AI_PROVIDER || "gemini").toLowerCase();

module.exports = {
  ASSISTANT_DIR,
  PROJECT_ROOT,
  DATA_DIR,
  PROPOSALS_DIR,
  BACKUPS_DIR,
  LOGS_DIR,
  INDEX_PATH: path.join(DATA_DIR, "index.json"),
  CONTEXT_PATH: path.join(DATA_DIR, "project-context.md"),
  PROVIDER,
  MODEL: PROVIDER === "gemini"
    ? process.env.GEMINI_MODEL || "gemini-2.5-flash"
    : process.env.GROQ_MODEL || "openai/gpt-oss-20b",
  MAX_CONTEXT_CHARS: Number(process.env.MAX_CONTEXT_CHARS || 45000)
};
