const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { protectedRelative } = require("./private-paths");
const {
  PROJECT_ROOT, PROPOSALS_DIR, BACKUPS_DIR
} = require("./config");

function safeTarget(relativePath) {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error("Use a relative path inside the project.");
  }
  const target = path.resolve(PROJECT_ROOT, relativePath);
  const rel = path.relative(PROJECT_ROOT, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Path is outside the project.");
  }
  const forbidden = /(^|[\\/])(\.env[^\\/]*|node_modules|\.git|wa-profile|sessions|screenshots)([\\/]|$)/i;
  if (forbidden.test(rel) || protectedRelative(rel)) throw new Error("This path is protected.");
  let current = PROJECT_ROOT;
  for (const segment of rel.split(path.sep)) {
    current = path.join(current, segment);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error("Symlinks are not permitted.");
  }
  return target;
}

function saveProposal(relativePath, content, explanation) {
  const target = safeTarget(relativePath);
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error("V1 only proposes changes to existing files.");
  }
  const id = crypto.randomBytes(4).toString("hex");
  const proposal = {
    id, relativePath: path.relative(PROJECT_ROOT, target).split(path.sep).join("/"),
    explanation, content, createdAt: new Date().toISOString(), status: "pending"
  };
  fs.writeFileSync(path.join(PROPOSALS_DIR, `${id}.json`), JSON.stringify(proposal, null, 2));
  return proposal;
}

function listProposals() {
  return fs.readdirSync(PROPOSALS_DIR)
    .filter(f => f.endsWith(".json"))
    .map(f => {
      try { return JSON.parse(fs.readFileSync(path.join(PROPOSALS_DIR, f), "utf8")); }
      catch { return null; }
    }).filter(Boolean);
}

function applyProposal(id) {
  if (!/^[a-f0-9]{8}$/i.test(id)) throw new Error("Invalid proposal ID.");
  const proposalPath = path.join(PROPOSALS_DIR, `${id}.json`);
  if (!fs.existsSync(proposalPath)) throw new Error("Proposal not found.");
  const proposal = JSON.parse(fs.readFileSync(proposalPath, "utf8"));
  if (proposal.status !== "pending") throw new Error("Proposal is not pending.");

  const target = safeTarget(proposal.relativePath);
  if (!fs.existsSync(target)) throw new Error("Target file no longer exists.");

  const backupName = `${Date.now()}-${proposal.relativePath.replace(/[\\/]/g, "__")}.bak`;
  fs.copyFileSync(target, path.join(BACKUPS_DIR, backupName));
  fs.writeFileSync(target, proposal.content, "utf8");

  proposal.status = "applied";
  proposal.appliedAt = new Date().toISOString();
  proposal.backup = backupName;
  fs.writeFileSync(proposalPath, JSON.stringify(proposal, null, 2));
  return { proposal, backupName };
}

module.exports = { saveProposal, listProposals, applyProposal, safeTarget };
