"use strict";
// Shared denylist for legacy indexing and proposal paths.
// This is defense in depth; only the new agent uses a fixed source allowlist.
const PRIVATE_DIRS=new Set(["node_modules",".git","wa-session","wa-profile","chrome-profile","sessions","session","auth_info","screenshots"]);
const PRIVATE_FILES=new Set(["credentials.json","token.json","google-credentials.json","service-account.json","group-members.json","group-consent.json","messages.json","dealers.json","added-to-group.json","contacts-done.json","contacts-skipped.json","dom-dump.txt","group-members.csv","debug-elements.txt"]);
function protectedRelative(relative){
  const segments=String(relative).toLowerCase().split(/[\\/]+/);
  return segments.some((segment,index)=>
    PRIVATE_DIRS.has(segment)||PRIVATE_FILES.has(segment)||segment.startsWith(".env")||
    /^(debug-|error-).+\.(json|txt|png)$/.test(segment)||
    (segment==="data"&&["agent","proposals","backups","logs","index.json","project-context.md"].includes(segments[index+1]))
  );
}
module.exports={protectedRelative};
