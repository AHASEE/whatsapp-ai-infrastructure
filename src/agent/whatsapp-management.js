"use strict";

const { setTimeout: delay } = require("node:timers/promises");
const { groupArgs, createManagementSession } = require("./whatsapp-group");
const { DESCRIPTION,descriptionArgs,runDescriptionUpdate,createDescriptionControls } = require("./whatsapp-description");

const {createUIRecovery}=require("./ui-learning");
const { ADD_MEMBER,runMemberAddition,createMemberControls } = require("./whatsapp-members");

const INSPECT = "inspect_whatsapp_group";
const INVITE = "get_whatsapp_group_invite_link";
const ORIGIN = "https://web.whatsapp.com";
const USER_TIMEOUT = 300000;
const INVITE_URL = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{10,64}(?:\?mode=[A-Za-z0-9_-]{1,32})?$/;
const INVITE_HEADING = /^(?:Invite link|Invite via link|Invite to group via link)$/i;

const DIAGNOSTICS = Object.freeze({
  OPEN: "WhatsApp Web could not be opened. Check Chrome, Playwright and your local profile.",
  GROUP_SELECTION: "The exact group header and Group info panel were not detected. Open your intended group and click its name in WhatsApp.",
  SEARCH_FIELD: "The main WhatsApp chat search field was not uniquely visible.",
  SEARCH_RESULTS: "A unique exact search result was not found.",
  SEARCH_AMBIGUOUS: "Several visible search results match the exact group name.",
  SEARCH_CHANGED: "The main chat search field changed during the search.",
  SEARCH_EMPTY: "WhatsApp did not retain the requested group name after text entry.",
  SEARCH_REPLACED: "The main chat search field could not be confirmed after text entry.",
  GROUP_HEADER: "The exact group header could not be confirmed after opening the search result.",
  GROUP_INFO_CONTROL: "The group title was visible, but its Group info control was ambiguous.",
  GROUP_INFO_CLICK: "The verified group title control could not be clicked safely.",
  GROUP_INFO: "Group info did not open or the visible chat is not a group.",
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

async function runManagement({ action, groupName, description, ui, signal, requestApproval, onProgress=()=>{}, onCheckpoint=()=>{}, localMember=null }) {
  if(action===ADD_MEMBER)return runMemberAddition({groupName,ui,signal,requestApproval,onProgress,onCheckpoint,localMember});
  if(action===DESCRIPTION)return runDescriptionUpdate({groupName,description,ui,signal,requestApproval,onProgress,onCheckpoint});
  let stage = "OPEN";
  try {
    checkAbort(signal);
    onProgress("Opening your authorized WhatsApp Web session. Scan the QR code if needed.");
    await ui.open(signal);
    checkAbort(signal);
    onCheckpoint("browser_opened");
    stage = "GROUP_SELECTION";
    onProgress("Searching WhatsApp for the exact existing group named " + groupName +
      (action===INVITE?" and finding its Group info or dedicated invite control.":" and opening Group info.")+
      " If navigation is ambiguous, the dashboard will request your help. No chat or participant data will be collected.");
    const info = await ui.waitForGroup(groupName, signal, onProgress,action);
    checkAbort(signal);
    onCheckpoint("exact_group_context_confirmed");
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
    onCheckpoint("invite_access_approved");
    stage = "INVITE_PANEL";
    const automatic = await ui.openInvite(groupName,signal);
    checkAbort(signal);
    onProgress(automatic
      ? "Checking the authorized invite-link screen. Do not click Send, Share or Reset link."
      : "In the currently verified group, click Invite via link yourself. Do not click Send, Share or Reset link. The agent will read the link only from that invite screen.");
    stage = "INVITE_LINK";
    const link = normalizeInvite(await ui.readInvite(groupName,signal));
    checkAbort(signal);
    if (!link) throw new ManagementError("INVITE_LINK");
    onCheckpoint("invite_link_verified_locally");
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
  let page,searchAnchor=null,searchBounds=null,groupContext="info",welcomeCheck="NOT_CHECKED",lastSearchDiscovery=null;
  const recovery=options.learningMemory?createUIRecovery({memory:options.learningMemory,checkOrigin}):null;
  const activeHeader = name => page.locator("#main header").getByText(name,{exact:true}).filter({visible:true});
  const infoHeading = () => page.getByText("Group info",{exact:true}).filter({visible:true});
  async function welcomeInviteControl() {
    // A newly created group's official welcome card may contain the
    // actual invite action directly in the active chat. Do not use a
    // matching message, arbitrary link or a button in another chat.
    const main=page.locator("#main");
    const heading=main.getByText("You created this group",{exact:true}).filter({visible:true});
    const explanation=main.getByText("Members can add people or invite them using a link.",{exact:true}).filter({visible:true});
    // Verify a welcome-card marker in the active group, but do not
    // depend on the card's wrapping divs or exact positioning.
    if(!await oneVisible(heading) && !await oneVisible(explanation)){
      welcomeCheck="WELCOME_MARKER_NOT_FOUND";
      return null;
    }
    // The user supplied the real native button. Its label is nested in
    // multiple spans and its SVG title is ic-link. Select the BUTTON
    // once, not each matching span, and never depend on hashed classes.
    // local-name() works for SVG elements in their own namespace.
    const control=main.locator('xpath=.//button[@type="button" and @aria-disabled="false" and not(@disabled) and .//span[normalize-space(.)="Invite to group via link"] and .//*[local-name()="svg"]/*[local-name()="title" and normalize-space(.)="ic-link"]]').filter({visible:true});
    const count=await control.count();
    if(count!==1){
      welcomeCheck=count===0?"WELCOME_BUTTON_NOT_FOUND":"WELCOME_BUTTON_AMBIGUOUS";
      return null;
    }
    if(!await control.isVisible() || !await control.isEnabled({timeout:1000}).catch(()=>false)){
      welcomeCheck="WELCOME_BUTTON_DISABLED";
      return null;
    }
    welcomeCheck="WELCOME_BUTTON_READY";
    return control;
  }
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
    if(groupContext==="welcome"){
      if(!await welcomeInviteControl())throw new ManagementError("GROUP_CHANGED");
    }else if (!await oneVisible(infoHeading())) throw new ManagementError("GROUP_CHANGED");
  }
  const SEARCH_LABEL = /^(?:search|search chats|search input textbox|search or start a new chat)$/i;
  const DISTINCT_SEARCH_LABEL = /^(?:search input textbox|search or start a new chat)$/i;
  async function findSearch(signal) {
    // Restrict the generic Search name to the main chat sidebar. Other
    // search fields (messages, group members, etc.) are not valid targets.
    const side=page.locator("#side");
    lastSearchDiscovery=null;
    if(recovery){
      const discovered=await recovery.discover("chat_search",side,signal);
      if(discovered?.ambiguous)throw new ManagementError("SEARCH_FIELD");
      if(discovered?.locator){
        lastSearchDiscovery=discovered;
        return discovered.locator;
      }
    }
    const precise=side.getByRole("textbox",{name:DISTINCT_SEARCH_LABEL})
      .or(side.getByRole("searchbox",{name:DISTINCT_SEARCH_LABEL}))
      .or(side.locator('[contenteditable="true"][aria-label="Search input textbox" i], [contenteditable="true"][title="Search input textbox" i], input[placeholder="Search or start a new chat" i]'))
      .filter({visible:true});
    if (await precise.count()) return await oneVisible(precise)?precise:null;
    const distinct=page.getByRole("textbox",{name:DISTINCT_SEARCH_LABEL})
      .or(page.getByRole("searchbox",{name:DISTINCT_SEARCH_LABEL}))
      .filter({visible:true});
    if (await distinct.count()) return await oneVisible(distinct)?distinct:null;
    const scoped=side.getByRole("textbox",{name:SEARCH_LABEL})
      .or(side.getByRole("searchbox",{name:SEARCH_LABEL})).filter({visible:true});
    if (await scoped.count()) return await oneVisible(scoped)?scoped:null;
    const known=side.locator('div[contenteditable="true"][data-tab="3"]').filter({visible:true});
    return await oneVisible(known)?known:null;
  }
  function exactResult(name) {
    // JSON-quoted string safely escapes quotes and backslashes for this CSS
    // string selector. groupArgs rejects control characters.
    return page.locator("#pane-side").locator('span[title=' + JSON.stringify(name) + ']').filter({visible:true});
  }
  // Read only an actual, connected, visible text editor. Keep this function
  // self-contained because Playwright executes it inside the browser.
  function editorValue(el) {
    if(!el.isConnected || !el.getClientRects().length) return null;
    const style=el.ownerDocument.defaultView.getComputedStyle(el);
    if(style.visibility!=="visible" || style.display==="none") return null;
    if(el.tagName==="INPUT" && /^(?:text|search)$/i.test(el.type)) return el.value;
    if(el.isContentEditable) return el.innerText??el.textContent;
    return null;
  }
  async function recoverFocusedSearch() {
    // Only after a known search field was filled: WhatsApp can remove
    // both its accessible label and the old data-tab attribute. A newly
    // focused editor in the same main-sidebar search location may be
    // identified without reading other editors or clicking coordinates.
    if(!searchBounds)return null;
    const focused=page.locator('#side :is(input:not([type]), input[type="text"], input[type="search"], [contenteditable="true"]):focus:not(#pane-side *)').filter({visible:true});
    if(!await oneVisible(focused))return null;
    const box=await focused.boundingBox({timeout:1000}).catch(()=>null);
    if(!box || Math.abs(box.x-searchBounds.x)>35 || Math.abs(box.y-searchBounds.y)>25 ||
      Math.abs(box.height-searchBounds.height)>25)return null;
    return focused;
  }
  async function searchState(name,signal) {
    checkOrigin(signal);
    // An ElementHandle keeps the identity of the actual editor even when
    // WhatsApp removes its accessible name after the first keystroke.
    // If it was detached, rediscover a named or verified focused editor.
    let search=null, value=null;
    if(searchAnchor){
      value=await searchAnchor.evaluate(editorValue).catch(()=>null);
    }
    if(typeof value!=="string"){
      search=await findSearch(signal) || await recoverFocusedSearch();
      if(!search || !await oneVisible(search))return {kind:"missing"};
      value=await search.evaluate(editorValue,undefined,{timeout:1000}).catch(()=>null);
    }else if(value===""){
      // The keyboard retry needs a fresh, recognized locator rather than
      // interacting with the stored handle or guessing a control.
      search=await findSearch(signal) || await recoverFocusedSearch();
      if(search)value=await search.evaluate(editorValue,undefined,{timeout:1000}).catch(()=>null);
    }
    if (typeof value!=="string") return {kind:"missing"};
    // Contenteditable can represent ordinary typed spaces as NBSPs.
    // This normalization is only for the search input, never group titles.
    const normalized=value.replace(/[\u200b\u200e\u200f\u2060\ufeff]/g,"").replace(/\u00a0/g," ").trim();
    return {kind:normalized===name.replace(/\u00a0/g," ")?"exact":normalized===""?"empty":"different",search};
  }
  async function settleSearch(name,signal) {
    // Allow React/contenteditable updates to settle. Only a continuously
    // empty field can qualify for one keyboard retry. Never overwrite a
    // different nonempty query or retry after an exact query was seen.
    const until=Date.now()+2000;
    let state,onlyEmpty=true,exact=0;
    do {
      state=await searchState(name,signal);
      if(state.kind==="different") throw new ManagementError("SEARCH_CHANGED");
      if(state.kind!=="empty") onlyEmpty=false;
      exact=state.kind==="exact"?exact+1:0;
      if(exact>=2) return {kind:"exact"};
      await delay(250,undefined,{signal});
    } while(Date.now()<until);
    if(state.kind==="empty" && onlyEmpty) return state;
    throw new ManagementError(state.kind==="missing"?"SEARCH_REPLACED":
      state.kind==="empty"?"SEARCH_EMPTY":"SEARCH_CHANGED");
  }
  async function confirmGroupContext(name,signal,action) {
    await sameGroup(name,signal);
    if(await oneVisible(infoHeading())){
      groupContext="info";
      return true;
    }
    if(action===INVITE && await welcomeInviteControl()){
      groupContext="welcome";
      return true;
    }
    return false;
  }
  async function dedicatedGroupInfoButton(name){
    // User-supplied WhatsApp header: the clickable Group info button is
    // a sibling overlay of the chat-title span, not a title ancestor.
    // Use the actual test IDs and exact label, never the neighboring
    // Search/Menu buttons or generated CSS classes.
    const container=page.locator('#main header[data-testid="conversation-header"] [data-testid="conversation-info-header"]').filter({visible:true});
    const count=await container.count();
    if(count===0)return null; // Older layout: use the existing safe path.
    if(count!==1 || !await oneVisible(container))throw new ManagementError("GROUP_INFO_CONTROL");
    const title=container.locator('[data-testid="conversation-info-header-chat-title"]')
      .and(container.getByText(name,{exact:true})).filter({visible:true});
    if(!await oneVisible(title))throw new ManagementError("GROUP_HEADER");
    const button=container.locator('button[data-testid="conversation-info-header-button"][type="button"][title="Group info"][aria-label="Group info"][aria-disabled="false"]').filter({visible:true});
    if(!await oneVisible(button)||!await button.isEnabled({timeout:1000}))throw new ManagementError("GROUP_INFO_CONTROL");
    return button;
  }
  async function clickDescriptionHeader(name,title,control,signal){
    // Try the semantic title control first, without dispatching a click.
    // If WhatsApp's title span is pointer-events:none, the exact title's
    // own hit-tested location on its enclosing header can be used instead.
    let actionable=false;
    try{await control.click({trial:true,timeout:1500});actionable=true;}catch{}
    await sameGroup(name,signal);
    checkOrigin(signal);
    if(actionable){
      await control.click({timeout:6000});
      return;
    }
    const header=page.locator("#main header").filter({visible:true});
    if(!await oneVisible(header))throw new ManagementError("GROUP_INFO_CONTROL");
    const position=await title.evaluate(el=>{
      const h=el.closest("#main header");
      if(!h||!el.isConnected)return null;
      const r=el.getBoundingClientRect(),hr=h.getBoundingClientRect();
      if(!r.width||!r.height||!hr.width||!hr.height)return null;
      const x=r.left+r.width/2,y=r.top+r.height/2;
      const hit=el.ownerDocument.elementFromPoint(x,y);
      // A different sibling, overlay or outside element is not permitted.
      if(!hit||!h.contains(hit)||!(el.contains(hit)||hit.contains(el)))return null;
      if(x<=hr.left||x>=hr.right||y<=hr.top||y>=hr.bottom)return null;
      return {x:x-hr.left-h.clientLeft,y:y-hr.top-h.clientTop};
    },undefined,{timeout:2000});
    if(!position)throw new ManagementError("GROUP_INFO_CLICK");
    await sameGroup(name,signal);
    checkOrigin(signal);
    await header.click({position,timeout:6000});
  }
  async function autoOpenGroup(name,signal,onProgress,action) {
    onProgress("Waiting for WhatsApp login and the main chat search field."+(recovery?" Local UI recovery is enabled.":""));
    // First wait for login, an already-open intended chat, or the exact
    // main search field. QR login remains a user action if required.
    await waitFor(async()=>{
      await session.dismissReleaseNotes(signal,onProgress);
      return await oneVisible(activeHeader(name)) || !!(await findSearch(signal));
    },signal,"SEARCH_FIELD",60000);
    if (!await oneVisible(activeHeader(name))) {
      const search=await findSearch(signal);
      if (!search) throw new ManagementError("SEARCH_FIELD");
      const learnedSearch=lastSearchDiscovery;
      onProgress("Entering the exact group name in the main WhatsApp chat search."+
        (learnedSearch?" UI "+learnedSearch.source+" matched the search field.":""));
      checkOrigin(signal);
      searchBounds=await search.boundingBox({timeout:2000}).catch(()=>null);
      searchAnchor=await search.elementHandle({timeout:2000});
      try {
        // Use the pinned editor for the initial fill too, so a selector
        // that loses its name mid-action cannot retarget another field.
        await searchAnchor.fill(name,{timeout:4000});
        const settled=await settleSearch(name,signal);
        if(settled.kind==="empty"){
          // Some contenteditable search implementations ignore synthetic
          // fill input. Retry once using real keyboard events, only if the
          // fresh main search field is still uniquely visible and empty.
          const fresh=await searchState(name,signal);
          if(fresh.kind!=="empty" || !fresh.search) throw new ManagementError("SEARCH_CHANGED");
          onProgress("WhatsApp did not retain the search text. Retrying once with keyboard input.");
          checkOrigin(signal);
          await fresh.search.pressSequentially(name,{delay:40,timeout:10000});
          const retry=await settleSearch(name,signal);
          if(retry.kind!=="exact") throw new ManagementError("SEARCH_EMPTY");
        }
        const match=exactResult(name);
        // Wait for the results to settle. A changing/duplicate result must
        // never be resolved with first(), Enter, fuzzy matching or force-click.
        let stable=0,unconfirmedSince=null;
        await waitFor(async()=>{
          const state=await searchState(name,signal);
          if(state.kind==="different") throw new ManagementError("SEARCH_CHANGED");
          if(state.kind!=="exact"){
            stable=0;
            unconfirmedSince??=Date.now();
            if(Date.now()-unconfirmedSince>=2000) throw new ManagementError(state.kind==="missing"?"SEARCH_REPLACED":"SEARCH_EMPTY");
            return false;
          }
          unconfirmedSince=null;
          const count=await match.count();
          if (count>1) throw new ManagementError("SEARCH_AMBIGUOUS");
          stable=count===1&&await match.isVisible()?stable+1:0;
          return stable>=3;
        },signal,"SEARCH_RESULTS",15000);
        checkOrigin(signal);
        if ((await searchState(name,signal)).kind!=="exact") throw new ManagementError("SEARCH_CHANGED");
        if (!await oneVisible(match)) throw new ManagementError("SEARCH_AMBIGUOUS");
        onProgress("Opening the uniquely matched existing chat.");
        await match.click({timeout:4000});
        await waitFor(()=>oneVisible(activeHeader(name)),signal,"GROUP_HEADER",15000);
        if(learnedSearch&&recovery){
          if(recovery.verified("chat_search",learnedSearch.descriptor))onProgress("Exact chat opened. Verified search locator recorded locally.");
        }
      }finally{
        await searchAnchor.dispose().catch(()=>{});
        searchAnchor=null;
        searchBounds=null;
      }
    }
    let contextReady=await confirmGroupContext(name,signal,action);
    if(!contextReady && action===INVITE){
      // The active header can render earlier than the new-group card.
      // Give the dedicated button a bounded chance to appear before
      // attempting the alternative Group info navigation.
      try{
        contextReady=await waitFor(()=>confirmGroupContext(name,signal,action),signal,"GROUP_INFO",2500);
      }catch(error){
        if(!(error instanceof ManagementError && error.code==="GROUP_INFO"))throw error;
      }
    }
    if (!contextReady) {
      const title=activeHeader(name);
      if (!await oneVisible(title)) throw new ManagementError("GROUP_HEADER");
      // Recovery is scoped to the verified active conversation header.
      // A unique semantic candidate is pinned and clicked at most once.
      const header=page.locator("#main header").filter({visible:true});
      const learned=recovery?await recovery.discover("group_info",header,signal):null;
      if(learned?.ambiguous)throw new ManagementError("GROUP_INFO_CONTROL");
      if(learned?.locator){
        onProgress("Opening Group info using UI "+learned.source+".");
        try{
          await recovery.clickNavigation("group_info",header,learned,signal,()=>sameGroup(name,signal));
        }catch{/* A navigation click may have landed; check the destination, never repeat. */}
        try{
          await waitFor(async()=>await confirmGroupContext(name,signal,action)&&groupContext==="info",signal,"GROUP_INFO",10000);
          if(recovery.verified("group_info",learned.descriptor))onProgress("Group info verified; navigation locator recorded locally.");
          await checkGroup(name,signal);
          return;
        }catch(error){
          if(!signal?.aborted)recovery.failed("group_info",learned.descriptor);
          throw error;
        }
      }
      const dedicated=await dedicatedGroupInfoButton(name);
      let control=dedicated;
      if(!control){
        // Older layouts may use a semantic title ancestor instead.
        const button=title.locator('xpath=ancestor::*[self::button or @role="button"][ancestor::header][1]').filter({visible:true});
        const count=await button.count();
        if(count>1)throw new ManagementError("GROUP_INFO_CONTROL");
        control=count===1?button:title;
      }
      if(!await oneVisible(control))throw new ManagementError("GROUP_INFO_CONTROL");
      checkOrigin(signal);
      onProgress("Opening Group info for the matched group.");
      try{
        await sameGroup(name,signal);
        if(dedicated)await dedicated.click({timeout:6000});
        else if(action===DESCRIPTION||action===ADD_MEMBER)await clickDescriptionHeader(name,title,control,signal);
        else await control.click({timeout:6000});
      }catch{
        // A click may already have opened the panel before the element
        // detached; do not blindly click a second time.
        checkOrigin(signal);
        if(!await confirmGroupContext(name,signal,action))throw new ManagementError("GROUP_INFO_CLICK");
      }
      await waitFor(async()=>{
        return confirmGroupContext(name,signal,action);
      },signal,"GROUP_INFO",15000);
    }
    if(groupContext==="welcome")onProgress("The exact group is open and its dedicated invite button is visible. Waiting for your separate approval.");
    await checkGroup(name,signal);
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
    async waitForGroup(name,signal,onProgress,action=INSPECT) {
      groupContext="info";
      welcomeCheck="NOT_CHECKED";
      try {
        await autoOpenGroup(name,signal,onProgress,action);
      } catch(error) {
        checkOrigin(signal);
        // Recover from a navigation action reporting an error after the
        // intended group/card was actually opened.
        if(await oneVisible(activeHeader(name)) && await confirmGroupContext(name,signal,action)){
          await checkGroup(name,signal);
          return {inviteAvailable:action===DESCRIPTION||action===ADD_MEMBER?false:!!(await (groupContext==="welcome"?welcomeInviteControl():inviteControl()))};
        }
        const code=error instanceof ManagementError&&Object.hasOwn(DIAGNOSTICS,error.code)?error.code:"GROUP_SELECTION";
        onProgress("Automatic group navigation paused ["+code+"]. "+DIAGNOSTICS[code]+
          (action===INVITE?" Direct invite check: "+welcomeCheck+".":"")+
          " In WhatsApp, select the intended group yourself and click its name/header to open Group info. Waiting for the exact group.");
        let teaching=null,armed=false,verified=false;
        try{
          await waitFor(async()=>{
            await session.dismissReleaseNotes(signal,onProgress);
            if(!await oneVisible(activeHeader(name))){
              if(teaching){await teaching.finish(false);teaching=null;}
              return false;
            }
            if(await confirmGroupContext(name,signal,action)){
              verified=groupContext==="info";
              return true;
            }
            if(recovery&&!armed){
              armed=true;
              teaching=await recovery.teach("group_info",page.locator("#main header").filter({visible:true}),signal).catch(()=>null);
              if(teaching)onProgress("Learning mode: click the intended group's Group info control in WhatsApp. Only a recognized control and verified result can be remembered.");
            }
            return false;
          },signal,"GROUP_SELECTION");
        }finally{
          if(teaching&&await teaching.finish(verified))onProgress("Learned the manually demonstrated Group info navigation.");
        }
      }
      await checkGroup(name,signal);
      return {inviteAvailable:action===DESCRIPTION||action===ADD_MEMBER?false:!!(await (groupContext==="welcome"?welcomeInviteControl():inviteControl()))};
    },
    checkGroup,
    async openInvite(name,signal) {
      await checkGroup(name,signal);
      const control=groupContext === "welcome"?await welcomeInviteControl():await inviteControl();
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
    ...createMemberControls({getPage:()=>page,sameGroup,checkGroup,checkOrigin,infoHeading,oneVisible,recovery}),
    ...createDescriptionControls({getPage:()=>page,sameGroup,checkGroup,checkOrigin,infoHeading,oneVisible,recovery}),
    async close() { await session.close(); }
  };
}

function createManagementRunner({whatsappRoot,profileDir,learningMemory,uiFactory=createManagementUI}) {
  return (action,args,host) => runManagement({action,...args,...host,ui:uiFactory({whatsappRoot,profileDir,learningMemory})});
}

function addManagementTools(registry,runner,enableGroupDescription=false,enableGroupMembers=false) {
  if(typeof runner!=="function") return;
  for(const [name,description,approvalMessage] of [
    [INSPECT,"Find an existing WhatsApp group by the exact user-requested name, open a unique match and verify Group info. Report whether the invite control is visible, without reading members, contacts, descriptions or messages.",
      "Open WhatsApp Web, search only for the exact intended group name, open a unique match and verify Group info. Manual selection is requested if navigation is ambiguous."],
    [INVITE,"Obtain the invite link of an existing group the user is authorized to manage. Search for the exact group name, open a unique match and verify Group info or the dedicated new-group welcome invite control; the user confirms the intended group before invite access; the link is returned locally in a terminal result and never shared or reset.",
      "Open WhatsApp Web and search for the exact authorized group name. Open only a unique match and verify Group info or the dedicated welcome invite control, or ask you to select it manually if ambiguous. A separate approval is required before opening and reading the invite link."]
  ]) {
    registry[name]={
      description, schema:{groupName:"exact user-requested existing group name, 1–80 characters; no contact details"},
      requiresApproval:true,approvalMessage,validate:groupArgs,terminal:true,
      execute:(args,host)=>runner(name,args,host)
    };
  }
  if(enableGroupMembers===true){
    registry[ADD_MEMBER]={
      description:"Add exactly one consenting person to an exact existing group the user is authorized to manage. The person is manually selected locally or selected by the host using an explicitly supplied local-only exact contact name; a separate final approval is required before a single Add click. Verify only the numeric group member count, never read or collect contact lists or messages. Terminal, no retry.",
      schema:{groupName:"exact user-requested existing group name, 1–80 characters; no contact details"},
      requiresApproval:true,
      approvalMessage:"Open the exact existing group and its local Add members picker. Select exactly one person who explicitly agreed to join. A separate approval is required before the agent clicks Add.",
      validate:groupArgs,terminal:true,
      execute:(args,host)=>runner(ADD_MEMBER,args,host)
    };
  }
  if(enableGroupDescription===true){
    registry[DESCRIPTION]={
      description:"Replace only the plain-text description of an exact existing WhatsApp group the user is authorized to edit. Use only the explicit replacement text provided by the user; open the local editor, prepare an unsaved draft, request a second approval, save at most once and independently check the stored value. Terminal result. Never alter name, permissions or membership.",
      schema:{groupName:"exact existing group name, 1–80 characters",description:"explicit user-provided single-line plain text, 1–256 characters; no links, contact details or credentials"},
      requiresApproval:true,
      approvalMessage:"Open the exact group in WhatsApp and prepare the requested description as an unsaved draft. A separate final approval is required before clicking Save. Approve only for a group you are authorized to edit.",
      validate:descriptionArgs,terminal:true,
      execute:(args,host)=>runner(DESCRIPTION,args,host)
    };
  }
}
module.exports={INSPECT,INVITE,normalizeInvite,runManagement,createManagementRunner,createManagementUI,addManagementTools};
