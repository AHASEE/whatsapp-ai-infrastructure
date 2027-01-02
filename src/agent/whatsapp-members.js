"use strict";

const {setTimeout:delay}=require("node:timers/promises");
const {groupArgs}=require("./whatsapp-group");
const {validateLocalMember}=require("./local-member");
const {selectExactMember,tokenMatchesTarget}=require("./member-selection");

const ADD_MEMBER="add_whatsapp_group_member";
const PICKER_HEADING=/^(?:add group members|add members|add participants)$/i;
const COUNT=/^\d{1,6}\s+members?$/i;
const COUNT_LINE=/^group\s*[·•]\s*\d{1,6}\s+members?$/i;
const SELECTION_COUNT=/^\d{1,6}\s+(?:(?:members?|participants?|contacts?)\s+)?selected$/i;
const ADD_LABEL=/^(?:add|add member|add members|add participant|add participants)$/i;
const CONTROL_TYPES=["NAMED_ADD","SCOPED_CHECK_ICON"];
const DIAGNOSTICS={
  OPEN:"Could not open WhatsApp Web.",
  GROUP_SELECTION:"Could not confirm the exact group and its Group info.",
  MEMBER_PICKER:"Could not confirm the Add members picker, exactly one selected member, and its unique Add control. No Add was clicked. Check the dashboard instructions or share a redacted screenshot of the picker.",
  APPROVAL:"Could not process the final member-addition approval.",
  SELECTION_CHANGED:"The group, selection or Add control changed after approval. No Add was clicked."
};
function checkAbort(signal){if(signal?.aborted)throw Error("Cancelled.");}
function result(status,message){return {status,message};}
function validCount(n){return Number.isInteger(n)&&n>=1&&n<=999999;}

async function runMemberAddition({groupName,ui,signal,requestApproval,onProgress=()=>{},onCheckpoint=()=>{},localMember=null}){
  let stage="OPEN",mayHaveSubmitted=false;
  const uncertain=()=>result("unverified","Add may have been submitted for "+groupName+
    ". A one-member increase was not confirmed. If WhatsApp shows another confirmation, review it manually; otherwise check Group info before another task. The agent will not retry.");
  try{
    ({groupName}=groupArgs({groupName}));
    localMember=validateLocalMember(localMember);
    checkAbort(signal);
    onProgress("Opening your authorized WhatsApp session.");
    await ui.open(signal);
    checkAbort(signal);
    onCheckpoint("browser_opened");
    stage="GROUP_SELECTION";
    await ui.waitForGroup(groupName,signal,onProgress,ADD_MEMBER);
    checkAbort(signal);
    onCheckpoint("exact_group_context_confirmed");
    stage="MEMBER_PICKER";
    const prepared=await ui.prepareMember(groupName,signal,onProgress,localMember?.displayName??null);
    checkAbort(signal);
    if(prepared?.ready!==true||prepared.selected!==1||!validCount(prepared.before)||!CONTROL_TYPES.includes(prepared.control)||(localMember&&prepared.autoSelected!==true))throw Error("Invalid preparation.");
    onCheckpoint("single_selection_prepared");
    if(localMember)onCheckpoint("exact_contact_selected_locally");
    stage="APPROVAL";
    onProgress("Review the exact group and the one selected participant in WhatsApp. Do not click Add yourself. Return to the dashboard for approval.");
    const approved=await requestApproval({
      name:ADD_MEMBER,
      arguments:{groupName,action:"add_one_member",selectedCount:1,selection:localMember?"exact local contact selected automatically":"manually selected in WhatsApp",...(localMember?{localContactName:localMember.displayName}:{}),control:prepared.control},
      description:"Approve only if the exact selected person explicitly agreed to join this exact group and you are authorized to add them. The agent will click the verified Add control once. No contacts, chat contents, or phone numbers are returned to the AI provider."
    });
    checkAbort(signal);
    if(approved!==true)return result("denied","Member-addition approval was not granted. The agent did not click Add.");
    stage="SELECTION_CHANGED";
    await ui.checkMember(groupName,prepared.control,signal);
    checkAbort(signal);
    onCheckpoint("selection_rechecked_after_approval");
    onProgress("Submitting the approved one-member addition once, then checking the group member count.");
    mayHaveSubmitted=true;
    await ui.addMember(groupName,prepared.control,signal);
    checkAbort(signal);
    const after=await ui.verifyMember(groupName,prepared.before,signal);
    checkAbort(signal);
    if(after===prepared.before+1){
      onCheckpoint("member_count_increase_verified");
      return result("completed","WhatsApp showed the member count for "+groupName+
      " increase from "+prepared.before+" to "+after+" after the approved Add. The selected person's identity was not independently checked. No message or invite link was sent by the agent.");
    }
    return uncertain();
  }catch{
    if(mayHaveSubmitted)return uncertain();
    if(signal?.aborted)return result("cancelled","Task cancelled before the agent clicked Add.");
    return result("tool_error","WhatsApp ["+stage+"]: "+DIAGNOSTICS[stage]);
  }finally{
    try{await ui.close();}catch{/* No browser data in error output. */}
  }
}

function createMemberControls({getPage,sameGroup,checkGroup,checkOrigin,infoHeading,oneVisible,recovery}){
  const page=()=>getPage();
  let pinned=null;
  let initialCount=null;
  async function waitFor(check,signal,timeout){
    const until=Date.now()+timeout;
    do{
      checkOrigin(signal);
      const found=await check();
      if(found)return found;
      await delay(250,undefined,{signal});
    }while(Date.now()<until);
    return null;
  }
  const visible=loc=>loc.filter({visible:true});
  const enabled=async loc=>await oneVisible(loc)&&await loc.isEnabled({timeout:1000});
  async function infoPanel(name){
    const h=infoHeading();
    if(!await oneVisible(h))return null;
    const title=page().getByText(name,{exact:true});
    const count=page().getByText(COUNT);
    const summary=recovery?page().getByText(COUNT_LINE):null;
    // Only a bounded ancestor of the verified Group info heading that
    // contains the exact group title and numeric member count.
    const ancestors=h.locator('xpath=ancestor::*[self::div or self::section or self::aside or @role="dialog"]').filter({has:title});
    let candidates=ancestors.filter({has:count}).filter({visible:true});
    if(recovery&&!await candidates.count())candidates=ancestors.filter({has:summary}).filter({visible:true});
    if(!await candidates.count())return null;
    const panel=candidates.last();
    const box=await panel.boundingBox({timeout:1000}).catch(()=>null);
    if(!box||box.width>900||box.height>1200)return null;
    if(!await oneVisible(visible(panel.getByText(name,{exact:true}))))return null;
    return panel;
  }
  async function memberCount(name,signal){
    await checkGroup(name,signal);
    const panel=await infoPanel(name);
    if(!panel)return null;
    let count=visible(panel.getByText(COUNT));
    if(recovery&&!await count.count())count=visible(panel.getByText(COUNT_LINE));
    if(!await oneVisible(count))return null;
    // Return only the numeric count, not the member list or names.
    const n=await count.evaluate(el=>{
      const match=el.innerText.trim().match(/^(?:group\s*[·•]\s*)?(\d{1,6})\s+members?$/i);
      return match?Number(match[1]):null;
    },undefined,{timeout:1000});
    return validCount(n)?n:null;
  }
  async function picker(){
    const h=visible(page().getByText(PICKER_HEADING).and(page().locator('xpath=//*[not(ancestor-or-self::*[self::button or @role="button"])]')));
    const modal=visible(page().locator('dialog,[role="dialog"],[aria-modal="true"]').filter({has:h}));
    let panel;
    if(await modal.count()){
      if(!await oneVisible(modal))return null;
      panel=modal;
    }else{
      const drawer=visible(page().locator('[data-testid="drawer-right"],#side,aside,[role="complementary"]').filter({has:h}));
      if(await oneVisible(drawer))panel=drawer;
      else if(recovery&&!await drawer.count()&&await oneVisible(h)){
        // A newer layout can omit the dialog/drawer role. Recover only
        // a bounded ancestor of the exact picker heading plus its own
        // editable search, not a page-wide or chat composer scope.
        const search=page().locator('input[type="text"],input[type="search"],[contenteditable="true"],[role="searchbox"]').filter({visible:true});
        const candidates=h.locator('xpath=ancestor::*[self::div or self::section or self::aside]').filter({has:search}).filter({visible:true});
        if(!await candidates.count())return null;
        panel=candidates.last();
        const box=await panel.boundingBox({timeout:1000}).catch(()=>null);
        if(!box||box.width>900||box.height>1200||await panel.locator("#main,#side").count())return null;
      }else return null;
    }
    if(!await oneVisible(visible(panel.getByText(PICKER_HEADING).and(h))))return null;
    if(await visible(panel.getByText("Group info",{exact:true})).count())return null;
    // A picker with an explicit editable search control, not the static
    // Add members button or a final confirmation dialog.
    const search=visible(panel.locator('input[type="text"],input[type="search"],textarea,[contenteditable="true"],[role="searchbox"]'));
    if(!await oneVisible(search)||!await search.isEditable({timeout:1000}))return null;
    return panel;
  }
  async function selection(panel){
    // Explicit total, or a dedicated selected-member chip region.
    // Visible checked rows alone are insufficient (virtualized lists).
    const count=visible(panel.getByText(SELECTION_COUNT));
    if(await count.count()){
      if(!await oneVisible(count))return null;
      const one=await count.evaluate(el=>/^1\s+(?:(?:member|participant|contact)\s+)?selected$/i.test(el.innerText.trim()),undefined,{timeout:1000});
      if(!one)return null;
    }
    const region=visible(panel.locator('[aria-label="Selected members" i],[aria-label="Selected participants" i],[aria-label="Selected contacts" i]'));
    if(await region.count()){
      if(!await oneVisible(region))return null;
      // A dedicated selection region may expose one removal control per
      // selected chip. Require exactly one in the DOM (not only visible).
      const tokens=region.locator('button[aria-label^="Remove " i],[role="button"][aria-label^="Remove " i],button[aria-label="Remove" i],[role="button"][aria-label="Remove" i]');
      if(await oneVisible(tokens))return tokens;
      return null;
    }
    if(!await oneVisible(count))return null;
    const explicit=visible(panel.locator('button[aria-label^="Remove selected " i],[role="button"][aria-label^="Remove selected " i]'));
    if(await explicit.count())return await oneVisible(explicit)?explicit:null;
    const checked=visible(panel.locator('[role="checkbox"][aria-checked="true"],[role="option"][aria-selected="true"]'));
    return await oneVisible(checked)?checked:null;
  }
  async function preparedPicker(){
    const panel=await picker();
    if(!panel)return null;
    const token=await selection(panel);
    if(!token)return null;
    const named=visible(panel.getByRole("button",{name:ADD_LABEL}));
    if(await named.count()){
      if(!await enabled(named))return null;
      return {token,control:named,kind:"NAMED_ADD"};
    }
    const icon=visible(panel.locator('xpath=.//*[self::button or @role="button"][.//*[local-name()="svg"]/*[local-name()="title" and normalize-space(.)="ic-check"]]'));
    if(!await enabled(icon))return null;
    return {token,control:icon,kind:"SCOPED_CHECK_ICON"};
  }
  async function openPicker(name,signal){
    await checkGroup(name,signal);
    if(await picker())return; // User may already have opened a picker.
    const panel=await infoPanel(name);
    if(!panel)return;
    const button=visible(panel.getByRole("button",{name:ADD_LABEL}));
    if(!await enabled(button))return;
    // This is navigation in Group info, not a submission.
    await checkGroup(name,signal);
    checkOrigin(signal);
    try{await button.click({timeout:4000});}catch{/* No repeat navigation click. */}
  }
  async function openLearnedPicker(name,signal,onProgress){
    await checkGroup(name,signal);
    if(await picker())return true;
    const panel=await infoPanel(name);
    const learned=panel?await recovery.discover("member_picker",panel,signal):null;
    if(learned?.locator){
      onProgress("Opening Add members using UI "+learned.source+".");
      try{
        await recovery.clickNavigation("member_picker",panel,learned,signal,()=>checkGroup(name,signal));
      }catch{/* No automatic repeat, even if the click reported failure. */}
      const opened=await waitFor(async()=>{await sameGroup(name,signal);return picker();},signal,5000);
      if(opened){
        if(recovery.verified("member_picker",learned.descriptor))onProgress("Member picker verified; navigation locator recorded locally.");
        return true;
      }
      recovery.failed("member_picker",learned.descriptor);
    }else if(!learned?.ambiguous){
      await openPicker(name,signal);
      const opened=await waitFor(async()=>{await sameGroup(name,signal);return picker();},signal,4000);
      if(opened)return true;
    }
    await sameGroup(name,signal);
    const scope=await oneVisible(infoHeading())?await infoPanel(name):null;
    const teaching=scope?await recovery.teach("member_picker",scope,signal).catch(()=>null):null;
    let completed=false;
    try{
      onProgress("Learning mode: in the exact group's Group info, open Add members only. Do not select or submit yet. Waiting to verify the picker.");
      completed=!!await waitFor(async()=>{await sameGroup(name,signal);return picker();},signal,300000);
      return completed;
    }finally{
      if(teaching&&await teaching.finish(completed))onProgress("Learned manually demonstrated Add members navigation.");
    }
  }
  async function checkMember(name,kind,signal){
    await sameGroup(name,signal);
    const current=await preparedPicker();
    if(!pinned||!current||current.kind!==kind)throw Error("Selection changed.");
    // Pin the selected element and its identifying attributes inside the
    // browser only. No contact identity is serialized to Node/provider.
    const token=await current.token.elementHandle({timeout:1000});
    let unchanged=false;
    try{
      unchanged=await pinned.selection.evaluate((saved,now)=>saved.element===now&&now.isConnected&&
        saved.label===now.getAttribute("aria-label")&&saved.title===now.getAttribute("title")&&saved.text===now.innerText&&
        saved.parentText===now.parentElement?.innerText,token);
    }finally{await token.dispose().catch(()=>{});}
    const sameButton=await current.control.evaluate((el,previous)=>el===previous&&el.isConnected,pinned.control,{timeout:1000});
    if(!unchanged||!sameButton||(pinned.target&&!await tokenMatchesTarget(current.token,pinned.target)))throw Error("Selection changed.");
    checkOrigin(signal);
    return current;
  }
  return {
    async prepareMember(name,signal,onProgress,target=null){
      if(recovery)onProgress("Checking the exact Group info and its member count before opening Add members.");
      initialCount=await memberCount(name,signal);
      if(!validCount(initialCount)){
        onProgress("Waiting for the exact Group info and its numeric member count. Keep Group info open.");
        initialCount=await waitFor(()=>memberCount(name,signal),signal,300000);
      }
      if(!validCount(initialCount))return {ready:false};
      if(recovery){
        if(!await openLearnedPicker(name,signal,onProgress))return {ready:false};
      }else await openPicker(name,signal);
      let ready;
      if(target){
        onProgress("Searching for the exact locally supplied contact. Do not select anyone or click Add.");
        ready=await selectExactMember({picker,preparedPicker,sameGroup,checkOrigin,oneVisible,waitFor,signal,groupName:name,target});
        if(!ready)onProgress("Automatic selection could not be verified. No Add was clicked.");
      }else{
        onProgress("In WhatsApp, open Add members if needed and select exactly one person who agreed to join this group. Do not click Add, Next or the checkmark. Waiting for a verified single selection.");
        ready=await waitFor(async()=>{await sameGroup(name,signal);return preparedPicker();},signal,300000);
      }
      if(!ready)return {ready:false};
      pinned={
        target,
        selection:await ready.token.evaluateHandle(el=>({element:el,label:el.getAttribute("aria-label"),title:el.getAttribute("title"),text:el.innerText,parentText:el.parentElement?.innerText}),undefined,{timeout:1000}),
        control:await ready.control.elementHandle({timeout:1000})
      };
      await checkMember(name,ready.kind,signal);
      return {ready:true,selected:1,before:initialCount,control:ready.kind,...(target?{autoSelected:true}:{})};
    },
    checkMember,
    async addMember(name,kind,signal){
      await checkMember(name,kind,signal);
      checkOrigin(signal);
      // Dispatch at most once on the pinned element, not a replacement
      // matching locator. No extra WhatsApp confirmation is auto-clicked.
      await pinned.control.click({timeout:6000});
    },
    async verifyMember(name,before,signal){
      if(before!==initialCount)return null;
      return waitFor(async()=>{
        await sameGroup(name,signal);
        // A second native confirmation or open picker is not proof of
        // submission; let the user review it independently.
        if(await visible(page().locator('dialog,[role="dialog"],[aria-modal="true"]').filter({hasNot:infoHeading()})).count()||await picker())return null;
        if(!await oneVisible(infoHeading()))return null;
        const count=await memberCount(name,signal);
        return count===before+1?count:null;
      },signal,15000);
    }
  };
}

module.exports={ADD_MEMBER,runMemberAddition,createMemberControls};
