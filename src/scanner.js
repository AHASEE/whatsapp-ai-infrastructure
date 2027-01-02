const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { protectedRelative } = require("./private-paths");
const {
  PROJECT_ROOT, ASSISTANT_DIR, INDEX_PATH, CONTEXT_PATH, MAX_CONTEXT_CHARS
} = require("./config");

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".next", "dist", "build", "coverage",
  ".expo", ".vercel", ".turbo", "wa-profile", "chrome-profile",
  "sessions", "session", "auth_info", "screenshots", "playwright-report",
  "test-results", "vendor", "android", "ios"
]);
const SKIP_FILES = new Set([
  ".env", ".env.local", ".env.production", "credentials.json",
  "token.json", "google-credentials.json", "service-account.json"
]);
const ALLOWED_EXT = new Set([
  ".js", ".cjs", ".mjs", ".jsx", ".ts", ".tsx", ".json",
  ".md", ".txt", ".html", ".css", ".scss", ".yml", ".yaml",
  ".prisma", ".sql", ".ps1", ".bat"
]);

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return out; }

  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".gitignore") continue;
    if (SKIP_DIRS.has(entry.name) || SKIP_FILES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(PROJECT_ROOT, full);
    if (protectedRelative(rel) || path.relative(ASSISTANT_DIR, full) === "") continue;
    if (full.startsWith(path.join(PROJECT_ROOT, "ai-assistant") + path.sep)) continue;
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && ALLOWED_EXT.has(path.extname(entry.name).toLowerCase())) {
      try {
        const stat = fs.statSync(full);
        if (stat.size <= 180_000) out.push(full);
      } catch {}
    }
  }
  return out;
}

function scanProject() {
  const files = walk(PROJECT_ROOT);
  const records = [];
  const snippets = [];
  let totalChars = 0;

  for (const full of files) {
    const rel = path.relative(PROJECT_ROOT, full).split(path.sep).join("/");
    try {
      const content = fs.readFileSync(full, "utf8");
      if (content.includes("\u0000")) continue;
      const record = {
        path: rel,
        size: Buffer.byteLength(content),
        hash: crypto.createHash("sha256").update(content).digest("hex")
      };
      records.push(record);

      const block = `\n\n===== FILE: ${rel} =====\n${content.slice(0, 12000)}`;
      if (totalChars + block.length <= MAX_CONTEXT_CHARS) {
        snippets.push(block);
        totalChars += block.length;
      }
    } catch {}
  }

  const index = {
    scannedAt: new Date().toISOString(),
    projectRoot: PROJECT_ROOT,
    fileCount: records.length,
    files: records
  };

  fs.writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2));
  fs.writeFileSync(
    CONTEXT_PATH,
    `# Project context\n\nRoot: ${PROJECT_ROOT}\nScanned: ${index.scannedAt}\nFiles indexed: ${records.length}\n${snippets.join("\n")}`
  );

  return index;
}

function loadContext() {
  try { return fs.readFileSync(CONTEXT_PATH, "utf8"); }
  catch { return ""; }
}

module.exports = { scanProject, loadContext };
