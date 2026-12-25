"use strict";

const { setTimeout: delay } = require("node:timers/promises");
const { groupArgs, createManagementSession } = require("./whatsapp-group");

const INSPECT = "inspect_whatsapp_group";
const INVITE = "get_whatsapp_group_invite_link";
const ORIGIN = "https://web.whatsapp.com";
const USER_TIMEOUT = 300000;
const INVITE_URL = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{10,64}(?:\?mode=[A-Za-z0-9_-]{1,32})?$/;
const INVITE_HEADING = /^(?:Invite link|Invite via link|Invite to group via link)$/i;

const DIAGNOSTICS = Object.freeze({
  OPEN: "WhatsApp Web could not be opened. Check Chrome, Playwright and your local profile.",
  GROUP_SELECTION: "The exact group header and Group info panel were not detected. Open your intended group and click its name in WhatsApp.",
  GROUP_CHANGED: "The active group or its info panel changed. No invite link was read.",
  INVITE_PANEL: "The invite screen was not confirmed. Check that you are authorized to manage this group and that its Invite via link screen is open.",
  INVITE_LINK: "A single valid WhatsApp invite URL could not be confirmed within the invite screen.",
  APPROVAL: "The separate invite-link approval was not granted."
});
class ManagementError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function checkAbort(signal) {
  if (signal?.aborted) throw new Error("Cancelled");
}
function result(status, message) {
  return { status, message };
}
function normalizeInvite(value) {
  if (typeof value !== "string" || value.length > 160 || !INVITE_URL.test(value.trim())) return null;
  return value.trim().split("?")[0];
}

async function runManagement({ action, groupName, ui, signal, requestApproval, onProgress=()=>{} }) {
  let stage = "OPEN";
  try {
    checkAbort(signal);
    onProgress("Opening your authorized WhatsApp Web session. Scan the QR code if needed.");
    await ui.open(signal);
    checkAbort(signal);
    stage = "GROUP_SELECTION";
    onProgress("In WhatsApp, manually select the intended existing group named " + groupName +
      ", then click its name/header to open Group info. Check that it is the correct group. No chat or participant data will be collected.");
    const info = await ui.waitForGroup(groupName, signal, onProgress);
    checkAbort(signal);
    if (action === INSPECT) {
      return result("completed", "Confirmed the exact active group header and Group info for " + groupName +
        ". Invite via link control was " + (info.inviteAvailable ? "visible" : "not uniquely visible") +
        ". No private messages, contacts or member list were read. No group settings were changed.");
    }
    if (action !== INVITE) throw new ManagementError("GROUP_CHANGED");
    stage = "APPROVAL";
    onProgress("Review the exact group in WhatsApp. Return to the dashboard for the separate invite-link approval.");
    const allowed = await requestApproval({
      name: INVITE,
      arguments: {groupName, action:"view_group_invite_link", output:"local_only"},
      description:"Approve only if this is the intended group and you are authorized to manage its invite link. Opening the invite screen may expose or generate a join link. The link will be displayed locally, never sent to the AI provider, shared, reset or posted."
    });
    checkAbort(signal);
    if (allowed !== true) return result("denied","Invite-link approval was not granted. No invite link was read.");
    stage = "GROUP_CHANGED";
    await ui.checkGroup(groupName,signal);
    checkAbort(signal);
    stage = "INVITE_PANEL";
    const automatic = await ui.openInvite(groupName,signal);
    checkAbort(signal);
    onProgress(automatic
      ? "Checking the authorized invite-link screen. Do not click Send, Share or Reset link."
      : "In the currently verified group info, click Invite via link yourself. Do not click Send, Share or Reset link. The agent will read the link only from that invite screen.");
    stage = "INVITE_LINK";
    const link = normalizeInvite(await ui.readInvite(groupName,signal));
    checkAbort(signal);
    if (!link) throw new ManagementError("INVITE_LINK");
    // Terminal local-only output. The runtime stores only event metadata.
    return result("completed", "Invite link for " + groupName + " (local only):\n" + link +
      "\nShare only with intended, consenting recipients. No messages were sent and the link was not reset.");
  } catch (error) {
    if (signal?.aborted) return result("cancelled","Task cancelled. No messages or links were sent.");
    const code = error instanceof ManagementError && Object.hasOwn(DIAGNOSTICS,error.code) ? error.code : stage;
    return result("tool_error","WhatsApp [" + code + "]: " + DIAGNOSTICS[code] + " No links or messages were sent.");
  } finally {
    try { await ui.close(); } catch { /* No raw browser data in results. */ }
  }
}

async function oneVisible(locator) {
  return (await locator.count()) === 1 && await locator.isVisible();
}
function createManagementUI(options, sessionFactory=createManagementSession) {
  const session = sessionFactory(options);
  let page;
  const activeHeader = name => page.locator("#main header").getByText(name,{exact:true}).filter({visible:true});
  const infoHeading = () => page.getByText("Group info",{exact:true}).filter({visible:true});
  async function inviteControl() {
    const heading=infoHeading();
    if (!await oneVisible(heading)) return null;
    // Scope Invite via link to the info panel, not a matching chat message.
    const panel=heading.locator('xpath=ancestor::*[self::div or self::section or @role="dialog"][.//*[normalize-space(.)="Invite via link" or normalize-space(.)="Invite to group via link"]][1]').filter({visible:true});
    if (!await oneVisible(panel)) return null;
    const box=await panel.boundingBox({timeout:1000}).catch(()=>null);
    if (!box || box.width>900 || box.height>1200) return null;
    const control=panel.getByText(/^(?:Invite via link|Invite to group via link)$/i).filter({visible:true});
    return await oneVisible(control) ? control : null;
  }
  function checkOrigin(signal) {
    checkAbort(signal);
    if (!page || page.isClosed() || new URL(page.url()).origin !== ORIGIN) throw new ManagementError("GROUP_CHANGED");
  }
  async function waitFor(check,signal,code,timeout=USER_TIMEOUT) {
    const until=Date.now()+timeout;
    while(Date.now()<until) {
      checkOrigin(signal);
      const value=await check();
      if(value) return value;
      await delay(250,undefined,{signal});
    }
    throw new ManagementError(code);
  }
  async function sameGroup(name,signal) {
    checkOrigin(signal);
    if (!await oneVisible(activeHeader(name))) throw new ManagementError("GROUP_CHANGED");
  }
  async function checkGroup(name,signal) {
    await sameGroup(name,signal);
    if (!await oneVisible(infoHeading())) throw new ManagementError("GROUP_CHANGED");
  }
  async function invitePanel() {
    // Confirm the invite screen by its exact heading AND the Copy link
    // control shown in that screen. Never search chat content for URLs.
    const heading=page.getByText(INVITE_HEADING).filter({visible:true});
    const copy=page.getByText("Copy link",{exact:true}).filter({visible:true});
    let panel=page.locator('dialog, [role="dialog"], [aria-modal="true"]').filter({has:heading}).filter({has:copy}).filter({visible:true});
    if (!await panel.count()) {
      if (!await oneVisible(copy)) return null;
      panel=copy.locator('xpath=ancestor::*[self::div or self::section][.//*[normalize-space(.)="Invite link" or normalize-space(.)="Invite via link" or normalize-space(.)="Invite to group via link"]][1]').filter({visible:true});
      if (!await oneVisible(panel)) return null;
      const box=await panel.boundingBox({timeout:1000}).catch(()=>null);
      if (!box || box.width>900 || box.height>1200) return null;
    }
    if (!await oneVisible(panel)) return null;
    if (!await oneVisible(panel.getByText(INVITE_HEADING).filter({visible:true})) ||
        !await oneVisible(panel.getByText("Copy link",{exact:true}).filter({visible:true}))) return null;
    return panel;
  }
  return {
    async open(signal) {
      await session.open(signal);
      page=session.page();
    },
    async waitForGroup(name,signal,onProgress) {
      await waitFor(async()=>{
        await session.dismissReleaseNotes(signal,onProgress);
        return await oneVisible(activeHeader(name)) && await oneVisible(infoHeading());
      },signal,"GROUP_SELECTION");
      await checkGroup(name,signal);
      return {inviteAvailable:!!(await inviteControl())};
    },
    checkGroup,
    async openInvite(name,signal) {
      await checkGroup(name,signal);
      const control=await inviteControl();
      if (!control) return false;
      // Exactly one navigation click; never reset, send or share a link.
      try {
        checkOrigin(signal);
        await control.click({timeout:4000});
        return true;
      } catch {
        await sameGroup(name,signal);
        return false;
      }
    },
    async readInvite(name,signal) {
      const panel = await waitFor(async()=>{
        await sameGroup(name,signal);
        return invitePanel();
      },signal,"INVITE_PANEL");
      // Read only the designated URL within the verified invite panel, not
      // the clipboard, entire DOM, chats, group description or member names.
      await sameGroup(name,signal);
      const anchors=panel.locator('a[href^="https://chat.whatsapp.com/"]').filter({visible:true});
      if (await anchors.count()) {
        if (!await oneVisible(anchors)) throw new ManagementError("INVITE_LINK");
        const url=normalizeInvite(await anchors.getAttribute("href",{timeout:3000}));
        if (!url) throw new ManagementError("INVITE_LINK");
        await sameGroup(name,signal);
        return url;
      }
      const textLink=panel.getByText(INVITE_URL).filter({visible:true});
      if (!await oneVisible(textLink)) throw new ManagementError("INVITE_LINK");
      const url=normalizeInvite(await textLink.textContent({timeout:3000}));
      if (!url) throw new ManagementError("INVITE_LINK");
      await sameGroup(name,signal);
      return url;
    },
    async close() { await session.close(); }
  };
}

function createManagementRunner({whatsappRoot,profileDir,uiFactory=createManagementUI}) {
  return (action,args,host) => runManagement({action,...args,...host,ui:uiFactory({whatsappRoot,profileDir})});
}

function addManagementTools(registry,runner) {
  if(typeof runner!=="function") return;
  for(const [name,description,approvalMessage] of [
    [INSPECT,"Verify an existing manually selected WhatsApp group's exact name and Group info. Report whether the invite control is visible, without reading members, contacts, descriptions or messages.",
      "Open WhatsApp Web and inspect only the intended group's exact header and invite-control availability. Select the group manually."],
    [INVITE,"Obtain the invite link of an existing group the user is authorized to manage. User selects the group, confirms it twice; the link is returned locally in a terminal result and never shared or reset.",
      "Open WhatsApp Web for the exact authorized group. Select it manually. A separate approval is required before opening and reading the invite link."]
  ]) {
    registry[name]={
      description, schema:{groupName:"exact user-requested existing group name, 1–80 characters; no contact details"},
      requiresApproval:true,approvalMessage,validate:groupArgs,terminal:true,
      execute:(args,host)=>runner(name,args,host)
    };
  }
}
module.exports={INSPECT,INVITE,normalizeInvite,runManagement,createManagementRunner,createManagementUI,addManagementTools};
